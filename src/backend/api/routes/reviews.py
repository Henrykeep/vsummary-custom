from __future__ import annotations

from contextlib import contextmanager
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import JSONResponse

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.api.routes.practice import _public_errors
from backend.core.context import WorkspaceContext
from backend.video_summary.practice.review_contracts import AddReviewRequest, ReviewScopeChanged, ReviewVersionConflict, UpdateReviewRequest, verify_expected_review_scope


router = APIRouter(prefix="/api/reviews", tags=["learning-reviews"])


@contextmanager
def _review_errors():
    try:
        with _public_errors():
            yield
    except ReviewVersionConflict as error:
        raise HTTPException(status_code=409, detail={"code": "review_version_conflict", "message": str(error),
            "current": error.current}) from error
    except ReviewScopeChanged as error:
        raise HTTPException(status_code=403, detail={"code": "review_scope_changed", "message": str(error)}) from error


def _service(container):
    service = getattr(container, "review_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="复习队列尚未启用。")
    return service


@router.get("")
def list_reviews(container: WorkspaceServicesDep, view: Literal["queue", "weak", "retention"] = "queue",
                 series_id: str | None = None, set_id: UUID | None = None, due: Literal["all", "due", "upcoming"] = "all",
                 offset: int = Query(default=0, ge=0), limit: int = Query(default=30, ge=1, le=100),
                 context: WorkspaceContext = Depends(get_workspace_context)):
    with _review_errors():
        return _service(container).list_items(context, view=view, series_id=series_id,
            set_id=str(set_id) if set_id is not None else None, due=due, offset=offset, limit=limit)


@router.post("", status_code=201)
def add_review(request: AddReviewRequest, container: WorkspaceServicesDep,
               context: WorkspaceContext = Depends(get_workspace_context)):
    with _review_errors():
        return _service(container).add(context, request)


@router.patch("/{review_id}")
def schedule_review(review_id: UUID, request: UpdateReviewRequest, container: WorkspaceServicesDep,
                    context: WorkspaceContext = Depends(get_workspace_context)):
    with _review_errors():
        return _service(container).schedule(context, str(review_id), request)


@router.delete("/{review_id}", status_code=204)
def remove_review(review_id: UUID, container: WorkspaceServicesDep, expected_version: int = Query(ge=1),
                  expected_workspace_id: str | None = Query(default=None, min_length=1, max_length=26),
                  expected_actor_id: str | None = Query(default=None, min_length=1, max_length=128),
                  context: WorkspaceContext = Depends(get_workspace_context)):
    if (expected_workspace_id is None) != (expected_actor_id is None):
        raise HTTPException(status_code=422, detail="复习请求必须同时确认工作区与账号。")
    with _review_errors():
        verify_expected_review_scope(context, expected_workspace_id, expected_actor_id)
        _service(container).remove(context, str(review_id), expected_version=expected_version)
        if expected_workspace_id is not None:
            return JSONResponse(status_code=200, content={"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "id": str(review_id), "removed": True, "version": expected_version})
        return Response(status_code=204)
