"""Unified polling payload for the sequential AI-summary pipeline."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from backend.api.schemas.responses import VideoAiSummaryResponse, VideoKnowledgeCardsResponse
from backend.video_summary.library.usecases.ai_summary_pipeline import (
    PIPELINE_STAGE_LABELS,
    PIPELINE_STAGE_ORDER,
    PIPELINE_STAGE_WEIGHTS,
)


_JOB_ACTIVE_STATUSES = {"queued", "retrying", "running", "cancelling", "waiting_children"}


def load_pipeline_stage_results(
    container,
    *,
    series_id: str,
    video_id: str,
    state: dict[str, Any] | None,
    job_status: str,
) -> dict[str, Any]:
    """Load the same completed artifacts used by the pipeline status endpoint.

    Both the video status route and the durable job route must call this helper
    so a completed stage can never have different meanings at the two entries.
    """

    stages = (state or {}).get("stages") if isinstance(state, dict) else None

    def stage_succeeded(name: str) -> bool:
        if job_status == "succeeded":
            return True
        return bool(
            isinstance(stages, dict)
            and isinstance(stages.get(name), dict)
            and stages[name].get("status") == "succeeded"
        )

    results: dict[str, Any] = {"summary": None, "mindmap": None, "knowledge_cards": None}
    if stage_succeeded("summary"):
        use_case = getattr(container, "get_video_ai_summary", None)
        summary = use_case.run(series_id, video_id) if use_case is not None else None
        if summary is not None:
            results["summary"] = VideoAiSummaryResponse.from_model(summary).model_dump(mode="json")
    if stage_succeeded("mindmap"):
        use_case = getattr(container, "get_video_mindmap", None)
        mindmap = use_case.run(series_id, video_id) if use_case is not None else None
        if mindmap is not None:
            results["mindmap"] = {
                "series_id": mindmap.series_id,
                "video_id": mindmap.video_id,
                "title": mindmap.title,
                "mindmap": mindmap.mindmap,
            }
    if stage_succeeded("knowledge_cards"):
        use_case = getattr(container, "get_video_cards", None)
        cards = use_case.run(series_id, video_id) if use_case is not None else None
        if cards is not None:
            results["knowledge_cards"] = VideoKnowledgeCardsResponse.from_model(cards).model_dump(mode="json")
    return results


def build_pipeline_status_payload(
    *,
    snapshot,
    state: dict[str, Any] | None,
    results: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Merge durable job status, pipeline.json and produced artifact results."""

    results = results or {}
    job_status = str(snapshot.status)
    stored_stages = (state or {}).get("stages") if isinstance(state, dict) else None
    stored_stages = stored_stages if isinstance(stored_stages, dict) else {}
    stages: dict[str, Any] = {}
    succeeded_count = 0
    failed_count = 0
    for name in PIPELINE_STAGE_ORDER:
        stored = stored_stages.get(name) if isinstance(stored_stages.get(name), dict) else {}
        status = str(stored.get("status") or "pending")
        progress = _number(stored.get("progress"), default=0.0)
        error = stored.get("error") if isinstance(stored.get("error"), str) else None
        detail = str(stored.get("detail") or "")
        if job_status == "succeeded":
            status, progress, error = "succeeded", 100.0, None
        elif job_status in {"failed", "cancelled"} and status == "running":
            status = job_status
            error = error or snapshot.failure_detail
        if status == "succeeded":
            succeeded_count += 1
            progress = 100.0
        elif status == "failed":
            failed_count += 1
        stages[name] = {
            "id": name,
            "label": PIPELINE_STAGE_LABELS[name],
            "status": status,
            "progress": round(progress, 2),
            "detail": detail,
            "error": error,
            "result": results.get(name),
            "started_at": _iso_timestamp(stored.get("started_at")),
            "finished_at": _iso_timestamp(stored.get("finished_at")),
        }

    current_stage = _current_stage(snapshot, state, stages)
    overall = 100.0 if job_status == "succeeded" else _overall_progress(stages)
    if job_status in {"failed", "cancelled"}:
        overall = min(overall, 99.0)
    complete = job_status == "succeeded" or all(
        stage["status"] in {"succeeded", "failed", "cancelled"}
        for stage in stages.values()
    )
    if job_status in {"failed", "cancelled"} and succeeded_count:
        public_status = "partial"
    else:
        public_status = job_status
    return {
        "job_id": snapshot.id,
        "status": public_status,
        "job_status": job_status,
        "template": (state or {}).get("template") if isinstance(state, dict) else None,
        "current_stage": current_stage,
        "progress": round(overall, 2),
        "complete": complete,
        "attempt_count": getattr(snapshot, "attempt_count", None),
        "has_failed_stage": failed_count > 0 or job_status == "failed",
        "completed_stages": succeeded_count,
        "total_stages": len(PIPELINE_STAGE_ORDER),
        "stages": stages,
        "results": results,
        "error": snapshot.failure_detail if job_status == "failed" else None,
    }


def _current_stage(snapshot, state: dict[str, Any] | None, stages: dict[str, Any]) -> str | None:
    if snapshot.status == "succeeded":
        return None
    if isinstance(state, dict) and isinstance(state.get("current_stage"), str):
        candidate = state["current_stage"]
        if candidate in stages:
            return candidate
    for name in PIPELINE_STAGE_ORDER:
        if stages[name]["status"] in {"running", "failed", "cancelled"}:
            return name
    for name in PIPELINE_STAGE_ORDER:
        if stages[name]["status"] != "succeeded":
            return name
    return None


def _overall_progress(stages: dict[str, Any]) -> float:
    total = 0.0
    for name, weight in PIPELINE_STAGE_WEIGHTS.items():
        stage = stages.get(name) or {}
        value = 100.0 if stage.get("status") == "succeeded" else _number(stage.get("progress"), default=0.0)
        total += max(0.0, min(100.0, value)) * weight
    return total / 100.0


def _number(value: Any, *, default: float) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        number = float(value)
        if number == number:
            return number
    return default


def _iso_timestamp(value: Any) -> str | None:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return None
    try:
        return datetime.fromtimestamp(float(value), tz=timezone.utc).isoformat()
    except (OverflowError, OSError, ValueError):
        return None
