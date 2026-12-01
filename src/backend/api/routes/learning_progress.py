from __future__ import annotations

from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.learning.contracts import LearningProgressConflict, LearningProgressScopeChanged, LearningProgressUpdate


router = APIRouter(tags=["learning-progress"])


def _service(container):
    if getattr(container, "learning_progress_service", None) is None:
        raise HTTPException(status_code=503, detail="学习记录暂不可用；本机待保存记录仍保留，请稍后重试。")
    return container.learning_progress_service


@contextmanager
def _public_errors():
    try:
        yield
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到当前课程或视频的学习记录。") from error
    except LearningProgressConflict as error:
        raise HTTPException(status_code=409, detail={"code": error.code, "message": str(error),
            "current": error.current, "conflict_fields": error.fields}) from error
    except LearningProgressScopeChanged as error:
        raise HTTPException(status_code=403, detail={"code": "learning_scope_changed", "message": str(error)}) from error
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail={"code": "learning_progress_conflict",
            "message": "学习记录与另一项保存冲突，请重新读取后比较。"}) from error


@router.get("/api/learning/resume")
def resume_learning(container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).resume(context)


@router.get("/api/videos/{series_id}/{video_id}/learning-progress")
def get_learning_progress(series_id: str, video_id: str, container: WorkspaceServicesDep,
                          context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).get(context, series_id, video_id)


@router.put("/api/videos/{series_id}/{video_id}/learning-progress")
def update_learning_progress(series_id: str, video_id: str, request: LearningProgressUpdate,
                             container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).update(context, series_id, video_id, request)
