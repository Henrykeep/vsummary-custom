from __future__ import annotations

from contextlib import contextmanager
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import ValidationError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.practice.issue_contracts import AppendPracticeIssueEventRequest, CreatePracticeIssueRequest, IssueCollectionState, IssueTarget, PracticeIssueBinding, PracticeIssueCollectionQuery, PracticeIssueCursorInvalid, PracticeIssueScopeChanged, PracticeIssueVersionConflict


router = APIRouter(prefix="/api/videos/{series_id}/{video_id}/practice/{set_id}/issues", tags=["practice-issues"])
collection_router = APIRouter(prefix="/api/practice/issues", tags=["practice-issues"])


@contextmanager
def _public_errors():
    try:
        yield
    except PracticeIssueCursorInvalid as error:
        raise HTTPException(status_code=409, detail={"code": "practice_issue_cursor_invalid", "message": str(error)}) from error
    except PracticeIssueScopeChanged as error:
        raise HTTPException(status_code=409, detail={"code": "practice_issue_scope_changed", "message": str(error)}) from error
    except PracticeIssueVersionConflict as error:
        raise HTTPException(status_code=409, detail={"code": "practice_issue_version_conflict", "message": str(error), "current": error.current}) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到题目、作答或本人核对记录。") from error
    except ControlPlaneConflictError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def _repository(container):
    service = getattr(container, "practice_issue_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="本人核对记录尚未启用。")
    return service.repository


def _binding(expected_workspace_id: str = Query(min_length=1, max_length=26),
             expected_actor_id: str = Query(min_length=1, max_length=128),
             question_id: UUID = Query(), source_version: int = Query(ge=1), attempt_id: str | None = Query(default=None)):
    try:
        return PracticeIssueBinding(expected_workspace_id=expected_workspace_id, expected_actor_id=expected_actor_id,
            question_id=question_id, source_version=source_version, attempt_id=attempt_id.strip() or None if attempt_id is not None else None)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="核对记录查询必须确认有效的工作区、账号和题目身份。") from error


def _collection_query(request: Request, expected_workspace_id: str = Query(min_length=1, max_length=26),
                      expected_actor_id: str = Query(min_length=1, max_length=128),
                      state: IssueCollectionState = Query(default="pending"),
                      series_id: str | None = Query(default=None, min_length=1, max_length=26),
                      target: IssueTarget | None = Query(default=None), created_from: str | None = Query(default=None),
                      created_to: str | None = Query(default=None), limit: int = Query(default=20, ge=1, le=50),
                      cursor: str | None = Query(default=None)):
    allowed = {"expected_workspace_id", "expected_actor_id", "state", "series_id", "target",
        "created_from", "created_to", "limit", "cursor"}
    if any(name not in allowed or len(request.query_params.getlist(name)) != 1 for name in request.query_params):
        raise HTTPException(status_code=422, detail="核对列表查询不允许未知或重复参数。")
    try:
        return PracticeIssueCollectionQuery(expected_workspace_id=expected_workspace_id,
            expected_actor_id=expected_actor_id, state=state, series_id=series_id, target=target,
            created_from=created_from, created_to=created_to, limit=limit, cursor=cursor)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="核对列表筛选必须确认有效的身份、状态和UTC时间边界。") from error


@collection_router.get("")
def list_issue_collection(container: WorkspaceServicesDep,
                          query: PracticeIssueCollectionQuery = Depends(_collection_query),
                          context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).list_collection(context, query)


@router.get("")
def list_issues(series_id: str, video_id: str, set_id: UUID, container: WorkspaceServicesDep,
                binding: PracticeIssueBinding = Depends(_binding), context: WorkspaceContext = Depends(get_workspace_context),
                offset: int = Query(default=0, ge=0), limit: int = Query(default=20, ge=1, le=50)):
    with _public_errors():
        return _repository(container).list_issues(context, series_id, video_id, str(set_id), binding, offset=offset, limit=limit)


@router.post("", status_code=201)
def create_issue(series_id: str, video_id: str, set_id: UUID, request: CreatePracticeIssueRequest,
                 container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).create_issue(context, series_id, video_id, str(set_id), request)


@router.get("/requests/{request_id}")
def lookup_request(series_id: str, video_id: str, set_id: UUID, request_id: UUID, container: WorkspaceServicesDep,
                   operation: Literal["create", "comment", "confirm", "dismiss", "reopen"],
                   binding: PracticeIssueBinding = Depends(_binding), issue_id: UUID | None = Query(default=None),
                   context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).lookup_request(context, series_id, video_id, str(set_id), binding, request_id,
            operation=operation, issue_id=issue_id)


@router.get("/{issue_id}")
def get_issue(series_id: str, video_id: str, set_id: UUID, issue_id: UUID, container: WorkspaceServicesDep,
              binding: PracticeIssueBinding = Depends(_binding), context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).get_issue(context, series_id, video_id, str(set_id), binding, issue_id)


@router.post("/{issue_id}/events")
def append_event(series_id: str, video_id: str, set_id: UUID, issue_id: UUID, request: AppendPracticeIssueEventRequest,
                 container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).append_event(context, series_id, video_id, str(set_id), issue_id, request)
