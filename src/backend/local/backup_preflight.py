"""Read-only backup and restore planning shared by the Local API wizard.

Nothing in this module copies payload bytes, creates directories, starts MySQL,
decrypts credentials, migrates data, or calls a model. It reuses the validation
rules and archive planner in ``tools/workspace_backup.py`` and
``tools/workspace_recovery.py`` so the wizard cannot claim a weaker safety
contract than the command line tool.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
import sys
from typing import Iterable

_MODULE_ROOT = Path(__file__).resolve().parents[3]
if str(_MODULE_ROOT) not in sys.path:
    sys.path.insert(0, str(_MODULE_ROOT))

from tools import workspace_backup as backup_tool
from tools import workspace_recovery as recovery_tool


DEFAULT_MAX_EXTERNAL_BYTES = backup_tool.DEFAULT_MAX_EXTERNAL_BYTES
MINIMUM_FREE_MARGIN = 64 * 1024 ** 2
IOCTL_STORAGE_GET_DEVICE_NUMBER = 0x002D1080
_INVALID_HANDLE = ctypes.c_void_p(-1).value


class _StorageDeviceNumber(ctypes.Structure):
    _fields_ = [("DeviceType", wintypes.DWORD), ("DeviceNumber", wintypes.DWORD), ("PartitionNumber", wintypes.DWORD)]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _check(identifier: str, state: str, title: str, detail: str, **extra) -> dict:
    return {"id": identifier, "state": state, "title": title, "detail": detail, **extra}


def _existing_parent(path: Path) -> Path:
    parent = path.parent
    while not parent.exists():
        if parent.parent == parent:
            raise backup_tool.BackupError("目标磁盘不存在，无法检查容量。")
        parent = parent.parent
    return parent


def _nearest_existing(path: Path) -> Path:
    current = path
    while not current.exists():
        if current.parent == current:
            return current
        current = current.parent
    return current


def _windows_disk_number(drive: str) -> str | None:
    """Return the physical disk number for one local volume without writing anything."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.DeviceIoControl.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    kernel.DeviceIoControl.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.CreateFileW("\\\\.\\" + drive, 0, 0x1 | 0x2, None, 3, 0, None)
    if handle is None or handle == _INVALID_HANDLE:
        return None
    try:
        number = _StorageDeviceNumber()
        returned = wintypes.DWORD()
        if not kernel.DeviceIoControl(handle, IOCTL_STORAGE_GET_DEVICE_NUMBER, None, 0,
                ctypes.byref(number), ctypes.sizeof(number), ctypes.byref(returned), None):
            return None
        if number.DeviceNumber == 0xFFFFFFFF:
            return None
        return f"physical-disk:{number.DeviceNumber}"
    finally:
        kernel.CloseHandle(handle)


def disk_identity(path: Path) -> str | None:
    """Identify the physical device behind a path; ``None`` means "not proven"."""
    existing = _nearest_existing(Path(path))
    if os.name == "nt":
        drive = existing.drive.upper()
        return _windows_disk_number(drive) if drive else None
    try:
        return f"device:{existing.stat().st_dev}"
    except OSError:
        return None


def device_relation(source: Path, destination: Path) -> dict:
    source_id, destination_id = disk_identity(source), disk_identity(destination)
    if source_id is None or destination_id is None:
        return {"same_physical_disk": None, "source_disk_known": source_id is not None,
            "destination_disk_known": destination_id is not None,
            "reason": "无法只读确认物理磁盘映射；不能把不同盘符自动当成独立设备。"}
    same = source_id == destination_id
    return {"same_physical_disk": same, "source_disk_known": True, "destination_disk_known": True,
        "reason": ("源与目标位于同一块物理磁盘，无法防止整块硬盘损坏。" if same
                   else "当前主机上源与目标映射到不同物理磁盘。")}


def _volume_records(paths: Iterable[Path]) -> list[dict]:
    records = {}
    for path in paths:
        drive = Path(path).drive.upper()
        if not drive:
            continue
        disk = disk_identity(path)
        records[drive] = {"drive": drive, "device_ids": [disk] if disk else [],
            "mapping_complete": disk is not None, "bus_types": ["Unknown"] if disk else []}
    return list(records.values())


def _estimate_bytes(paths: Iterable[Path]) -> tuple[int, int, bool]:
    total = 0
    count = 0
    complete = True
    for path in paths:
        try:
            if path.is_file():
                total += path.stat().st_size
                count += 1
        except OSError:
            complete = False
    return total, count, complete


def _file_list(root: Path, *, deadline: float) -> tuple[list[Path], str | None]:
    try:
        return backup_tool._files(root, deadline=deadline), None
    except (OSError, backup_tool.BackupError) as error:
        return [], str(error)


def _external_media(paths: Iterable[str] | None, *, max_external_bytes: int, deadline: float) -> dict:
    if paths is None:
        return {"known": False, "present": 0, "missing": 0, "too_large": 0, "bytes": 0,
            "complete": False, "entries": [], "note": "无法读取外部媒体引用；精确容量需要先捕获 receipt。"}
    entries = []
    present = missing = too_large = 0
    total = 0
    for value in paths:
        entry = {"source_path": str(value), "present": False}
        try:
            source = backup_tool.checked_path(Path(value), existing=True)
            if not source.is_file():
                raise backup_tool.BackupError("外部媒体不是常规文件。")
            size = source.stat().st_size
            entry["bytes"] = size
            if size > max_external_bytes:
                too_large += 1
                entry["reason"] = "超过单个外部媒体大小上限"
            else:
                present += 1
                total += size
                entry["present"] = True
        except (OSError, backup_tool.BackupError) as error:
            missing += 1
            entry["reason"] = str(error)
        entries.append(entry)
    return {"known": True, "present": present, "missing": missing, "too_large": too_large,
        "bytes": total, "complete": missing == 0 and too_large == 0, "entries": entries,
        "note": "外部媒体按当前文件大小估算；备份时会再次逐文件校验。"}


def backup_preflight(*, app_root: Path, data_root: Path, mysql_home: Path, destination: Path,
        app_version: str | None = None, schema_revision: str | None = None,
        external_media_paths: Iterable[str] | None = None,
        max_external_bytes: int = DEFAULT_MAX_EXTERNAL_BYTES, timeout_seconds: float = 30) -> dict:
    """Inspect a planned cold backup without executing any step."""
    deadline = backup_tool._deadline(timeout_seconds)
    checks: list[dict] = []
    blockers: list[str] = []
    warnings: list[str] = []

    def add(identifier, state, title, detail, **extra):
        checks.append(_check(identifier, state, title, detail, **extra))
        if state == "fail":
            blockers.append(detail)
        elif state == "warn":
            warnings.append(detail)

    def checked(identifier, title, path: Path, *, existing: bool):
        try:
            return backup_tool.checked_path(Path(path), existing=existing)
        except (OSError, backup_tool.BackupError) as error:
            add(identifier, "fail", title, str(error))
            return None

    app_root = checked("app_root", "应用源码目录", app_root, existing=True)
    data_root = checked("data_root", "工作区数据目录", data_root, existing=True)
    mysql_home = checked("mysql_home", "MySQL 运行时目录", mysql_home, existing=True)
    destination = checked("destination_path", "备份目标路径", destination, existing=False)

    if destination is not None:
        sources = [path for path in (app_root, data_root, mysql_home) if path is not None]
        if data_root is not None:
            sources.append(data_root / "blobs")
        if sources:
            try:
                backup_tool._distinct(destination, *sources)
                add("destination_distinct", "pass", "目标与源分离", "备份目标不与应用、数据库或 Blob 目录重叠。")
            except backup_tool.BackupError as error:
                add("destination_distinct", "fail", "目标与源分离", str(error))
        if destination.exists() or destination.with_name(destination.name + ".partial").exists():
            add("destination_empty", "fail", "目标尚未被占用", "备份目标或同名 .partial 已存在；工具拒绝覆盖、合并或删除旧内容。")
        else:
            add("destination_empty", "pass", "目标尚未被占用", "备份目标不存在，完成后会以原子重命名发布。")

    blob_root = data_root / "blobs" if data_root is not None else None
    if blob_root is not None:
        if blob_root.is_dir():
            add("blob_root", "pass", "Blob 根目录", f"使用受管布局：{blob_root}")
        else:
            add("blob_root", "fail", "Blob 根目录", f"缺少受管 Blob 根目录：{blob_root}")

    runtime = None
    runtime_path = data_root / "mysql/runtime.json" if data_root is not None else None
    if runtime_path is not None:
        try:
            runtime = backup_tool._runtime(data_root)
            add("runtime_contract", "pass", "受管数据库契约", f"端口 {runtime['port']}，库名 {runtime['database']}，账号 {runtime['user']}。")
        except (OSError, ValueError, backup_tool.BackupError) as error:
            add("runtime_contract", "fail", "受管数据库契约", f"runtime.json 不符合受管契约：{error}")
    database_files: list[Path] = []
    if data_root is not None:
        auto_config = data_root / "mysql/data/auto.cnf"
        database_files, database_walk_error = _file_list(data_root / "mysql/data", deadline=deadline)
        if database_walk_error is not None:
            add("physical_database", "fail", "物理数据库", f"无法完整枚举物理数据文件：{database_walk_error}")
        elif auto_config.is_file() and database_files:
            add("physical_database", "pass", "物理数据库", f"发现初始化标志与 {len(database_files)} 个物理数据文件。")
        else:
            add("physical_database", "fail", "物理数据库", "源物理数据库缺少 auto.cnf 或没有数据文件。")

    mysql_binary = None
    if mysql_home is not None:
        mysql_binary = mysql_home / "bin" / ("mysqld.exe" if os.name == "nt" else "mysqld")
        if mysql_binary.is_file():
            add("mysql_binary", "pass", "MySQL 二进制", f"{mysql_binary}（{mysql_binary.stat().st_size} 字节）。")
        else:
            add("mysql_binary", "fail", "MySQL 二进制", f"缺少 MySQL 二进制：{mysql_binary}")

    config_root = app_root / "config" if app_root is not None else None
    if config_root is not None:
        if (config_root / "settings.toml").is_file():
            add("configuration", "pass", "应用配置", "config/settings.toml 存在；备份时会加密后写入归档。")
        else:
            add("configuration", "fail", "应用配置", "缺少 config/settings.toml。")

    resolved_version = (app_version or "").strip()
    version_source = "请求参数" if resolved_version else None
    if not resolved_version and app_root is not None and (app_root / "VERSION").is_file():
        try:
            file_version = (app_root / "VERSION").read_text(encoding="utf-8").strip()
        except OSError:
            file_version = ""
        if file_version:
            resolved_version = file_version
            version_source = "VERSION 文件"
    if resolved_version:
        add("app_version", "pass", "应用版本", f"{resolved_version}（来源：{version_source}）。")
    else:
        add("app_version", "fail", "应用版本", "无法从 VERSION 文件或请求参数确定应用版本。")

    credential_path = data_root / "mysql/vsummary_app.dpapi" if data_root is not None else None
    try:
        credential_present = credential_path is not None and credential_path.is_file() and credential_path.stat().st_size > 0
    except OSError:
        credential_present = False
    if credential_present:
        add("credential", "pass", "数据库凭据", "加密凭据存在；备份只复制密文，不解密、不导出明文。")
    else:
        add("credential", "fail", "数据库凭据", "缺少非空 mysql/vsummary_app.dpapi 加密凭据。")
    credentials = {"present": credential_present, "scope": "windows_current_user_dpapi" if os.name == "nt" else "platform_credential_store",
        "cross_machine_supported": False, "decrypted": False,
        "note": "同一 Windows 用户之外不能直接解密；换机或换用户需要单独审核的重绑定流程。"}

    database_bytes, database_files_count, database_complete = _estimate_bytes(database_files)
    blob_files: list[Path] = []
    if data_root is not None:
        blob_files, blob_walk_error = _file_list(data_root / "blobs", deadline=deadline)
        if blob_walk_error is not None:
            add("blob_walk", "fail", "Blob 容量", f"无法完整枚举 Blob 文件：{blob_walk_error}")
    blob_bytes, blob_count, blob_complete = _estimate_bytes(blob_files)
    config_files: list[Path] = []
    if app_root is not None:
        config_files, config_walk_error = _file_list(app_root / "config", deadline=deadline)
        if config_walk_error is not None:
            add("config_walk", "fail", "配置容量", f"无法完整枚举配置文件：{config_walk_error}")
        environment = app_root / ".env"
        if environment.is_file():
            config_files.append(environment)
    configuration_bytes, configuration_count, configuration_complete = _estimate_bytes(config_files)
    external = _external_media(external_media_paths, max_external_bytes=max_external_bytes, deadline=deadline)
    estimated = database_bytes + blob_bytes + configuration_bytes + external["bytes"]
    required = estimated + max(MINIMUM_FREE_MARGIN, estimated // 10)

    free_bytes = total_bytes = None
    if destination is not None:
        try:
            usage = shutil.disk_usage(_existing_parent(destination))
            free_bytes, total_bytes = usage.free, usage.total
            if free_bytes >= required:
                add("capacity", "pass", "目标容量", f"需要约 {required} 字节，目标可用 {free_bytes} 字节。")
            else:
                add("capacity", "fail", "目标容量", "目标剩余空间不足，不能完整复制数据库、Blob、配置与外部媒体。")
        except (OSError, backup_tool.BackupError) as error:
            add("capacity", "fail", "目标容量", str(error))

    device = {"same_physical_disk": None, "source_disk_known": False, "destination_disk_known": False,
        "reason": "未比较物理磁盘。"}
    if destination is not None:
        relations = {}
        for name, source in (("data_root", data_root), ("app_root", app_root)):
            if source is not None:
                relations[name] = device_relation(source, destination)
        values = [relation["same_physical_disk"] for relation in relations.values()]
        same = True if any(value is True for value in values) else (False if values and all(value is False for value in values) else None)
        known = bool(relations) and all(relation["source_disk_known"] and relation["destination_disk_known"] for relation in relations.values())
        reasons = "；".join(dict.fromkeys(relation["reason"] for relation in relations.values()))
        device = {"relations": relations, "same_physical_disk": same, "source_disk_known": known,
            "destination_disk_known": bool(relations) and all(relation["destination_disk_known"] for relation in relations.values()),
            "reason": reasons or "未比较物理磁盘。"}
        if same is True:
            add("physical_disk", "warn", "物理磁盘独立性",
                "备份目标与原始数据/配置在同一块物理磁盘上，无法防止整块硬盘损坏；请改放到另一块独立磁盘。")
        elif same is None:
            add("physical_disk", "warn", "物理磁盘独立性",
                "无法只读确认源与目标的物理磁盘关系；不能把“不同盘符”当成独立设备。")
        else:
            add("physical_disk", "pass", "物理磁盘独立性", "源与目标在当前主机上映射到不同物理磁盘。")

    if external["known"] and not external["complete"]:
        add("external_media", "warn", "外部媒体覆盖",
            f"外部媒体中 {external['missing']} 个缺失/不安全、{external['too_large']} 个超过上限；默认完整备份会拒绝静默排除。")
    elif external["known"]:
        add("external_media", "pass", "外部媒体覆盖", f"{external['present']} 个外部媒体可纳入完整备份。")
    else:
        add("external_media", "warn", "外部媒体覆盖", external["note"])

    state = "blocked" if blockers else "ready_for_cold_backup"
    return {"format_version": 1, "state": state, "generated_at": _now(), "executes_backup": False,
        "writes_performed": False, "model_calls": 0,
        "source": {"app_root": str(app_root) if app_root else None, "data_root": str(data_root) if data_root else None,
            "mysql_home": str(mysql_home) if mysql_home else None,
            "blob_root": str(blob_root) if blob_root else None, "runtime": runtime,
            "schema_revision": schema_revision},
        "destination": {"path": str(destination) if destination else None,
            "exists": bool(destination and destination.exists()), "parent": str(destination.parent) if destination else None,
            "free_bytes": free_bytes, "total_bytes": total_bytes, "same_physical_disk": device.get("same_physical_disk"),
            "device": device},
        "estimate": {"database_bytes": database_bytes, "database_files": database_files_count, "database_complete": database_complete,
            "blob_bytes": blob_bytes, "blob_files": blob_count, "blob_complete": blob_complete,
            "configuration_bytes": configuration_bytes, "configuration_files": configuration_count,
            "configuration_complete": configuration_complete, "external_media": external,
            "payload_bytes": estimated, "required_bytes": required, "margin_bytes": required - estimated,
            "method": "只读取文件元数据与外部媒体路径，不读取或复制内容，不写盘。"},
        "versions": {"app_version": resolved_version or None, "version_source": version_source,
            "mysql_binary": str(mysql_binary) if mysql_binary else None,
            "mysql_binary_present": bool(mysql_binary and mysql_binary.is_file()),
            "schema_revision": schema_revision, "format_version": backup_tool.FORMAT_VERSION},
        "credentials": credentials, "checks": checks, "blockers": blockers, "warnings": warnings,
        "next_steps": ["退出应用并确认所有应用进程结束。", "保持源 MySQL 运行，先用 CLI 捕获最终 SELECT-only receipt。",
            "按协议干净关闭源 MySQL，并确认 PID 与端口消失。", "使用 receipt 执行冷备；本预检不会代替停机或复制。"]}


def restore_preview(*, backup: Path, app_root: Path, mysql_home: Path, app_version: str | None,
        destination: Path | None = None, source_data_root: Path | None = None,
        timeout_seconds: float = 120, volumes: list[dict] | None = None) -> dict:
    """Return the existing recovery plan: new rehearsal directory, never overwrite."""
    backup = Path(backup)
    default_destination = destination or backup.parent / (backup.name + "-rehearsal")
    base = {"format_version": 1, "generated_at": _now(), "mode": "independent_rehearsal_workspace",
        "creates_new_workspace": True, "overwrites_existing": False, "one_click_overwrite": False,
        "requires_empty_destination": True, "executes_restore": False, "writes_performed": False,
        "model_calls": 0, "source_modified": False, "database_started": False, "credentials_decrypted": False,
        "backup": str(backup), "destination": str(default_destination)}
    try:
        resolved_volumes = volumes
        if resolved_volumes is None:
            resolved_volumes = _volume_records([path for path in (source_data_root, default_destination) if path is not None])
        plan = recovery_tool.plan_recovery(backup=backup, destination=default_destination, purpose="rehearse",
            source_data_root=source_data_root, app_root=app_root, mysql_home=mysql_home, app_version=app_version,
            timeout_seconds=timeout_seconds, volumes=resolved_volumes)
        manifest = backup_tool._load_json(backup / "manifest.json")
        coverage = manifest.get("coverage") if isinstance(manifest.get("coverage"), dict) else {}
        relation = device_relation(source_data_root, default_destination) if source_data_root is not None else None
        warnings = list(plan.get("warnings", []))
        if relation is not None and relation["same_physical_disk"] is True:
            warnings.append("恢复演练目录与当前原始数据在同一块物理磁盘上，不能防整块硬盘损坏；演练仍可进行，但不能当作独立设备备份。")
        elif relation is not None and relation["same_physical_disk"] is None:
            warnings.append("无法只读确认恢复目录与当前原始数据的物理磁盘关系；不能把不同盘符当成独立设备。")
        return {**base, **plan,
            "state": "ready_for_isolated_rehearsal" if plan["state"] == "ready_no_execution" else "blocked_no_execution",
            "plan_state": plan["state"], "coverage": coverage,
            "device_relation": relation, "warnings": list(dict.fromkeys(warnings)),
            "default_destination_created": False,
            "not_included": ["浏览器登录 Cookie 与 localStorage 草稿；恢复后需要重新登录。",
                "模型、可重建缓存与普通日志。",
                "备份之后新增的课程、笔记、练习、作答与学习进度；它们不会自动回到旧副本。",
                "未被 receipt 纳入或标记为 partial-media 的外部媒体。"]}
    except (OSError, ValueError, backup_tool.BackupError) as error:
        return {**base, "state": "blocked_no_execution", "plan_state": None, "archive_integrity_verified": False,
            "coverage": {}, "blockers": [str(error)], "warnings": [], "steps": [],
            "not_included": ["未能读取或验证归档，因此没有生成可执行的恢复方案。"]}


def read_schema_and_external_media(session_factory) -> tuple[str | None, list[str] | None]:
    """Read the current schema revision and external media pointers; never writes."""
    try:
        from sqlalchemy import text
    except Exception:
        return None, None
    try:
        with session_factory() as session:
            revision = session.execute(text("SELECT version_num FROM alembic_version")).scalar()
            try:
                paths = list(session.execute(text("SELECT source_path FROM external_media_references ORDER BY video_id")).scalars())
            except Exception:
                paths = None
        return (str(revision) if revision is not None else None), paths
    except Exception:
        return None, None
