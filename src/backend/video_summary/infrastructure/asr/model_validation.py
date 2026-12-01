"""Bounded offline file validation shared by local model consumers."""

from dataclasses import dataclass
from hashlib import sha1, sha256
import json
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from typing import Callable

from backend.shared.cache_safety import require_unredirected


MODEL_MANIFEST = ".vsummary-manifest.json"
VALIDATION_CACHE_SECONDS = 60.0
SMALL_FILE_BYTES = 64 * 1024


@dataclass(frozen=True)
class ModelValidation:
    ready: bool
    verified: bool
    detail: str


@dataclass(frozen=True)
class _CachedValidation:
    signature: tuple
    result: ModelValidation
    checked_at: float


class ModelValidationCache:
    def __init__(self, *, clock: Callable[[], float] = monotonic):
        self._clock = clock
        self._lock = Lock()
        self._entries: dict[str, _CachedValidation] = {}

    def check(self, key: str, *, files: Callable[[], list[Path]], validate: Callable[[], ModelValidation], force: bool = False) -> ModelValidation:
        with self._lock:
            signature = ()
            try:
                paths = files()
                signature = tuple(file_signature(path) for path in paths)
                cached = self._entries.get(key)
                if (not force and cached is not None and cached.signature == signature
                        and 0 <= self._clock() - cached.checked_at < VALIDATION_CACHE_SECONDS):
                    return cached.result
                result = validate()
                if signature != tuple(file_signature(path) for path in files()):
                    raise ValueError("模型文件在校验期间发生变化，请重试")
            except (OSError, ValueError, RuntimeError, ImportError) as error:
                result = ModelValidation(False, False, f"模型未通过本地检查：{error}；请点击下载修复。")
            self._entries[key] = _CachedValidation(signature, result, self._clock())
            return result

    def invalidate(self, key: str) -> None:
        with self._lock:
            self._entries.pop(key, None)


def file_signature(path: Path) -> tuple:
    require_unredirected(path)
    metadata = path.stat()
    content_digest = None
    if metadata.st_size <= SMALL_FILE_BYTES:
        with path.open("rb") as source:
            content_digest = sha256(source.read(SMALL_FILE_BYTES + 1)).hexdigest()
    return (str(path), metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns,
            metadata.st_dev, metadata.st_ino, content_digest)


def model_file(root: Path, filename: str) -> Path:
    relative = Path(filename)
    if not filename or relative.is_absolute() or ".." in relative.parts or "\\" in filename or ":" in filename:
        raise ValueError("模型文件路径无效")
    return require_unredirected(root / relative)


def read_json(path: Path, *, max_bytes: int = 64 * 1024 * 1024):
    if not path.is_file() or not 0 < path.stat().st_size <= max_bytes:
        raise ValueError(f"配置文件缺失、为空或异常过大：{path.name}")
    return json.loads(path.read_text(encoding="utf-8"))


def read_manifest(root: Path) -> dict | None:
    path = model_file(root, MODEL_MANIFEST)
    if not path.exists():
        return None
    payload = read_json(path, max_bytes=1024 * 1024)
    if (not isinstance(payload, dict) or payload.get("version") != 1
            or not isinstance(payload.get("repo_id"), str) or not payload["repo_id"].strip()
            or not isinstance(payload.get("revision"), str)
            or re.fullmatch(r"[0-9a-fA-F]{40,64}", payload["revision"]) is None
            or not isinstance(payload.get("files"), list) or not payload["files"]):
        raise ValueError("模型校验清单无效")
    seen = set()
    for item in payload["files"]:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str):
            raise ValueError("模型文件清单无效")
        filename = item["path"]
        model_file(root, filename)
        if (filename in seen or filename == MODEL_MANIFEST or type(item.get("size")) is not int or item["size"] <= 0
                or not isinstance(item.get("digest"), str)
                or re.fullmatch(r"(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})", item["digest"]) is None):
            raise ValueError("模型文件清单缺少有效大小或校验值")
        seen.add(filename)
    return payload


def verify_manifest(root: Path, manifest: dict, *, expected_files: list[Path]) -> None:
    declared = {item["path"] for item in manifest["files"]}
    if any(path.relative_to(root).as_posix() not in declared for path in expected_files):
        raise ValueError("模型校验清单未覆盖全部本地依赖文件")
    for item in manifest["files"]:
        path = model_file(root, item["path"])
        if not path.is_file() or path.stat().st_size != item["size"]:
            raise ValueError(f"模型文件大小不符：{item['path']}")
        expected = item["digest"].lower()
        digest = sha256() if len(expected) == 64 else sha1()
        if len(expected) == 40:
            digest.update(f"blob {item['size']}\0".encode("ascii"))
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f"模型文件校验值不符：{item['path']}")
