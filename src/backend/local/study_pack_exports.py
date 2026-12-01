"""Publish complete, derived learning packs without browser downloads or SQL writes."""

from __future__ import annotations

from contextlib import ExitStack
from datetime import datetime, timezone
from hashlib import sha256
from html import escape
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import time
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

from backend.shared.cache_safety import require_unredirected
from backend.video_summary.reading.contracts import ReadingMarkFilters


MAX_STUDY_PACK_RECORDS = 50000
MAX_STUDY_PACK_BYTES = 64 * 1024 ** 2
STUDY_PACK_TIMEOUT_SECONDS = 90
FILE_NAMES = {"markdown": "study-pack.md", "json": "study-pack.json", "manifest": "manifest.json"}


class StudyPackExportError(RuntimeError):
    pass


class StudyPackExportLimit(StudyPackExportError):
    pass


class StudyPackExportCancelled(StudyPackExportError):
    pass


class StudyPackScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workspace_id: StrictStr = Field(min_length=1, max_length=26)
    actor_id: StrictStr = Field(min_length=1, max_length=128)


class StudyPackFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: StrictStr
    path: StrictStr
    bytes: StrictInt = Field(ge=0)
    sha256: StrictStr = Field(pattern=r"^[0-9a-f]{64}$")


class StudyPackFiles(BaseModel):
    model_config = ConfigDict(extra="forbid")

    markdown: StudyPackFile
    json_file: StudyPackFile = Field(alias="json")
    manifest: StudyPackFile


class StudyPackResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    format_version: Literal[1]
    created_at: StrictStr
    total: StrictInt = Field(ge=0)
    complete: Literal[True]
    filters: ReadingMarkFilters
    directory: StrictStr
    files: StudyPackFiles

    @model_validator(mode="before")
    @classmethod
    def require_literal_types(cls, value):
        if isinstance(value, dict) and (type(value.get("format_version")) is not int or type(value.get("complete")) is not bool):
            raise ValueError("学习包版本和完整性标识必须使用明确的整数与布尔值。")
        return value

    @model_validator(mode="after")
    def validate_paths(self):
        path_type = PureWindowsPath if os.name == "nt" else PurePosixPath
        directory = path_type(self.directory)
        timestamp = datetime.fromisoformat(self.created_at.replace("Z", "+00:00"))
        if not directory.is_absolute() or ".." in directory.parts or (os.name == "nt" and directory.drive.upper() != "D:") \
            or directory.parent.parts[-3:] != ("data", "exports", "study-packs") \
            or not re.fullmatch(r"study-pack-\d{8}-\d{6}-" + self.id.hex, directory.name) \
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)", self.created_at) \
            or timestamp.tzinfo is None or timestamp.utcoffset() != timezone.utc.utcoffset(timestamp):
            raise ValueError("学习包路径、标识或UTC快照时间无效。")
        for kind, name in FILE_NAMES.items():
            entry = getattr(self.files, "json_file" if kind == "json" else kind)
            if entry.name != name or path_type(entry.path) != directory / name:
                raise ValueError("学习包文件没有完整绑定到同一个服务端目录。")
        return self


class StudyPackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: StudyPackScope
    export: StudyPackResult


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def _heading(value):
    value = escape(str(value), quote=False).replace("\r", " ").replace("\n", " ")
    return re.sub(r"([\\`*_{}\[\]()#+.!|~-])", r"\\\1", value)


def _fenced(value, language="text"):
    fence = "`" * max(3, max((len(match.group()) + 1 for match in re.finditer(r"`+", value)), default=3))
    return f"{fence}{language}\n{value}" + ("" if value.endswith("\n") else "\n") + fence + "\n"


class _BudgetWriter:
    def __init__(self, stream, budget, maximum):
        self.stream = stream
        self.budget = budget
        self.maximum = maximum

    def write(self, value):
        encoded = value.encode("utf-8")
        if self.budget["bytes"] + len(encoded) > self.maximum:
            raise StudyPackExportLimit("学习包超过64 MiB安全上限，请缩小课程或来源筛选后重试；未发布不完整文件。")
        self.stream.write(encoded)
        self.budget["bytes"] += len(encoded)


class StudyPackExporter:
    def __init__(self, root_dir: Path, *, max_records=MAX_STUDY_PACK_RECORDS, max_bytes=MAX_STUDY_PACK_BYTES,
                 timeout_seconds=STUDY_PACK_TIMEOUT_SECONDS):
        root_dir = Path(root_dir)
        if not root_dir.is_absolute() or ".." in root_dir.parts:
            raise StudyPackExportError("学习包需要明确的本地运行目录。")
        if os.name == "nt" and root_dir.drive.upper() != "D:":
            raise StudyPackExportError("学习包只能保存到已确认的D盘项目目录，不使用系统盘或浏览器下载目录。")
        if type(max_records) is not int or max_records < 1 or type(max_bytes) is not int or max_bytes < 1 \
            or isinstance(timeout_seconds, bool) or not 0 < timeout_seconds <= 600:
            raise ValueError("学习包导出安全上限无效。")
        self.root = require_unredirected(root_dir / "data" / "exports" / "study-packs")
        self.max_records = max_records
        self.max_bytes = max_bytes
        self.timeout_seconds = timeout_seconds

    def _path(self, path):
        root = require_unredirected(self.root)
        path = require_unredirected(path)
        if path == root or not path.is_relative_to(root):
            raise StudyPackExportError("学习包路径超出已确认的本地导出目录。")
        return path

    @staticmethod
    def _check(deadline, cancelled):
        if cancelled is not None and cancelled.is_set():
            raise StudyPackExportCancelled("导出已取消，未发布不完整学习包。")
        if time.monotonic() > deadline:
            raise StudyPackExportLimit("学习包导出超时，请缩小筛选后重试；未发布不完整文件。")

    def _file_info(self, path, *, deadline, cancelled):
        path = self._path(path)
        before = path.stat()
        digest = sha256()
        count = 0
        with path.open("rb") as stream:
            while True:
                self._check(deadline, cancelled)
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                count += len(chunk)
        after = path.stat()
        if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
            raise StudyPackExportError("导出文件在校验期间改变，未发布学习包。")
        return {"name": path.name, "bytes": count, "sha256": digest.hexdigest()}

    def _write_records(self, snapshot, stage, metadata, budget, *, deadline, cancelled):
        with ExitStack() as stack:
            streams = {kind: stack.enter_context(self._path(stage / FILE_NAMES[kind]).open("xb")) for kind in ("markdown", "json")}
            markdown = _BudgetWriter(streams["markdown"], budget, self.max_bytes)
            structured = _BudgetWriter(streams["json"], budget, self.max_bytes)
            markdown.write("# 私有摘录与书签学习包\n\n")
            markdown.write(f"快照时间：{metadata['created_at']}\n\n全部匹配记录：{metadata['total']} 条。原选段和来源版本按保存时快照保留。\n\n")
            markdown.write("这是从当前用户可见的SQL学习记录生成的衍生导出，不是课程原稿、AI重新生成结果或完整数据库备份。\n\n")
            markdown.write("## 账号、筛选与一致性快照\n\n" + _fenced(_json(metadata), "json") + "\n")
            structured.write(_json(metadata)[:-1] + ', "marks": [\n')
            count = 0
            for record in snapshot["items"]:
                self._check(deadline, cancelled)
                if record.get("workspace_id") != snapshot["scope"]["workspace_id"] or record.get("actor_id") != snapshot["scope"]["actor_id"]:
                    raise StudyPackExportError("导出记录所属账号不一致，未发布学习包。")
                count += 1
                if count > self.max_records or count > snapshot["total"]:
                    raise StudyPackExportLimit("学习包记录数超过完整快照或安全上限，未发布不完整文件。")
                structured.write((",\n" if count > 1 else "") + _json(record))
                reference = record["reference"]
                markdown.write(f"## {count}. {_heading(record['title'] or record['id'])}\n\n")
                markdown.write(f"课程：{_heading(record['series_title'])} · 课节：{_heading(record['video_title'])}\n\n")
                markdown.write(f"类型：{record['kind']} · 来源：{reference['source_kind']} · 当前来源状态：{record['source_status']}\n\n")
                markdown.write("### 原始选段快照\n\n" + _fenced(record["quote"]) + "\n")
                provenance = {key: value for key, value in record.items() if key not in {"title", "quote", "series_title", "video_title"}}
                markdown.write("### 完整引用、版本与校验信息\n\n" + _fenced(_json(provenance), "json") + "\n")
            if count != snapshot["total"]:
                raise StudyPackExportError("学习包读取数量与一致性快照不符，未发布不完整文件。")
            structured.write("\n]}\n")
            for stream in streams.values():
                stream.flush()
                os.fsync(stream.fileno())
        return {kind: self._file_info(stage / FILE_NAMES[kind], deadline=deadline, cancelled=cancelled) for kind in streams}

    def _cleanup(self, stage):
        if stage is None or not stage.exists():
            return
        stage = self._path(stage)
        for name in FILE_NAMES.values():
            path = self._path(stage / name)
            if path.exists():
                path.unlink()
        stage.rmdir()

    def export(self, reading_service, context, request, *, cancelled=None):
        reading_service.assert_actor(context, request.expected_workspace_id, request.expected_actor_id)
        deadline = time.monotonic() + self.timeout_seconds
        identity = uuid4()
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        name = f"study-pack-{stamp}-{identity.hex}"
        stage = None
        budget = {"bytes": 0}
        try:
            self._check(deadline, cancelled)
            with reading_service.snapshot(context, request.filters) as snapshot:
                if snapshot["scope"] != {"workspace_id": context.workspace_id, "actor_id": context.actor_id} \
                    or snapshot["filters"] != request.filters.model_dump(mode="json"):
                    raise StudyPackExportError("学习包所属账号或筛选不一致，未发布文件。")
                if type(snapshot["total"]) is not int or snapshot["total"] < 0 or snapshot["total"] > self.max_records:
                    raise StudyPackExportLimit("学习包超过50000条安全上限，请缩小筛选；不会只导出前20条或截断数据。")
                self.root.mkdir(parents=True, exist_ok=True)
                require_unredirected(self.root)
                stage = self._path(self.root / f".{name}.partial")
                stage.mkdir(mode=0o700)
                metadata = {"format_version": 1, "kind": "private-reading-study-pack", "id": str(identity), "complete": True,
                    "scope": snapshot["scope"], "created_at": snapshot["created_at"], "filters": snapshot["filters"],
                    "total": snapshot["total"], "snapshot": {"source": "canonical_sql:reading_marks", "consistent_read": True,
                        "ordering": "created_at DESC, id ASC", "visibility": "current actor and visible parents at snapshot time"}}
                files = self._write_records(snapshot, stage, metadata, budget, deadline=deadline, cancelled=cancelled)
            self._check(deadline, cancelled)
            manifest = {**metadata, "files": files, "derived_output": True, "canonical_backup": False}
            with self._path(stage / FILE_NAMES["manifest"]).open("xb") as stream:
                _BudgetWriter(stream, budget, self.max_bytes).write(_json(manifest) + "\n")
                stream.flush()
                os.fsync(stream.fileno())
            files["manifest"] = self._file_info(stage / FILE_NAMES["manifest"], deadline=deadline, cancelled=cancelled)
            self._check(deadline, cancelled)
            target = self._path(self.root / name)
            if target.exists():
                raise StudyPackExportError("学习包目标已经存在，拒绝覆盖。")
            result = StudyPackResponse.model_validate({"scope": metadata["scope"], "export": {"id": str(identity), "format_version": 1,
                "created_at": metadata["created_at"], "total": metadata["total"], "complete": True, "filters": metadata["filters"],
                "directory": str(target), "files": {kind: {**entry, "path": str(target / entry["name"])} for kind, entry in files.items()}}})
            self._path(stage).rename(target)
            stage = None
            return result.model_dump(mode="json", by_alias=True)
        finally:
            self._cleanup(stage)
