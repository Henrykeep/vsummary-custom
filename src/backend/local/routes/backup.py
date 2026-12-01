"""Read-only backup and restore preflight endpoints for the Local wizard."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query

from backend.api.dependencies import WorkspaceServicesDep
from backend.api.di.container import ApiContainerDep
from backend.local.backup_preflight import (
    DEFAULT_MAX_EXTERNAL_BYTES,
    backup_preflight,
    read_schema_and_external_media,
    restore_preview,
)


router = APIRouter()


def _application_root(container) -> Path:
    root = getattr(container, "root_dir", None)
    if root is None:
        raise HTTPException(status_code=409, detail="无法定位应用安装目录，备份预检不可用。")
    return Path(root)


def _data_root(services) -> Path:
    workspace = getattr(services, "linked_series_workspace", None)
    blob_root = getattr(getattr(workspace, "blob_store", None), "root", None)
    if blob_root is None:
        raise HTTPException(status_code=409, detail="无法定位受管工作区数据目录，备份预检不可用。")
    return Path(blob_root).parent


def _mysql_home(app_root: Path, value: str | None) -> Path:
    if value:
        return Path(value)
    configured = os.environ.get("VSUMMARY_MYSQL_HOME")
    return Path(configured) if configured else app_root / "runtime/mysql"


def _app_version(app_root: Path, value: str | None) -> str | None:
    if value and value.strip():
        return value.strip()
    candidate = app_root / "VERSION"
    try:
        return candidate.read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def _database_facts(services) -> tuple[str | None, list[str] | None]:
    workspace = getattr(services, "linked_series_workspace", None)
    session_factory = getattr(workspace, "session_factory", None)
    if session_factory is None:
        return None, None
    return read_schema_and_external_media(session_factory)


@router.get("/api/backup/preflight")
def get_backup_preflight(
    container: ApiContainerDep,
    services: WorkspaceServicesDep,
    destination: str = Query(..., min_length=1, description="Absolute non-system local backup destination directory."),
    mysql_home: str | None = Query(default=None, description="Managed MySQL home; defaults to runtime/mysql."),
    app_version: str | None = Query(default=None, description="App version written into the eventual receipt."),
    max_external_bytes: int = Query(default=DEFAULT_MAX_EXTERNAL_BYTES, ge=0),
):
    app_root = _application_root(container)
    data_root = _data_root(services)
    schema_revision, external_paths = _database_facts(services)
    return backup_preflight(
        app_root=app_root,
        data_root=data_root,
        mysql_home=_mysql_home(app_root, mysql_home),
        destination=Path(destination),
        app_version=_app_version(app_root, app_version),
        schema_revision=schema_revision,
        external_media_paths=external_paths,
        max_external_bytes=max_external_bytes,
    )


@router.get("/api/backup/restore-preview")
def get_restore_preview(
    container: ApiContainerDep,
    services: WorkspaceServicesDep,
    backup: str = Query(..., min_length=1, description="Existing verified cold-backup directory."),
    destination: str | None = Query(default=None, description="New rehearsal directory; defaults beside the archive."),
    mysql_home: str | None = Query(default=None),
    app_version: str | None = Query(default=None),
):
    app_root = _application_root(container)
    data_root = _data_root(services)
    return restore_preview(
        backup=Path(backup),
        app_root=app_root,
        mysql_home=_mysql_home(app_root, mysql_home),
        app_version=_app_version(app_root, app_version),
        destination=Path(destination) if destination else None,
        source_data_root=data_root,
    )
