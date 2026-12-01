from __future__ import annotations

from contextlib import contextmanager
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.practice.contracts import PracticeAttemptRequest, PracticeGenerationRequest, PracticeVariantRequest


router = APIRouter(prefix="/api/videos/{series_id}/{video_id}/practice", tags=["learning-practice"])


@contextmanager
def _public_errors():
    try:
        yield
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到视频、练习或作答记录。") from error
    except ControlPlaneConflictError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail="请求与另一项提交冲突，请刷新学习检验记录后再操作。") from error
    except (UserVisibleError, ValueError) as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


def _repository(container):
    if container.practice_service is None:
        raise HTTPException(status_code=503, detail="学习检验尚未启用。")
    return container.practice_service.repository


def _verify_index_scope(request, context, expected_workspace_id, expected_actor_id):
    owner_fields = ("expected_workspace_id", "expected_actor_id")
    if any(len(request.query_params.getlist(field)) > 1 for field in owner_fields):
        raise HTTPException(status_code=422, detail="练习读取请求不能重复确认工作区或账号。")
    if (expected_workspace_id is None) != (expected_actor_id is None):
        raise HTTPException(status_code=422, detail="练习读取请求必须同时确认工作区与账号。")
    if expected_workspace_id is None:
        return
    if any(value != value.strip() or any(ord(character) < 32 or ord(character) == 127 for character in value)
            for value in (expected_workspace_id, expected_actor_id)):
        raise HTTPException(status_code=422, detail="练习读取请求的工作区与账号不能包含空白边界或控制字符。")
    if expected_workspace_id != context.workspace_id or expected_actor_id != context.actor_id:
        raise HTTPException(status_code=409, detail={"code": "practice_scope_changed",
            "message": "账号或工作区已变化，请重新确认身份后读取练习记录。"})


@router.get("")
def list_practice(series_id: str, video_id: str, request: Request, container: WorkspaceServicesDep,
                  expected_workspace_id: str | None = Query(default=None, min_length=1, max_length=26),
                  expected_actor_id: str | None = Query(default=None, min_length=1, max_length=128),
                  context: WorkspaceContext = Depends(get_workspace_context)):
    _verify_index_scope(request, context, expected_workspace_id, expected_actor_id)
    with _public_errors():
        return _repository(container).list_sets(context, series_id, video_id)


@router.post("/generate")
def generate_practice(series_id: str, video_id: str, request: PracticeGenerationRequest,
                      container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return JSONResponse(status_code=202, content=_repository(container).submit_generation(context, series_id, video_id, request))


@router.get("/requests/{request_id}")
def lookup_practice_request(series_id: str, video_id: str, request_id: UUID,
                            kind: Literal["generate", "grade"], container: WorkspaceServicesDep,
                            context: WorkspaceContext = Depends(get_workspace_context)):
    try:
        return _repository(container).lookup_request(context, series_id, video_id, str(request_id), kind=kind)
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到已提交的练习请求。") from error


@router.post("/variants")
def generate_practice_variants(series_id: str, video_id: str, request: PracticeVariantRequest,
                               container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return JSONResponse(status_code=202, content=_repository(container).submit_variant_generation(context, series_id, video_id, request))


@router.get("/{set_id}")
def get_practice(series_id: str, video_id: str, set_id: UUID, container: WorkspaceServicesDep,
                 context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).get_set(context, series_id, video_id, str(set_id))


@router.post("/{set_id}/attempts")
def submit_practice_answers(series_id: str, video_id: str, set_id: UUID, request: PracticeAttemptRequest,
                            container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return JSONResponse(status_code=202, content=_repository(container).submit_attempt(context, series_id, video_id, str(set_id), request))


@router.get("/{set_id}/review-focus")
def get_practice_review_focus(series_id: str, video_id: str, set_id: UUID, attempt_id: UUID,
                              container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).get_review_focus(context, series_id, video_id, str(set_id), str(attempt_id))


@router.get("/{set_id}/attempts/{attempt_id}")
def get_practice_attempt(series_id: str, video_id: str, set_id: UUID, attempt_id: UUID,
                         container: WorkspaceServicesDep, context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        return _repository(container).get_attempt(context, series_id, video_id, str(set_id), str(attempt_id))


@router.delete("/{set_id}", status_code=204)
def delete_practice(series_id: str, video_id: str, set_id: UUID, container: WorkspaceServicesDep,
                    context: WorkspaceContext = Depends(get_workspace_context)):
    with _public_errors():
        _repository(container).delete_set(context, series_id, video_id, str(set_id))
    return Response(status_code=204)
