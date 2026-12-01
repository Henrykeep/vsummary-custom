from __future__ import annotations

from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.learning.reader_preferences import (
    ReaderPreferenceConflict, ReaderPreferenceDataError, ReaderPreferenceScopeChanged, ReaderPreferenceUpdate,
)


router = APIRouter(prefix="/api/learning/reader-preferences", tags=["reader-preferences"])


def _service(container):
    service = getattr(container, "reader_preference_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="阅读设置暂不可用；未保存的调整仍保留，请稍后重试。")
    return service


@contextmanager
def _public_errors():
    try:
        yield
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到当前工作区的阅读设置。") from error
    except ReaderPreferenceScopeChanged as error:
        raise HTTPException(status_code=403, detail={"code": "reader_preferences_scope_changed", "message": str(error)}) from error
    except ReaderPreferenceConflict as error:
        raise HTTPException(status_code=409, detail={"code": error.code, "message": str(error), "current": error.current}) from error
    except ReaderPreferenceDataError as error:
        raise HTTPException(status_code=503, detail={"code": "reader_preferences_invalid_saved_data", "message": str(error)}) from error


@router.get("")
def get_reader_preferences(container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).get(context)


@router.put("")
def update_reader_preferences(request: ReaderPreferenceUpdate, container: WorkspaceServicesDep,
                              context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).update(context, request)
