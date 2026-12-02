"""Durable Job query, cancellation and SSE endpoints."""

from __future__ import annotations

import asyncio
import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from backend.api.adapters.job_status import JobProgressAccumulator, build_ai_summary_pipeline_payload, stage_progress_value
from backend.api.adapters.pipeline_status import build_pipeline_status_payload, load_pipeline_stage_results
from backend.api.dependencies import JobRepositoryDep, WorkspaceServicesDep, get_workspace_context
from backend.video_summary.infrastructure.rag.rag_models import rag_index_embedding_required_message
from backend.core.context import WorkspaceContext
from backend.core.jobs import job_snapshot_payload


router = APIRouter()


@router.get("/api/workspace/index/status")
def workspace_index_status(job_repository: JobRepositoryDep, services: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context), series_id: str | None = None):
    from backend.api.adapters.job_status import durable_status
    status = durable_status(job_repository, workspace_id=context.workspace_id,
        resource_id=context.workspace_id, operations=("refresh_rag_index",))
    try:
        health = services.inspect_agent_workspace_indexes(
            job_repository.index_refresh_plan(context.workspace_id), series_id=series_id)
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return {**status, **health}


@router.post("/api/workspace/index/refresh", status_code=202)
def refresh_workspace_index(job_repository: JobRepositoryDep, services: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context)):
    # A rebuild without the local embedding model can only fail; point the user at the download instead.
    if services.embedding_provider == "fastembed" and not services.rag_model_manager.is_downloaded("embedding"):
        raise HTTPException(status_code=409, detail=rag_index_embedding_required_message())
    job_repository.request_index_refresh(context.workspace_id)
    return {"status": "queued"}

_TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}


@router.get("/api/jobs")
def list_jobs(job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context),
              status: str | None = None, operation: str | None = None, offset: int = 0, limit: int = 50,
              scope: Literal["user", "workspace"] = "user", view: Literal["all", "active", "attention", "completed"] = "all"):
    try:
        result = job_repository.list_jobs(workspace_id=context.workspace_id, actor_id=context.actor_id,
                                          status=status, operation=operation, offset=offset, limit=limit,
                                          user_tasks=scope == "user", view=view)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    events = job_repository.latest_events([item.id for item in result["items"]], workspace_id=context.workspace_id, actor_id=context.actor_id)
    return {"total": result["total"], "items": [{**job_snapshot_payload(item), "latest_event": events.get(item.id)} for item in result["items"]]}


@router.get("/api/jobs/stats")
def job_statistics(job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context),
                   scope: Literal["user", "workspace"] = "user"):
    return {"by_status": job_repository.job_statistics(workspace_id=context.workspace_id, actor_id=context.actor_id, user_tasks=scope == "user")}


@router.get("/api/jobs/{job_id}")
def get_job(
    job_id: str,
    job_repository: JobRepositoryDep,
    services: WorkspaceServicesDep,
    context: WorkspaceContext = Depends(get_workspace_context),
) -> dict[str, object]:
    snapshot = job_repository.get(job_id, workspace_id=context.workspace_id, actor_id=context.actor_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="job not found")
    payload = job_snapshot_payload(snapshot)
    parent_event = job_repository.latest_events([job_id], workspace_id=context.workspace_id, actor_id=context.actor_id).get(job_id)
    payload["latest_event"] = parent_event
    if snapshot.operation == "generate_series_batch":
        children = job_repository.children(job_id, workspace_id=context.workspace_id)
        payload["children"] = [job_snapshot_payload(child) for child in children]
        payload["dispatch_complete"] = (snapshot.status in {"waiting_children", "succeeded"}
            or job_repository.series_batch_dispatch_complete(job_id, workspace_id=context.workspace_id))
        payload["batch_complete"] = snapshot.status in _TERMINAL_STATUSES and all(child.status in _TERMINAL_STATUSES for child in children)
    elif snapshot.operation == "generate_video_ai_summary":
        children = job_repository.children(job_id, workspace_id=context.workspace_id)
        child_events = job_repository.latest_events([child.id for child in children], workspace_id=context.workspace_id, actor_id=context.actor_id)
        payload["children"] = [{**job_snapshot_payload(child), "latest_event": child_events.get(child.id)} for child in children]
        cache_root = getattr(getattr(services, "linked_series_workspace", None), "cache_root", None)
        request_meta = job_repository.job_request_meta(job_id, workspace_id=context.workspace_id) if hasattr(job_repository, "job_request_meta") else None
        payload["pipeline"] = build_ai_summary_pipeline_payload(
            snapshot=snapshot,
            parent_event=parent_event,
            children=children,
            child_events=child_events,
            cache_root=cache_root,
            request_meta=request_meta,
        )
    elif snapshot.operation == "generate_video_ai_summary_pipeline":
        from backend.video_summary.generation.checkpoints import load_pipeline_state
        cache_root = getattr(getattr(services, "linked_series_workspace", None), "cache_root", None)
        request_meta = job_repository.job_request_meta(job_id, workspace_id=context.workspace_id) if hasattr(job_repository, "job_request_meta") else {}
        checkpoint_job_id = str(request_meta.get("checkpoint_job_id") or job_id)
        state = load_pipeline_state(cache_root, checkpoint_job_id)
        series_id = str(request_meta.get("series_id") or "")
        video_id = str(request_meta.get("video_id") or snapshot.resource_id)
        payload["pipeline"] = build_pipeline_status_payload(
            snapshot=snapshot,
            state=state,
            results=load_pipeline_stage_results(
                services,
                series_id=series_id,
                video_id=video_id,
                state=state,
                job_status=snapshot.status,
            ),
        )
        payload["pipeline"]["checkpoint_job_id"] = checkpoint_job_id
    return payload


@router.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str, job_repository: JobRepositoryDep, context: WorkspaceContext = Depends(get_workspace_context)) -> dict[str, object]:
    snapshot = job_repository.request_cancel(job_id, workspace_id=context.workspace_id, actor_id=context.actor_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="job not found")
    return job_snapshot_payload(snapshot)


@router.get("/api/jobs/{job_id}/events")
async def stream_job_events(
    job_id: str,
    job_repository: JobRepositoryDep,
    context: WorkspaceContext = Depends(get_workspace_context),
    after_sequence: int = 0,
) -> StreamingResponse:
    if after_sequence < 0:
        raise HTTPException(status_code=400, detail="after_sequence cannot be negative")
    if job_repository.get(job_id, workspace_id=context.workspace_id, actor_id=context.actor_id) is None:
        raise HTTPException(status_code=404, detail="job not found")

    async def event_stream():
        sequence = after_sequence
        initial_snapshot = job_repository.get(job_id, workspace_id=context.workspace_id, actor_id=context.actor_id)
        if initial_snapshot is None:
            return
        progress = JobProgressAccumulator(initial_snapshot.operation)
        if after_sequence:
            for previous_event in job_repository.events(job_id, after_sequence=0, workspace_id=context.workspace_id, actor_id=context.actor_id):
                if previous_event.sequence > after_sequence:
                    break
                progress.advance(previous_event.stage, previous_event.progress, previous_event.detail)
        while True:
            snapshot = job_repository.get(job_id, workspace_id=context.workspace_id, actor_id=context.actor_id)
            if snapshot is None:
                break
            events = job_repository.events(job_id, after_sequence=sequence, workspace_id=context.workspace_id, actor_id=context.actor_id)
            for event in events:
                sequence = event.sequence
                # Replaying a completed job's history must still show the
                # original progression; only its terminal event is 100%.
                completed_event = snapshot.status == "succeeded" and event.status == "succeeded"
                job_progress = progress.advance(
                    event.stage,
                    event.progress,
                    event.detail,
                    terminal=completed_event,
                )
                payload = {
                    "job_id": job_id,
                    "sequence": event.sequence,
                    "status": event.status,
                    "stage": event.stage,
                    "progress": event.progress,
                    "stage_progress": stage_progress_value(event.stage, event.progress, event.detail),
                    "job_progress": job_progress,
                    "detail": event.detail,
                    "occurred_at": event.occurred_at.isoformat(),
                    "started_at": event.started_at.timestamp() if event.started_at is not None else None,
                }
                yield f"id: {event.sequence}\nevent: progress\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
            # 先读任务状态再取事件，保证看到终态时也已读到同一事务里的完成事件。
            if snapshot.status in _TERMINAL_STATUSES:
                break
            await asyncio.sleep(0.25)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )

