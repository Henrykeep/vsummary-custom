"""Read-only recovery planning and explicitly confirmed independent backup copies.

Planning never starts a database, decrypts credentials, migrates, or copies data.
An independent copy preserves the original sealed archive; it is not a restore.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))

from tools import workspace_backup as backup_tool


PHYSICAL_BUS_TYPES = frozenset({"USB", "NVMe", "SATA", "ATA", "SAS", "SD", "MMC"})


def storage_inventory(*, timeout_seconds=30) -> list[dict]:
    if os.name != "nt":
        return []
    executable = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    script = r"""
$ErrorActionPreference = 'Stop'
$records = @(Get-Volume | Where-Object { $_.DriveLetter } | ForEach-Object {
    $letter = [string]$_.DriveLetter
    $partitions = @(Get-Partition -DriveLetter $letter -ErrorAction SilentlyContinue)
    $disks = @($partitions | Get-Disk -ErrorAction SilentlyContinue)
    [pscustomobject]@{
        drive = $letter + ':'
        free_bytes = [long]$_.SizeRemaining
        total_bytes = [long]$_.Size
        drive_type = [string]$_.DriveType
        filesystem = [string]$_.FileSystemType
        disk_ids = @($disks | ForEach-Object { [string]$_.Number + ':' + [string]$_.UniqueId })
        bus_types = @($disks | ForEach-Object { [string]$_.BusType })
        mapping_complete = ($partitions.Count -eq 1 -and $disks.Count -eq 1)
    }
})
ConvertTo-Json -InputObject $records -Depth 5 -Compress
"""
    try:
        result = subprocess.run([str(executable), "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True, text=True, encoding="utf-8", errors="replace", check=True, timeout=timeout_seconds,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        values = json.loads(result.stdout.lstrip("\ufeff"))
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise backup_tool.BackupError("无法只读确认物理磁盘关系；不会把不同盘符自动当作独立设备。") from error
    if not isinstance(values, list):
        raise backup_tool.BackupError("磁盘清单格式不完整，无法确认独立设备。")
    records = []
    for value in values:
        if not isinstance(value, dict) or not isinstance(value.get("drive"), str):
            raise backup_tool.BackupError("磁盘清单包含无效记录。")
        if any(type(value.get(name)) is not int or value[name] < 0 for name in ("free_bytes", "total_bytes")):
            raise backup_tool.BackupError("磁盘容量清单无效。")
        raw_ids = value.get("disk_ids")
        buses = value.get("bus_types")
        if not isinstance(raw_ids, list) or not isinstance(buses, list) or not all(isinstance(item, str) for item in [*raw_ids, *buses]):
            raise backup_tool.BackupError("磁盘身份清单无效。")
        records.append({"drive": value["drive"].upper(), "free_bytes": value["free_bytes"], "total_bytes": value["total_bytes"],
            "drive_type": value.get("drive_type"), "filesystem": value.get("filesystem"), "bus_types": buses,
            "device_ids": [hashlib.sha256(item.encode()).hexdigest() for item in raw_ids],
            "mapping_complete": value.get("mapping_complete") is True and bool(raw_ids),
            "system_only": not backup_tool._non_system_local_drive(value["drive"]),
            "selected": False})
    return records


def independent_device(source: Path, destination: Path, volumes: list[dict]) -> dict:
    source_drive, destination_drive = source.drive.upper(), destination.drive.upper()
    result = {"source_drive": source_drive, "destination_drive": destination_drive, "independent": None,
        "basis": "current_host_physical_disk_mapping", "archive_original_device_verified": False}
    if source_drive and source_drive == destination_drive:
        return {**result, "independent": False, "reason": "同一盘符不是独立设备。"}
    by_drive = {volume["drive"]: volume for volume in volumes}
    source_volume, target_volume = by_drive.get(source_drive), by_drive.get(destination_drive)
    if not source_volume or not target_volume or not all(volume.get("mapping_complete") for volume in (source_volume, target_volume)):
        return {**result, "reason": "物理磁盘映射不完整，不能只凭盘符不同判定安全。"}
    source_ids, target_ids = set(source_volume["device_ids"]), set(target_volume["device_ids"])
    if source_ids & target_ids:
        return {**result, "independent": False, "reason": "不同盘符属于同一物理磁盘，仍有同盘损坏风险。"}
    if not all(set(volume.get("bus_types", [])) and set(volume["bus_types"]) <= PHYSICAL_BUS_TYPES for volume in (source_volume, target_volume)):
        return {**result, "reason": "虚拟、阵列或未知存储无法由此检查保证独立物理设备。"}
    return {**result, "independent": True, "reason": "当前明确指定的源与目标映射到不同物理设备；不等于异机恢复已经成功。"}


def _existing_parent(path: Path) -> Path:
    parent = path.parent
    while not parent.exists():
        next_parent = parent.parent
        if next_parent == parent:
            raise backup_tool.BackupError("目标磁盘不存在，不能规划或创建恢复目录。")
        parent = next_parent
    return backup_tool.checked_path(parent, existing=True) if parent != Path(parent.anchor) else parent


def _version_check(manifest, *, app_root, mysql_home, app_version, deadline):
    receipt = manifest["receipt"]
    candidate = backup_tool._application(app_root, deadline=deadline) if app_root is not None else None
    mysql = backup_tool._hash_file(mysql_home / "bin/mysqld.exe", deadline=deadline) if mysql_home is not None else None
    return {"archived_app_version": receipt["source"]["app_version"], "provided_app_version": app_version,
        "archived_schema": receipt["schema_revision"], "archived_migration_head": receipt["application"]["migration_head"],
        "candidate_migration_head": candidate["migration_head"] if candidate is not None else None,
        "source_fingerprints_match": candidate == receipt["application"] if candidate is not None else None,
        "mysql_binary_matches": mysql == receipt["mysql_binary"] if mysql is not None else None,
        "app_version_matches": app_version == receipt["source"]["app_version"] if app_version is not None else None,
        "isolated_upgrade_required": candidate is not None and candidate["migration_head"] != receipt["schema_revision"],
        "manifest_never_rewritten": True}


def plan_recovery(*, backup: Path, destination: Path, purpose="restore", source_data_root: Path | None = None,
                  app_root: Path | None = None, mysql_home: Path | None = None, app_version: str | None = None,
                  timeout_seconds=600, volumes=None) -> dict:
    if purpose not in {"restore", "rehearse", "independent-copy"}:
        raise backup_tool.BackupError("不支持的恢复计划类型。")
    deadline = backup_tool._deadline(timeout_seconds)
    backup, destination = backup_tool.checked_path(backup, existing=True), backup_tool.checked_path(destination)
    app_root = backup_tool.checked_path(app_root, existing=True) if app_root is not None else None
    mysql_home = backup_tool.checked_path(mysql_home, existing=True) if mysql_home is not None else None
    if purpose != "independent-copy" and (app_root is None or mysql_home is None or not app_version):
        raise backup_tool.BackupError("恢复与演练计划必须明确匹配源码、MySQL 运行时和应用版本。")
    if purpose == "independent-copy" and source_data_root is None:
        raise backup_tool.BackupError("独立副本必须由用户明确提供当前源数据目录，不能从旧备份推测当前设备。")
    source_data_root = backup_tool.checked_path(source_data_root, existing=True) if source_data_root is not None else None
    manifest = backup_tool.verify_backup(backup, timeout_seconds=max(0.001, deadline - time.monotonic()))
    receipt = manifest["receipt"]
    protected = [backup, Path(receipt["source"]["app_root"]), Path(receipt["source"]["data_root"])]
    protected.extend(path for path in (app_root, mysql_home, source_data_root) if path is not None)
    backup_tool._distinct(destination, *protected)
    blockers, warnings = [], []
    if destination.exists() or destination.with_name(destination.name + ".partial").exists():
        blockers.append("恢复目标或同名 .partial 已存在，不能覆盖。")
    required = manifest["bytes"] + max(64 * 1024 ** 2, manifest["bytes"] // 10)
    free = shutil.disk_usage(_existing_parent(destination)).free
    if free < required:
        blockers.append("目标空间不足；需要包含完整副本与安全余量。")
    versions = _version_check(manifest, app_root=app_root, mysql_home=mysql_home, app_version=app_version, deadline=deadline)
    if purpose != "independent-copy":
        if not all(versions[name] is True for name in ("source_fingerprints_match", "mysql_binary_matches", "app_version_matches")):
            blockers.append("源码、迁移、MySQL 或应用版本不匹配；请选择备份对应快照，不要改写备份清单。")
    identity_matches = backup_tool.current_windows_identity()["sid"] == receipt["windows_user"]["sid"]
    credentials = {"scope": "windows_current_user_dpapi", "same_windows_user": identity_matches,
        "decrypted": False, "cross_user_automatic_restore_supported": False,
        "action": "在隔离演练中验证当前用户可解密。" if identity_matches else "换用户或换机必须重新绑定凭据；本工具不会破解、导出明文或跳过保护。"}
    if not identity_matches and purpose != "independent-copy":
        blockers.append("备份凭据绑定其他 Windows 用户；当前只允许保留加密归档，不能直接恢复启动。")
    device = {"independent": None, "reason": "未指定当前源设备，未验证独立性。", "archive_original_device_verified": False}
    if source_data_root is not None:
        try:
            device = independent_device(source_data_root, destination, storage_inventory() if volumes is None else volumes)
        except backup_tool.BackupError as error:
            device = {"independent": None, "reason": str(error), "archive_original_device_verified": False}
    if purpose == "independent-copy" and device["independent"] is not True:
        blockers.append("未确认目标是独立物理设备，不会执行独立备份复制。")
    elif device["independent"] is not True:
        warnings.append("此位置可用于隔离恢复演练，但不代表获得独立设备防故障备份。")
    if versions["isolated_upgrade_required"]:
        warnings.append("备份数据库落后于匹配源码的迁移 head；先在新目录恢复并隔离迁移，不能直接覆盖正式库。")
    if purpose == "independent-copy":
        steps = ["保持原加密归档与清单不变。", "明确确认目标是独立设备，再调用 copy-verified-backup。", "复制后核验每个文件和原始清单；复制成功不等于恢复演练成功。"]
    else:
        steps = ["先选取与备份匹配的源码及 MySQL 版本。", "仅在全新目标恢复；不能覆盖正式目录。", "通过 rehearse 单独启动隔离 MySQL，验证全部 SQL 表、Blob 与来源。", "用户手动重新登录和绑定模型凭据；本工具不导出明文密钥。", "确认演练结果后另行安排正式切换；本次计划不执行切换。"]
    return {"format_version": 1, "state": "ready_no_execution" if not blockers else "blocked_no_execution",
        "purpose": purpose, "backup": str(backup), "destination": str(destination), "manifest_sha256": manifest["manifest_sha256"],
        "archive_integrity_verified": True, "payload_files": len(manifest["files"]), "payload_bytes": manifest["bytes"],
        "capacity": {"required_bytes": required, "free_bytes": free}, "versions": versions, "credentials": credentials,
        "device": device, "blockers": blockers, "warnings": warnings, "steps": steps,
        "source_modified": False, "database_started": False, "migrations_performed": False, "data_copied": False}


def copy_verified_backup(*, backup: Path, destination: Path, source_data_root: Path, confirm_independent_device: bool,
                         timeout_seconds=900, volumes=None) -> dict:
    if confirm_independent_device is not True:
        raise backup_tool.BackupError("必须明确确认独立设备副本；规划不会自动开始复制。")
    deadline = backup_tool._deadline(timeout_seconds)
    plan = plan_recovery(backup=backup, destination=destination, purpose="independent-copy", source_data_root=source_data_root,
        timeout_seconds=max(0.001, deadline - time.monotonic()), volumes=volumes)
    if plan["blockers"]:
        raise backup_tool.BackupError("；".join(plan["blockers"]))
    backup, destination = backup_tool.checked_path(backup, existing=True), backup_tool.checked_path(destination)
    manifest = backup_tool.verify_backup(backup, timeout_seconds=max(0.001, deadline - time.monotonic()))
    partial = backup_tool._new_partial(destination, [backup, source_data_root])
    try:
        entries = [*manifest["files"], *({"path": name, **backup_tool._hash_file(backup / name, deadline=deadline)} for name in ("manifest.json", "manifest.sha256"))]
        for entry in entries:
            source = backup_tool._contained(backup, entry["path"])
            target = backup_tool._contained(partial, entry["path"])
            backup_tool._copy_bytes(source, target, deadline=deadline, expected=entry)
        backup_tool._verify_manifest_files(partial, manifest, deadline=deadline)
        if (partial / "manifest.json").read_bytes() != (backup / "manifest.json").read_bytes():
            raise backup_tool.BackupError("复制期间原清单变化，拒绝发布。")
        if backup_tool.verify_backup(backup, timeout_seconds=max(0.001, deadline - time.monotonic()))["manifest_sha256"] != plan["manifest_sha256"]:
            raise backup_tool.BackupError("复制期间源归档变化，拒绝发布。")
        backup_tool._finish_partial(partial, destination)
        return {"state": "complete_verified_independent_copy", "destination": str(destination),
            "manifest_sha256": manifest["manifest_sha256"], "files": len(entries), "bytes": sum(entry["bytes"] for entry in entries),
            "source_modified": False, "credentials_decrypted": False, "database_started": False,
            "migrations_performed": False, "recovery_rehearsal_performed": False, "device": plan["device"]}
    except BaseException as error:
        backup_tool._failure(partial, error)
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description="Plan safe recovery without changing data; copy only to an explicitly confirmed independent device.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("inventory", help="Read-only volume and physical-disk inventory; never selects a drive")
    plan = commands.add_parser("plan", help="Verify integrity, paths, versions, capacity and DPAPI scope; execute nothing")
    plan.add_argument("--purpose", choices=("restore", "rehearse", "independent-copy"), default="restore")
    for name in ("backup", "destination"):
        plan.add_argument("--" + name, type=Path, required=True)
    for name in ("source-data-root", "app-root", "mysql-home"):
        plan.add_argument("--" + name, type=Path)
    plan.add_argument("--app-version")
    plan.add_argument("--timeout", type=float, default=600)
    copy = commands.add_parser("copy-verified-backup", help="Explicitly confirmed copy preserving encrypted files and the original manifest")
    for name in ("backup", "destination", "source-data-root"):
        copy.add_argument("--" + name, type=Path, required=True)
    copy.add_argument("--confirm-independent-device", action="store_true")
    copy.add_argument("--timeout", type=float, default=900)
    args = parser.parse_args(argv)
    try:
        if args.command == "inventory":
            result = {"state": "read_only_inventory", "volumes": storage_inventory(), "auto_selected_drive": None}
        elif args.command == "plan":
            result = plan_recovery(backup=args.backup, destination=args.destination, purpose=args.purpose,
                source_data_root=args.source_data_root, app_root=args.app_root, mysql_home=args.mysql_home,
                app_version=args.app_version, timeout_seconds=args.timeout)
        else:
            result = copy_verified_backup(backup=args.backup, destination=args.destination, source_data_root=args.source_data_root,
                confirm_independent_device=args.confirm_independent_device, timeout_seconds=args.timeout)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2 if result.get("blockers") else 0
    except (backup_tool.BackupError, OSError) as error:
        print(json.dumps({"state": "failed_no_source_change", "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
