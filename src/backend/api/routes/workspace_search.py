from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import ValidationError

from backend.api.dependencies import WorkspaceServicesDep, get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.search.contracts import (
    WorkspaceSearchPage, WorkspaceSearchQuery, WorkspaceSearchSourcePreview, WorkspaceSearchSourcePreviewRequest,
)


router = APIRouter(tags=["workspace-search"])


@router.get("/api/workspace/search", response_model=WorkspaceSearchPage)
def search_workspace(
    container: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context),
    query: str = Query(default="", alias="q", max_length=512),
    page: int = Query(default=1, ge=1, le=100000),
    page_size: int = Query(default=20, ge=1, le=50),
):
    service = getattr(container, "search_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="全文检索暂不可用，请稍后重试。")
    try:
        request = WorkspaceSearchQuery(query=query, page=page, page_size=page_size)
    except ValidationError as error:
        raise HTTPException(status_code=422, detail="查询最多512字、8个关键词，每个关键词最多128字。") from error
    try:
        return service.search(context, request)
    except LookupError as error:
        raise HTTPException(status_code=404, detail="未找到当前可检索的课程空间。") from error


@router.post("/api/workspace/search/source-preview", response_model=WorkspaceSearchSourcePreview)
def search_source_preview(
    request: WorkspaceSearchSourcePreviewRequest,
    container: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context),
):
    service = getattr(container, "search_service", None)
    if service is None or not callable(getattr(service, "source_preview", None)):
        raise HTTPException(status_code=503, detail="保存原文片段暂不可读取，请稍后重试。")
    try:
        return service.source_preview(context, request)
    except LookupError as error:
        raise HTTPException(status_code=404, detail="该保存原文已删除、未发布或不属于当前课程空间。") from error
