"""基于 LiteLLM 的视频 AI 笔记生成器。"""

from __future__ import annotations

from backend.core.preferences import preference_cache_key
from backend.video_summary.infrastructure.config.user_preferences import load_effective_settings

from dataclasses import asdict, replace
from collections.abc import Generator
import asyncio
import math
from pathlib import Path
from threading import Lock
from typing import Literal

from pydantic import BaseModel, ValidationError

from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt, build_ai_note_part_prompt, build_ai_note_visual_prompt
from backend.video_summary.infrastructure.llm.note_generation_progress import report_note_generation_progress
from backend.video_summary.infrastructure.llm.note_quality_review import NoteQualityReviewer
from backend.video_summary.infrastructure.llm.note_checkpoint_compat import (
    R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT,
    R27_R26_COMPATIBLE_SEMANTIC_VERSION,
)
from backend.core.errors import UserVisibleError
from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.litellm_gateway import (
    LLMFirstChunkTimeoutError,
    LLMFirstContentTimeoutError,
    StructuredStreamPhaseCallback,
)
from backend.shared.llm.usage import LlmUsageCategory, LlmUsageRecorder
from backend.shared.llm.diagnostics import log_llm_event
from backend.video_summary.infrastructure.config.settings import ensure_settings_file
from backend.video_summary.infrastructure.video_summary_runtime import build_litellm_completion_gateway
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    AiSummaryVisualEvidenceDTO,
    VideoAiNoteVisualContextDTO,
    VideoSummaryDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.generation.checkpoints import checkpoint_enabled, checkpoint_identity, file_digest, implementation_fingerprint, load_checkpoint, store_checkpoint, store_checkpoint_progress
from backend.video_summary.generation.prompts.summary import split_text_to_fit

from backend.video_summary.infrastructure.llm.note_support import (
    NOTE_TEMPERATURE,
    AiNoteImageFactsPayload,
    AiNoteVisualPayload,
    AiSummaryCitationPayload,
    AiSummaryEvidencePayload,
    AiSummaryPayload,
    _NoteRequest,
    _NoteSource,
    _VisualBatchPlan,
    _VisualInput,
    _build_ai_summary_citations,
    _build_outline_text,
    _citation_is_verified,
    _demote_note_headings,
    _drop_unverified_citations,
    _drop_unverified_visual_citations,
    _exact_visual_time,
    _extract_summary_text,
    _finalize_ai_summary_images,
    _format_timestamp,
    _frame_times,
    _illustrate_verified_visual_paragraphs,
    _image_token_estimate,
    _merge_note_parts,
    _note_checkpoint_payload,
    _note_from_checkpoint,
    _note_is_obviously_thin,
    _note_part_result,
    _note_request_serialized_bytes,
    _note_request_tokens,
    _note_steps_checkpoint,
    _note_steps_from_checkpoint,
    _note_time_label,
    _prepare_note_part_for_merge,
    _prepare_visual_input,
    _render_note_sources,
    _repair_flattened_note_markdown,
    _require_note_body,
    _require_verified_citations,
    _resolve_transcript_segment,
    _resolve_visual_evidence,
    _resolve_visual_evidence_timestamp,
    _specific_visual_uncertainty,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
    _validate_cached_note_citations,
    _validated_note_from_checkpoint,
    _validated_visual_evidence,
    _visual_payload_is_degraded,
)


# A large context window must not turn a short source into one unusually large
# multimodal request. These are hard application budgets in addition to the
# model-window check; one-image batches still must satisfy every limit.
MODEL_INPUT_MAX_IMAGES_PER_REQUEST = 2
MODEL_INPUT_MAX_ESTIMATED_TOKENS_PER_REQUEST = 24_000
MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST = 3 * 1024 * 1024
MODEL_INPUT_MAX_BASE64_BYTES_PER_REQUEST = 4 * 1024 * 1024
MODEL_INPUT_MAX_SERIALIZED_BYTES_PER_REQUEST = 5 * 1024 * 1024

# Vision extraction is a bounded JSON step. An upstream proxy can otherwise
# keep the TCP stream open for the whole 10-minute call while sending nothing.
# Split a multi-image request into single-image requests after this quiet
# period so one stalled grid cannot discard the complete visual batch.
VISUAL_BATCH_FIRST_CHUNK_TIMEOUT_SECONDS = 180.0
NOTE_CONTENT_HEDGE_AFTER_SECONDS = 180.0
NOTE_CONTENT_HEDGE_MAX_SECONDS = 180.0
NOTE_HEDGE_REAP_TIMEOUT_SECONDS = 1.0
VISUAL_SINGLE_TIMEOUT_UNCERTAINTY = (
    "画面读取超时，本图未作为讲义、引用或截图依据；"
    "其余完整字幕和已识别画面继续生成。"
)
NOTE_CHECKPOINT_SEMANTIC_VERSION = 3

# r26 stored completed visual steps under a fingerprint that included the
# transport implementation. The watchdog only changes error recovery, so those
# already validated model responses remain compatible with this release.
R26_IMPLEMENTATION_FINGERPRINT = (
    "c3131b639e74380f531ca434d62db76d7e6f264ef59be642c94398599014d860"
)
# The legacy fingerprint may only be offered while every semantic input and
# rendering source is still byte-for-byte the r26 version. Otherwise a later
# prompt/schema change could accidentally re-admit an obsolete r26 response.
R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT = (
    "46d439a9a4b902966acf2a8a5327f0db1a268d0877124e2f4e7904111dd5a1d0"
)
VISUAL_FRAGMENT_CHECKPOINT_STAGE = "ai-summary-visual-fragments"


def _advance_workflow(workflow) -> tuple[bool, object]:
    """Advance one workflow step without leaking StopIteration through a Future."""
    try:
        return False, next(workflow)
    except StopIteration as completed:
        return True, completed.value


class LiteLLMNoteGenerator:
    """把已有视频转写整理为一篇 Markdown 笔记。"""

    def __init__(self, gateway: LiteLLMCompletionGateway, *, context_window_tokens: int = 1_000_000,
                 reserved_output_tokens: int = 20_000, review_enabled: bool = False,
                 review_thin_notes: bool = False,
                 content_hedge_after_seconds: float | None = NOTE_CONTENT_HEDGE_AFTER_SECONDS) -> None:
        if content_hedge_after_seconds is not None:
            if (
                isinstance(content_hedge_after_seconds, bool)
                or not isinstance(content_hedge_after_seconds, (int, float))
                or not math.isfinite(content_hedge_after_seconds)
                or not 0 <= content_hedge_after_seconds <= NOTE_CONTENT_HEDGE_MAX_SECONDS
            ):
                raise ValueError(
                    "content_hedge_after_seconds must be finite and between "
                    "0 and 180 seconds"
                )
            content_hedge_after_seconds = float(content_hedge_after_seconds)
        self._gateway = gateway
        self._context_window_tokens = context_window_tokens
        self._reserved_output_tokens = reserved_output_tokens
        self._review_enabled = review_enabled
        self._review_thin_notes = review_thin_notes
        self._content_hedge_after_seconds = content_hedge_after_seconds
        # A running process must keep the code/manifest it started with. Reading
        # source files again on every retry lets a concurrently deployed or
        # developed workspace invalidate checkpoints that are still safe to use.
        self._semantic_implementation_snapshot = (
            self._semantic_implementation_fingerprints()
        )

    def run_ai_summary(self, **kwargs) -> GeneratedVideoAiNoteDTO:
        workflow = self._ai_summary_requests(**kwargs)
        messages = next(workflow)
        while True:
            if isinstance(messages, _VisualBatchPlan):
                payloads = tuple(
                    self._complete_note_request(request)
                    for request in messages.requests
                )
                try:
                    messages = workflow.send(payloads)
                except StopIteration as completed:
                    return completed.value
                continue
            request = (
                messages
                if isinstance(messages, _NoteRequest)
                else _NoteRequest(messages, AiSummaryPayload)
            )
            payload = self._complete_note_request(request)
            try:
                messages = workflow.send(payload)
            except StopIteration as completed:
                return completed.value

    def _complete_note_request(self, request: _NoteRequest) -> BaseModel:
        try:
            return self._gateway.complete_structured(
                request.messages,
                response_model=request.response_model,
                temperature=request.temperature,
                request_validator=self._request_validator(request.image_tokens),
                **(
                    {"timeout": request.timeout, "retries": request.retries}
                    if request.timeout is not None
                    else {}
                ),
            )
        except TimeoutError as error:
            if request.timeout is not None:
                raise UserVisibleError(
                    "ai_note_review_timeout",
                    "笔记完整性复核超时，未覆盖已有笔记。可稍后重试或检查模型服务。",
                ) from error
            raise

    async def arun_ai_summary(self, **kwargs) -> GeneratedVideoAiNoteDTO:
        await asyncio.sleep(0)
        checkpoint_identities = (
            self._checkpoint_identities(kwargs) if checkpoint_enabled() else ()
        )
        identity = checkpoint_identities[0] if checkpoint_identities else None
        cached = (
            load_checkpoint("ai-summary", checkpoint_identities)
            if checkpoint_identities
            else None
        )
        if cached is not None:
            try:
                note = _validated_note_from_checkpoint(cached, kwargs)
                if identity is not None:
                    store_checkpoint("ai-summary", identity, cached)
                return note
            except (KeyError, ValueError, TypeError, UserVisibleError):
                pass
        workflow = self._ai_summary_requests(**kwargs)
        completed, messages = await asyncio.to_thread(_advance_workflow, workflow)
        if completed:
            return messages
        steps = _note_steps_from_checkpoint(cached)
        accepted_steps = []
        ordinal = 0
        while True:
            if isinstance(messages, _VisualBatchPlan):
                if not messages.requests:
                    try:
                        messages = workflow.send(())
                    except StopIteration as completed:
                        return completed.value
                    continue
                plan = messages
                plan_payloads, steps = await self._acomplete_visual_plan(
                    plan,
                    steps=steps,
                    accepted_steps=accepted_steps,
                    checkpoint_identities=checkpoint_identities,
                    identity=identity,
                    ordinal=ordinal,
                    template=kwargs.get("template"),
                )
                completed_note = None
                try:
                    messages = workflow.send(tuple(plan_payloads))
                except StopIteration as completed:
                    completed_note = completed.value
                await asyncio.sleep(0)
                wrote_step_identity = False
                for request, payload in zip(
                    plan.requests,
                    plan_payloads,
                    strict=True,
                ):
                    step_identities = self._request_checkpoint_identities(
                        checkpoint_identities,
                        ordinal,
                        request,
                    )
                    step_identity = step_identities[0] if step_identities else None
                    if (
                        step_identity is not None
                        and not _visual_payload_is_degraded(payload)
                    ):
                        wrote_step_identity = True
                        accepted_steps.append({
                            "identity": step_identity,
                            "response": payload.model_dump(mode="json"),
                        })
                    ordinal += 1
                if completed_note is not None:
                    if identity is not None:
                        store_checkpoint(
                            "ai-summary",
                            identity,
                            _note_checkpoint_payload(completed_note),
                        )
                    return completed_note
                if identity is not None and wrote_step_identity:
                    store_checkpoint(
                        "ai-summary",
                        identity,
                        _note_steps_checkpoint(accepted_steps),
                    )
                continue
            request = messages if isinstance(messages, _NoteRequest) else _NoteRequest(messages, AiSummaryPayload)
            await asyncio.sleep(0)
            step_identities = self._request_checkpoint_identities(
                checkpoint_identities,
                ordinal,
                request,
            )
            step_identity = step_identities[0] if step_identities else None
            payload = None
            restored = False
            if (
                step_identities
                and ordinal < len(steps)
                and steps[ordinal]["identity"] in step_identities
            ):
                try:
                    self._request_validator(request.image_tokens)(request.messages, request.response_model)
                    payload = request.response_model.model_validate(steps[ordinal]["response"])
                    restored = True
                except (ValueError, TypeError):
                    pass
            if not restored:
                if ordinal < len(steps):
                    steps = list(accepted_steps)
                    if identity is not None:
                        store_checkpoint("ai-summary", identity, _note_steps_checkpoint(steps))
                try:
                    payload = await self._acomplete_note_request(request)
                except TimeoutError as error:
                    if request.timeout is not None:
                        raise UserVisibleError("ai_note_review_timeout", "笔记完整性复核超时，未覆盖已有笔记。可稍后重试或检查模型服务。") from error
                    raise
                payload = request.response_model.model_validate(
                    payload.model_dump(mode="json") if isinstance(payload, BaseModel) else payload)
            await asyncio.sleep(0)
            completed_note = None
            try:
                messages = workflow.send(payload)
            except StopIteration as completed:
                completed_note = completed.value
            except (ValueError, TypeError, UserVisibleError):
                if not restored:
                    raise
                # A cached response must pass today's business checks as well as
                # its schema. Discard its tail and replay the accepted prefix;
                # advancing a generator after an exception is not safe.
                steps = list(accepted_steps)
                if identity is not None:
                    store_checkpoint("ai-summary", identity, _note_steps_checkpoint(steps))
                workflow.close()
                workflow = self._ai_summary_requests(**kwargs)
                completed, messages = await asyncio.to_thread(_advance_workflow, workflow)
                if completed:
                    return messages
                accepted_steps = []
                ordinal = 0
                continue
            await asyncio.sleep(0)
            if request.part_index is not None and request.part_total is not None:
                if restored:
                    report_note_generation_progress(
                        "generate_ai_summary",
                        f"已从断点恢复 {request.part_index}/{request.part_total} 章节，继续生成剩余部分。",
                        request.part_index / request.part_total * 100.0,
                    )
                if identity is not None:
                    store_checkpoint_progress(
                        stage="generate_ai_summary",
                        template=kwargs.get("template") if isinstance(kwargs.get("template"), str) else None,
                        completed_parts=request.part_index,
                        total_parts=request.part_total,
                        detail=f"已完成 {request.part_index}/{request.part_total} 章节",
                    )
            if step_identity is not None:
                accepted_steps.append({"identity": step_identity, "response": payload.model_dump(mode="json")})
                if completed_note is None and not restored:
                    store_checkpoint("ai-summary", identity, _note_steps_checkpoint(accepted_steps))
            if completed_note is not None:
                if identity is not None:
                    store_checkpoint("ai-summary", identity, _note_checkpoint_payload(completed_note))
                return completed_note
            ordinal += 1

    async def _acomplete_visual_plan(
        self,
        plan: _VisualBatchPlan,
        *,
        steps: list[dict],
        accepted_steps: list[dict],
        checkpoint_identities: tuple[str, ...],
        identity: str | None,
        ordinal: int,
        template: str | None = None,
    ) -> tuple[list[BaseModel], list[dict]]:
        """Resolve an immutable plan with at most two groups in flight.

        Sibling requests may finish in any order, while their payloads and all
        merged evidence remain indexed by the original plan order. Checkpoints
        are written here, by one parent coroutine, instead of by worker tasks.
        """
        requests = plan.requests
        if not requests:
            return [], steps
        results: list[BaseModel | None] = [None] * len(requests)
        fragment_identity = self._visual_fragment_checkpoint_identity()
        fragments = self._load_visual_fragments(fragment_identity)

        # Preserve the former linear ai-summary step contract. A cached step is
        # usable only at its original ordinal and after today's schema and
        # business validation; the first mismatch invalidates only the tail.
        for index, request in enumerate(requests):
            request_ordinal = ordinal + index
            step_identities = self._request_checkpoint_identities(
                checkpoint_identities,
                request_ordinal,
                request,
            )
            if not step_identities or request_ordinal >= len(steps):
                continue
            if steps[request_ordinal]["identity"] not in step_identities:
                steps = list(accepted_steps)
                if identity is not None:
                    store_checkpoint(
                        "ai-summary",
                        identity,
                        _note_steps_checkpoint(steps),
                    )
                break
            try:
                payload = self._validated_visual_payload(
                    request,
                    steps[request_ordinal]["response"],
                )
                self._request_validator(request.image_tokens)(
                    request.messages,
                    request.response_model,
                )
            except (ValueError, TypeError, UserVisibleError):
                steps = list(accepted_steps)
                if identity is not None:
                    store_checkpoint(
                        "ai-summary",
                        identity,
                        _note_steps_checkpoint(steps),
                    )
                break
            results[index] = payload

        # A plan can resume even when the linear step file has no complete
        # visual prefix. These validated, job-scoped fragments are the durable
        # source of truth for out-of-order completion.
        for index, request in enumerate(requests):
            if results[index] is not None:
                continue
            payload = self._restore_visual_fragment(
                request,
                self._visual_fragment_identity(request),
                fragments,
            )
            if payload is not None:
                results[index] = payload
                log_llm_event(
                    "ai_note_visual_group_restored",
                    batch=index + 1,
                    total=len(requests),
                )

        completed_count = sum(payload is not None for payload in results)
        if completed_count:
            report_note_generation_progress(
                "understand_frames",
                f"已恢复 {completed_count}/{len(requests)} 组已验证画面，"
                "只请求尚未完成的批次。",
                completed_count / len(requests) * 100.0,
            )
            if identity is not None:
                store_checkpoint_progress(
                    stage="understand_frames",
                    template=template,
                    completed_visual_batches=completed_count,
                    total_visual_batches=len(requests),
                    detail=f"已识别 {completed_count}/{len(requests)} 组画面",
                )

        pending: dict[asyncio.Task, int] = {}
        failure: BaseException | None = None

        def remember_outcome(
            index: int,
            outcome: tuple[BaseModel | None, dict[str, BaseModel], BaseException | None],
        ) -> None:
            nonlocal failure
            payload, new_fragments, error = outcome
            try:
                self._persist_visual_fragments(
                    fragment_identity,
                    fragments,
                    new_fragments,
                )
            except BaseException as checkpoint_error:
                if failure is None:
                    failure = checkpoint_error
                return
            if error is not None:
                if failure is None:
                    failure = error
                return
            if payload is None:
                if failure is None:
                    failure = RuntimeError("visual group completed without a payload")
                return
            try:
                validated = self._validated_visual_payload(
                    requests[index],
                    payload,
                )
                if not _visual_payload_is_degraded(validated):
                    self._persist_visual_fragments(
                        fragment_identity,
                        fragments,
                        {
                            self._visual_fragment_identity(requests[index]): validated,
                        },
                    )
            except BaseException as validation_error:
                if failure is None:
                    failure = validation_error
                return
            results[index] = validated

        try:
            next_index = 0
            while True:
                while len(pending) < 2 and next_index < len(requests):
                    index = next_index
                    next_index += 1
                    if results[index] is not None:
                        continue
                    request = requests[index]
                    log_llm_event(
                        "ai_note_visual_batch_started",
                        batch=index + 1,
                        total=len(requests),
                        visual_images=len(request.image_tokens),
                        serialized_bytes=_note_request_serialized_bytes(
                            request.messages,
                            request.response_model,
                        ),
                        prefetch_limit=2,
                    )
                    pending[asyncio.create_task(
                        self._run_visual_group(request, fragments)
                    )] = index
                if not pending:
                    break
                done, _ = await asyncio.wait(
                    pending,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for task in sorted(done, key=lambda item: pending[item]):
                    index = pending.pop(task)
                    try:
                        outcome = task.result()
                    except BaseException as task_error:
                        outcome = (None, {}, task_error)
                    remember_outcome(index, outcome)
                    if results[index] is not None:
                        completed_count += 1
                        degraded = _visual_payload_is_degraded(results[index])
                        report_note_generation_progress(
                            "understand_frames",
                            (
                                f"已完成 {completed_count}/{len(requests)} 组画面处理"
                                f"（第 {index + 1} 组含超时画面，已明确标注并继续）。"
                                if degraded
                                else f"已完成 {completed_count}/{len(requests)} 组画面识别"
                                f"（本组为第 {index + 1} 组）。"
                            ),
                            completed_count / len(requests) * 100.0,
                        )
                        if identity is not None:
                            store_checkpoint_progress(
                                stage="understand_frames",
                                template=template,
                                completed_visual_batches=completed_count,
                                total_visual_batches=len(requests),
                                detail=f"已完成 {completed_count}/{len(requests)} 组画面识别",
                            )
                if failure is not None:
                    break
        except BaseException as error:
            failure = error
        finally:
            pending_tasks = list(pending)
            for task in pending_tasks:
                task.cancel()
            cleaned = (
                await asyncio.gather(*pending_tasks, return_exceptions=True)
                if pending_tasks
                else []
            )
            for task, result in zip(pending_tasks, cleaned, strict=True):
                index = pending[task]
                outcome = result if isinstance(result, tuple) else (
                    None,
                    {},
                    result if isinstance(result, BaseException) else RuntimeError(
                        "visual prefetch task returned without an outcome"
                    ),
                )
                remember_outcome(index, outcome)

        if failure is not None:
            raise failure
        missing = [
            index + 1
            for index, payload in enumerate(results)
            if payload is None
        ]
        if missing:
            raise RuntimeError(f"visual plan left unresolved batches: {missing}")
        return [payload for payload in results if payload is not None], steps

    async def _run_visual_group(
        self,
        request: _NoteRequest,
        fragments: dict[str, dict],
    ) -> tuple[BaseModel | None, dict[str, BaseModel], BaseException | None]:
        collected: dict[str, BaseModel] = {}
        try:
            payload = await self._acomplete_note_request(
                request,
                visual_fragments=fragments,
                collected_visual_fragments=collected,
            )
            return payload, collected, None
        except (LLMFirstChunkTimeoutError, LLMFirstContentTimeoutError) as error:
            if (
                request.response_model is AiNoteVisualPayload
                and len(request.image_tokens) == 1
            ):
                return self._degraded_visual_timeout_payload(request, error), collected, None
            return None, collected, error
        except (Exception, asyncio.CancelledError) as error:
            return None, collected, error

    def _persist_visual_fragments(
        self,
        checkpoint_identity: str | None,
        fragments: dict[str, dict],
        additions: dict[str | None, BaseModel],
    ) -> None:
        changed = False
        for fragment_identity, payload in additions.items():
            if fragment_identity is None or payload is None:
                continue
            serialized = payload.model_dump(mode="json")
            if fragments.get(fragment_identity) == serialized:
                continue
            fragments[fragment_identity] = serialized
            changed = True
        if changed and checkpoint_identity is not None:
            store_checkpoint(
                VISUAL_FRAGMENT_CHECKPOINT_STAGE,
                checkpoint_identity,
                {
                    "checkpoint_kind": "ai-summary-visual-fragments",
                    "version": 1,
                    "responses": dict(fragments),
                },
            )

    async def _acomplete_note_request(
        self,
        request: _NoteRequest,
        *,
        visual_fragments: dict[str, dict] | None = None,
        collected_visual_fragments: dict[str, BaseModel] | None = None,
    ) -> BaseModel:
        """Run one structured step, hedging only after the primary has stalled.

        The primary keeps the gateway's existing 360-second content deadline.
        One soft deadline is measured from primary launch, independent of
        whether any reasoning phase arrives. At that deadline, a single backup
        starts only when the primary is still running and no first-content
        phase has arrived. It never shortens the primary, and can replace it
        only after completing the request's business validator.
        """
        if not self._content_hedge_enabled(request):
            return await self._acomplete_primary_note_candidate(
                request,
                visual_fragments=visual_fragments,
                collected_visual_fragments=collected_visual_fragments,
            )
        return await self._acomplete_hedged_note_request(
            request,
            visual_fragments=visual_fragments,
            collected_visual_fragments=collected_visual_fragments,
        )

    def _content_hedge_enabled(self, request: _NoteRequest) -> bool:
        return (
            self._content_hedge_after_seconds is not None
            and (
                request.response_model is AiNoteVisualPayload
                or request.candidate_validator is not None
            )
        )

    async def _acomplete_hedged_note_request(
        self,
        request: _NoteRequest,
        *,
        visual_fragments: dict[str, dict] | None,
        collected_visual_fragments: dict[str, BaseModel] | None,
    ) -> BaseModel:
        hedge_after = self._content_hedge_after_seconds
        if hedge_after is None:
            raise RuntimeError("content hedge requested without a soft clock")

        # Keep the two lanes isolated until there is one accepted winner.
        primary_collected: dict[str, BaseModel] = {}
        backup_collected: dict[str, BaseModel] = {}
        content_seen = asyncio.Event()
        primary_started_at = asyncio.get_running_loop().time()
        primary_deadline = primary_started_at + hedge_after
        primary_completed_at: float | None = None
        reasoning_started_at: float | None = None
        content_started_at: float | None = None

        def observe_stream_phase(phase: str) -> None:
            nonlocal reasoning_started_at, content_started_at
            now = asyncio.get_running_loop().time()
            if phase == "first_reasoning" and reasoning_started_at is None:
                reasoning_started_at = now
            elif phase == "first_content" and content_started_at is None:
                content_started_at = now
                content_seen.set()

        async def run_primary_candidate() -> BaseModel:
            nonlocal primary_completed_at
            try:
                return await self._acomplete_primary_note_candidate(
                    request,
                    visual_fragments=visual_fragments,
                    collected_visual_fragments=primary_collected,
                    stream_phase_callback=observe_stream_phase,
                )
            finally:
                primary_completed_at = asyncio.get_running_loop().time()

        primary_task = asyncio.create_task(run_primary_candidate())
        backup_task: asyncio.Task[BaseModel] | None = None
        content_waiter: asyncio.Task[object] | None = None

        def merge_primary_fragments() -> None:
            if collected_visual_fragments is not None:
                collected_visual_fragments.update(primary_collected)

        try:
            content_waiter = asyncio.create_task(content_seen.wait())
            await asyncio.wait(
                {primary_task, content_waiter},
                timeout=max(0.0, primary_deadline - asyncio.get_running_loop().time()),
                return_when=asyncio.FIRST_COMPLETED,
            )
            primary_finished_before_deadline = (
                primary_completed_at is not None
                and primary_completed_at <= primary_deadline
            )
            content_started_before_deadline = (
                content_started_at is not None
                and content_started_at <= primary_deadline
            )
            if primary_finished_before_deadline:
                try:
                    primary_result = primary_task.result()
                except BaseException:
                    merge_primary_fragments()
                    raise
                merge_primary_fragments()
                return primary_result
            if content_started_before_deadline:
                try:
                    primary_result = await primary_task
                except BaseException:
                    merge_primary_fragments()
                    raise
                merge_primary_fragments()
                return primary_result

            # Eligibility is frozen at the absolute request-start deadline:
            # the primary was still running and no content had started. No
            # await is allowed before creating the sole backup task, so a late
            # failure or content event cannot suppress that creation.
            hedge_trigger = (
                "first_reasoning_without_content"
                if reasoning_started_at is not None
                else "request_start_without_stream_phase"
            )
            log_llm_event(
                "ai_note_content_hedge_started",
                response_model=request.response_model.__name__,
                visual_images=len(request.image_tokens),
                hedge_after_seconds=hedge_after,
                trigger=hedge_trigger,
            )
            backup_task = asyncio.create_task(
                self._acomplete_backup_note_candidate(
                    request,
                    visual_fragments=visual_fragments,
                    collected_visual_fragments=backup_collected,
                )
            )

            primary_terminal_error: BaseException | None = None
            primary_degraded_fallback: BaseModel | None = None
            done: set[asyncio.Task] = (
                {primary_task} if primary_task.done() else set()
            )
            while True:
                if not done:
                    live_tasks: set[asyncio.Task] = set()
                    if backup_task is not None:
                        live_tasks.add(backup_task)
                    if content_waiter is not None:
                        live_tasks.add(content_waiter)
                    if not primary_task.done():
                        live_tasks.add(primary_task)
                    if not live_tasks:
                        break
                    done, _ = await asyncio.wait(
                        live_tasks,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    # A task may complete after wait's snapshot but before this
                    # coroutine resumes. Treat that completion as part of the
                    # same tie, with the primary taking precedence.
                    if primary_task.done():
                        done.add(primary_task)
                    if backup_task is not None and backup_task.done():
                        done.add(backup_task)
                    if content_waiter is not None and content_seen.is_set():
                        done.add(content_waiter)
                if primary_task in done:
                    if primary_task.cancelled():
                        await self._cancel_and_reap_hedge_task(backup_task)
                        backup_task = None
                        merge_primary_fragments()
                        return primary_task.result()
                    try:
                        primary_result = primary_task.result()
                        primary_acceptance = self._classify_hedged_candidate(
                            request,
                            primary_result,
                        )
                    except asyncio.CancelledError:
                        await self._cancel_and_reap_hedge_task(backup_task)
                        backup_task = None
                        raise
                    except BaseException as error:
                        primary_terminal_error = error
                    else:
                        if primary_acceptance == "valid":
                            await self._cancel_and_reap_hedge_task(backup_task)
                            backup_task = None
                            merge_primary_fragments()
                            log_llm_event(
                                "ai_note_content_hedge_discarded",
                                response_model=request.response_model.__name__,
                                reason="primary_passed_business_validation",
                            )
                            return primary_result
                        primary_degraded_fallback = primary_result

                # Content priority is decided before a backup that merely
                # completed in the same scheduler turn can be validated. Once
                # a backup has actually passed validation, the function has
                # already returned above; here first content therefore still
                # owns the race.
                if (
                    backup_task is not None
                    and content_waiter is not None
                    and (content_waiter in done or content_seen.is_set())
                ):
                    await self._cancel_and_reap_hedge_task(backup_task)
                    backup_task = None
                    await self._cancel_and_reap_hedge_task(content_waiter)
                    content_waiter = None
                    log_llm_event(
                        "ai_note_content_hedge_discarded",
                        response_model=request.response_model.__name__,
                        reason="primary_content_started",
                    )
                    # The primary can finish while either waiter or backup is
                    # being reaped. Re-process that completion next instead of
                    # waiting on a set that no longer contains a live lane.
                    if (
                        primary_task.done()
                        and primary_terminal_error is None
                        and primary_degraded_fallback is None
                    ):
                        done = {primary_task}
                        continue

                if backup_task is not None and backup_task in done:
                    try:
                        backup_result = backup_task.result()
                        backup_acceptance = self._classify_hedged_candidate(
                            request,
                            backup_result,
                        )
                        if backup_acceptance != "valid":
                            raise UserVisibleError(
                                "ai_note_visual_degraded_candidate",
                                "备用画面读取不完整，不能替代主请求。",
                            )
                    except BaseException:
                        log_llm_event(
                            "ai_note_content_hedge_rejected",
                            response_model=request.response_model.__name__,
                            reason="candidate_failed_validation",
                        )
                        backup_task = None
                        if primary_degraded_fallback is not None:
                            merge_primary_fragments()
                            return primary_degraded_fallback
                        if primary_terminal_error is not None:
                            merge_primary_fragments()
                            raise primary_terminal_error
                        if content_waiter in done or content_seen.is_set():
                            await self._cancel_and_reap_hedge_task(
                                content_waiter
                            )
                            content_waiter = None

                    else:
                        await self._cancel_and_reap_hedge_task(primary_task)
                        primary_task = None
                        if collected_visual_fragments is not None:
                            collected_visual_fragments.update(backup_collected)
                        backup_task = None
                        log_llm_event(
                            "ai_note_content_hedge_won",
                            response_model=request.response_model.__name__,
                            reason=(
                                "primary_failed"
                                if primary_terminal_error is not None
                                else "primary_business_or_degraded_rejected"
                            ),
                        )
                        return backup_result

                if primary_terminal_error is not None and backup_task is None:
                    merge_primary_fragments()
                    raise primary_terminal_error
                if primary_degraded_fallback is not None and backup_task is None:
                    merge_primary_fragments()
                    return primary_degraded_fallback
                # A completed primary terminal/degraded result has already been
                # consumed. Re-adding it would repeatedly classify the same
                # task without awaiting the still-pending backup lane.
                done = set()
            if primary_terminal_error is not None:
                merge_primary_fragments()
                raise primary_terminal_error
            raise RuntimeError("content hedge ended without a completed lane")
        finally:
            await self._cancel_and_reap_hedge_tasks(
                content_waiter,
                primary_task,
                backup_task,
            )

    @staticmethod
    async def _cancel_and_reap_hedge_task(
        task: asyncio.Task[object] | None,
    ) -> None:
        await LiteLLMNoteGenerator._cancel_and_reap_hedge_tasks(task)

    @staticmethod
    async def _cancel_and_reap_hedge_tasks(
        *tasks: asyncio.Task[object] | None,
    ) -> None:
        live = tuple(dict.fromkeys(task for task in tasks if task is not None))
        if not live:
            return
        for task in live:
            if not task.done():
                task.cancel()
        completed, pending = await asyncio.wait(
            live,
            timeout=NOTE_HEDGE_REAP_TIMEOUT_SECONDS,
        )
        if completed:
            await asyncio.gather(*completed, return_exceptions=True)
        if pending:
            log_llm_event(
                "ai_note_content_hedge_reap_timeout",
                pending_tasks=len(pending),
                timeout_seconds=NOTE_HEDGE_REAP_TIMEOUT_SECONDS,
            )

    def _classify_hedged_candidate(
        self,
        request: _NoteRequest,
        payload: BaseModel,
    ) -> Literal["valid", "degraded_visual"]:
        if request.response_model is AiNoteVisualPayload:
            validated = self._validated_visual_payload(request, payload)
            if _visual_payload_is_degraded(validated):
                return "degraded_visual"
            return "valid"
        validator = request.candidate_validator
        if validator is None:
            raise UserVisibleError(
                "ai_note_hedge_validator_missing",
                "备用请求缺少业务校验，不能替代仍在运行的主请求。",
            )
        validator(payload)
        return "valid"

    async def _acomplete_primary_note_candidate(
        self,
        request: _NoteRequest,
        *,
        visual_fragments: dict[str, dict] | None,
        collected_visual_fragments: dict[str, BaseModel] | None,
        stream_phase_callback: StructuredStreamPhaseCallback | None = None,
    ) -> BaseModel:
        """Run the existing primary path, including its visual split recovery."""
        parts = self._split_visual_request(request)
        if (
            parts is not None
            and visual_fragments
            and any(
                self._restore_visual_fragment(
                    part,
                    self._visual_fragment_identity(part),
                    visual_fragments,
                )
                is not None
                for part in parts
            )
        ):
            return await self._acomplete_visual_split(
                request,
                parts,
                visual_fragments,
                collected_visual_fragments,
            )
        try:
            return await self._acomplete_single_note_candidate(
                request,
                stream_phase_callback=stream_phase_callback,
            )
        except (LLMFirstChunkTimeoutError, LLMFirstContentTimeoutError):
            if (
                request.response_model is not AiNoteVisualPayload
                or len(request.image_tokens) <= 1
            ):
                raise
            if parts is None:
                raise
            return await self._acomplete_visual_split(
                request,
                parts,
                visual_fragments,
                collected_visual_fragments,
            )

    async def _acomplete_backup_note_candidate(
        self,
        request: _NoteRequest,
        *,
        visual_fragments: dict[str, dict] | None,
        collected_visual_fragments: dict[str, BaseModel] | None,
    ) -> BaseModel:
        parts = self._split_visual_request(request)
        if parts is not None:
            return await self._acomplete_visual_split(
                request,
                parts,
                visual_fragments,
                collected_visual_fragments,
            )
        if (
            request.response_model is AiNoteVisualPayload
            and len(request.image_tokens) > 1
        ):
            raise TypeError("multi-image hedge backup must split into single-image requests")
        return await self._acomplete_single_note_candidate(request)

    async def _acomplete_single_note_candidate(
        self,
        request: _NoteRequest,
        *,
        stream_phase_callback: StructuredStreamPhaseCallback | None = None,
    ) -> BaseModel:
        """Issue exactly one provider operation through the shared gateway."""
        return await self._gateway.acomplete_structured(
            request.messages,
            response_model=request.response_model,
            temperature=request.temperature,
            request_validator=self._request_validator(request.image_tokens),
            retries=request.retries,
            stream=True,
            **({"timeout": request.timeout} if request.timeout is not None else {}),
            **(
                {"first_chunk_timeout": request.first_chunk_timeout}
                if request.first_chunk_timeout is not None
                else {}
            ),
            **(
                {"stream_phase_callback": stream_phase_callback}
                if stream_phase_callback is not None
                else {}
            ),
        )

    async def _acomplete_visual_split(
        self,
        request: _NoteRequest,
        parts: list[_NoteRequest],
        visual_fragments: dict[str, dict] | None,
        collected_visual_fragments: dict[str, BaseModel] | None,
    ) -> AiNoteVisualPayload:
        log_llm_event(
            "ai_note_visual_batch_slow",
            visual_images=len(parts),
            first_chunk_timeout=request.first_chunk_timeout,
            action="split",
        )
        wait_label = (
            f"{request.first_chunk_timeout:g} 秒"
            if request.first_chunk_timeout is not None
            else "首包等待上限"
        )
        report_note_generation_progress(
            "understand_frames",
            f"画面批次{wait_label}仍无响应，正在拆分为逐图识别。",
        )
        fragments = visual_fragments if visual_fragments is not None else {}
        collected = (
            collected_visual_fragments
            if collected_visual_fragments is not None
            else {}
        )
        images: list[AiNoteImageFactsPayload] = []
        degraded_image_ids: list[str] = []
        for part in parts:
            fragment_identity = self._visual_fragment_identity(part)
            payload = self._restore_visual_fragment(
                part,
                fragment_identity,
                fragments,
            )
            if payload is None:
                try:
                    # The split path is already part of one request-level
                    # recovery lane. Never create a hedge of a hedge for each
                    # image part.
                    payload = await self._acomplete_primary_note_candidate(
                        part,
                        visual_fragments=fragments,
                        collected_visual_fragments=collected,
                    )
                except (LLMFirstChunkTimeoutError, LLMFirstContentTimeoutError) as error:
                    payload = self._degraded_visual_timeout_payload(part, error)
                else:
                    payload = self._validated_visual_payload(part, payload)
                    if fragment_identity is not None:
                        collected[fragment_identity] = payload
            else:
                log_llm_event(
                    "ai_note_visual_fragment_restored",
                    image_id=part.visual_catalog[0][0],
                )
            images.extend(payload.images)
            degraded_image_ids.extend(
                getattr(payload, "_degraded_image_ids", ())
            )
        merged = AiNoteVisualPayload(images=images)
        merged._degraded_image_ids = tuple(degraded_image_ids)
        return merged

    @staticmethod
    def _degraded_visual_timeout_payload(
        request: _NoteRequest,
        error: LLMFirstChunkTimeoutError | LLMFirstContentTimeoutError,
    ) -> AiNoteVisualPayload:
        if (
            request.response_model is not AiNoteVisualPayload
            or len(request.visual_catalog) != 1
        ):
            raise TypeError("single-image timeout degradation requires one visual input")
        image_id = request.visual_catalog[0][0]
        log_llm_event(
            "ai_note_visual_single_timeout_degraded",
            image_id=image_id,
            error_type=type(error).__name__,
            evidence_retained=False,
        )
        report_note_generation_progress(
            "understand_frames",
            f"{image_id} 读取超时，未采用该图画面；其余字幕和已识别画面继续生成。",
        )
        payload = AiNoteVisualPayload(images=[
            AiNoteImageFactsPayload(
                image_id=image_id,
                facts=[],
                uncertainty=VISUAL_SINGLE_TIMEOUT_UNCERTAINTY,
            )
        ])
        payload._degraded_image_ids = (image_id,)
        return payload

    def _visual_fragment_checkpoint_identity(self) -> str | None:
        gateway_identity = getattr(self._gateway, "cache_identity", None)
        if not isinstance(gateway_identity, str) or not gateway_identity:
            return None
        return checkpoint_identity({
            "checkpoint_kind": "ai-summary-visual-fragments",
            # A fragment is keyed by its exact request, response schema and
            # gateway below. Orchestration-only edits must not discard an
            # already validated group between attempts in the same live
            # process. Validation is reapplied before every restore.
            "identity_version": 2,
            "gateway": gateway_identity,
        })

    def _visual_fragment_identity(self, request: _NoteRequest) -> str | None:
        if request.response_model is not AiNoteVisualPayload:
            return None
        return checkpoint_identity({
            "pipeline": self._visual_fragment_checkpoint_identity(),
            "response_model": f"{request.response_model.__module__}.{request.response_model.__qualname__}",
            "response_schema": request.response_model.model_json_schema(),
            "messages_sha256": checkpoint_identity(request.messages),
            "temperature": request.temperature,
            "image_tokens": request.image_tokens,
        })

    @staticmethod
    def _load_visual_fragments(identity: str | None) -> dict[str, dict]:
        payload = load_checkpoint(VISUAL_FRAGMENT_CHECKPOINT_STAGE, identity) if identity else None
        if (
            not isinstance(payload, dict)
            or payload.get("checkpoint_kind") != "ai-summary-visual-fragments"
            or payload.get("version") != 1
            or not isinstance(payload.get("responses"), dict)
        ):
            return {}
        return {
            key: value
            for key, value in payload["responses"].items()
            if isinstance(key, str) and isinstance(value, dict)
        }

    @staticmethod
    def _restore_visual_fragment(
        request: _NoteRequest,
        identity: str | None,
        fragments: dict[str, dict],
    ) -> AiNoteVisualPayload | None:
        if identity is None or identity not in fragments:
            return None
        try:
            payload = AiNoteVisualPayload.model_validate(fragments[identity])
        except (ValueError, TypeError):
            return None
        expected = dict(request.visual_catalog)
        returned = [image.image_id for image in payload.images]
        if len(returned) != len(expected) or set(returned) != set(expected):
            return None
        for image in payload.images:
            if not image.facts and not image.uncertainty.strip():
                return None
            if any(
                not fact.text.strip()
                or _exact_visual_time(
                    fact.timestamp_seconds,
                    expected[image.image_id],
                )
                is None
                for fact in image.facts
            ):
                return None
        return payload

    def _validated_visual_payload(
        self,
        request: _NoteRequest,
        payload: BaseModel | dict,
    ) -> AiNoteVisualPayload:
        if request.response_model is not AiNoteVisualPayload:
            raise TypeError("visual validation requires a visual request")
        degraded_image_ids = tuple(getattr(payload, "_degraded_image_ids", ()))
        normalized = AiNoteVisualPayload.model_validate(
            payload.model_dump(mode="json")
            if isinstance(payload, BaseModel)
            else payload
        )
        normalized._degraded_image_ids = degraded_image_ids
        expected = dict(request.visual_catalog)
        returned = [image.image_id for image in normalized.images]
        if len(returned) != len(expected) or set(returned) != set(expected):
            raise UserVisibleError(
                "ai_note_visual_coverage_invalid",
                "模型未逐图说明识别结果，无法确认所有输入图片均已处理；未发布不完整概括。",
            )
        for image in normalized.images:
            if not image.facts and not image.uncertainty.strip():
                raise UserVisibleError(
                    "ai_note_visual_coverage_invalid",
                    "图片没有可确认事实，也未说明不确定原因；未假装已完成视觉理解。",
                )
            for fact in image.facts:
                if _exact_visual_time(
                    fact.timestamp_seconds,
                    expected[image.image_id],
                ) is None:
                    raise UserVisibleError(
                        "ai_note_visual_time_invalid",
                        "画面事实引用了未附在本图的时间；未将该内容作为视觉证据。",
                    )
                if not fact.text.strip():
                    raise UserVisibleError(
                        "ai_note_visual_coverage_invalid",
                        "图片事实为空白，无法确认识别内容；未发布不完整概括。",
                    )
        return normalized

    @staticmethod
    def _split_visual_request(request: _NoteRequest) -> list[_NoteRequest] | None:
        """Return one valid request per attached image without re-encoding it."""
        if len(request.messages) != 1 or request.messages[0].get("role") != "user":
            return None
        content = request.messages[0].get("content")
        if not isinstance(content, list) or not content:
            return None
        text_parts = [
            part for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        ]
        image_parts = [
            part for part in content
            if isinstance(part, dict) and part.get("type") == "image_url"
        ]
        if (
            len(text_parts) != 1
            or len(image_parts) != len(request.image_tokens)
            or len(request.visual_catalog) != len(image_parts)
            or request.visual_title is None
            or len(image_parts) <= 1
        ):
            return None
        return [
            _NoteRequest(
                messages=[{
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": build_ai_note_visual_prompt(
                                title=request.visual_title,
                                images=[catalog_item],
                            ),
                        },
                        image_part,
                    ],
                }],
                response_model=request.response_model,
                image_tokens=(token,),
                temperature=request.temperature,
                timeout=request.timeout,
                retries=request.retries,
                first_chunk_timeout=request.first_chunk_timeout,
                visual_title=request.visual_title,
                visual_catalog=(catalog_item,),
            )
            for image_part, token, catalog_item in zip(
                image_parts,
                request.image_tokens,
                request.visual_catalog,
                strict=True,
            )
        ]

    def _request_checkpoint_identity(self, parent: str | None, ordinal: int, request: _NoteRequest) -> str | None:
        if parent is None:
            return None
        return checkpoint_identity({
            "pipeline": parent, "ordinal": ordinal,
            "checkpoint_semantic_version": NOTE_CHECKPOINT_SEMANTIC_VERSION,
            "response_model": f"{request.response_model.__module__}.{request.response_model.__qualname__}",
            "response_schema": request.response_model.model_json_schema(),
            # Hash the complete request, including every byte of image data,
            # without storing a second base64 copy in the checkpoint file.
            "messages_sha256": checkpoint_identity(request.messages),
            "temperature": request.temperature, "image_tokens": request.image_tokens,
            "context_window": self._context_window_tokens, "reserved_output": self._reserved_output_tokens,
        })

    def _legacy_request_checkpoint_identity(
        self,
        parent: str,
        ordinal: int,
        request: _NoteRequest,
    ) -> str:
        """Identity written by r26, used once to preserve an interrupted job."""
        return checkpoint_identity({
            "pipeline": parent,
            "ordinal": ordinal,
            "response_model": f"{request.response_model.__module__}.{request.response_model.__qualname__}",
            "response_schema": request.response_model.model_json_schema(),
            "messages_sha256": checkpoint_identity(request.messages),
            "temperature": request.temperature,
            "image_tokens": request.image_tokens,
            "context_window": self._context_window_tokens,
            "reserved_output": self._reserved_output_tokens,
            "timeout": request.timeout,
            "retries": request.retries,
            "stream": True,
        })

    def _request_checkpoint_identities(
        self,
        parent_identities: tuple[str, ...],
        ordinal: int,
        request: _NoteRequest,
    ) -> tuple[str, ...]:
        if not parent_identities:
            return ()
        identities = [self._request_checkpoint_identity(parent_identities[0], ordinal, request)]
        if len(parent_identities) > 1:
            identities.append(self._legacy_request_checkpoint_identity(
                parent_identities[1],
                ordinal,
                request,
            ))
        return tuple(identity for identity in identities if identity is not None)

    def _checkpoint_identities(self, arguments: dict) -> tuple[str, ...]:
        gateway_identity = getattr(self._gateway, "cache_identity", None)
        if not isinstance(gateway_identity, str) or not gateway_identity:
            return ()
        try:
            context = arguments["visual_context"]
            transcript = arguments["transcript"]
            payload = {key: value for key, value in arguments.items() if key not in {"transcript", "summary", "visual_context"}}
            payload.update({
                "gateway": gateway_identity, "transcript": asdict(transcript),
                "summary": asdict(arguments["summary"]) if arguments.get("summary") is not None else None,
                "visual_evidence": context.evidence_text,
                "evidence_timestamps": context.evidence_timestamps,
                "frames": [{"timestamp": frame.timestamp_seconds, "timestamps": frame.evidence_timestamps,
                    "chapter": frame.chapter_id, "sha256": file_digest(frame.image_path)} for frame in context.frames],
                "temperature": NOTE_TEMPERATURE,
                "context_window": self._context_window_tokens, "reserved_output": self._reserved_output_tokens,
                "review_enabled": self._review_enabled,
                "review_thin_notes": self._review_thin_notes,
            })
            semantic_implementation, r26_semantic_implementation = (
                self._semantic_implementation_snapshot
            )
            current = checkpoint_identity({
                **payload,
                "checkpoint_semantic_version": NOTE_CHECKPOINT_SEMANTIC_VERSION,
                "implementation": semantic_implementation,
            })
            # Legacy r26 identities did not contain a version field. Admit
            # them only while the explicit semantic version remains r26's and
            # the untouched r26 semantic source set still has its known digest.
            if (
                NOTE_CHECKPOINT_SEMANTIC_VERSION != R27_R26_COMPATIBLE_SEMANTIC_VERSION
                or semantic_implementation != R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT
                or r26_semantic_implementation != R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT
                # Enabling the new thin-draft policy changes completion
                # semantics, so an r26 response produced with the old
                # default cannot be reused.  The current identity above
                # still records False explicitly for the disabled policy.
                or self._review_thin_notes is not False
            ):
                return (current,)
            # r26 manifests predate the policy key.  Admit that one legacy
            # shape only when the current policy is explicitly disabled.
            legacy_payload = dict(payload)
            legacy_payload.pop("review_thin_notes", None)
            legacy = checkpoint_identity({
                **legacy_payload,
                "implementation": R26_IMPLEMENTATION_FINGERPRINT,
            })
            return (current,) if legacy == current else (current, legacy)
        except (OSError, ValueError, TypeError, AttributeError):
            return ()

    def _semantic_implementation_fingerprints(self) -> tuple[str, str]:
        """Return current and r26-compatible semantic source fingerprints."""
        r26_paths = (
            Path(__file__).parent / "prompts" / "notes.py",
            Path(__file__).parent / "note_quality_review.py",
            Path(__file__).parents[2] / "library" / "usecases" / "ai_notes.py",
            Path(__file__).parents[2] / "library" / "markdown_citations.py",
            Path(__file__).parents[2] / "library" / "markdown_body.py",
            Path(__file__).parents[2] / "library" / "models.py",
            Path(__file__).parents[2] / "generation" / "prompts" / "summary.py",
            Path(__file__).parents[1] / "visual_frame_pool.py",
        )
        current_paths = (
            Path(__file__),
            *r26_paths,
            Path(__file__).parents[2] / "library" / "note_images.py",
            Path(__file__).parent / "note_support.py",
        )
        return (
            implementation_fingerprint(tuple(str(path) for path in current_paths)),
            implementation_fingerprint(tuple(str(path) for path in r26_paths)),
        )

    def _checkpoint_identity(self, arguments: dict) -> str | None:
        identities = self._checkpoint_identities(arguments)
        return identities[0] if identities else None

    def _ai_summary_requests(self, **arguments):
        note = yield from self._draft_ai_summary_requests(**arguments)
        thin_note = (
            self._review_thin_notes and arguments["template"] == "detailed"
            and _note_is_obviously_thin(note, arguments["transcript"])
        )
        if (not self._review_enabled and not thin_note) or arguments["template"] not in {"general", "detailed", "tutorial", "academic"}:
            return note
        if thin_note:
            report_note_generation_progress(
                "generate_ai_summary",
                "初稿过于简略，正在对照完整来源检查并补齐教学细节。",
                100.0,
            )
        reviewer = NoteQualityReviewer(context_window_tokens=self._context_window_tokens,
            reserved_output_tokens=self._reserved_output_tokens)
        review = reviewer.review_requests(note=note, transcript=arguments["transcript"], template=arguments["template"],
            additional_evidence=arguments["visual_context"].evidence_text if arguments["multimodal_enabled"] else "")
        request = next(review)
        while True:
            payload = yield _NoteRequest(request.messages, request.response_model, temperature=0, timeout=420, retries=0)
            try:
                request = review.send(payload)
            except StopIteration as completed:
                if thin_note and _note_is_obviously_thin(completed.value, arguments["transcript"]):
                    raise UserVisibleError(
                        "ai_note_detail_incomplete",
                        "复核后的课程讲义仍过于简略，未覆盖已有内容。可更换模型后重新生成。",
                    )
                return _finalize_ai_summary_images(note=completed.value,
                    duration_seconds=arguments["transcript"].duration_seconds)

    def _draft_ai_summary_requests(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
        multimodal_enabled: bool,
        note_visual_mode: str,
        note_max_images: int,
        note_image_min_gap_seconds: float,
    ) -> Generator[list[dict[str, object]], AiSummaryPayload, GeneratedVideoAiNoteDTO]:
        transcript_text = "\n".join(
            f"[{segment.start_seconds:.3f}-{segment.end_seconds:.3f}] {segment.text}"
            for segment in transcript.segments
            if segment.text.strip()
        )
        if not transcript_text:
            raise ValueError("视频转写为空，无法生成 AI 概括。")
        if multimodal_enabled and visual_context.frames and not visual_context.evidence_timestamps:
            visual_context = replace(visual_context,
                evidence_timestamps=tuple(timestamp for frame in visual_context.frames for timestamp in _frame_times(frame)))
        prompt = build_ai_note_prompt(
            title=transcript.title,
            transcript_text=transcript_text,
            template=template,
            summary_text=_extract_summary_text(summary),
            outline_text=_build_outline_text(summary),
            visual_context=(
                visual_context if multimodal_enabled else VideoAiNoteVisualContextDTO(frames=[])
            ),
            note_visual_mode=note_visual_mode,
            note_max_images=note_max_images,
        ) + (
            "\n额外输出要求：返回 JSON 对象，包含 markdown、visual_evidence 与 citations。"
            "markdown 是最终 AI 概括的字符串行数组，每项是一行，空行用空字符串保留，按顺序包含全部正文；visual_evidence 每项含 timestamp_seconds 和 text。"
            "仅记录确实能从随附图片确认的画面事实；没有附图时 visual_evidence 必须为空数组；timestamp_seconds 必须使用给出的真实帧时间。"
            "citations 按实际需要追溯的关键事实、步骤、数字、直接表述或画面描述建立，不规定最少或最多条数，不凑数，也避免每一句都引用。"
            "在对应正文句末写 [citation_id]；citation_id 必须从 1 开始连续编号。"
            "同一个来源确实支撑多处具体表述时可以复用同一个 citation_id，但不得为不同来源复用同一编号。"
            "source_type=transcript 时 timestamp_seconds 必须精确使用某行转写方括号中的 start 秒数；"
            "source_type=visual 时 timestamp_seconds 必须逐字复制 visual_evidence 中已返回的真实帧时间，"
            "不得根据转写、章节或画面内容推断新的时间。"
        )
        frames = list(visual_context.frames) if multimodal_enabled else []
        if frames or not self._fits(prompt, AiSummaryPayload) or not self._detail_fits_output(
            (segment.text for segment in transcript.segments), template
        ):
            return (yield from self._long_note_requests(
                transcript=transcript, summary=summary, visual_context=visual_context if multimodal_enabled else VideoAiNoteVisualContextDTO(frames=[]),
                frames=frames, template=template,
                note_visual_mode=note_visual_mode, note_max_images=note_max_images,
                note_image_min_gap_seconds=note_image_min_gap_seconds,
            ))
        allowed_timestamps = tuple(visual_context.evidence_timestamps) if multimodal_enabled else ()
        log_llm_event("ai_summary_round_started", round=1,
            visual_images=len(visual_context.frames) if multimodal_enabled else 0)
        report_note_generation_progress(
            "generate_ai_summary",
            "正在根据完整字幕整理讲义正文。",
            0.0,
        )

        def validate_body_candidate(candidate: BaseModel) -> object:
            if not isinstance(candidate, AiSummaryPayload):
                raise TypeError("body hedge candidate has the wrong schema")
            try:
                candidate_note = _to_generated_note(
                    payload=candidate,
                    transcript=transcript,
                    allowed_timestamps=allowed_timestamps,
                    note_visual_mode=note_visual_mode,
                    note_max_images=note_max_images,
                    note_image_min_gap_seconds=note_image_min_gap_seconds,
                )
            except ValueError:
                candidate_note = _to_generated_note_with_degraded_citations(
                    payload=candidate,
                    transcript=transcript,
                    allowed_timestamps=allowed_timestamps,
                    note_visual_mode=note_visual_mode,
                    note_max_images=note_max_images,
                    note_image_min_gap_seconds=note_image_min_gap_seconds,
                )
            _finalize_ai_summary_images(
                note=candidate_note,
                duration_seconds=transcript.duration_seconds,
            )
            return candidate

        payload = yield _NoteRequest(
            [{"role": "user", "content": prompt}],
            AiSummaryPayload,
            candidate_validator=validate_body_candidate,
            part_index=1,
            part_total=1,
        )
        try:
            note = _to_generated_note(
                payload=payload,
                transcript=transcript,
                allowed_timestamps=allowed_timestamps,
                note_visual_mode=note_visual_mode,
                note_max_images=note_max_images,
                note_image_min_gap_seconds=note_image_min_gap_seconds,
            )
        except ValueError as error:
            log_llm_event("ai_summary_citation_validation_failed", round=1,
                reason=[{"location": list(issue["loc"]), "type": issue["type"]}
                    for issue in error.errors(include_input=False, include_url=False)]
                    if isinstance(error, ValidationError) else str(error),
                action="discard_invalid_citations")
            note = _to_generated_note_with_degraded_citations(
                payload=payload,
                transcript=transcript,
                allowed_timestamps=allowed_timestamps,
                note_visual_mode=note_visual_mode,
                note_max_images=note_max_images,
                note_image_min_gap_seconds=note_image_min_gap_seconds,
            )
        note = _finalize_ai_summary_images(
            note=note,
            duration_seconds=transcript.duration_seconds,
        )
        report_note_generation_progress(
            "generate_ai_summary",
            "讲义正文初稿已完成。",
            100.0,
        )
        return note

    def _available(self) -> int:
        if self._reserved_output_tokens < 0 or self._context_window_tokens <= self._reserved_output_tokens:
            raise UserVisibleError("ai_note_context_invalid", "模型窗口必须大于输出预留，且输出预留不能为负数。")
        return self._context_window_tokens - self._reserved_output_tokens

    def _fits(self, prompt: str, model: type[BaseModel], image_tokens: tuple[int, ...] = ()) -> bool:
        return _note_request_tokens([{"role": "user", "content": prompt}], model, image_tokens) <= int(self._available() * 0.85)

    def _request_validator(self, image_tokens: tuple[int, ...]):
        def validate(messages, response_format):
            if _note_request_tokens(messages, response_format, image_tokens) > self._available():
                raise UserVisibleError("ai_note_context_too_small", "完整概括请求或格式修复信息超过模型窗口，已停止发送；未截断原文或视觉材料。")
        return validate

    def _detail_fits_output(self, texts, template: str) -> bool:
        if template == "minimal" or self._reserved_output_tokens <= 0:
            return True
        source_tokens = sum((len(text.encode("utf-8")) + 2) // 3 for text in texts)
        return source_tokens <= max(1, int(self._reserved_output_tokens * 0.7))

    def _source_batches(self, title: str, template: str, sources: list[_NoteSource], *,
                        note_visual_mode: str, note_max_images: int) -> list[list[_NoteSource]]:
        def fits(candidate):
            prompt = build_ai_note_part_prompt(title=title, template=template, sources_text=_render_note_sources(candidate), index=999999, total=999999,
                note_visual_mode=note_visual_mode, note_max_images=note_max_images)
            return self._fits(prompt, AiSummaryPayload) and self._detail_fits_output(
                (source.text for source in candidate), template
            )

        batches: list[list[_NoteSource]] = []
        current: list[_NoteSource] = []
        for source in sources:
            try:
                fragments = split_text_to_fit(source.text, lambda text: fits([replace(source, source_id=source.source_id + "-piece-999999", text=text)]))
            except ValueError as error:
                raise UserVisibleError("ai_note_context_too_small", "模型窗口不足以容纳详记指令和一个完整来源片段；未裁材料。") from error
            for index, text in enumerate(fragments, 1):
                part = replace(source, source_id=f"{source.source_id}-piece-{index}" if len(fragments) > 1 else source.source_id, text=text)
                if current and not fits([*current, part]):
                    batches.append(current)
                    current = []
                current.append(part)
        if current:
            batches.append(current)
        return batches

    def _long_note_requests(self, *, transcript, summary, visual_context, frames, template,
                            note_visual_mode, note_max_images, note_image_min_gap_seconds):
        sources = [_NoteSource(f"transcript-{index}", "transcript", segment.start_seconds, segment.end_seconds, segment.text, index)
            for index, segment in enumerate(transcript.segments, 1) if segment.text.strip()]
        for index, text in enumerate((_extract_summary_text(summary), _build_outline_text(summary)), 1):
            if text:
                sources.append(_NoteSource(f"reference-{index}", "reference", 0, 0, text, len(sources) + 1))
        if visual_context.evidence_text.strip():
            sources.append(_NoteSource("prior-visual-context", "reference", 0, 0, visual_context.evidence_text, len(sources) + 1))
        self._source_batches(transcript.title, template, sources, note_visual_mode=note_visual_mode, note_max_images=note_max_images)
        visual_inputs = [
            _prepare_visual_input(f"image-{index}", frame)
            for index, frame in enumerate(frames, 1)
        ]
        groups: list[list[_VisualInput]] = []
        current = []
        for entry in visual_inputs:
            if not self._visual_group_fits(transcript.title, [entry]):
                raise UserVisibleError(
                    "ai_note_image_request_too_large",
                    "单张模型输入图片仍超过请求预算；未裁切、丢帧或关闭视觉理解，"
                    "请增大模型窗口或检查图片派生缓存。",
                )
            if current and not self._visual_group_fits(transcript.title, [*current, entry]):
                groups.append(current)
                current = []
            current.append(entry)
        if current:
            groups.append(current)
        visual_evidence: list[AiSummaryVisualEvidenceDTO] = []
        notices: list[str] = []
        visual_gaps: list[str] = []
        visual_requests = []
        if groups:
            report_note_generation_progress(
                "understand_frames",
                f"已规划 {len(groups)} 组画面，准备有界预取。",
                0.0,
            )
        for batch_index, group in enumerate(groups, 1):
            messages = self._visual_messages(transcript.title, group)
            tokens = tuple(item.estimated_tokens for item in group)
            visual_requests.append(
                _NoteRequest(
                    messages,
                    AiNoteVisualPayload,
                    tokens,
                    first_chunk_timeout=VISUAL_BATCH_FIRST_CHUNK_TIMEOUT_SECONDS,
                    visual_title=transcript.title,
                    visual_catalog=tuple(
                        (item.image_id, item.timestamps) for item in group
                    ),
                )
            )
        payloads = yield _VisualBatchPlan(tuple(visual_requests))
        if (
            not isinstance(payloads, tuple)
            or len(payloads) != len(visual_requests)
        ):
            raise TypeError("visual plan payload order is incomplete")
        for group, request, raw_payload in zip(
            groups,
            visual_requests,
            payloads,
            strict=True,
        ):
            payload = self._validated_visual_payload(request, raw_payload)
            expected = {item.image_id: item.timestamps for item in group}
            for image in payload.images:
                # Do not repeat a generic grid disclaimer after reliable
                # facts. Specific unreadable code/parameters remain source
                # limitations even when another part of that grid is clear.
                if not image.facts and image.uncertainty.strip():
                    notices.append(
                        f"{image.image_id}：{image.uncertainty.strip()}"
                    )
                elif image.facts and _specific_visual_uncertainty(image.uncertainty):
                    times = expected[image.image_id]
                    start, end = min(times), max(times)
                    gap = (
                        f"{_note_time_label(start)}"
                        + (f"–{_note_time_label(end)}" if end != start else "")
                        + f" 的画面：{image.uncertainty.strip()}"
                    )
                    visual_gaps.append(gap)
                    sources.append(_NoteSource(
                        f"{image.image_id}-uncertainty", "reference", start, end,
                        "已识别画面的具体信息缺口（不是已确认事实）：" + gap
                        + "。讲解相应步骤时保留该缺口，不猜测或补造缺失内容。",
                        len(sources) + 1,
                    ))
                for index, fact in enumerate(image.facts, 1):
                    timestamp = _exact_visual_time(fact.timestamp_seconds, expected[image.image_id])
                    evidence = AiSummaryVisualEvidenceDTO(timestamp, fact.text)
                    visual_evidence.append(evidence)
                    sources.append(_NoteSource(f"{image.image_id}-fact-{index}", "visual", timestamp, timestamp, fact.text, len(sources) + 1))
        sources.sort(key=lambda source: (source.start, source.order))
        batches = self._source_batches(transcript.title, template, sources, note_visual_mode=note_visual_mode, note_max_images=note_max_images)
        results = []
        for index, batch in enumerate(batches, 1):
            report_note_generation_progress(
                "generate_ai_summary",
                f"正在编写第 {index}/{len(batches)} 部分讲义；已完成 {index - 1}/{len(batches)} 部分。",
                (index - 1) / len(batches) * 100.0,
            )
            prompt = build_ai_note_part_prompt(title=transcript.title, template=template, sources_text=_render_note_sources(batch), index=index, total=len(batches),
                note_visual_mode=note_visual_mode, note_max_images=note_max_images)
            self._request_validator(())([{"role": "user", "content": prompt}], AiSummaryPayload)

            def validate_part_candidate(
                candidate: BaseModel,
                batch=tuple(batch),
            ) -> object:
                if not isinstance(candidate, AiSummaryPayload):
                    raise TypeError("body part hedge candidate has the wrong schema")
                _note_part_result(candidate, list(batch), transcript)
                return candidate

            payload = yield _NoteRequest(
                [{"role": "user", "content": prompt}],
                AiSummaryPayload,
                candidate_validator=validate_part_candidate,
                part_index=index,
                part_total=len(batches),
            )
            results.append(_note_part_result(payload, batch, transcript))
            report_note_generation_progress(
                "generate_ai_summary",
                f"已完成第 {index}/{len(batches)} 部分讲义。",
                index / len(batches) * 100.0,
            )
        note = _merge_note_parts(transcript.title, results, visual_evidence, notices,
            note_visual_mode=note_visual_mode, note_max_images=note_max_images,
            note_image_min_gap_seconds=note_image_min_gap_seconds, visual_gaps=visual_gaps)
        note = _finalize_ai_summary_images(note=note, duration_seconds=transcript.duration_seconds)
        report_note_generation_progress(
            "generate_ai_summary",
            "讲义正文初稿已完成，准备检查完整性与引用。",
            100.0,
        )
        return note

    def _visual_group_fits(self, title: str, group: list[_VisualInput]) -> bool:
        if not group or len(group) > MODEL_INPUT_MAX_IMAGES_PER_REQUEST:
            return False
        messages = self._visual_messages(title, group)
        estimated_tokens = _note_request_tokens(
            messages, AiNoteVisualPayload, tuple(item.estimated_tokens for item in group)
        )
        return (
            estimated_tokens <= min(
                int(self._available() * 0.85),
                MODEL_INPUT_MAX_ESTIMATED_TOKENS_PER_REQUEST,
            )
            and sum(item.jpeg_bytes for item in group) <= MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST
            and sum(item.base64_bytes for item in group) <= MODEL_INPUT_MAX_BASE64_BYTES_PER_REQUEST
            and _note_request_serialized_bytes(messages, AiNoteVisualPayload)
            <= MODEL_INPUT_MAX_SERIALIZED_BYTES_PER_REQUEST
        )

    @staticmethod
    def _visual_messages(title: str, group: list[_VisualInput]) -> list[dict[str, object]]:
        prompt = build_ai_note_visual_prompt(
            title=title,
            images=[(item.image_id, item.timestamps) for item in group],
        )
        return [{
            "role": "user",
            "content": [{"type": "text", "text": prompt}, *(dict(item.image_part) for item in group)],
        }]




class ConfiguredNoteGenerator:
    """按当前设置懒加载并复用 AI 笔记生成器。"""

    def __init__(self, root_dir: Path, usage_recorder: LlmUsageRecorder | None = None) -> None:
        self._root_dir = root_dir
        self._usage_recorder = usage_recorder
        self._config_path = root_dir / "config" / "settings.toml"
        self._dotenv_path = root_dir / ".env"
        self._lock = Lock()
        self._signature: tuple[object, ...] | None = None
        self._generator: LiteLLMNoteGenerator | None = None

    def run_ai_summary(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
    ) -> GeneratedVideoAiNoteDTO:
        generator = self._get_generator()
        settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
        return generator.run_ai_summary(
            transcript=transcript,
            summary=summary,
            visual_context=visual_context,
            template=template,
            multimodal_enabled=settings.generation.ai_summary_multimodal_enabled,
            note_visual_mode=settings.generation.note_visual_mode,
            note_max_images=settings.generation.note_max_images,
            note_image_min_gap_seconds=settings.generation.note_image_min_gap_seconds,
        )

    async def arun_ai_summary(self, **kwargs) -> GeneratedVideoAiNoteDTO:
        generator = self._get_generator()
        settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
        return await generator.arun_ai_summary(**kwargs,
            multimodal_enabled=settings.generation.ai_summary_multimodal_enabled,
            note_visual_mode=settings.generation.note_visual_mode,
            note_max_images=settings.generation.note_max_images,
            note_image_min_gap_seconds=settings.generation.note_image_min_gap_seconds)

    def _get_generator(self) -> LiteLLMNoteGenerator:
        ensure_settings_file(self._config_path)
        signature = (
            preference_cache_key(),
            self._config_path.read_text(encoding="utf-8"),
            self._dotenv_path.read_text(encoding="utf-8") if self._dotenv_path.exists() else "",
        )
        with self._lock:
            if self._generator is None or signature != self._signature:
                settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
                self._generator = LiteLLMNoteGenerator(build_litellm_completion_gateway(
                    settings,
                    usage_recorder=self._usage_recorder,
                    usage_category=LlmUsageCategory.GENERATION if self._usage_recorder is not None else None,
                ), context_window_tokens=settings.agent_context.window_tokens,
                    reserved_output_tokens=settings.agent_context.reserved_output_tokens,
                    review_enabled=False, review_thin_notes=True)
                self._signature = signature
            return self._generator
