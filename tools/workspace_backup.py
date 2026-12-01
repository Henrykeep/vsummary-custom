"""Explicit, Windows-only cold backup and isolated restoration of a learning workspace.

The source application is never stopped, started, migrated, or modified by this tool.
The operator closes it, captures a SELECT-only receipt, and shuts MySQL down cleanly.
"""

from __future__ import annotations

import argparse
import ast
import base64
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
from datetime import date, datetime, time as datetime_time, timezone
from decimal import Decimal
import getpass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import socket
import subprocess
import sys
import time
from typing import Iterator


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "src"))

from sqlalchemy import text
from sqlalchemy.engine import URL

from backend.local.persistence.local_credentials import _protect, _unprotect, load_local_mysql_password
from backend.local.persistence.managed_mysql import ManagedLocalMySql, ManagedLocalMySqlError
from backend.shared.filesystem import atomic_write_text
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions, create_database_engine


FORMAT_VERSION = 1
BUFFER_SIZE = 1_048_576
DEFAULT_MAX_EXTERNAL_BYTES = 20 * 1024 ** 3
IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
CHECKSUM = re.compile(r"^[0-9a-f]{64}$")
APPLICATION_PROCESS_NAMES = frozenset({"python.exe", "pythonw.exe", "uvicorn.exe", "cookie.exe", "vsummary.exe"})
START_MARKER = re.compile(r"ready for connections|MySQL Server - start|starting as process", re.IGNORECASE)
STOP_MARKER = re.compile(r"Shutdown complete|MySQL Server - end", re.IGNORECASE)
PROCESS_SCAN_SCRIPT = (
    "$ErrorActionPreference='Stop'; "
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); "
    "@(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ "
    "ProcessId=[int]$_.ProcessId; ParentProcessId=[int]$_.ParentProcessId; Name=$_.Name; "
    "ExecutablePath=$_.ExecutablePath; CommandLine=$_.CommandLine; "
    "CreationDate=$_.CreationDate.ToUniversalTime().ToString('o') } }) "
    "| ConvertTo-Json -Compress"
)


class BackupError(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _deadline(seconds: float) -> float:
    if seconds <= 0:
        raise BackupError("操作超时必须为正数。")
    return time.monotonic() + seconds


def _check_deadline(deadline: float) -> None:
    if time.monotonic() >= deadline:
        raise BackupError("操作超时；未完成的 .partial 目录不是成功备份。")


def _canonical(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def _seal(payload: dict, field: str) -> dict:
    return {**payload, field: hashlib.sha256(_canonical(payload)).hexdigest()}


def _validate_seal(payload: dict, field: str) -> None:
    digest = payload.get(field)
    body = {key: value for key, value in payload.items() if key != field}
    if not isinstance(digest, str) or not CHECKSUM.fullmatch(digest) or hashlib.sha256(_canonical(body)).hexdigest() != digest:
        raise BackupError("清单自身校验失败，拒绝继续。")


def _non_system_local_drive(drive: str) -> bool:
    normalized = drive.upper()
    system_drive = os.environ.get("SystemDrive", "C:").upper()
    return bool(re.fullmatch(r"[A-Z]:", normalized)) and normalized not in {"C:", system_drive}


def checked_path(path: Path, *, existing: bool = False) -> Path:
    path = Path(path)
    if not path.is_absolute() or ".." in path.parts or path == Path(path.anchor):
        raise BackupError("必须使用明确的非磁盘根目录绝对路径，不允许 ..。")
    if os.name == "nt" and not _non_system_local_drive(path.drive):
        raise BackupError(f"备份工具只接受用户明确指定的非 C 本地盘绝对路径：{path}")
    if os.name == "nt" and not Path(path.anchor).is_dir():
        raise BackupError(f"指定的非系统磁盘不可用，请先连接并确认盘符：{path.anchor}")
    absolute = path.absolute()
    for ancestor in (absolute, *absolute.parents):
        try:
            metadata = ancestor.lstat()
        except FileNotFoundError:
            continue
        if ancestor.is_symlink() or getattr(metadata, "st_file_attributes", 0) & 0x400:
            raise BackupError(f"路径含 symlink、junction 或 reparse point，拒绝操作：{ancestor}")
    if absolute.resolve() != absolute:
        raise BackupError("路径经过重定向，拒绝操作。")
    if existing and not absolute.exists():
        raise BackupError(f"路径不存在：{absolute}")
    return absolute


def _distinct(target: Path, *sources: Path) -> None:
    for source in sources:
        if target == source or target.is_relative_to(source) or source.is_relative_to(target):
            raise BackupError(f"源与目标相同或互相包含，拒绝操作：{target} / {source}")


def _relative(value: str) -> PurePosixPath:
    if not isinstance(value, str) or not value or "\\" in value or ":" in value or "\0" in value:
        raise BackupError("清单包含非法相对路径。")
    parts = value.split("/")
    reserved = {"CON", "PRN", "AUX", "NUL", *(f"COM{number}" for number in range(1, 10)), *(f"LPT{number}" for number in range(1, 10))}
    if any(part in {"", ".", ".."} or part.rstrip(" .") != part or part.split(".")[0].upper() in reserved for part in parts):
        raise BackupError("清单路径包含越界、空段或 Windows 保留名称。")
    result = PurePosixPath(value)
    if result.is_absolute():
        raise BackupError("清单路径必须为相对路径。")
    return result


def _contained(root: Path, value: str) -> Path:
    target = checked_path(root.joinpath(*_relative(value).parts))
    if target == root or not target.is_relative_to(root):
        raise BackupError("清单路径越出目标目录。")
    return target


def _files(root: Path, *, deadline: float) -> list[Path]:
    checked_path(root)
    if not root.exists():
        return []
    if not root.is_dir():
        raise BackupError(f"预期目录却得到其他文件类型：{root}")
    pending = [root]
    result = []
    while pending:
        _check_deadline(deadline)
        current = checked_path(pending.pop(), existing=True)
        for entry in current.iterdir():
            checked_path(entry, existing=True)
            if entry.is_dir():
                pending.append(entry)
            elif entry.is_file():
                result.append(entry)
            else:
                raise BackupError(f"不支持的文件类型：{entry}")
    return sorted(result, key=lambda path: path.relative_to(root).as_posix())


def _hash_file(path: Path, *, deadline: float, length: int | None = None) -> dict:
    path = checked_path(path, existing=True)
    before = path.stat()
    if not path.is_file():
        raise BackupError(f"预期常规文件：{path}")
    digest = hashlib.sha256()
    count = 0
    with path.open("rb") as stream:
        while length is None or count < length:
            _check_deadline(deadline)
            chunk = stream.read(BUFFER_SIZE if length is None else min(BUFFER_SIZE, length - count))
            if not chunk:
                break
            count += len(chunk)
            digest.update(chunk)
    after = path.stat()
    if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
        raise BackupError(f"读取期间源文件发生变化：{path}")
    if length is not None and count != length:
        raise BackupError("数据库日志被截短，不能沿用旧停止证明。")
    return {"sha256": digest.hexdigest(), "bytes": count}


def _write_json(path: Path, payload: dict) -> None:
    checked_path(path)
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def _load_json(path: Path) -> dict:
    path = checked_path(path, existing=True)
    if path.stat().st_size > 64 * 1024 ** 2:
        raise BackupError("JSON 清单过大，拒绝读取。")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise BackupError("JSON 清单无法读取。") from error
    if not isinstance(value, dict):
        raise BackupError("JSON 清单必须为对象。")
    return value


def current_windows_identity() -> dict:
    if os.name != "nt":
        raise BackupError("本版完整冷备只支持 Windows 当前用户 DPAPI。")
    advapi = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    advapi.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
    advapi.OpenProcessToken.restype = wintypes.BOOL
    advapi.GetTokenInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    advapi.GetTokenInformation.restype = wintypes.BOOL
    advapi.ConvertSidToStringSidW.argtypes = [ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR)]
    advapi.ConvertSidToStringSidW.restype = wintypes.BOOL
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    token = wintypes.HANDLE()
    if not advapi.OpenProcessToken(kernel.GetCurrentProcess(), 0x0008, ctypes.byref(token)):
        raise BackupError("无法查询当前 Windows 用户 SID。")
    try:
        required = wintypes.DWORD()
        advapi.GetTokenInformation(token, 1, None, 0, ctypes.byref(required))
        if not required.value:
            raise BackupError("Windows 用户 Token 信息为空。")
        buffer = ctypes.create_string_buffer(required.value)
        if not advapi.GetTokenInformation(token, 1, buffer, required, ctypes.byref(required)):
            raise BackupError("无法读取 Windows 用户 Token。")
        sid_pointer = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))[0]
        sid_text = wintypes.LPWSTR()
        if not advapi.ConvertSidToStringSidW(sid_pointer, ctypes.byref(sid_text)):
            raise BackupError("无法转换当前 Windows 用户 SID。")
        try:
            sid = sid_text.value
        finally:
            kernel.LocalFree(ctypes.cast(sid_text, ctypes.c_void_p))
    finally:
        kernel.CloseHandle(token)
    return {"sid": sid, "user": getpass.getuser(), "credential_scope": "windows_current_user_dpapi", "cross_machine_supported": False}


def scan_processes() -> list[dict]:
    if os.name != "nt":
        raise BackupError("进程安全检查只支持 Windows。")
    executable = Path(os.environ.get("SystemRoot", "C:\\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    cache_root = checked_path(Path(os.environ.get("VSUMMARY_BACKUP_CACHE", "D:/cache/vsummary-backup")))
    temporary = checked_path(cache_root / "tmp")
    temporary.mkdir(parents=True, exist_ok=True)
    checked_path(temporary, existing=True)
    environment = {**os.environ, "TEMP": str(temporary), "TMP": str(temporary),
        "PSModuleAnalysisCachePath": str(cache_root / "powershell-module-analysis.cache"), "PYTHONDONTWRITEBYTECODE": "1"}
    try:
        result = subprocess.run([str(executable), "-NoProfile", "-NonInteractive", "-Command", PROCESS_SCAN_SCRIPT],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20, check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), env=environment)
        processes = json.loads(result.stdout or "[]")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise BackupError("无法可靠枚举进程，拒绝把未知运行状态当作已停止。") from error
    if isinstance(processes, dict):
        processes = [processes]
    if not isinstance(processes, list) or any(not isinstance(process, dict) for process in processes):
        raise BackupError("进程枚举结果格式异常。")
    return processes


def _normalized(value: str) -> str:
    return value.replace("/", "\\").replace('"', "").lower()


def _mysql_worker_pids(processes: list[dict], database_pids: list[int]) -> list[int]:
    if len(database_pids) != 2 or any(type(identifier) is not int or identifier <= 0 for identifier in database_pids):
        return database_pids
    if len(set(database_pids)) != 2:
        return database_pids
    candidates = [process for process in processes if process.get("ProcessId") in database_pids]
    if len(candidates) != 2:
        return database_pids
    workers = []
    for launcher, worker in ((candidates[0], candidates[1]), (candidates[1], candidates[0])):
        parent_ids = [process.get("ParentProcessId") for process in (launcher, worker)]
        if any(type(identifier) is not int or identifier < 0 for identifier in parent_ids):
            continue
        if any(identifier == process["ProcessId"] for identifier, process in zip(parent_ids, (launcher, worker))):
            continue
        if parent_ids[1] != launcher["ProcessId"] or parent_ids[0] == worker["ProcessId"]:
            continue
        if any(not isinstance(process.get("Name"), str) or process["Name"].lower() != "mysqld.exe"
                for process in (launcher, worker)):
            continue
        executable, command = launcher.get("ExecutablePath"), launcher.get("CommandLine")
        if not isinstance(executable, str) or not PureWindowsPath(executable).is_absolute():
            continue
        if PureWindowsPath(executable).name.lower() != "mysqld.exe" or not isinstance(command, str) or not command.strip():
            continue
        if executable != worker.get("ExecutablePath") or command != worker.get("CommandLine"):
            continue
        created = [process.get("CreationDate") for process in (launcher, worker)]
        if any(not isinstance(value, str) for value in created):
            continue
        try:
            launcher_created, worker_created = [datetime.fromisoformat(value) for value in created]
        except (TypeError, ValueError, OverflowError):
            continue
        if any(value.tzinfo is None or value.utcoffset() is None for value in (launcher_created, worker_created)):
            continue
        if launcher_created > worker_created:
            continue
        workers.append(worker["ProcessId"])
    return workers if len(workers) == 1 else database_pids


def source_processes(processes: list[dict], app_root: Path, data_root: Path) -> tuple[list[int], list[int]]:
    applications = []
    databases = []
    app_prefix = _normalized(str(app_root)) + "\\"
    data_directory = _normalized(str(data_root / "mysql/data"))
    for process in processes:
        process_id = process.get("ProcessId")
        if not isinstance(process_id, int):
            raise BackupError("进程条目缺少 PID。")
        if process_id == os.getpid():
            continue
        name = str(process.get("Name") or "").lower()
        executable = _normalized(str(process.get("ExecutablePath") or ""))
        command = _normalized(str(process.get("CommandLine") or ""))
        executable_name = executable.rsplit("\\", 1)[-1]
        application_candidate = name in APPLICATION_PROCESS_NAMES or executable_name in APPLICATION_PROCESS_NAMES
        if application_candidate and not executable and not command:
            raise BackupError("存在无法确认路径的应用候选进程，不能假定源应用已停止。")
        if name == "mysqld.exe" or executable_name == "mysqld.exe":
            if not command:
                raise BackupError("存在无法读取命令行的 MySQL 进程，不能证明它不使用源库。")
            if data_directory in command:
                databases.append(process_id)
            continue
        known_entry = application_candidate and any(marker in command for marker in ("backend.local.http.server", "backend.api.http.server", "backend.api.main", "uvicorn", "cookie.exe", "vsummary.exe"))
        bundled_process = executable.startswith(app_prefix) and name.endswith(".exe")
        if known_entry or bundled_process:
            applications.append(process_id)
    return applications, _mysql_worker_pids(processes, databases)


def _port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(0.25)
        return connection.connect_ex(("127.0.0.1", port)) == 0


def _runtime(data_root: Path) -> dict:
    state = _load_json(data_root / "mysql/runtime.json")
    port = state.get("port")
    if type(port) is not int or not 1 <= port <= 65535 or state.get("database") != "vsummary" or state.get("user") != "vsummary_app":
        raise BackupError("源 MySQL runtime.json 不符合受管数据库契约。")
    return state


@contextmanager
def source_instance_lock(data_root: Path, mysql_home: Path) -> Iterator[None]:
    """Use the exact byte-range lock held by ManagedLocalMySql, not a look-alike mutex."""
    checked_path(data_root / "mysql/run", existing=True)
    checked_path(data_root / "mysql/run/vsummary-mysql.lock")
    manager = ManagedLocalMySql(mysql_home=mysql_home, data_root=data_root)
    try:
        manager._acquire_instance_lock()
    except ManagedLocalMySqlError as error:
        raise BackupError("源实例锁未取得：应用可能仍在运行，不能备份或捕获最终快照。") from error
    try:
        checked_path(data_root / "mysql/run/vsummary-mysql.lock", existing=True)
        yield
    finally:
        manager._release_instance_lock()


def _assert_source_state(app_root: Path, data_root: Path, *, port: int, database_running: bool) -> list[dict]:
    processes = scan_processes()
    applications, databases = source_processes(processes, app_root, data_root)
    if applications:
        raise BackupError(f"源应用进程尚未退出：{applications}")
    if database_running:
        if not _port_open(port):
            raise BackupError("捕获 receipt 需要源 MySQL 仍在监听，但应用已完整退出。")
    elif databases or _port_open(port):
        raise BackupError("源 MySQL 仍在运行或源端口仍在监听；禁止在线目录冷备。")
    pid_path = checked_path(data_root / "mysql/run/mysqld.pid")
    if not database_running and pid_path.is_file():
        try:
            recorded_pid = int(pid_path.read_text(encoding="ascii").strip())
        except (OSError, ValueError) as error:
            raise BackupError("源 PID 文件无法读取，不能证明数据库已停止。") from error
        if any(process["ProcessId"] == recorded_pid for process in processes):
            raise BackupError("源 mysqld.pid 对应进程仍然存在。")
    return processes


def _fingerprints(root: Path, paths: list[Path], *, deadline: float) -> list[dict]:
    return [{"path": path.relative_to(root).as_posix(), **_hash_file(path, deadline=deadline)} for path in paths]


def _configuration(app_root: Path, *, deadline: float) -> list[dict]:
    paths = _files(app_root / "config", deadline=deadline)
    if not any(path.relative_to(app_root).as_posix() == "config/settings.toml" for path in paths):
        raise BackupError("应用配置缺少 config/settings.toml。")
    environment = checked_path(app_root / ".env")
    if environment.exists():
        if not environment.is_file():
            raise BackupError(".env 不是常规文件。")
        paths.append(environment)
    if any(path.stat().st_size > 16 * 1024 ** 2 for path in paths):
        raise BackupError("单个配置文件超过 16 MiB，请先检查其是否错误包含大数据。")
    return _fingerprints(app_root, sorted(paths), deadline=deadline)


def _application(app_root: Path, *, deadline: float) -> dict:
    backend = checked_path(app_root / "src/backend", existing=True)
    paths = [path for path in _files(backend, deadline=deadline) if path.suffix == ".py"]
    for relative in ("src/frontend/package.json", "start.bat", "tools/workspace_backup.py", "tools/workspace_recovery.py"):
        candidate = checked_path(app_root / relative)
        if candidate.is_file():
            paths.append(candidate)
    fingerprints = _fingerprints(app_root, sorted(paths), deadline=deadline)
    migrations = []
    for entry in fingerprints:
        if "/migrations/versions/" not in entry["path"]:
            continue
        module = ast.parse((app_root / entry["path"]).read_text(encoding="utf-8-sig"))
        values = {}
        for statement in module.body:
            if isinstance(statement, ast.Assign):
                for target in statement.targets:
                    if isinstance(target, ast.Name) and target.id in {"revision", "down_revision"}:
                        values[target.id] = ast.literal_eval(statement.value)
        if "revision" in values:
            migrations.append({**values, "sha256": entry["sha256"]})
    referenced = {value for migration in migrations for value in ([migration.get("down_revision")] if isinstance(migration.get("down_revision"), str) else migration.get("down_revision") or [])}
    heads = sorted(migration["revision"] for migration in migrations if migration["revision"] not in referenced)
    if len(heads) != 1:
        raise BackupError("应用迁移链必须有且仅有一个已知 head。")
    return {"fingerprints": fingerprints, "migrations": migrations, "migration_head": heads[0]}


def _sql_value(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, bytes):
        return {"type": "bytes", "base64": base64.b64encode(value).decode("ascii")}
    if isinstance(value, (datetime, date, datetime_time)):
        return {"type": type(value).__name__, "value": value.isoformat()}
    if isinstance(value, Decimal):
        return {"type": "decimal", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": value.hex()}
    raise BackupError(f"数据库字段类型不支持稳定校验：{type(value).__name__}")


def _table_digest(connection, name: str, primary_key: list[str], *, deadline: float) -> dict:
    if not IDENTIFIER.fullmatch(name) or not primary_key or any(not IDENTIFIER.fullmatch(column) for column in primary_key):
        raise BackupError("SQL 表或主键不能安全排序校验。")
    ordering = ", ".join(f"`{column}`" for column in primary_key)
    digest = hashlib.sha256()
    count = 0
    rows = connection.execution_options(stream_results=True).execute(text(f"SELECT * FROM `{name}` ORDER BY {ordering}"))
    columns = list(rows.keys())
    for row in rows.mappings():
        _check_deadline(deadline)
        digest.update(_canonical({column: _sql_value(row[column]) for column in columns}) + b"\n")
        count += 1
    return {"name": name, "rows": count, "sha256": digest.hexdigest(), "columns": columns, "primary_key": primary_key}


def capture_database(connection, *, data_root: Path, deadline: float, max_external_bytes: int, inspect_external: bool = True) -> dict:
    identity = connection.execute(text("SELECT @@datadir AS data_directory, @@version AS version, @@port AS port")).mappings().one()
    if checked_path(Path(identity["data_directory"]), existing=True) != data_root / "mysql/data":
        raise BackupError("已连接的数据库不是指定源 data root。")
    tables = connection.execute(text("SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME")).mappings().all()
    primary_rows = connection.execute(text("SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_NAME='PRIMARY' ORDER BY TABLE_NAME,ORDINAL_POSITION")).mappings().all()
    primary_keys = {}
    for row in primary_rows:
        primary_keys.setdefault(row["table_name"], []).append(row["column_name"])
    names = [row["name"] for row in tables]
    if "alembic_version" not in names:
        raise BackupError("源库没有 Alembic schema 版本，不能生成兼容性证明。")
    versions = connection.execute(text("SELECT version_num FROM alembic_version ORDER BY version_num")).scalars().all()
    if len(versions) != 1:
        raise BackupError("源 schema 版本缺失或有分叉。")
    digests = [_table_digest(connection, name, primary_keys.get(name, []), deadline=deadline) for name in names]
    references = []
    for table_name in ("media_objects", "artifacts"):
        if table_name in names:
            rows = connection.execute(text(f"SELECT blob_key,sha256,byte_size FROM `{table_name}` ORDER BY blob_key")).mappings().all()
            references.extend({"table": table_name, "key": row["blob_key"], "sha256": row["sha256"], "bytes": row["byte_size"]} for row in rows)
    external = []
    if "external_media_references" in names:
        rows = connection.execute(text("SELECT video_id,source_path FROM external_media_references ORDER BY video_id")).mappings().all()
        for row in rows:
            entry = {"video_id": row["video_id"], "source_path": row["source_path"], "present": False}
            if not inspect_external:
                external.append(entry)
                continue
            try:
                source = checked_path(Path(row["source_path"]), existing=True)
                if not source.is_file():
                    raise BackupError("外部媒体不是常规文件。")
                entry["bytes"] = source.stat().st_size
                if entry["bytes"] > max_external_bytes:
                    entry["reason"] = "超过明确的单个外部媒体大小上限"
                else:
                    entry.update(_hash_file(source, deadline=deadline), present=True)
            except (OSError, BackupError) as error:
                entry["reason"] = str(error)
            external.append(entry)
    return {"mysql": {"version": identity["version"], "port": identity["port"], "data_directory": str(data_root / "mysql/data")},
        "schema_revision": versions[0], "tables": digests, "blob_references": references, "external_media": external}


def _capture_log(data_root: Path, *, deadline: float) -> dict:
    path = checked_path(data_root / "mysql/logs/mysqld.err", existing=True)
    fingerprint = _hash_file(path, deadline=deadline)
    if fingerprint["bytes"] > 128 * 1024 ** 2:
        raise BackupError("MySQL 日志过大，请由维护人员归档后重新捕获 receipt。")
    lines = path.read_bytes().decode("utf-8", errors="replace").splitlines()
    lifecycle = [line for line in lines if START_MARKER.search(line) or STOP_MARKER.search(line)]
    if not lifecycle or "ready for connections" not in lifecycle[-1].lower():
        raise BackupError("源日志没有当前实例已就绪的最后一次 lifecycle 记录。")
    return {"prefix_bytes": fingerprint["bytes"], "prefix_sha256": fingerprint["sha256"], "ready_line_sha256": hashlib.sha256(lifecycle[-1].encode("utf-8")).hexdigest()}


def capture_receipt(*, app_root: Path, data_root: Path, mysql_home: Path, output: Path, app_version: str,
                    timeout_seconds: float = 300, max_external_bytes: int = DEFAULT_MAX_EXTERNAL_BYTES, blob_root: Path | None = None) -> dict:
    deadline = _deadline(timeout_seconds)
    app_root, data_root, mysql_home = (checked_path(path, existing=True) for path in (app_root, data_root, mysql_home))
    blob_root = checked_path(blob_root or data_root / "blobs")
    if blob_root != data_root / "blobs":
        raise BackupError("本版工具要求显式确认受管 Local Blob 根目录为 data-root/blobs；其他布局必须先单独审查。")
    output = checked_path(output)
    _distinct(output, app_root, data_root)
    if output.exists() or not app_version.strip() or max_external_bytes < 0:
        raise BackupError("receipt 不能覆盖已有文件，且必须明确应用版本和外部媒体上限。")
    runtime = _runtime(data_root)
    with source_instance_lock(data_root, mysql_home):
        _assert_source_state(app_root, data_root, port=runtime["port"], database_running=True)
        user = current_windows_identity()
        log = _capture_log(data_root, deadline=deadline)
        password = load_local_mysql_password(data_root / "mysql/vsummary_app.dpapi")
        options = DatabaseOptions(url=URL.create("mysql+pymysql", username="vsummary_app", password=password,
            host="127.0.0.1", port=runtime["port"], database="vsummary", query={"connect_timeout": "2", "read_timeout": "30"}).render_as_string(hide_password=False))
        engine = create_database_engine(options)
        try:
            with engine.connect() as connection:
                database = capture_database(connection, data_root=data_root, deadline=deadline, max_external_bytes=max_external_bytes)
        finally:
            engine.dispose()
        if database["mysql"]["port"] != runtime["port"]:
            raise BackupError("SQL 监听端口与源 runtime.json 不一致。")
        application = _application(app_root, deadline=deadline)
        if database["schema_revision"] not in {entry["revision"] for entry in application["migrations"]}:
            raise BackupError("源 schema 不在当前应用已知迁移链中。")
        receipt = _seal({"format_version": FORMAT_VERSION, "kind": "workspace_snapshot_receipt", "captured_at": _now(),
            "source": {"app_root": str(app_root), "data_root": str(data_root), "blob_root": str(blob_root), "mysql_home": str(mysql_home), "app_version": app_version},
            "windows_user": user, "runtime": runtime, "application": application,
            "configuration": _configuration(app_root, deadline=deadline), "credential": _hash_file(data_root / "mysql/vsummary_app.dpapi", deadline=deadline),
            "mysql_binary": _hash_file(mysql_home / "bin/mysqld.exe", deadline=deadline), "startup_log": log, **database}, "receipt_sha256")
        _assert_source_state(app_root, data_root, port=runtime["port"], database_running=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        checked_path(output.parent, existing=True)
        if output.exists():
            raise BackupError("receipt 输出在操作期间被创建，拒绝覆盖。")
        _write_json(output, receipt)
        return receipt


def _read_receipt(path: Path) -> dict:
    receipt = _load_json(path)
    _validate_receipt(receipt)
    return receipt


def _validate_receipt(receipt: dict) -> None:
    _validate_seal(receipt, "receipt_sha256")
    if type(receipt.get("format_version")) is not int or receipt["format_version"] != FORMAT_VERSION or receipt.get("kind") != "workspace_snapshot_receipt":
        raise BackupError("receipt 格式版本不兼容。")
    for key in ("source", "windows_user", "runtime", "application", "startup_log", "mysql", "mysql_binary", "credential"):
        if not isinstance(receipt.get(key), dict):
            raise BackupError(f"receipt 缺少必要对象：{key}")
    for key in ("configuration", "tables", "blob_references", "external_media"):
        if not isinstance(receipt.get(key), list):
            raise BackupError(f"receipt 缺少必要列表：{key}")
    source = receipt["source"]
    if any(not isinstance(source.get(key), str) or not source[key] for key in ("app_root", "data_root", "blob_root", "mysql_home", "app_version")):
        raise BackupError("receipt 源路径或应用版本缺失。")
    if Path(source["blob_root"]) != Path(source["data_root"]) / "blobs":
        raise BackupError("receipt Blob 根目录不符合受管 Local 布局。")
    runtime = receipt["runtime"]
    if type(runtime.get("port")) is not int or not 1 <= runtime["port"] <= 65535 or runtime.get("database") != "vsummary" or runtime.get("user") != "vsummary_app":
        raise BackupError("receipt runtime 不符合受管数据库契约。")
    if receipt["mysql"].get("port") != runtime["port"] or not isinstance(receipt.get("schema_revision"), str):
        raise BackupError("receipt SQL 身份、端口或 schema 字段不完整。")
    if not isinstance(receipt["windows_user"].get("sid"), str) or receipt["windows_user"].get("credential_scope") != "windows_current_user_dpapi" or receipt["windows_user"].get("cross_machine_supported") is not False:
        raise BackupError("receipt 必须明确当前用户 DPAPI 绑定且不支持直接换机。")
    try:
        captured_at = datetime.fromisoformat(receipt["captured_at"])
    except (KeyError, ValueError, TypeError) as error:
        raise BackupError("receipt 捕获时间无效。") from error
    if captured_at.tzinfo is None:
        raise BackupError("receipt 捕获时间必须包含时区。")
    for item in [receipt["credential"], receipt["mysql_binary"], *receipt["configuration"], *receipt["blob_references"], *receipt["tables"]]:
        if not isinstance(item, dict) or not CHECKSUM.fullmatch(str(item.get("sha256", ""))):
            raise BackupError("receipt 文件或 SQL 哈希字段非法。")
    for item in [receipt["credential"], receipt["mysql_binary"], *receipt["configuration"], *receipt["blob_references"]]:
        if type(item.get("bytes")) is not int or item["bytes"] < 0:
            raise BackupError("receipt 文件大小非法。")
    for configuration in receipt["configuration"]:
        _relative(configuration.get("path"))
    names = set()
    for table in receipt["tables"]:
        name = table.get("name")
        primary_key = table.get("primary_key")
        if not isinstance(name, str) or not IDENTIFIER.fullmatch(name) or name in names or type(table.get("rows")) is not int or table["rows"] < 0:
            raise BackupError("receipt SQL 表名、行数或唯一性无效。")
        if not isinstance(primary_key, list) or not primary_key or any(not isinstance(column, str) or not IDENTIFIER.fullmatch(column) for column in primary_key):
            raise BackupError("receipt SQL 主键不完整。")
        names.add(name)
    if "alembic_version" not in names:
        raise BackupError("receipt 未覆盖 schema 版本表。")
    for reference in receipt["blob_references"]:
        _relative(reference.get("key"))
    startup = receipt["startup_log"]
    if type(startup.get("prefix_bytes")) is not int or startup["prefix_bytes"] < 1 or not CHECKSUM.fullmatch(str(startup.get("prefix_sha256", ""))):
        raise BackupError("receipt 源实例日志前缀证明非法。")
    for external in receipt["external_media"]:
        if not isinstance(external, dict) or not isinstance(external.get("video_id"), str) or not isinstance(external.get("source_path"), str) or type(external.get("present")) is not bool:
            raise BackupError("receipt 外部媒体引用不完整。")
        if external["present"] and (type(external.get("bytes")) is not int or external["bytes"] < 0 or not CHECKSUM.fullmatch(str(external.get("sha256", "")))):
            raise BackupError("receipt 外部媒体哈希或大小非法。")


def _shutdown_evidence(data_root: Path, receipt: dict, *, deadline: float) -> dict:
    path = checked_path(data_root / "mysql/logs/mysqld.err", existing=True)
    startup = receipt["startup_log"]
    prefix = _hash_file(path, deadline=deadline, length=startup["prefix_bytes"])
    if prefix["sha256"] != startup["prefix_sha256"]:
        raise BackupError("源日志前缀已改变，旧 receipt 不能证明当前实例干净停止。")
    with path.open("rb") as stream:
        stream.seek(startup["prefix_bytes"])
        suffix = stream.read(128 * 1024 ** 2 + 1)
    if len(suffix) > 128 * 1024 ** 2:
        raise BackupError("receipt 之后日志异常增长，请重新捕获。")
    lines = suffix.decode("utf-8", errors="replace").splitlines()
    if any(START_MARKER.search(line) for line in lines):
        raise BackupError("receipt 之后数据库重新启动或再次 ready，必须重新捕获最终快照。")
    lifecycle = [line for line in lines if STOP_MARKER.search(line)]
    completed = [line for line in lifecycle if "shutdown complete" in line.lower()]
    if not completed:
        raise BackupError("没有 receipt 之后的 Shutdown complete；历史一次关停或强制结束不算冷备证明。")
    try:
        stopped_at = datetime.fromisoformat(completed[-1].split()[0].replace("Z", "+00:00"))
        captured_at = datetime.fromisoformat(receipt["captured_at"])
    except (ValueError, IndexError, TypeError) as error:
        raise BackupError("不能确认 MySQL 停止记录的可靠时间。") from error
    if stopped_at.tzinfo is None or captured_at.tzinfo is None or stopped_at < captured_at:
        raise BackupError("Shutdown complete 早于 receipt，不是本次最终干净关停。")
    if str(receipt["mysql"]["version"]) not in completed[-1]:
        raise BackupError("关停日志中的 MySQL 版本与 SQL receipt 不一致。")
    return {"stopped_at": stopped_at.isoformat(), "shutdown_line": completed[-1], "log": _hash_file(path, deadline=deadline)}


def _same_fingerprint(actual: dict, expected: dict, message: str) -> None:
    if (actual.get("sha256"), actual.get("bytes")) != (expected.get("sha256"), expected.get("bytes")):
        raise BackupError(message)


def _copy_bytes(source: Path, target: Path, *, deadline: float, expected: dict | None = None) -> dict:
    before = _hash_file(source, deadline=deadline)
    if expected is not None:
        _same_fingerprint(before, expected, f"源文件与最终 receipt 不一致：{source}")
    checked_path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    checked_path(target.parent, existing=True)
    with source.open("rb") as input_stream, target.open("xb") as output_stream:
        while chunk := input_stream.read(BUFFER_SIZE):
            _check_deadline(deadline)
            output_stream.write(chunk)
        output_stream.flush()
        os.fsync(output_stream.fileno())
    checked_path(source, existing=True)
    checked_path(target, existing=True)
    after = _hash_file(source, deadline=deadline)
    copied = _hash_file(target, deadline=deadline)
    _same_fingerprint(after, before, f"复制期间源发生变化：{source}")
    _same_fingerprint(copied, before, f"副本校验失败：{target}")
    if source.samefile(target) or target.stat().st_nlink != 1:
        raise BackupError("备份必须为独立字节副本，不能使用 hardlink。")
    return copied


def _validate_receipt_files(receipt: dict, app_root: Path, data_root: Path, mysql_home: Path, *, deadline: float) -> None:
    if _application(app_root, deadline=deadline) != receipt["application"]:
        raise BackupError("应用或迁移源码在 receipt 之后改变。")
    if _configuration(app_root, deadline=deadline) != receipt["configuration"]:
        raise BackupError("应用配置在 receipt 之后改变。")
    _same_fingerprint(_hash_file(data_root / "mysql/vsummary_app.dpapi", deadline=deadline), receipt["credential"], "数据库加密凭据在 receipt 之后改变。")
    _same_fingerprint(_hash_file(mysql_home / "bin/mysqld.exe", deadline=deadline), receipt["mysql_binary"], "MySQL 二进制在 receipt 之后改变。")
    if _runtime(data_root) != receipt["runtime"]:
        raise BackupError("源 runtime 在 receipt 之后改变，可能已经重启。")


def _new_partial(destination: Path, sources: list[Path]) -> Path:
    destination = checked_path(destination)
    if destination.name.endswith(".partial"):
        raise BackupError("最终目标不能使用 .partial 名称。")
    partial = checked_path(destination.with_name(destination.name + ".partial"))
    _distinct(destination, *sources)
    _distinct(partial, *sources)
    if destination.exists() or partial.exists():
        raise BackupError("目标或 .partial 已存在；拒绝覆盖、合并或删除旧内容。")
    destination.parent.mkdir(parents=True, exist_ok=True)
    checked_path(destination.parent, existing=True)
    partial.mkdir()
    return partial


def _finish_partial(partial: Path, destination: Path) -> None:
    checked_path(partial, existing=True)
    checked_path(destination)
    if destination.exists():
        raise BackupError("最终目标在操作期间被创建，拒绝覆盖。")
    partial.rename(destination)


def _failure(partial: Path, error: BaseException) -> None:
    try:
        _write_json(partial / "failure.json", {"state": "failed_partial", "failed_at": _now(),
            "error_type": type(error).__name__, "message": str(error) if isinstance(error, BackupError) else "操作失败；请检查终端诊断，未发布成功产物。"})
    except (OSError, BackupError):
        pass


def backup_workspace(*, receipt_path: Path, destination: Path, allow_partial_media: bool = False, timeout_seconds: float = 600) -> dict:
    deadline = _deadline(timeout_seconds)
    receipt = _read_receipt(receipt_path)
    source = receipt["source"]
    app_root, data_root, mysql_home = (checked_path(Path(source[key]), existing=True) for key in ("app_root", "data_root", "mysql_home"))
    destination = checked_path(destination)
    _distinct(destination, app_root, data_root, mysql_home, checked_path(receipt_path, existing=True))
    if current_windows_identity()["sid"] != receipt["windows_user"]["sid"]:
        raise BackupError("当前 Windows 用户与 receipt 的 DPAPI 作用域不一致。")
    partial = None
    with source_instance_lock(data_root, mysql_home):
        _assert_source_state(app_root, data_root, port=receipt["runtime"]["port"], database_running=False)
        stopped = _shutdown_evidence(data_root, receipt, deadline=deadline)
        _validate_receipt_files(receipt, app_root, data_root, mysql_home, deadline=deadline)
        database_files = _files(data_root / "mysql/data", deadline=deadline)
        if not (data_root / "mysql/data/auto.cnf").is_file() or not database_files:
            raise BackupError("源物理数据库没有初始化标志或没有数据文件。")
        blob_files = _files(data_root / "blobs", deadline=deadline)
        missing_external = [entry for entry in receipt["external_media"] if not entry.get("present")]
        if missing_external and not allow_partial_media:
            raise BackupError("存在缺失、过大或不安全的外部媒体；默认完整备份拒绝静默排除。先检查 receipt，必要时显式允许 partial-media。")
        estimated = sum(path.stat().st_size for path in database_files + blob_files) + sum(entry["bytes"] for entry in receipt["configuration"])
        estimated += sum(entry.get("bytes", 0) for entry in receipt["external_media"] if entry.get("present"))
        existing_parent = destination.parent
        while not existing_parent.exists():
            existing_parent = existing_parent.parent
        if shutil.disk_usage(existing_parent).free < estimated + max(64 * 1024 ** 2, estimated // 10):
            raise BackupError("目标剩余空间不足，不能完整复制数据库、Blob 和外部媒体。")
        partial = _new_partial(destination, [app_root, data_root, mysql_home, Path(receipt_path)])
        try:
            entries = []
            source_state = {}
            for kind, paths in (("database", database_files), ("blob", blob_files)):
                for path in paths:
                    relative = path.relative_to(data_root).as_posix()
                    target_path = "payload/data/" + relative
                    copied = _copy_bytes(path, _contained(partial, target_path), deadline=deadline)
                    entries.append({"path": target_path, "restore_path": "data/" + relative, "kind": kind, **copied})
                    source_state[str(path)] = copied
            credential_path = "payload/data/mysql/vsummary_app.dpapi"
            copied = _copy_bytes(data_root / "mysql/vsummary_app.dpapi", _contained(partial, credential_path), deadline=deadline, expected=receipt["credential"])
            entries.append({"path": credential_path, "restore_path": "data/mysql/vsummary_app.dpapi", "kind": "credential", **copied})
            for configuration in receipt["configuration"]:
                original = _contained(app_root, configuration["path"])
                _same_fingerprint(_hash_file(original, deadline=deadline), configuration, "配置已经改变。")
                encrypted = base64.b64encode(_protect(original.read_bytes()))
                relative = "payload/config/" + configuration["path"] + ".dpapi"
                target = _contained(partial, relative)
                target.parent.mkdir(parents=True, exist_ok=True)
                checked_path(target.parent, existing=True)
                with target.open("xb") as stream:
                    stream.write(encrypted)
                    stream.flush()
                    os.fsync(stream.fileno())
                entries.append({"path": relative, "restore_path": "runtime/" + configuration["path"], "kind": "configuration", "encoding": "dpapi_base64",
                    "plaintext_sha256": configuration["sha256"], "plaintext_bytes": configuration["bytes"], **_hash_file(target, deadline=deadline)})
            external_mapping = []
            copied_external = set()
            for external in receipt["external_media"]:
                if not external.get("present"):
                    external_mapping.append({**external, "included": False})
                    continue
                original = checked_path(Path(external["source_path"]), existing=True)
                suffix = original.suffix.lower() if re.fullmatch(r"\.[a-zA-Z0-9]{1,12}", original.suffix) else ""
                relative = f"external-media/{external['sha256']}/source{suffix}"
                target_path = "payload/" + relative
                if target_path not in copied_external:
                    copied = _copy_bytes(original, _contained(partial, target_path), deadline=deadline, expected=external)
                    entries.append({"path": target_path, "restore_path": relative, "kind": "external_media", **copied})
                    copied_external.add(target_path)
                else:
                    _same_fingerprint(_hash_file(original, deadline=deadline), external, "外部共享媒体在复制后改变。")
                external_mapping.append({**external, "included": True, "restore_path": relative})
            by_path = {entry["path"]: entry for entry in entries}
            for reference in receipt["blob_references"]:
                key = _relative(reference["key"]).as_posix()
                payload_path = "payload/data/blobs/objects/" + key
                entry = by_path.get(payload_path)
                if entry is None:
                    raise BackupError(f"SQL 引用的 Blob 文件缺失：{key}")
                _same_fingerprint(entry, reference, f"SQL 引用的 Blob 哈希不匹配：{key}")
            current_files = _files(data_root / "mysql/data", deadline=deadline) + _files(data_root / "blobs", deadline=deadline)
            if {str(path) for path in current_files} != set(source_state):
                raise BackupError("复制期间数据库或 Blob 文件集合发生变化。")
            for path in current_files:
                _same_fingerprint(_hash_file(path, deadline=deadline), source_state[str(path)], "复制结束时源数据发生变化。")
            _validate_receipt_files(receipt, app_root, data_root, mysql_home, deadline=deadline)
            _assert_source_state(app_root, data_root, port=receipt["runtime"]["port"], database_running=False)
            if _shutdown_evidence(data_root, receipt, deadline=deadline) != stopped:
                raise BackupError("复制期间源数据库 lifecycle 日志发生变化。")
            manifest = _seal({"format_version": FORMAT_VERSION, "kind": "workspace_cold_backup", "state": "complete", "created_at": _now(),
                "receipt": receipt, "clean_shutdown": stopped, "files": sorted(entries, key=lambda entry: entry["path"]), "external_media": external_mapping,
                "coverage": {"database": "full_physical", "blobs": "all_files_including_staging", "original_media": "partial-media" if missing_external else "complete",
                    "learning_records": "awaiting_isolated_sql_rehearsal", "configuration": "current_user_dpapi_encrypted",
                    "browser_drafts": "excluded_browser_local_storage", "cookies": "excluded_login_rebinding_required", "models_and_cache": "excluded_rebuildable",
                    "disk_failure_protection": "not_provided_by_same_disk_copy"}, "bytes": sum(entry["bytes"] for entry in entries)}, "manifest_sha256")
            _write_json(partial / "manifest.json", manifest)
            atomic_write_text(partial / "manifest.sha256", manifest["manifest_sha256"] + "\n")
            _verify_manifest_files(partial, manifest, deadline=deadline)
            _finish_partial(partial, destination)
            return manifest
        except BaseException as error:
            _failure(partial, error)
            raise


def _valid_restore_entry(entry: dict) -> None:
    path = _relative(entry.get("path"))
    target = _relative(entry.get("restore_path"))
    kind = entry.get("kind")
    source_text, target_text = path.as_posix(), target.as_posix()
    expected = {
        "database": ("payload/data/mysql/data/", "data/mysql/data/"),
        "blob": ("payload/data/blobs/", "data/blobs/"),
        "external_media": ("payload/external-media/", "external-media/"),
    }
    if kind in expected:
        source_prefix, target_prefix = expected[kind]
        valid = source_text.startswith(source_prefix) and target_text == source_text.removeprefix("payload/") and target_text.startswith(target_prefix)
    elif kind == "credential":
        valid = source_text == "payload/data/mysql/vsummary_app.dpapi" and target_text == "data/mysql/vsummary_app.dpapi"
    elif kind == "configuration":
        relative = target_text.removeprefix("runtime/")
        valid = target_text.startswith("runtime/") and (relative == ".env" or relative.startswith("config/")) and source_text == "payload/config/" + relative + ".dpapi" and entry.get("encoding") == "dpapi_base64"
    else:
        valid = False
    if not valid or type(entry.get("bytes")) is not int or entry["bytes"] < 0 or not CHECKSUM.fullmatch(str(entry.get("sha256", ""))):
        raise BackupError("清单文件类型、恢复映射或校验字段非法。")


def _verify_manifest_files(backup: Path, manifest: dict, *, deadline: float) -> None:
    if not isinstance(manifest.get("files"), list) or not manifest["files"]:
        raise BackupError("清单没有文件。")
    listed = set()
    restore_paths = set()
    folded_listed = set()
    folded_restore_paths = set()
    by_path = {}
    for entry in manifest["files"]:
        if not isinstance(entry, dict):
            raise BackupError("清单文件条目必须为对象。")
        _valid_restore_entry(entry)
        if entry["path"].casefold() in folded_listed or entry["restore_path"].casefold() in folded_restore_paths:
            raise BackupError("清单含重复文件或重复恢复位置。")
        listed.add(entry["path"])
        restore_paths.add(entry["restore_path"])
        folded_listed.add(entry["path"].casefold())
        folded_restore_paths.add(entry["restore_path"].casefold())
        by_path[entry["path"]] = entry
        payload = _contained(backup, entry["path"])
        _same_fingerprint(_hash_file(payload, deadline=deadline), entry, f"备份文件缺失或校验失败：{entry['path']}")
        if payload.stat().st_nlink != 1:
            raise BackupError("备份文件不是独立副本，检测到 hardlink。")
    actual = {path.relative_to(backup).as_posix() for path in _files(backup, deadline=deadline)}
    if actual != listed | {"manifest.json", "manifest.sha256"}:
        raise BackupError("备份包含未列出的文件或缺失文件，不是可确认的完整产物。")
    if manifest.get("bytes") != sum(entry["bytes"] for entry in manifest["files"]):
        raise BackupError("备份大小总计与文件清单不一致。")
    if "data/mysql/data/auto.cnf" not in restore_paths or "data/mysql/vsummary_app.dpapi" not in restore_paths or "runtime/config/settings.toml" not in restore_paths:
        raise BackupError("备份缺少物理数据库、加密凭据或基础配置。")
    receipt = manifest["receipt"]
    _same_fingerprint(by_path["payload/data/mysql/vsummary_app.dpapi"], receipt["credential"], "加密数据库凭据没有与最终 receipt 对齐。")
    for reference in receipt["blob_references"]:
        payload_path = "payload/data/blobs/objects/" + _relative(reference["key"]).as_posix()
        entry = by_path.get(payload_path)
        if entry is None:
            raise BackupError("备份清单遗漏 SQL 引用的 Blob。")
        _same_fingerprint(entry, reference, "备份中的 SQL Blob 引用与文件哈希不一致。")
    for configuration in receipt["configuration"]:
        entry = by_path.get("payload/config/" + configuration["path"] + ".dpapi")
        if entry is None or (entry.get("plaintext_sha256"), entry.get("plaintext_bytes")) != (configuration["sha256"], configuration["bytes"]):
            raise BackupError("备份没有完整封装最终配置。")
    external_entries = manifest.get("external_media")
    if not isinstance(external_entries, list) or len(external_entries) != len(receipt["external_media"]):
        raise BackupError("外部媒体引用覆盖清单不完整。")
    partial_media = False
    for original, external in zip(receipt["external_media"], external_entries, strict=True):
        if not isinstance(external, dict) or any(external.get(key) != value for key, value in original.items()) or type(external.get("included")) is not bool:
            raise BackupError("外部媒体与最终 SQL receipt 的引用不一致。")
        if external["included"]:
            entry = by_path.get("payload/" + _relative(external.get("restore_path")).as_posix())
            if entry is None or entry["kind"] != "external_media":
                raise BackupError("外部媒体声明已包含但实际文件缺失。")
            _same_fingerprint(entry, original, "外部媒体文件与最终 receipt 不一致。")
        else:
            partial_media = True
    if not isinstance(manifest.get("coverage"), dict) or manifest["coverage"].get("original_media") != ("partial-media" if partial_media else "complete"):
        raise BackupError("媒体覆盖声明与实际纳入范围不一致。")


def verify_backup(backup: Path, *, app_root: Path | None = None, mysql_home: Path | None = None,
                  app_version: str | None = None, timeout_seconds: float = 600) -> dict:
    deadline = _deadline(timeout_seconds)
    backup = checked_path(backup, existing=True)
    if backup.name.endswith(".partial"):
        raise BackupError(".partial 目录永远不能当作成功备份。")
    manifest = _load_json(backup / "manifest.json")
    _validate_seal(manifest, "manifest_sha256")
    if type(manifest.get("format_version")) is not int or manifest["format_version"] != FORMAT_VERSION or manifest.get("kind") != "workspace_cold_backup" or manifest.get("state") != "complete":
        raise BackupError("备份格式、状态或版本不兼容。")
    if checked_path(backup / "manifest.sha256", existing=True).read_text(encoding="ascii").strip() != manifest["manifest_sha256"]:
        raise BackupError("独立 manifest.sha256 与清单不一致。")
    if not isinstance(manifest.get("receipt"), dict):
        raise BackupError("备份未包含最终 SQL receipt。")
    _validate_receipt(manifest["receipt"])
    _verify_manifest_files(backup, manifest, deadline=deadline)
    if app_root is not None:
        app_root = checked_path(app_root, existing=True)
        if _application(app_root, deadline=deadline) != manifest["receipt"]["application"]:
            raise BackupError("当前应用/迁移源码不兼容，必须先在隔离环境规划升级。")
    if mysql_home is not None:
        mysql_home = checked_path(mysql_home, existing=True)
        _same_fingerprint(_hash_file(mysql_home / "bin/mysqld.exe", deadline=deadline), manifest["receipt"]["mysql_binary"], "MySQL 二进制版本与备份不一致。")
    if app_version is not None and app_version != manifest["receipt"]["source"]["app_version"]:
        raise BackupError("应用版本与备份不一致。")
    return manifest


def restore_workspace(*, backup: Path, destination: Path, app_root: Path, mysql_home: Path, app_version: str,
                      timeout_seconds: float = 600) -> dict:
    deadline = _deadline(timeout_seconds)
    backup, app_root, mysql_home = (checked_path(path, existing=True) for path in (backup, app_root, mysql_home))
    destination = checked_path(destination)
    _distinct(destination, backup, app_root, mysql_home)
    if destination.exists() or destination.with_name(destination.name + ".partial").exists():
        raise BackupError("恢复目标或 .partial 已存在，拒绝覆盖。")
    manifest = verify_backup(backup, app_root=app_root, mysql_home=mysql_home, app_version=app_version, timeout_seconds=max(0.001, deadline - time.monotonic()))
    original = manifest["receipt"]["source"]
    _distinct(destination, checked_path(Path(original["data_root"])), checked_path(Path(original["app_root"])))
    if current_windows_identity()["sid"] != manifest["receipt"]["windows_user"]["sid"]:
        raise BackupError("加密凭据绑定另一个 Windows 用户；本版不提供换机/换用户直接恢复。")
    existing_parent = destination.parent
    while not existing_parent.exists():
        existing_parent = existing_parent.parent
    if shutil.disk_usage(existing_parent).free < manifest["bytes"] + max(64 * 1024 ** 2, manifest["bytes"] // 10):
        raise BackupError("恢复目标剩余空间不足。")
    partial = _new_partial(destination, [backup, app_root, mysql_home, Path(original["data_root"]), Path(original["app_root"])])
    try:
        for entry in manifest["files"]:
            source = _contained(backup, entry["path"])
            target = _contained(partial, entry["restore_path"])
            if entry.get("encoding") == "dpapi_base64":
                try:
                    plaintext = _unprotect(base64.b64decode(source.read_bytes(), validate=True))
                except Exception as error:
                    raise BackupError("配置无法由当前 Windows 用户解密。") from error
                if len(plaintext) != entry["plaintext_bytes"] or hashlib.sha256(plaintext).hexdigest() != entry["plaintext_sha256"]:
                    raise BackupError("解密后配置校验失败。")
                target.parent.mkdir(parents=True, exist_ok=True)
                checked_path(target.parent, existing=True)
                with target.open("xb") as stream:
                    stream.write(plaintext)
                    stream.flush()
                    os.fsync(stream.fileno())
            else:
                _copy_bytes(source, target, deadline=deadline, expected=entry)
        for relative in ("data/mysql/run", "data/mysql/logs", "data/blobs", "data/cache", "data/tmp", "data/exports"):
            target = _contained(partial, relative)
            target.mkdir(parents=True, exist_ok=True)
            checked_path(target, existing=True)
        _write_json(partial / "backup-manifest.json", manifest)
        report = {"state": "restored_not_rehearsed", "restored_at": _now(), "manifest_sha256": manifest["manifest_sha256"],
            "data_root": str(destination / "data"), "runtime_root": str(destination / "runtime"), "source_modified": False,
            "migrations_performed": False, "original_media": manifest["coverage"]["original_media"]}
        _write_json(partial / "restore-report.json", report)
        _finish_partial(partial, destination)
        return report
    except BaseException as error:
        _failure(partial, error)
        raise


def _validate_isolated_layout(data_root: Path, mysql_home: Path, receipt: dict, *, deadline: float) -> None:
    for relative in ("mysql/data", "mysql/logs", "mysql/run", "tmp", "exports"):
        directory = _contained(data_root, relative)
        if not directory.is_dir():
            raise BackupError(f"隔离数据库目录不存在或类型无效：{directory}")
        for path in _files(directory, deadline=deadline):
            if path.stat().st_nlink != 1:
                raise BackupError(f"隔离数据库可写文件含硬链接或无法确认独立副本；未解密或启动进程：{path}")
    for relative in ("mysql/logs/mysqld.err", "mysql/run/mysqld.pid"):
        path = _contained(data_root, relative)
        if path.exists() and not path.is_file():
            raise BackupError(f"隔离日志或PID位置不是常规文件：{path}")
    messages = checked_path(mysql_home / "share", existing=True)
    if not messages.is_dir():
        raise BackupError("MySQL 消息目录不是常规目录。")
    _same_fingerprint(_hash_file(mysql_home / "bin/mysqld.exe", deadline=deadline), receipt["mysql_binary"], "隔离数据库二进制与冷备版本指纹不一致；未启动进程。")
    _same_fingerprint(_hash_file(_contained(data_root, "mysql/vsummary_app.dpapi"), deadline=deadline), receipt["credential"],
        "隔离数据库加密凭据与冷备指纹不一致；未解密或启动进程。")


@contextmanager
def isolated_mysql(*, restoration: Path, mysql_home: Path, timeout_seconds: float) -> Iterator:
    restoration = checked_path(restoration, existing=True)
    manifest = _load_json(restoration / "backup-manifest.json")
    _validate_seal(manifest, "manifest_sha256")
    _validate_receipt(manifest["receipt"])
    source = manifest["receipt"]["source"]
    _distinct(restoration, checked_path(Path(source["app_root"])), checked_path(Path(source["data_root"])))
    restored = _load_json(restoration / "restore-report.json")
    if restored.get("manifest_sha256") != manifest["manifest_sha256"] or restored.get("data_root") != str(restoration / "data") or restored.get("state") != "restored_not_rehearsed":
        raise BackupError("隔离实例只能在本工具明确创建的新恢复目录中启动。")
    if current_windows_identity()["sid"] != manifest["receipt"]["windows_user"]["sid"]:
        raise BackupError("隔离恢复的 DPAPI 凭据不属于当前 Windows 用户。")
    data_root = checked_path(restoration / "data", existing=True)
    mysql_home = checked_path(mysql_home, existing=True)
    _validate_isolated_layout(data_root, mysql_home, manifest["receipt"], deadline=_deadline(timeout_seconds))
    manager = ManagedLocalMySql(mysql_home=mysql_home, data_root=data_root)
    password = load_local_mysql_password(data_root / "mysql/vsummary_app.dpapi")
    source_port = manifest["receipt"]["runtime"]["port"]
    for _attempt in range(10):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        if port != source_port:
            break
    else:
        raise BackupError("不能分配与源运行库不同的隔离端口。")
    options = DatabaseOptions(url=URL.create("mysql+pymysql", username="vsummary_app", password=password, host="127.0.0.1", port=port,
        database="vsummary", query={"connect_timeout": "2", "read_timeout": "30"}).render_as_string(hide_password=False))
    manager._acquire_instance_lock()
    manager._active_options = options
    try:
        arguments = [str(mysql_home / "bin/mysqld.exe"), "--no-defaults", f"--basedir={mysql_home}", f"--datadir={data_root / 'mysql/data'}",
            f"--port={port}", "--bind-address=127.0.0.1", "--mysqlx=0", "--skip-name-resolve", "--skip-log-bin", "--skip-replica-start", "--event-scheduler=OFF",
            f"--lc-messages-dir={mysql_home / 'share'}", f"--log-error={data_root / 'mysql/logs/mysqld.err'}", f"--pid-file={data_root / 'mysql/run/mysqld.pid'}",
            f"--tmpdir={data_root / 'tmp'}", f"--secure-file-priv={data_root / 'exports'}"]
        environment = {**os.environ, "TEMP": str(data_root / "tmp"), "TMP": str(data_root / "tmp"), "VSUMMARY_DATA": str(data_root),
            "VSUMMARY_CACHE": str(data_root / "cache"), "PYTHONDONTWRITEBYTECODE": "1"}
        manager._process = subprocess.Popen(arguments, cwd=str(mysql_home), env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        manager._owns_server = True
        deadline = _deadline(timeout_seconds)
        last_error = None
        while True:
            _check_deadline(deadline)
            if manager._process.poll() is not None:
                raise BackupError("隔离 MySQL 提前退出，恢复演练失败。")
            try:
                with manager._connect_to_managed_server(options):
                    pass
                break
            except BackupError:
                raise
            except Exception as error:
                last_error = error
                if deadline - time.monotonic() <= 0.25:
                    raise BackupError("隔离 MySQL 未在时限内就绪。") from last_error
                time.sleep(0.25)
        with manager._connect_to_managed_server(options) as connection:
            yield connection
        server_pid = manager._read_server_pid()
        manager._shutdown_server(options)
        manager._wait_for_port_to_close(port)
        manager._wait_for_server_exit(server_pid)
        if manager._process is not None:
            manager._process.wait(timeout=5)
        manager._owns_server = False
    finally:
        manager.stop()


def rehearse_workspace(*, backup: Path, destination: Path, app_root: Path, mysql_home: Path, app_version: str,
                       timeout_seconds: float = 900) -> dict:
    deadline = _deadline(timeout_seconds)
    restore_workspace(backup=backup, destination=destination, app_root=app_root, mysql_home=mysql_home, app_version=app_version,
        timeout_seconds=max(0.001, deadline - time.monotonic()))
    destination = checked_path(destination, existing=True)
    manifest = _load_json(destination / "backup-manifest.json")
    receipt = manifest["receipt"]
    report = {"state": "failed_rehearsal", "manifest_sha256": manifest["manifest_sha256"], "data_root": str(destination / "data"),
        "source_modified": False, "migrations_performed": False, "sql_verified_before_rebinding": False}
    try:
        with isolated_mysql(restoration=destination, mysql_home=mysql_home, timeout_seconds=max(0.001, deadline - time.monotonic())) as connection:
            database = capture_database(connection, data_root=destination / "data", deadline=deadline, max_external_bytes=DEFAULT_MAX_EXTERNAL_BYTES, inspect_external=False)
            if database["mysql"]["version"] != receipt["mysql"]["version"] or database["schema_revision"] != receipt["schema_revision"]:
                raise BackupError("隔离实例的 MySQL/schema 版本不匹配。")
            if database["tables"] != receipt["tables"] or database["blob_references"] != receipt["blob_references"]:
                raise BackupError("隔离 SQL 表数量、内容哈希或图片/媒体引用与最终 receipt 不一致。")
            report["sql_verified_before_rebinding"] = True
            report["isolated_mysql_port"] = database["mysql"]["port"]
            rebinding = []
            for external in manifest["external_media"]:
                if not external.get("included"):
                    continue
                target = _contained(destination, external["restore_path"])
                _same_fingerprint(_hash_file(target, deadline=deadline), external, "恢复的外部媒体内容不完整。")
                changed = connection.execute(text("UPDATE external_media_references SET source_path=:target WHERE video_id=:video AND source_path=:source"),
                    {"target": str(target), "video": external["video_id"], "source": external["source_path"]})
                if changed.rowcount != 1:
                    raise BackupError("外部媒体只能在隔离目标库按原指针精确重绑定。")
                rebinding.append({"video_id": external["video_id"], "restored_path": str(target)})
            if rebinding:
                connection.commit()
            report["external_rebindings"] = rebinding
            report["table_counts"] = {entry["name"]: entry["rows"] for entry in database["tables"]}
        report.update(state="passed", completed_at=_now(), original_media=manifest["coverage"]["original_media"],
            learning_records="verified_against_final_sql_receipt", login="current_windows_user_credentials_cookies_rebind_required")
        _write_json(destination / "rehearsal-report.json", report)
        return report
    except BaseException as error:
        report.update(failed_at=_now(), error_type=type(error).__name__, message=str(error) if isinstance(error, BackupError) else "隔离恢复演练失败；没有修改运行库。")
        _write_json(destination / "rehearsal-report.json", report)
        raise


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Explicit Windows cold backup: close app, capture SELECT-only receipt, cleanly stop MySQL, then backup.")
    commands = parser.add_subparsers(dest="command", required=True)
    capture = commands.add_parser("capture-receipt", help="SELECT-only final SQL inventory; application must be closed, source MySQL still running")
    for name in ("app-root", "data-root", "mysql-home", "output"):
        capture.add_argument("--" + name, type=Path, required=True)
    capture.add_argument("--app-version", required=True)
    capture.add_argument("--blob-root", type=Path, help="Confirm actual managed Local Blob root (must equal data-root/blobs)")
    capture.add_argument("--max-external-bytes", type=int, default=DEFAULT_MAX_EXTERNAL_BYTES)
    capture.add_argument("--timeout", type=float, default=300)
    backup = commands.add_parser("backup", help="Create a byte-copy physical database + Blob backup; never stops source processes")
    backup.add_argument("--receipt", type=Path, required=True)
    backup.add_argument("--destination", type=Path, required=True)
    backup.add_argument("--allow-partial-media", action="store_true")
    backup.add_argument("--timeout", type=float, default=600)
    for command_name in ("verify", "restore", "rehearse"):
        command = commands.add_parser(command_name)
        command.add_argument("--backup", type=Path, required=True)
        for name in ("app-root", "mysql-home"):
            command.add_argument("--" + name, type=Path, required=command_name != "verify")
        command.add_argument("--app-version", required=command_name != "verify")
        command.add_argument("--timeout", type=float, default=900 if command_name == "rehearse" else 600)
        if command_name != "verify":
            command.add_argument("--destination", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "capture-receipt":
            result = capture_receipt(app_root=args.app_root, data_root=args.data_root, mysql_home=args.mysql_home, output=args.output,
                app_version=args.app_version, timeout_seconds=args.timeout, max_external_bytes=args.max_external_bytes, blob_root=args.blob_root)
            summary = {"state": "receipt_captured_select_only", "output": str(args.output), "schema_revision": result["schema_revision"],
                "tables": len(result["tables"]), "external_media": len(result["external_media"]), "production_database_writes": 0}
        elif args.command == "backup":
            result = backup_workspace(receipt_path=args.receipt, destination=args.destination, allow_partial_media=args.allow_partial_media, timeout_seconds=args.timeout)
            summary = {"state": result["state"], "destination": str(args.destination), "bytes": result["bytes"], "files": len(result["files"]), "coverage": result["coverage"]}
        elif args.command == "verify":
            result = verify_backup(args.backup, app_root=args.app_root, mysql_home=args.mysql_home, app_version=args.app_version, timeout_seconds=args.timeout)
            summary = {"state": "integrity_verified", "bytes": result["bytes"], "files": len(result["files"]), "sql_rehearsal": "not_performed_by_verify"}
        else:
            operation = restore_workspace if args.command == "restore" else rehearse_workspace
            summary = operation(backup=args.backup, destination=args.destination, app_root=args.app_root, mysql_home=args.mysql_home,
                app_version=args.app_version, timeout_seconds=args.timeout)
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0
    except (BackupError, OSError, ManagedLocalMySqlError) as error:
        print(json.dumps({"state": "failed", "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
