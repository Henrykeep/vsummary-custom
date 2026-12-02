"""Sequential AI-summary artifact pipeline with cross-process resume.

One durable job owns three model-bound stages: AI summary, mindmap and
knowledge cards. Stage coordination is persisted next to the existing LLM
response checkpoints, so a worker restart or a retry in another process can
continue without repeating a stage that already succeeded.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
import re
import time
from typing import Any, Protocol

from backend.video_summary.generation.checkpoints import (
    load_pipeline_state,
    store_pipeline_state,
)
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError


PIPELINE_STAGE_ORDER = ("summary", "mindmap", "knowledge_cards")
PIPELINE_STAGE_LABELS = {
    "summary": "AI 概括",
    "mindmap": "思维导图",
    "knowledge_cards": "知识卡片",
}
PIPELINE_STAGE_WEIGHTS = {
    "summary": 60.0,
    "mindmap": 20.0,
    "knowledge_cards": 20.0,
}
PIPELINE_STAGE_STATUSES = {
    "pending", "running", "succeeded", "failed", "cancelled",
}
_COUNT_PATTERN = re.compile(r"(?<!\d)(\d+)\s*/\s*(\d+)(?!\d)")


class PipelineProgressReporter(Protocol):
    def update(self, stage: str, progress: float | None = None, detail: str | None = None) -> None: ...

    def raise_if_cancelled(self) -> None: ...


class StageProgress:
    """Progress adapter handed to one stage runner.

    It forwards observable progress to the durable Job events, and mirrors it
    into pipeline.json so status polling does not depend on replaying events.
    """

    def __init__(self, pipeline: "GenerateVideoAiSummaryPipeline", stage: str) -> None:
        self._pipeline = pipeline
        self._stage = stage

    def update(self, stage: str, progress: float | None = None, detail: str | None = None) -> None:
        del stage
        self._pipeline.update_stage_progress(
            self._stage,
            progress=progress,
            detail=detail,
        )
        self._pipeline.job_reporter.update(
            f"pipeline_{self._stage}",
            progress,
            detail,
        )

    def __call__(self, stage: str, detail: str, progress: float | None) -> None:
        """Adapter for ``bind_artifact_generation_progress`` callback order."""

        self.update(stage, progress, detail)

    def raise_if_cancelled(self) -> None:
        self._pipeline.job_reporter.raise_if_cancelled()

    def is_cancel_requested(self) -> bool:
        checker = getattr(self._pipeline.job_reporter, "is_cancel_requested", None)
        return bool(checker()) if callable(checker) else False

    def completed(self, detail: str | None = None) -> None:
        self.update("", 100.0, detail)

    def failed(self, message: str) -> None:
        self.update("", None, message)


SummaryRunner = Callable[[str, str, str, StageProgress], Awaitable[object | None]]
MindmapRunner = Callable[[str, str, StageProgress], Awaitable[object | None]]
KnowledgeCardsRunner = Callable[[str, str, StageProgress], Awaitable[object | None]]


class GenerateVideoAiSummaryPipeline:
    """Run and resume the three AI-summary artifacts in strict order."""

    def __init__(
        self,
        *,
        summary_runner: SummaryRunner,
        mindmap_runner: MindmapRunner,
        knowledge_cards_runner: KnowledgeCardsRunner,
        workspace: object,
        cache_root,
    ) -> None:
        self._summary_runner = summary_runner
        self._mindmap_runner = mindmap_runner
        self._knowledge_cards_runner = knowledge_cards_runner
        self._workspace = workspace
        self._cache_root = cache_root
        self._state: dict[str, Any] | None = None
        self._checkpoint_job_id: str | None = None
        self.job_reporter: PipelineProgressReporter | None = None

    async def run(
        self,
        series_id: str,
        video_id: str,
        *,
        template: str,
        checkpoint_job_id: str,
        reporter: PipelineProgressReporter,
        retry_stage: str | None = None,
        workspace_id: str | None = None,
    ) -> dict[str, Any]:
        if retry_stage is not None and retry_stage not in PIPELINE_STAGE_ORDER:
            raise ValueError(f"Unsupported pipeline stage '{retry_stage}'.")
        self.job_reporter = reporter
        self._checkpoint_job_id = checkpoint_job_id
        state = self._load_or_create_state(
            series_id=series_id,
            video_id=video_id,
            template=template,
            checkpoint_job_id=checkpoint_job_id,
            workspace_id=workspace_id,
        )
        self._state = state
        self._prepare_attempt(state, retry_stage=retry_stage)
        self._save()

        reporter.update("pipeline_started", 0.0, "AI 概括流水线已开始。")
        for stage_name in PIPELINE_STAGE_ORDER:
            stage = self._stage(state, stage_name)
            if stage["status"] == "succeeded":
                continue
            if retry_stage is not None:
                retry_index = PIPELINE_STAGE_ORDER.index(retry_stage)
                if PIPELINE_STAGE_ORDER.index(stage_name) < retry_index:
                    continue
            await self._run_stage(stage_name, series_id=series_id, video_id=video_id, template=template)

        state["current_stage"] = None
        state["completed_at"] = time.time()
        state["updated_at"] = state["completed_at"]
        self._save()
        reporter.update("pipeline_completed", 100.0, "AI 概括、思维导图和知识卡片均已生成。")
        return state

    def _load_or_create_state(
        self,
        *,
        series_id: str,
        video_id: str,
        template: str,
        checkpoint_job_id: str,
        workspace_id: str | None,
    ) -> dict[str, Any]:
        existing = load_pipeline_state(self._cache_root, checkpoint_job_id)
        if (
            isinstance(existing, dict)
            and existing.get("series_id") == series_id
            and existing.get("video_id") == video_id
            and existing.get("template") == template
            and (workspace_id is None or existing.get("workspace_id") in {None, workspace_id})
        ):
            return _copy_state(existing)
        return new_pipeline_state(
            workspace_id=workspace_id or "",
            series_id=series_id,
            video_id=video_id,
            template=template,
            checkpoint_job_id=checkpoint_job_id,
        )

    def _prepare_attempt(self, state: dict[str, Any], *, retry_stage: str | None) -> None:
        """Reset only stages that this attempt must execute.

        A previous process may have died while a stage was ``running``; that
        stage is resumed. Succeeded stages stay untouched. A requested retry
        additionally resets its target stage and any unfinished downstream
        stage, while preserving completed downstream results.
        """

        if retry_stage is not None:
            target = self._stage(state, retry_stage)
            if target["status"] == "succeeded":
                raise ValueError(f"阶段 {PIPELINE_STAGE_LABELS[retry_stage]} 已完成，无需重试。")
            target.update(_pending_stage())
            target_index = PIPELINE_STAGE_ORDER.index(retry_stage)
            for name in PIPELINE_STAGE_ORDER[target_index + 1:]:
                stage = self._stage(state, name)
                if stage["status"] != "succeeded":
                    stage.update(_pending_stage())
        for name in PIPELINE_STAGE_ORDER:
            stage = self._stage(state, name)
            if stage["status"] == "running":
                stage.update({
                    "status": "pending",
                    "progress": 0.0,
                    "detail": "上次执行中断，本次继续。",
                    "error": None,
                })
            elif stage["status"] not in PIPELINE_STAGE_STATUSES:
                stage.update(_pending_stage())
        state["attempt"] = int(state.get("attempt") or 0) + 1
        state["current_stage"] = _first_unfinished_stage(state)
        state["updated_at"] = time.time()

    async def _run_stage(
        self,
        stage_name: str,
        *,
        series_id: str,
        video_id: str,
        template: str,
    ) -> None:
        state = self._require_state()
        stage = self._stage(state, stage_name)
        stage.update({
            "status": "running",
            "progress": 1.0,
            "detail": f"正在生成{PIPELINE_STAGE_LABELS[stage_name]}。",
            "error": None,
            "started_at": time.time(),
            "finished_at": None,
        })
        state["current_stage"] = stage_name
        state["updated_at"] = time.time()
        self._save()
        progress = StageProgress(self, stage_name)
        self.job_reporter.update(f"pipeline_{stage_name}", 0.0, stage["detail"])
        try:
            if stage_name == "summary":
                result = await self._summary_runner(series_id, video_id, template, progress)
            elif stage_name == "mindmap":
                result = await self._mindmap_runner(series_id, video_id, progress)
            else:
                result = await self._knowledge_cards_runner(series_id, video_id, progress)
            if result is None:
                raise LookupError(f"{PIPELINE_STAGE_LABELS[stage_name]}生成缺少前置内容。")
        except GenerateCancelledError:
            self._finish_stage(stage_name, status="cancelled", error="任务已取消。")
            raise
        except asyncio.CancelledError:
            self._finish_stage(stage_name, status="cancelled", error="任务被中断，可稍后重试。")
            raise
        except Exception as error:
            self._finish_stage(stage_name, status="failed", error=_public_error_text(error))
            raise
        self._finish_stage(
            stage_name,
            status="succeeded",
            result=self._result_descriptor(stage_name, result),
        )
        self.job_reporter.update(
            f"pipeline_{stage_name}_completed",
            100.0,
            f"{PIPELINE_STAGE_LABELS[stage_name]}已完成。",
        )

    def _finish_stage(
        self,
        stage_name: str,
        *,
        status: str,
        error: str | None = None,
        result: dict[str, Any] | None = None,
    ) -> None:
        state = self._require_state()
        stage = self._stage(state, stage_name)
        stage.update({
            "status": status,
            "progress": 100.0 if status == "succeeded" else max(1.0, float(stage.get("progress") or 0.0)),
            "detail": (
                f"{PIPELINE_STAGE_LABELS[stage_name]}已完成。"
                if status == "succeeded"
                else (error or f"{PIPELINE_STAGE_LABELS[stage_name]}未完成。")
            ),
            "error": error,
            "finished_at": time.time(),
        })
        if result is not None:
            stage["result"] = result
        state["current_stage"] = _first_unfinished_stage(state)
        state["updated_at"] = time.time()
        self._save()

    def update_stage_progress(
        self,
        stage_name: str,
        *,
        progress: float | None = None,
        detail: str | None = None,
    ) -> None:
        state = self._require_state()
        stage = self._stage(state, stage_name)
        if stage["status"] in {"succeeded", "failed", "cancelled"}:
            return
        value = _progress_value(progress, detail)
        if value is not None:
            stage["progress"] = max(float(stage.get("progress") or 0.0), min(99.0, value))
        elif detail:
            stage["progress"] = min(95.0, max(1.0, float(stage.get("progress") or 0.0) + 1.0))
        if detail:
            stage["detail"] = detail.strip()
        state["updated_at"] = time.time()
        self._save()

    def _result_descriptor(self, stage_name: str, result: object) -> dict[str, Any]:
        if stage_name == "summary":
            return {
                "title": str(getattr(result, "title", "") or ""),
                "updated_at": str(getattr(result, "updated_at", "") or ""),
            }
        if stage_name == "mindmap":
            mindmap = getattr(result, "mindmap", None)
            return {
                "title": str(getattr(result, "title", "") or ""),
                "node_count": _mindmap_node_count(mindmap) if isinstance(mindmap, dict) else 0,
            }
        cards = getattr(result, "cards", None)
        return {
            "title": str(getattr(result, "title", "") or ""),
            "card_count": len(cards) if isinstance(cards, list) else 0,
        }

    def _stage(self, state: dict[str, Any], name: str) -> dict[str, Any]:
        stages = state.get("stages")
        if not isinstance(stages, dict):
            raise ValueError("pipeline state has no stages")
        stage = stages.get(name)
        if not isinstance(stage, dict):
            raise ValueError(f"pipeline state has no stage '{name}'")
        return stage

    def _require_state(self) -> dict[str, Any]:
        if self._state is None:
            raise RuntimeError("pipeline state is not initialized")
        return self._state

    def _save(self) -> None:
        if self._state is None or self._checkpoint_job_id is None:
            return
        self._state["updated_at"] = time.time()
        self._state["overall_progress"] = pipeline_overall_progress(self._state)
        store_pipeline_state(self._cache_root, self._checkpoint_job_id, self._state)


def new_pipeline_state(
    *,
    workspace_id: str,
    series_id: str,
    video_id: str,
    template: str,
    checkpoint_job_id: str,
) -> dict[str, Any]:
    now = time.time()
    return {
        "version": 1,
        "pipeline": "ai_summary",
        "workspace_id": workspace_id,
        "series_id": series_id,
        "video_id": video_id,
        "template": template,
        "checkpoint_job_id": checkpoint_job_id,
        "created_at": now,
        "updated_at": now,
        "attempt": 0,
        "current_stage": "summary",
        "overall_progress": 0.0,
        "stages": {name: _pending_stage() for name in PIPELINE_STAGE_ORDER},
    }


def pipeline_overall_progress(state: dict[str, Any]) -> float:
    stages = state.get("stages")
    if not isinstance(stages, dict):
        return 0.0
    total = 0.0
    for name, weight in PIPELINE_STAGE_WEIGHTS.items():
        stage = stages.get(name) or {}
        status = stage.get("status")
        value = 100.0 if status == "succeeded" else float(stage.get("progress") or 0.0)
        total += max(0.0, min(100.0, value)) * weight
    return round(total / 100.0, 2)


def _pending_stage() -> dict[str, Any]:
    return {
        "status": "pending",
        "progress": 0.0,
        "detail": "",
        "error": None,
        "started_at": None,
        "finished_at": None,
        "result": None,
    }


def _copy_state(state: dict[str, Any]) -> dict[str, Any]:
    import copy

    return copy.deepcopy(state)


def _first_unfinished_stage(state: dict[str, Any]) -> str | None:
    stages = state.get("stages") or {}
    for name in PIPELINE_STAGE_ORDER:
        stage = stages.get(name) or {}
        if stage.get("status") != "succeeded":
            return name
    return None


def _progress_value(progress: float | None, detail: str | None) -> float | None:
    if isinstance(progress, (int, float)) and not isinstance(progress, bool):
        value = float(progress)
        if value == value and 0 <= value <= 100:
            return value
    if isinstance(detail, str):
        matches = _COUNT_PATTERN.findall(detail)
        if matches:
            done, total = (int(part) for part in matches[-1])
            if total > 0:
                return min(100.0, max(0.0, done / total * 100.0))
    return None


def _public_error_text(error: BaseException) -> str:
    message = str(error).strip()
    return message or "生成失败，请稍后重试。"


def _mindmap_node_count(payload: dict[str, Any]) -> int:
    nodes = payload.get("nodes")
    if isinstance(nodes, list):
        return len(nodes)
    root = payload.get("root")
    if not isinstance(root, dict) and isinstance(payload.get("children"), list):
        root = payload
    if not isinstance(root, dict):
        return 1 if payload else 0

    def walk(node: dict[str, Any]) -> int:
        children = node.get("children")
        return 1 + sum(walk(child) for child in children if isinstance(child, dict)) if isinstance(children, list) else 1

    return walk(root)
