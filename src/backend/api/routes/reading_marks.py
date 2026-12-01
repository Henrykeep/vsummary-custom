from __future__ import annotations

from contextlib import contextmanager
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.reading.contracts import ReadingMarkConflict, ReadingMarkCreate, ReadingMarkKind, ReadingMarkQuery, ReadingMarkScopeChanged, ReadingSourceKind


router = APIRouter(tags=["reading-marks"])


def _service(container):
    service = getattr(container, "reading_mark_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="摘录与书签暂不可用，选中文字仍可保留，请稍后重试。")
    return service


def _reading_mark_query(series_id: str | None = Query(default=None, min_length=1, max_length=26),
                        video_id: str | None = Query(default=None, min_length=1, max_length=26),
                        kind: ReadingMarkKind | None = Query(default=None),
                        source_kind: ReadingSourceKind | None = Query(default=None),
                        q: str = Query(default="", max_length=256),
                        page: int = Query(default=1, ge=1, le=100000),
                        page_size: int = Query(default=20, ge=1, le=50)) -> ReadingMarkQuery:
    """Convert URL values before the strict domain model validates them."""
    try:
        return ReadingMarkQuery(series_id=series_id, video_id=video_id, kind=kind, source_kind=source_kind, q=q, page=page, page_size=page_size)
    except ValidationError as error:
        raise RequestValidationError([{**issue, "loc": ("query", *issue["loc"])} for issue in error.errors()]) from error


@contextmanager
def _public_errors():
    try:
        yield
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到当前课程的正文或摘录。") from error
    except ReadingMarkConflict as error:
        raise HTTPException(status_code=409, detail={"code": error.code, "message": str(error), "current": error.current}) from error
    except ReadingMarkScopeChanged as error:
        raise HTTPException(status_code=403, detail={"code": "reading_scope_changed", "message": str(error)}) from error
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail={"code": "reading_mark_conflict", "message": "保存与另一项操作冲突，请重新读取后重试。"}) from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.get("/api/videos/{series_id}/{video_id}/reading-source")
def get_reading_source(series_id: str, video_id: str, source_kind: ReadingSourceKind, container: WorkspaceServicesDep,
                       note_id: str | None = Query(default=None, min_length=1, max_length=26),
                       start_seconds: float | None = Query(default=None, ge=0, le=1728000),
                       end_seconds: float | None = Query(default=None, ge=0, le=1728000), context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).source(context, series_id, video_id, source_kind, note_id, start_seconds=start_seconds, end_seconds=end_seconds)


@router.get("/api/learning/reading-marks")
def list_reading_marks(container: WorkspaceServicesDep, query: ReadingMarkQuery = Depends(_reading_mark_query), context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).list(context, query)


@router.post("/api/videos/{series_id}/{video_id}/reading-marks")
def create_reading_mark(series_id: str, video_id: str, request: ReadingMarkCreate, container: WorkspaceServicesDep,
                        context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).create(context, series_id, video_id, request)


@router.delete("/api/videos/{series_id}/{video_id}/reading-marks/{mark_id}")
def delete_reading_mark(series_id: str, video_id: str, mark_id: UUID, container: WorkspaceServicesDep,
                        expected_workspace_id: str = Query(min_length=1, max_length=26),
                        expected_actor_id: str = Query(min_length=1, max_length=128), expected_version: int = Query(ge=1),
                        context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).delete(context, series_id, video_id, str(mark_id), expected_workspace_id=expected_workspace_id,
            expected_actor_id=expected_actor_id, expected_version=expected_version)
