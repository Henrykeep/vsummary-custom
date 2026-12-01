from __future__ import annotations

from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import ValidationError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.learning_evidence.contracts import LearningEvidenceCursorInvalid, LearningEvidenceQuery, LearningEvidenceScopeChanged


router = APIRouter(prefix="/api/learning", tags=["learning-evidence"])


@contextmanager
def _public_errors():
    try:
        yield
    except LearningEvidenceCursorInvalid as error:
        raise HTTPException(status_code=409, detail={"code": "learning_evidence_cursor_invalid", "message": str(error)}) from error
    except LearningEvidenceScopeChanged as error:
        raise HTTPException(status_code=409, detail={"code": "learning_evidence_scope_changed", "message": str(error)}) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到学习证据。") from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def _service(container):
    service = getattr(container, "learning_evidence_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="学习证据时间线尚未启用。")
    return service


def _query(request: Request, expected_workspace_id: str = Query(min_length=1, max_length=26),
           expected_actor_id: str = Query(min_length=1, max_length=128),
           state: str = Query(default="all"), series_id: str | None = Query(default=None, min_length=1, max_length=26),
           created_from: str | None = Query(default=None), created_to: str | None = Query(default=None),
           limit: int = Query(default=20, ge=1, le=50), cursor: str | None = Query(default=None)):
    allowed = {"expected_workspace_id", "expected_actor_id", "state", "series_id", "created_from", "created_to",
        "limit", "cursor"}
    if any(name not in allowed or len(request.query_params.getlist(name)) != 1 for name in request.query_params):
        raise HTTPException(status_code=422, detail="学习证据查询不允许未知或重复参数。")
    try:
        return LearningEvidenceQuery(expected_workspace_id=expected_workspace_id,
            expected_actor_id=expected_actor_id, state=state, series_id=series_id, created_from=created_from,
            created_to=created_to, limit=limit, cursor=cursor)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="学习证据筛选必须确认有效的身份、状态和UTC时间边界。") from error


@router.get("/evidence-timeline")
def learning_evidence_timeline(container: WorkspaceServicesDep,
                               query: LearningEvidenceQuery = Depends(_query),
                               context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _service(container).timeline(context, query)
