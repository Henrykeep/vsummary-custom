"""Same-job successful request replay through the real note workflow, offline."""

import asyncio
from copy import deepcopy
from dataclasses import replace
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image
from pydantic import BaseModel

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import (
    LLMFirstChunkTimeoutError,
    LLMFirstContentTimeoutError,
    LLMStreamIncompleteError,
)
from backend.video_summary.generation.checkpoints import (
    bind_generation_checkpoints,
    checkpoint_identity,
    clear_generation_checkpoints,
    implementation_fingerprint,
    load_checkpoint,
    store_checkpoint,
)
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiNoteVisualPayload,
    AiSummaryPayload,
    LiteLLMNoteGenerator,
    _NoteRequest,
)
from backend.video_summary.infrastructure.llm.note_quality_review import NoteQualityReviewPayload
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
    VideoVisualInputFrameDTO,
)
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError


ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"


def request_text(messages):
    return "\n".join(message["content"] if isinstance(message["content"], str) else "\n".join(
        part["text"] for part in message["content"] if part.get("type") == "text") for message in messages)


class NoteStepCheckpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        ROOT.mkdir(parents=True, exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=ROOT, prefix="note-step-checkpoints-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        frames = []
        for index in range(3):
            image = self.root / f"image-{index}.jpg"
            Image.new("RGB", (64, 48), (40 + index * 20, 70, 80)).save(image)
            frames.append(VideoVisualInputFrameDTO(f"frame-{index}", index * 10 + .125, image.name, image,
                evidence_timestamps=(index * 10 + .125,)))
        self.arguments = dict(
            transcript=VideoTranscriptDTO("series", "video", "DDS 全部输入", 120, [
                TranscriptSegmentDTO(index * 10, (index + 1) * 10,
                    f"第{index + 1}段独有条件。\n  " + "先停止旧节点，再启动新节点，核对实际输出。" * 12 + "\n尾部保留。  ")
                for index in range(12)]),
            summary=None,
            visual_context=VideoAiNoteVisualContextDTO(frames=frames,
                evidence_timestamps=tuple(frame.timestamp_seconds for frame in frames)),
            template="detailed", multimodal_enabled=True, note_visual_mode="off", note_max_images=0,
            note_image_min_gap_seconds=5,
        )
        self.requests = []
        self.fail_at = None
        self.failures_by_request = {}
        self.failure_predicate = None
        self.failure = TimeoutError("provider interrupted")
        self.reply_override = None
        self.gateway = Mock(cache_identity="provider|endpoint|credential-scope|model|high")
        self.gateway.acomplete_structured = self.provider
        self.generator = LiteLLMNoteGenerator(self.gateway, context_window_tokens=10000, reserved_output_tokens=600)
        logger = patch(NOTE_MODULE + ".log_llm_event")
        logger.start()
        self.addCleanup(logger.stop)

    def reply(self, messages, model):
        text = request_text(messages)
        if model is AiNoteVisualPayload:
            images = re.findall(r"(image-\d+): 允许时间 ([\d., ]+)", text)
            self.assertTrue(images)
            return {"images": [{"image_id": image_id,
                "facts": [{"timestamp_seconds": float(times.split(",")[0]), "text": f"画面{image_id}确认独有步骤。"}],
                "uncertainty": ""} for image_id, times in images]}
        if model is NoteQualityReviewPayload:
            data = json.loads(text.split("审查材料JSON：\n", 1)[1])
            return {"draft_sha256": data["draft_sha256"], "coverage": [
                {"source_id": source["source_id"], "status": "covered", "paragraph_ids": [data["paragraphs"][0]["paragraph_id"]]}
                for source in data["sources"]], "patches": [], "claim_reviews": [], "remaining_issues": []}
        sources = re.findall(r"<source source_id=(\S+) source_type=(\S+) start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", text)
        if not sources:
            return {"markdown": ["# 当前完整讲义", "", "保留实验顺序与实际结果。"], "visual_evidence": [], "citations": []}
        markdown = ["# 当前完整分块", ""]
        citations = []
        for index, (source_id, source_type, start, _end, content) in enumerate(sources, 1):
            markdown.extend([content + f" [{index}]", ""])
            if source_type in {"transcript", "visual"}:
                citations.append({"citation_id": index, "source_id": source_id,
                    "source_type": source_type, "timestamp_seconds": float(start)})
        return {"markdown": markdown, "visual_evidence": [], "citations": citations}

    async def provider(self, messages, **options):
        self.requests.append((deepcopy(messages), options))
        self.assertTrue(options["stream"])
        options["request_validator"](messages, options["response_model"])
        request_index = len(self.requests)
        if request_index == self.fail_at:
            raise self.failure
        if request_index in self.failures_by_request:
            raise self.failures_by_request[request_index]
        if self.failure_predicate is not None and self.failure_predicate(
            messages,
            options["response_model"],
        ):
            raise self.failure
        reply = self.reply_override(messages, options["response_model"]) if self.reply_override else self.reply(messages, options["response_model"])
        return options["response_model"].model_validate(reply)

    async def run_note(self, job="same-job", arguments=None):
        with bind_generation_checkpoints(self.root, job):
            return await self.generator.arun_ai_summary(**(arguments or self.arguments))

    def checkpoint_path(self, job="same-job"):
        return self.root / "llm-checkpoints" / job / "ai-summary.json"

    def checkpoint(self, job="same-job"):
        return json.loads(self.checkpoint_path(job).read_text(encoding="utf-8"))["payload"]

    def store_partial(self, payload, job="same-job"):
        with bind_generation_checkpoints(self.root, job):
            store_checkpoint("ai-summary", self.generator._checkpoint_identity(self.arguments), payload)

    def assert_partial(self, count, job="same-job"):
        payload = self.checkpoint(job)
        self.assertEqual(payload["checkpoint_kind"], "ai-summary-steps")
        self.assertEqual(len(payload["steps"]), count)
        self.assertNotIn("content", payload)
        self.assertNotIn("base64", json.dumps(payload))
        self.assertNotIn("data:image", json.dumps(payload))
        return payload

    def fragment_path(self, job="same-job"):
        return (
            self.root
            / "llm-checkpoints"
            / job
            / "ai-summary-visual-fragments.json"
        )

    def assert_visual_fragments(self, count, job="same-job"):
        payload = json.loads(
            self.fragment_path(job).read_text(encoding="utf-8")
        )["payload"]
        self.assertEqual(
            payload["checkpoint_kind"],
            "ai-summary-visual-fragments",
        )
        self.assertEqual(len(payload["responses"]), count)
        self.assertNotIn("base64", json.dumps(payload))
        self.assertNotIn("data:image", json.dumps(payload))
        return payload

    def generated_visual_plan(self):
        workflow = self.generator._ai_summary_requests(**self.arguments)
        plan = next(workflow)
        workflow.close()
        return plan

    def short_arguments(self):
        return {
            **self.arguments,
            "transcript": VideoTranscriptDTO(
                "series",
                "video",
                "短正文",
                10,
                [TranscriptSegmentDTO(0, 10, "先停止旧节点，再启动新节点。")],
            ),
            "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
            "template": "minimal",
            "multimodal_enabled": False,
        }

    def test_checkpoints_are_job_scoped_and_clear_only_current_job(self):
        identity = "shared-request-identity"
        first = {"checkpoint_kind": "ai-summary-steps", "version": 1, "steps": [{"job": "first"}]}
        second = {"checkpoint_kind": "ai-summary-steps", "version": 1, "steps": [{"job": "second"}]}
        with bind_generation_checkpoints(self.root, "job-a"):
            self.assertIsNone(load_checkpoint("ai-summary", identity))
            store_checkpoint("ai-summary", identity, first)
        with bind_generation_checkpoints(self.root, "job-b"):
            self.assertIsNone(load_checkpoint("ai-summary", identity))
            store_checkpoint("ai-summary", identity, second)

        self.assertTrue(self.checkpoint_path("job-a").is_file())
        self.assertTrue(self.checkpoint_path("job-b").is_file())
        clear_generation_checkpoints(self.root, "job-a")
        self.assertFalse(self.checkpoint_path("job-a").exists())
        with bind_generation_checkpoints(self.root, "job-b"):
            self.assertEqual(load_checkpoint("ai-summary", identity), second)

    async def test_later_visual_failure_reuses_validated_images_then_keeps_all_text_in_order(self):
        self.generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
        )
        self.fail_at = 2
        with self.assertRaises(TimeoutError):
            await self.run_note()
        self.assertFalse(self.checkpoint_path().exists())
        self.assert_visual_fragments(1)
        first_image_request = self.requests[0][0]
        second_image_request = self.requests[1][0]
        self.assertEqual(len(first_image_request[0]["content"]) - 1, 2)
        self.assertEqual(len(second_image_request[0]["content"]) - 1, 1)
        self.fail_at = None
        result = await self.run_note()
        self.assertEqual(self.requests[2][0], second_image_request)
        self.assertEqual(sum(messages == first_image_request for messages, _options in self.requests), 1)
        for segment in self.arguments["transcript"].segments:
            self.assertIn(segment.text, result.content)
        actual_text = [citation.slots[1].text for citation in result.citations if citation.source_type == "transcript"]
        self.assertEqual(actual_text, [segment.text for segment in self.arguments["transcript"].segments])
        self.assertEqual(len(result.visual_evidence), 3)
        self.assertNotIn("checkpoint_kind", self.checkpoint())
        calls = len(self.requests)
        self.assertEqual(await self.run_note(), result)
        self.assertEqual(len(self.requests), calls, "Final complete checkpoint must still avoid every request")

    async def test_split_single_image_watchdog_degrades_and_completes_note(self):
        self.generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
        )

        def fail_batch_then_second_image(messages, model):
            if model is not AiNoteVisualPayload:
                return False
            images = re.findall(r"(image-\d+): 允许时间", request_text(messages))
            return images in (
                ["image-1", "image-2"],
                ["image-2"],
            )

        for index, error in enumerate((
            LLMFirstChunkTimeoutError("visual stream stayed silent"),
            LLMFirstContentTimeoutError("visual reasoning never became content"),
        )):
            with self.subTest(error_type=type(error).__name__):
                job = f"degrade-{index}"
                self.requests.clear()
                self.failure = error
                self.failure_predicate = fail_batch_then_second_image

                result = await self.run_note(job=job)

                visual_requests = [
                    (messages, options)
                    for messages, options in self.requests
                    if options["response_model"] is AiNoteVisualPayload
                ]
                self.assertEqual(len(visual_requests), 4)
                self.assertEqual(
                    sorted(
                        len(request[0]["content"]) - 1
                        for request, _options in visual_requests
                    ),
                    [1, 1, 1, 2],
                )
                for segment in self.arguments["transcript"].segments:
                    self.assertIn(segment.text, result.content)
                self.assertIn("无法读取的画面", result.content)
                self.assertIn(
                    "image-2：画面读取超时，本图未作为讲义、引用或截图依据",
                    result.content,
                )
                self.assertEqual(len(result.visual_evidence), 2)
                self.assertFalse(any(
                    "image-2" in slot.text
                    for citation in result.citations
                    for slot in citation.slots
                ))

                fragment = self.assert_visual_fragments(2, job=job)
                fragment_images = [
                    image["image_id"]
                    for payload in fragment["responses"].values()
                    for image in payload["images"]
                ]
                self.assertNotIn("image-2", fragment_images)
                self.assertTrue(self.checkpoint_path(job).is_file())

    async def test_split_watchdog_does_not_swallow_other_single_image_failures(self):
        self.generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
        )
        for index, terminal_error in enumerate((
            LLMStreamIncompleteError(retryable=False),
            TimeoutError("provider transport timeout"),
        )):
            with self.subTest(error_type=type(terminal_error).__name__):
                job = f"non-degradable-{index}"
                calls = []

                async def provider(messages, **options):
                    calls.append((messages, options))
                    self.assertTrue(options["stream"])
                    options["request_validator"](messages, options["response_model"])
                    self.assertIs(options["response_model"], AiNoteVisualPayload)
                    images = re.findall(r"(image-\d+): 允许时间", request_text(messages))
                    if len(images) == 2:
                        raise LLMFirstContentTimeoutError("batch reasoning became silent")
                    if images == ["image-1"]:
                        return AiNoteVisualPayload.model_validate(
                            self.reply(messages, AiNoteVisualPayload)
                        )
                    if images == ["image-3"]:
                        return AiNoteVisualPayload.model_validate(
                            self.reply(messages, AiNoteVisualPayload)
                        )
                    self.assertEqual(images, ["image-2"])
                    raise terminal_error

                self.gateway.acomplete_structured = provider

                with self.assertRaises(type(terminal_error)):
                    await self.run_note(job=job)

                self.assertEqual(
                    sorted(
                        re.findall(r"(image-\d+): 允许时间", request_text(messages))
                        for messages, _options in calls
                    ),
                    [
                        ["image-1"],
                        ["image-1", "image-2"],
                        ["image-2"],
                        ["image-3"],
                    ],
                )
                self.assertFalse(any(
                    options["response_model"] is AiSummaryPayload
                    for _messages, options in calls
                ))
                self.assertFalse(self.checkpoint_path(job).exists())
                fragments = self.assert_visual_fragments(2, job=job)
                self.assertEqual(
                    sorted(
                        image["image_id"]
                        for payload in fragments["responses"].values()
                        for image in payload["images"]
                    ),
                    ["image-1", "image-3"],
                )

    def test_generator_source_change_disables_legacy_parent_identity(self):
        snapshot = self.generator._semantic_implementation_snapshot
        identities = self.generator._checkpoint_identities(self.arguments)
        self.assertEqual(
            len(identities),
            1,
            "The prefetch orchestration changes generator semantics and must not "
            "admit the untouched-r26 compatibility identity",
        )
        self.assertTrue(identities[0])
        changed = ("changed-current-source", "changed-legacy-source")
        with patch(NOTE_MODULE + ".implementation_fingerprint", side_effect=changed):
            self.assertEqual(
                self.generator._checkpoint_identities(self.arguments),
                identities,
                "An already-created generator must keep the source manifest it started with",
            )
            restarted = LiteLLMNoteGenerator(self.gateway)
            restarted_identities = restarted._checkpoint_identities(self.arguments)
        self.assertEqual(restarted._semantic_implementation_snapshot, changed)
        self.assertEqual(len(restarted_identities), 1)
        self.assertNotEqual(restarted_identities, identities)
        self.assertNotEqual(restarted._semantic_implementation_snapshot, snapshot)

    async def test_later_body_failure_reuses_all_visual_batches_and_successful_first_body(self):
        self.fail_at = 5
        with self.assertRaises(TimeoutError):
            await self.run_note()
        self.assert_partial(4)
        self.assertIs(self.requests[-1][1]["response_model"], AiSummaryPayload)
        failed_messages = self.requests[-1][0]
        self.fail_at = None
        result = await self.run_note()
        self.assertEqual(self.requests[5][0], failed_messages)
        self.assertTrue(all(options["response_model"] is AiSummaryPayload for _messages, options in self.requests[5:]))
        self.assertIn(self.arguments["transcript"].segments[-1].text, result.content)

    async def test_cached_payload_schema_and_business_validation_are_reapplied(self):
        plan = self.generated_visual_plan()
        request = plan.requests[0]
        parent = self.generator._checkpoint_identity(self.arguments)
        identity = self.generator._request_checkpoint_identity(parent, 0, request)
        for index, invalid in enumerate((
            {"images": "bad schema"},
            {"images": []},
            {
                "images": [{
                    "image_id": "image-1",
                    "facts": [{
                        "timestamp_seconds": 9999,
                        "text": "wrong source",
                    }],
                    "uncertainty": "",
                }],
            },
        )):
            with self.subTest(invalid=invalid):
                job = f"invalid-cache-{index}"
                altered = {
                    "checkpoint_kind": "ai-summary-steps",
                    "version": 1,
                    "steps": [{"identity": identity, "response": invalid}],
                }
                self.store_partial(altered, job=job)
                count = len(self.requests)
                self.fail_at = count + 1
                with self.assertRaises(TimeoutError):
                    await self.run_note(job=job)
                self.assertEqual(self.requests[count][0], request.messages)
                self.assert_partial(0, job=job)

    async def test_complete_cache_is_revalidated_for_body_images_and_citations(self):
        result = await self.run_note()
        final = deepcopy(self.checkpoint())
        self.assertIn("[1]", result.content)

        corruptions = []
        title_only = deepcopy(final)
        title_only["content"] = "# 只有标题"
        corruptions.append(title_only)
        bad_image = deepcopy(final)
        bad_image["content"] = result.content + "\n\n[[IMG:9999]]"
        corruptions.append(bad_image)
        bad_citation = deepcopy(final)
        bad_citation["citations"][0]["slots"][0]["text"] = "当前原文中不存在"
        corruptions.append(bad_citation)

        for corruption in corruptions:
            with self.subTest(content=corruption["content"][:20]):
                self.store_partial(corruption)
                count = len(self.requests)
                self.fail_at = count + 1
                with self.assertRaises(TimeoutError):
                    await self.run_note()
                self.assertGreater(len(self.requests), count)
                self.fail_at = None

    async def test_restored_step_control_signals_propagate_without_replay_or_rewrite(self):
        self.fail_at = 4
        with self.assertRaises(TimeoutError):
            await self.run_note()
        self.assert_partial(3)
        before = self.checkpoint_path().read_bytes()
        original = self.generator._ai_summary_requests

        for control_error in (
            GenerateCancelledError("任务已取消"),
            JobLeaseLostError("lease lost"),
        ):
            with self.subTest(control=type(control_error).__name__):
                def controlled_workflow(**kwargs):
                    workflow = original(**kwargs)
                    yield next(workflow)
                    raise control_error

                self.generator._ai_summary_requests = controlled_workflow
                count = len(self.requests)
                with self.assertRaises(type(control_error)):
                    await self.run_note()
                self.assertEqual(len(self.requests), count)
                self.assertEqual(self.checkpoint_path().read_bytes(), before)
        self.generator._ai_summary_requests = original

    def test_semantic_version_and_generator_source_close_legacy_compatibility(self):
        with patch(NOTE_MODULE + ".implementation_fingerprint", wraps=implementation_fingerprint) as fingerprint:
            generator = LiteLLMNoteGenerator(self.gateway)
            identities = generator._checkpoint_identities(self.arguments)
        self.assertEqual(len(identities), 1)
        current_paths = fingerprint.call_args_list[0].args[0]
        self.assertTrue(any(Path(path).name == "litellm_note_generator.py" for path in current_paths))
        self.assertTrue(any(Path(path).name == "note_images.py" for path in current_paths))
        with patch(NOTE_MODULE + ".NOTE_CHECKPOINT_SEMANTIC_VERSION", 4):
            self.assertEqual(len(generator._checkpoint_identities(self.arguments)), 1)

    async def test_new_invalid_visual_or_empty_body_does_not_cache_the_failed_step(self):
        self.reply_override = lambda _messages, _model: {"images": []}
        with self.assertRaises(UserVisibleError) as caught:
            await self.run_note()
        self.assertEqual(caught.exception.code, "ai_note_visual_coverage_invalid")
        self.assertFalse(self.checkpoint_path().exists())
        self.reply_override = lambda messages, model: self.reply(messages, model) if model is AiNoteVisualPayload else {
            "markdown": ["# 只有标题"], "visual_evidence": [], "citations": []}
        with self.assertRaises(UserVisibleError):
            await self.run_note()
        self.assert_partial(3)

    async def test_schema_failure_and_provider_cancellation_never_become_successful_steps(self):
        for error in (asyncio.CancelledError(), RuntimeError("truncated stream"), TimeoutError("stream timeout")):
            with self.subTest(error=type(error).__name__):
                self.fail_at = len(self.requests) + 2
                self.failure = error
                with self.assertRaises(type(error)):
                    await self.run_note(job=type(error).__name__)
                self.assertFalse(
                    self.checkpoint_path(type(error).__name__).exists()
                )
                self.assert_visual_fragments(
                    1,
                    job=type(error).__name__,
                )

    async def test_cancellation_during_business_conversion_does_not_commit_current_step(self):
        original = self.generator._acomplete_visual_plan

        async def cancel_before_main_commit(*args, **kwargs):
            result = await original(*args, **kwargs)
            asyncio.current_task().cancel()
            return result

        self.generator._acomplete_visual_plan = cancel_before_main_commit
        with self.assertRaises(asyncio.CancelledError):
            await self.run_note()
        self.assertFalse(self.checkpoint_path().exists())
        self.assert_visual_fragments(3)
        self.assertEqual(len(self.requests), 3)

    async def test_same_job_but_source_title_time_image_or_model_change_invalidates_prefix(self):
        self.fail_at = 4
        with self.assertRaises(TimeoutError):
            await self.run_note(job="base-identity")
        original = deepcopy(self.assert_partial(3, job="base-identity"))
        for mutation in ("text", "title", "time", "image", "model"):
            with self.subTest(mutation=mutation):
                arguments = self.arguments
                transcript = arguments["transcript"]
                job = f"changed-{mutation}"
                self.store_partial(original, job=job)
                if mutation == "text":
                    arguments = {**arguments, "transcript": replace(transcript, segments=[
                        replace(transcript.segments[0], text="修改来源：" + transcript.segments[0].text), *transcript.segments[1:]])}
                elif mutation == "title":
                    arguments = {**arguments, "transcript": replace(transcript, title="另一课节")}
                elif mutation == "time":
                    arguments = {**arguments, "transcript": replace(transcript, segments=[
                        replace(transcript.segments[0], start_seconds=.01), *transcript.segments[1:]])}
                elif mutation == "image":
                    Image.new("RGB", (64, 48), (99, 20, 10)).save(arguments["visual_context"].frames[0].image_path)
                elif mutation == "model":
                    self.gateway.cache_identity += "new-model"
                try:
                    count = len(self.requests)
                    self.fail_at = count + 1
                    with self.assertRaises(TimeoutError):
                        await self.run_note(job=job, arguments=arguments)
                    self.assertIn(
                        "image-1:",
                        request_text(self.requests[count][0]),
                    )
                finally:
                    self.fail_at = None
                    if mutation == "model":
                        self.gateway.cache_identity = (
                            "provider|endpoint|credential-scope|model|high"
                        )

    def test_request_identity_covers_semantics_but_not_recoverable_transport_controls(self):
        class DifferentResponse(BaseModel):
            changed: str

        request = _NoteRequest([{"role": "user", "content": [
            {"type": "text", "text": "完整来源，尾部不可遗漏。"},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAA="}},
        ]}], AiNoteVisualPayload, (4096,))
        identity = self.generator._request_checkpoint_identity("parent", 0, request)
        transport_variants = [
            replace(request, timeout=420),
            replace(request, retries=0),
            replace(request, first_chunk_timeout=30),
            replace(request, candidate_validator=lambda _payload: None),
        ]
        for variant in transport_variants:
            self.assertEqual(identity, self.generator._request_checkpoint_identity("parent", 0, variant))
        self.assertEqual(
            identity,
            LiteLLMNoteGenerator(
                self.gateway,
                context_window_tokens=10000,
                reserved_output_tokens=600,
                content_hedge_after_seconds=120,
            )._request_checkpoint_identity("parent", 0, request),
        )
        variants = [replace(request, temperature=.8),
            replace(request, image_tokens=(8192,)), replace(request, response_model=DifferentResponse),
            replace(request, messages=[{"role": "user", "content": "changed tail"}]),
            replace(request, messages=[{"role": "user", "content": [
                {"type": "text", "text": "完整来源，尾部不可遗漏。"},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAB="}},
            ]}])]
        for variant in variants:
            self.assertNotEqual(identity, self.generator._request_checkpoint_identity("parent", 0, variant))
        self.assertNotEqual(identity, self.generator._request_checkpoint_identity("parent", 1, request))
        self.assertNotEqual(identity, self.generator._request_checkpoint_identity("other-parent", 0, request))
        self.generator._reserved_output_tokens += 1
        self.assertNotEqual(identity, self.generator._request_checkpoint_identity("parent", 0, request))
        self.generator._reserved_output_tokens -= 1
        self.generator._context_window_tokens += 1
        self.assertNotEqual(identity, self.generator._request_checkpoint_identity("parent", 0, request))
        self.assertIsNone(self.generator._request_checkpoint_identity(None, 0, request))

    def test_content_hedge_soft_clock_configuration_is_bounded(self):
        for valid in (None, 0, 1.0, 120, 180.0):
            with self.subTest(valid=valid):
                generator = LiteLLMNoteGenerator(
                    self.gateway,
                    content_hedge_after_seconds=valid,
                )
                self.assertEqual(
                    generator._content_hedge_after_seconds,
                    valid,
                )
        for invalid in (-0.001, 180.001, float("nan"), float("inf"), True, "180"):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    LiteLLMNoteGenerator(
                        self.gateway,
                        content_hedge_after_seconds=invalid,
                    )

    async def test_request_start_soft_clock_starts_exactly_one_backup_without_phases(
        self,
    ):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.02,
        )
        primary_started = asyncio.Event()
        primary_cancelled = asyncio.Event()
        backup_started = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                primary_started.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    primary_cancelled.set()
                    raise
            backup_started.set()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 备用正文", "", "备用先完整返回。"],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="request-start-phase-silence",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        await asyncio.wait_for(backup_started.wait(), timeout=1)
        result = await asyncio.wait_for(task, timeout=2)

        await asyncio.wait_for(primary_cancelled.wait(), timeout=1)
        self.assertIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_reasoning_near_deadline_does_not_restart_the_soft_clock(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.2,
        )
        reasoning_emitted = asyncio.Event()
        backup_started = asyncio.Event()
        primary_cancelled = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                await asyncio.sleep(0.12)
                options["stream_phase_callback"]("first_reasoning")
                reasoning_emitted.set()
                try:
                    await asyncio.Event().wait()
                except asyncio.CancelledError:
                    primary_cancelled.set()
                    raise
            backup_started.set()
            return AiSummaryPayload.model_validate({
                "markdown": [
                    "# 备用正文",
                    "",
                    "正常慢模型仍可在绝对截止后完整返回。",
                ],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="reasoning-near-absolute-deadline",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(reasoning_emitted.wait(), timeout=1)
        await asyncio.wait_for(
            backup_started.wait(),
            timeout=0.15,
            # Old behavior restarted the full 0.2s interval after reasoning.
        )
        result = await asyncio.wait_for(task, timeout=1)

        await asyncio.wait_for(primary_cancelled.wait(), timeout=1)
        self.assertIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_primary_finishing_before_phase_silence_deadline_does_not_hedge(
        self,
    ):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.05,
        )
        primary_started = asyncio.Event()
        release_primary = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            primary_started.set()
            await release_primary.wait()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 主正文", "", "主路在静默阈值内完成。"],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="primary-finishes-before-phase-silence",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        release_primary.set()
        result = await asyncio.wait_for(task, timeout=1)

        self.assertIn("主正文", result.content)
        self.assertEqual(len(calls), 1)

    async def test_backup_starts_when_primary_fails_after_phase_silence_deadline(
        self,
    ):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.03,
        )
        release_primary = asyncio.Event()
        backup_started = asyncio.Event()
        release_backup = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                await release_primary.wait()
                raise TimeoutError("primary failed after phase-silence deadline")
            backup_started.set()
            await release_backup.wait()
            return AiSummaryPayload.model_validate({
                "markdown": [
                    "# 备用正文",
                    "",
                    "截止之后主路失败，备用仍完整返回。",
                ],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="primary-fails-after-phase-silence",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(backup_started.wait(), timeout=1)
        release_primary.set()
        await asyncio.sleep(0.02)
        self.assertFalse(task.done())
        release_backup.set()
        result = await asyncio.wait_for(task, timeout=1)

        self.assertIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_primary_failing_before_phase_silence_deadline_does_not_hedge(
        self,
    ):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.05,
        )
        primary_started = asyncio.Event()
        release_primary = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            primary_started.set()
            await release_primary.wait()
            raise TimeoutError("primary failed before phase-silence deadline")

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="primary-fails-before-phase-silence",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        release_primary.set()
        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(task, timeout=1)

        self.assertEqual(len(calls), 1)

    async def test_request_without_business_validator_never_hedges(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(options))
            options["request_validator"](messages, options["response_model"])
            return AiSummaryPayload.model_validate({
                "markdown": ["# 正文", "", "没有业务预校验时也不冒险。"],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        request = _NoteRequest(
            [{"role": "user", "content": "完整请求"}],
            AiSummaryPayload,
        )
        payload = await generator._acomplete_note_request(request)

        self.assertIn("没有业务预校验", payload.markdown)
        self.assertEqual(len(calls), 1)
        self.assertNotIn("stream_phase_callback", calls[0])

    async def test_first_content_after_reasoning_cancels_pending_hedge(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.05,
        )
        content_received = asyncio.Event()
        release_primary = asyncio.Event()
        backup_started = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await asyncio.sleep(0)
                options["stream_phase_callback"]("first_content")
                content_received.set()
                await release_primary.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 主正文", "", "正文已经开始并完整返回。"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            raise AssertionError("content should suppress a pending hedge")

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="content-suppresses-hedge",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(content_received.wait(), timeout=1)
        await asyncio.sleep(0.08)
        self.assertFalse(backup_started.is_set())
        release_primary.set()
        result = await asyncio.wait_for(task, timeout=2)

        self.assertIn("主正文", result.content)
        self.assertEqual(len(calls), 1)

    async def test_primary_content_after_hedge_start_cancels_unfinished_backup(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        content_started = asyncio.Event()
        backup_cancelled = asyncio.Event()
        backup_finished = asyncio.Event()
        release_primary = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                options["stream_phase_callback"]("first_content")
                content_started.set()
                await release_primary.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 主正文", "", "主路开始正文后继续完成。"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                backup_cancelled.set()
                raise
            finally:
                backup_finished.set()

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="content-after-hedge-start",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(backup_started.wait(), timeout=1)
        await asyncio.wait_for(content_started.wait(), timeout=1)
        await asyncio.wait_for(backup_cancelled.wait(), timeout=1)
        await asyncio.wait_for(backup_finished.wait(), timeout=1)
        self.assertFalse(task.done())
        release_primary.set()
        result = await asyncio.wait_for(task, timeout=2)

        self.assertIn("主正文", result.content)
        self.assertNotIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_primary_finishing_during_waiter_reap_still_wins(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0.02,
        )
        release_content = asyncio.Event()
        release_primary = asyncio.Event()
        primary_finished = asyncio.Event()
        reap_gate = asyncio.Event()
        release_reap_gate = asyncio.Event()
        backup_started = asyncio.Event()
        backup_cancelled = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                await release_content.wait()
                options["stream_phase_callback"]("first_content")
                await release_primary.wait()
                primary_finished.set()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 主正文", "", "清理阶段内完成的主结果。"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                backup_cancelled.set()
                raise

        self.gateway.acomplete_structured = provider
        original_reap = generator._cancel_and_reap_hedge_task
        reap_calls = 0

        async def gated_reap(task):
            nonlocal reap_calls
            reap_calls += 1
            if reap_calls == 2:
                reap_gate.set()
                await release_reap_gate.wait()
            await original_reap(task)

        generator._cancel_and_reap_hedge_task = gated_reap
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="primary-during-waiter-reap",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(backup_started.wait(), timeout=1)
        release_content.set()
        await asyncio.wait_for(reap_gate.wait(), timeout=1)
        release_primary.set()
        await asyncio.wait_for(primary_finished.wait(), timeout=1)
        release_reap_gate.set()
        result = await asyncio.wait_for(task, timeout=2)

        self.assertIn("主正文", result.content)
        self.assertTrue(backup_started.is_set())
        self.assertTrue(backup_cancelled.is_set())
        self.assertEqual(len(calls), 2)

    async def test_primary_wins_same_turn_tie_with_completed_backup(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_returned = asyncio.Event()
        release_primary = asyncio.Event()
        calls = []
        original_wait = asyncio.wait

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_returned.wait()
                await release_primary.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 主正文", "", "主结果在同一轮完成。"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_returned.set()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 备用正文", "", "备用已完整返回。"],
                "visual_evidence": [],
                "citations": [],
            })

        async def delayed_snapshot(tasks, *args, **kwargs):
            done, pending = await original_wait(tasks, *args, **kwargs)
            if backup_returned.is_set() and not release_primary.is_set():
                release_primary.set()
                await asyncio.sleep(0)
            return done, pending

        self.gateway.acomplete_structured = provider
        self.generator = generator
        with patch(NOTE_MODULE + ".asyncio.wait", side_effect=delayed_snapshot):
            result = await asyncio.wait_for(
                self.run_note(
                    job="same-turn-primary-tie",
                    arguments=self.short_arguments(),
                ),
                timeout=2,
            )

        self.assertIn("主正文", result.content)
        self.assertNotIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_primary_content_wins_same_turn_tie_with_completed_unvalidated_backup(
        self,
    ):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_returned = asyncio.Event()
        inject_primary_content = asyncio.Event()
        content_emitted = asyncio.Event()
        release_primary = asyncio.Event()
        calls = []
        original_wait = asyncio.wait

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_returned.wait()
                await inject_primary_content.wait()
                options["stream_phase_callback"]("first_content")
                content_emitted.set()
                await release_primary.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": [
                        "# 主正文",
                        "",
                        "主路正文先于备用业务验收到达。",
                    ],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_returned.set()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 备用正文", "", "备用结果同一轮已完成。"],
                "visual_evidence": [],
                "citations": [],
            })

        async def delayed_snapshot(tasks, *args, **kwargs):
            done, pending = await original_wait(tasks, *args, **kwargs)
            if backup_returned.is_set() and not content_emitted.is_set():
                inject_primary_content.set()
                await asyncio.sleep(0)
            return done, pending

        self.gateway.acomplete_structured = provider
        self.generator = generator
        with patch(NOTE_MODULE + ".asyncio.wait", side_effect=delayed_snapshot):
            task = asyncio.create_task(
                self.run_note(
                    job="content-backup-same-turn-tie",
                    arguments=self.short_arguments(),
                )
            )
            await asyncio.wait_for(content_emitted.wait(), timeout=1)
            await asyncio.sleep(0.02)
            completed_before_primary = task.done()
            release_primary.set()
            result = await asyncio.wait_for(task, timeout=2)

        self.assertFalse(
            completed_before_primary,
            "An unvalidated completed backup must not beat first content",
        )
        self.assertIn("主正文", result.content)
        self.assertNotIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_body_hedge_backup_repeats_the_full_request_and_can_win(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        calls = []
        admissions = []
        phase_callback_presence = []
        primary_cancelled = asyncio.Event()

        async def provider(messages, **options):
            calls.append((deepcopy(messages), deepcopy(options["response_model"])))
            admissions.append(len(calls))
            phase_callback_presence.append(
                "stream_phase_callback" in options
            )
            self.assertTrue(options["stream"])
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                try:
                    await asyncio.Event().wait()
                finally:
                    primary_cancelled.set()
            return AiSummaryPayload.model_validate({
                "markdown": [
                    "# 备用正文",
                    "",
                    "备用候选在独立调用中完整返回。",
                ],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator

        result = await asyncio.wait_for(
            self.run_note(job="body-backup-wins", arguments=self.short_arguments()),
            timeout=2,
        )

        await asyncio.wait_for(primary_cancelled.wait(), timeout=1)
        self.assertIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)
        self.assertEqual(admissions, [1, 2])
        self.assertEqual(phase_callback_presence, [True, False])
        self.assertEqual(calls[0][0], calls[1][0])
        self.assertIs(calls[0][1], calls[1][1])

    async def test_body_hedge_lets_a_slow_but_normal_primary_win_and_reaps_backup(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        backup_cancelled = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                options["stream_phase_callback"]("first_content")
                return AiSummaryPayload.model_validate({
                    "markdown": [
                        "# 主正文",
                        "",
                        "主请求只是正常慢，最终完整返回。",
                    ],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                backup_cancelled.set()

        self.gateway.acomplete_structured = provider
        self.generator = generator

        result = await asyncio.wait_for(
            self.run_note(job="slow-normal-primary", arguments=self.short_arguments()),
            timeout=2,
        )

        await asyncio.wait_for(backup_started.wait(), timeout=1)
        await asyncio.wait_for(backup_cancelled.wait(), timeout=1)
        self.assertIn("主正文", result.content)
        self.assertNotIn("备用", result.content)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0], calls[1])

    async def test_body_hedge_double_failure_leaves_no_partial_checkpoint(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
            else:
                backup_started.set()
            raise LLMFirstContentTimeoutError("reasoning without body content")

        self.gateway.acomplete_structured = provider
        self.generator = generator
        job = "body-double-failure"
        with self.assertRaises(LLMFirstContentTimeoutError):
            await asyncio.wait_for(
                self.run_note(job=job, arguments=self.short_arguments()),
                timeout=2,
            )

        self.assertEqual(len(calls), 2)
        self.assertFalse(self.checkpoint_path(job).exists())

    async def test_backup_continues_after_primary_reasoning_timeout(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        primary_failed = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                primary_failed.set()
                raise LLMFirstContentTimeoutError(
                    "primary reasoning never produced content"
                )
            backup_started.set()
            await primary_failed.wait()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 备用正文", "", "备用在主路失败后完整返回。"],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        result = await asyncio.wait_for(
            self.run_note(
                job="primary-failed-backup-wins",
                arguments=self.short_arguments(),
            ),
            timeout=2,
        )

        self.assertIn("备用正文", result.content)
        self.assertEqual(len(calls), 2)

    async def test_pending_backup_continues_after_primary_business_failure(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        primary_returned = asyncio.Event()
        release_backup = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                primary_returned.set()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 只有标题"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            await primary_returned.wait()
            await release_backup.wait()
            return AiSummaryPayload.model_validate({
                "markdown": [
                    "# 备用正文",
                    "",
                    "主路业务失败后，仍等待备用完整返回。",
                ],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="primary-invalid-pending-backup",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(primary_returned.wait(), timeout=1)
        await asyncio.sleep(0.02)
        self.assertFalse(task.done())
        release_backup.set()
        result = await asyncio.wait_for(task, timeout=2)

        self.assertIn("备用正文", result.content)
        self.assertNotIn("只有标题", result.content)
        self.assertEqual(len(calls), 2)

    async def test_business_invalid_primary_lets_valid_backup_win(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        primary_returned = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                primary_returned.set()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 只有标题"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            await primary_returned.wait()
            return AiSummaryPayload.model_validate({
                "markdown": [
                    "# 备用正文",
                    "",
                    "备用业务校验成功后才胜出。",
                ],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        result = await asyncio.wait_for(
            self.run_note(
                job="invalid-primary-valid-backup",
                arguments=self.short_arguments(),
            ),
            timeout=2,
        )

        self.assertIn("备用正文", result.content)
        self.assertNotIn("只有标题", result.content)
        self.assertEqual(len(calls), 2)

    async def test_degraded_visual_primary_does_not_starve_pending_backup(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
            content_hedge_after_seconds=0,
        )
        self.generator = generator
        request = self.generated_visual_plan().requests[0]
        self.assertEqual(len(request.image_tokens), 2)
        backup_started = asyncio.Event()
        primary_returned = asyncio.Event()
        release_backup = asyncio.Event()
        visual_widths = []

        async def provider(messages, **options):
            options["request_validator"](messages, options["response_model"])
            images = re.findall(
                r"(image-\d+): 允许时间",
                request_text(messages),
            )
            visual_widths.append(len(images))
            if len(images) == 2:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                primary_returned.set()
                degraded = AiNoteVisualPayload.model_validate(
                    self.reply(messages, AiNoteVisualPayload)
                )
                degraded._degraded_image_ids = ("image-1", "image-2")
                return degraded
            backup_started.set()
            await primary_returned.wait()
            await release_backup.wait()
            return AiNoteVisualPayload.model_validate(
                self.reply(messages, AiNoteVisualPayload)
            )

        self.gateway.acomplete_structured = provider
        task = asyncio.create_task(generator._acomplete_note_request(request))
        await asyncio.wait_for(primary_returned.wait(), timeout=1)
        await asyncio.sleep(0.02)
        self.assertFalse(task.done())
        release_backup.set()
        payload = await asyncio.wait_for(task, timeout=2)

        self.assertEqual(
            [image.image_id for image in payload.images],
            ["image-1", "image-2"],
        )
        self.assertEqual(getattr(payload, "_degraded_image_ids", ()), ())
        self.assertEqual(visual_widths, [2, 1, 1])

    async def test_body_hedge_external_cancel_reaps_both_lanes_without_checkpoint(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        primary_started = asyncio.Event()
        backup_started = asyncio.Event()
        primary_cancelled = asyncio.Event()
        backup_cancelled = asyncio.Event()
        release_cleanup = asyncio.Event()
        primary_finished = asyncio.Event()
        backup_finished = asyncio.Event()

        async def provider(messages, **options):
            options["request_validator"](messages, options["response_model"])
            index = (1 if not primary_started.is_set() else 2)
            try:
                if index == 1:
                    primary_started.set()
                    options["stream_phase_callback"]("first_reasoning")
                    lane_cancelled = primary_cancelled
                else:
                    backup_started.set()
                    lane_cancelled = backup_cancelled
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                lane_cancelled.set()
                await release_cleanup.wait()
                raise
            finally:
                (primary_finished if index == 1 else backup_finished).set()

        self.gateway.acomplete_structured = provider
        self.generator = generator
        job = "body-external-cancel"
        task = asyncio.create_task(
            self.run_note(job=job, arguments=self.short_arguments())
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        await asyncio.wait_for(backup_started.wait(), timeout=1)
        with patch(NOTE_MODULE + ".NOTE_HEDGE_REAP_TIMEOUT_SECONDS", 0.05):
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, timeout=0.5)

        self.assertTrue(primary_cancelled.is_set())
        self.assertTrue(backup_cancelled.is_set())
        release_cleanup.set()
        await asyncio.wait_for(primary_finished.wait(), timeout=1)
        await asyncio.wait_for(backup_finished.wait(), timeout=1)
        self.assertFalse(self.checkpoint_path(job).exists())

    async def test_primary_winner_latency_is_bounded_by_uncooperative_backup_cleanup(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_started = asyncio.Event()
        backup_cancelled = asyncio.Event()
        backup_finished = asyncio.Event()
        release_cleanup = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                options["stream_phase_callback"]("first_reasoning")
                await backup_started.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": ["# 主正文", "", "主结果完整返回。"],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                backup_cancelled.set()
                await release_cleanup.wait()
                raise
            finally:
                backup_finished.set()

        self.gateway.acomplete_structured = provider
        self.generator = generator
        with patch(NOTE_MODULE + ".NOTE_HEDGE_REAP_TIMEOUT_SECONDS", 0.05):
            result = await asyncio.wait_for(
                self.run_note(
                    job="bounded-winner-reap",
                    arguments=self.short_arguments(),
                ),
                timeout=0.5,
            )

        self.assertIn("主正文", result.content)
        self.assertTrue(backup_cancelled.is_set())
        release_cleanup.set()
        await asyncio.wait_for(backup_finished.wait(), timeout=1)
        self.assertEqual(len(calls), 2)

    async def test_schema_valid_but_business_invalid_body_backup_cannot_win(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            content_hedge_after_seconds=0,
        )
        backup_returned = asyncio.Event()
        release_primary = asyncio.Event()
        primary_started = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            calls.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(calls) == 1:
                primary_started.set()
                options["stream_phase_callback"]("first_reasoning")
                await release_primary.wait()
                return AiSummaryPayload.model_validate({
                    "markdown": [
                        "# 主正文有效",
                        "",
                        "主候选包含可发布正文。",
                    ],
                    "visual_evidence": [],
                    "citations": [],
                })
            backup_returned.set()
            return AiSummaryPayload.model_validate({
                "markdown": ["# 只有标题"],
                "visual_evidence": [],
                "citations": [],
            })

        self.gateway.acomplete_structured = provider
        self.generator = generator
        task = asyncio.create_task(
            self.run_note(
                job="business-invalid-backup",
                arguments=self.short_arguments(),
            )
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        await asyncio.wait_for(backup_returned.wait(), timeout=1)
        await asyncio.sleep(0.03)
        self.assertFalse(
            task.done(),
            "Schema-valid title-only backup must not displace the primary",
        )
        release_primary.set()
        result = await asyncio.wait_for(task, timeout=2)

        self.assertIn("主正文有效", result.content)
        self.assertNotIn("只有标题", result.content)
        self.assertEqual(len(calls), 2)

    async def test_two_image_hedge_backup_is_per_image_and_primary_is_reaped(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
            content_hedge_after_seconds=0,
        )
        self.generator = generator
        plan = self.generated_visual_plan()
        request = plan.requests[0]
        self.assertEqual(len(request.image_tokens), 2)
        primary_cancelled = asyncio.Event()
        visual_widths = []

        async def provider(messages, **options):
            options["request_validator"](messages, options["response_model"])
            images = re.findall(
                r"(image-\d+): 允许时间",
                request_text(messages),
            )
            visual_widths.append(len(images))
            if len(images) == 2:
                options["stream_phase_callback"]("first_reasoning")
                try:
                    await asyncio.Event().wait()
                finally:
                    primary_cancelled.set()
            return AiNoteVisualPayload.model_validate(
                self.reply(messages, AiNoteVisualPayload)
            )

        self.gateway.acomplete_structured = provider
        self.generator = generator
        payload = await asyncio.wait_for(
            generator._acomplete_note_request(request),
            timeout=2,
        )

        await asyncio.wait_for(primary_cancelled.wait(), timeout=1)
        self.assertEqual(
            [image.image_id for image in payload.images],
            ["image-1", "image-2"],
        )
        self.assertEqual(visual_widths, [2, 1, 1])

    async def test_degraded_visual_backup_cannot_win_or_leak_fragments(self):
        generator = LiteLLMNoteGenerator(
            self.gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
            content_hedge_after_seconds=0,
        )
        self.generator = generator
        plan = self.generated_visual_plan()
        request = plan.requests[0]
        self.assertEqual(len(request.image_tokens), 2)
        primary_started = asyncio.Event()
        release_primary = asyncio.Event()
        degraded_backup_attempted = asyncio.Event()
        calls = []

        async def provider(messages, **options):
            options["request_validator"](messages, options["response_model"])
            images = re.findall(
                r"(image-\d+): 允许时间",
                request_text(messages),
            )
            calls.append(images)
            if len(images) == 2:
                primary_started.set()
                options["stream_phase_callback"]("first_reasoning")
                await release_primary.wait()
            elif images == ["image-2"]:
                degraded_backup_attempted.set()
                raise LLMFirstContentTimeoutError(
                    "backup image-2 reasoning never produced content"
                )
            return AiNoteVisualPayload.model_validate(
                self.reply(messages, AiNoteVisualPayload)
            )

        self.gateway.acomplete_structured = provider
        self.generator = generator
        fragments = {}
        task = asyncio.create_task(
            generator._run_visual_group(request, fragments)
        )
        await asyncio.wait_for(primary_started.wait(), timeout=1)
        await asyncio.wait_for(degraded_backup_attempted.wait(), timeout=1)
        await asyncio.sleep(0.03)
        self.assertFalse(task.done())
        release_primary.set()
        payload, collected, error = await asyncio.wait_for(task, timeout=2)

        self.assertIsNone(error)
        self.assertEqual(
            [image.image_id for image in payload.images],
            ["image-1", "image-2"],
        )
        self.assertEqual(getattr(payload, "_degraded_image_ids", ()), ())
        self.assertEqual(collected, {})
        self.assertEqual(
            calls,
            [["image-1", "image-2"], ["image-1"], ["image-2"]],
        )

    async def test_review_failure_keeps_draft_step_but_only_complete_review_is_final(self):
        self.arguments = {**self.arguments,
            "transcript": VideoTranscriptDTO("series", "video", "当前课节", 10, [TranscriptSegmentDTO(0, 10, "明确操作与结果。")]),
            "visual_context": VideoAiNoteVisualContextDTO(frames=[]), "multimodal_enabled": False}
        self.generator = LiteLLMNoteGenerator(self.gateway, review_enabled=True)
        self.fail_at = 2
        with self.assertRaises(UserVisibleError) as caught:
            await self.run_note()
        self.assertEqual(caught.exception.code, "ai_note_review_timeout")
        self.assert_partial(1)
        self.fail_at = None
        result = await self.run_note()
        self.assertEqual(len(self.requests), 3)
        self.assertIs(self.requests[-1][1]["response_model"], NoteQualityReviewPayload)
        self.assertEqual(self.requests[-1][1]["timeout"], 420)
        self.assertIn("保留实验顺序", result.content)
        self.assertNotIn("checkpoint_kind", self.checkpoint())

    async def test_request_mismatch_and_tampered_or_other_job_checkpoint_cannot_be_reused(self):
        self.fail_at = 4
        with self.assertRaises(TimeoutError):
            await self.run_note()
        original = deepcopy(self.assert_partial(3))
        first_visual_request = deepcopy(self.requests[0][0])
        for corruption in ("step-identity", "envelope-hash", "job"):
            with self.subTest(corruption=corruption):
                self.store_partial(original)
                self.fragment_path().unlink(missing_ok=True)
                path = self.checkpoint_path()
                envelope = json.loads(path.read_text(encoding="utf-8"))
                if corruption == "step-identity":
                    envelope["payload"]["steps"][0]["identity"] = "incorrect-request"
                    envelope["payload_hash"] = checkpoint_identity(envelope["payload"])
                elif corruption == "envelope-hash":
                    envelope["payload"]["steps"][0]["response"]["images"] = []
                else:
                    envelope["job_id"] = "another-job"
                path.write_text(json.dumps(envelope), encoding="utf-8")
                count = len(self.requests)
                self.fail_at = count + 1
                with self.assertRaises(TimeoutError):
                    await self.run_note()
                self.assertEqual(
                    self.requests[count][0],
                    first_visual_request,
                )


if __name__ == "__main__":
    unittest.main()
