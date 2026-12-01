"""Local-only storage inspection; cleanup never accepts client filesystem paths."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.api.dependencies import JobRepositoryDep, WorkspaceServicesDep
from backend.api.di.container import ApiContainerDep
from backend.local.storage import apply_cleanup, inspect_storage, preview_cleanup


router = APIRouter()


class CleanupRequest(BaseModel):
    token: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirm: bool


@router.get("/api/storage")
def get_storage(container: ApiContainerDep, services: WorkspaceServicesDep):
    return inspect_storage(container.root_dir, services.linked_series_workspace)


@router.get("/api/storage/cleanup-preview")
def get_cleanup_preview(services: WorkspaceServicesDep):
    return preview_cleanup(services.linked_series_workspace.cache_root)


@router.post("/api/storage/cleanup")
def clean_storage(request: CleanupRequest, services: WorkspaceServicesDep, repository: JobRepositoryDep):
    if not request.confirm:
        raise HTTPException(status_code=400, detail="必须明确确认缓存清理。")
    statistics = repository.job_statistics(workspace_id=services.workspace_id, user_tasks=False)
    if any(statistics.get(status, 0) for status in ("queued", "running", "retrying", "cancelling", "waiting_children")):
        raise HTTPException(status_code=409, detail="有任务正在进行或排队，请结束后再清理。")
    try:
        return apply_cleanup(services.linked_series_workspace.cache_root, request.token)
    except (OSError, ValueError) as error:
        raise HTTPException(status_code=409, detail="缓存清单或文件状态已改变，请重新预览后再试。") from error
