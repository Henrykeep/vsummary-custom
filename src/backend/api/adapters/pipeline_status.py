"""Unified polling payload for the sequential AI-summary pipeline."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from backend.video_summary.library.usecases.ai_summary_pipeline import (
    PIPELINE_STAGE_LABELS,
    PIPELINE_STAGE_ORDER,
    PIPELINE_STAGE_WEIGHTS,
)


_JOB_ACTIVE_STATUSES = {"queued", "retrying", "running", "cancelling", "waiting_children"}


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
