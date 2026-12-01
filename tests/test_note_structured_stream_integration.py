"""Real note/gateway/publish workflow with local asynchronous provider streams.

These tests never call a model, network endpoint or production database. Images,
checkpoints and any generated test data stay under the project's D-drive cache.
"""

import asyncio
import base64
from dataclasses import replace
from functools import partial
from io import BytesIO
import json
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from backend.core.context import WorkspaceContext
from backend.core.errors import UserVisibleError
from backend.core.metering import bind_resource_budget
from backend.core.request_context import bind_workspace_context
from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.litellm_gateway import clear_structured_mode_cache
from backend.shared.llm.usage import LlmUsageCategory
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints, implementation_fingerprint
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.llm.note_quality_review import NoteQualityReviewPayload
from backend.video_summary.library.models import (
    TranscriptSegmentDTO, VideoAiNoteVisualContextDTO, VideoTranscriptDTO, VideoVisualInputFrameDTO,
)
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "tests"
GATEWAY_MODULE = "backend.shared.llm.litellm_gateway"
NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"
USAGE = {"prompt_tokens": 123, "completion_tokens": 456, "total_tokens": 579}
REASONING_JSON = json.dumps({"markdown": ["# 错误示例", "推理示例绝不能作为讲义发布。"]}, ensure_ascii=False)


def _chunk(content="", *, reasoning=None, finish=None, extra=None):
    delta = {"content": content}
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    if extra:
        delta.update(extra)
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


class _Stream:
    def __init__(self, chunks, *, failure=None, wait=None, reached=None, after=None):
        self.chunks = iter(chunks)
        self.failure, self.wait, self.reached, self.after = failure, wait, reached, after
        self.closed = False
        self.close_count = 0
        self.exhausted = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        await asyncio.sleep(0)
        try:
            return next(self.chunks)
        except StopIteration:
            pass
        self.exhausted = True
        if self.reached:
            self.reached.set()
        if self.wait:
            await self.wait.wait()
        if self.failure:
            raise self.failure
        if self.after:
            self.after()
            self.after = None
        raise StopAsyncIteration

    async def aclose(self):
        self.close_count += 1
        self.closed = True


def _stream_payload(payload, *, reasoning=True, finish="stop", usage=True, **kwargs):
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    cuts = [text[index:index + 73] for index in range(0, len(text), 73)]
    chunks = [_chunk(reasoning=REASONING_JSON)] if reasoning else []
    chunks.extend(_chunk(part) for part in cuts)
    chunks.append(_chunk(finish=finish))
    if usage:
        chunks.append({"choices": [], "usage": dict(USAGE)})
    return _Stream(chunks, **kwargs)


def _request_text(request):
    texts = []
    for message in request["messages"]:
        content = message["content"]
        if isinstance(content, str):
            texts.append(content)
        else:
            texts.extend(part["text"] for part in content if part.get("type") == "text")
    return "\n".join(texts)


class NoteStructuredStreamIntegrationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="note-structured-stream-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.image = self.root / "evidence.jpg"
        Image.new("RGB", (48, 32), (240, 235, 220)).save(self.image)
        self.transcript = VideoTranscriptDTO("series", "video", "DDS 可靠通信课程", 60, [
            TranscriptSegmentDTO(0.125, 12.345, "  发布端先使用可靠模式；保留范围。\n不要对未演示方向下结论。  "),
            TranscriptSegmentDTO(12.345, 38.5, "先停止原订阅端，再启动新的订阅端。\n    run()\r\n\tverify()"),
            TranscriptSegmentDTO(38.5, 60, "末尾独有条件：只记录演示中观察到的通信结果。 🧭"),
        ])
        self.context = VideoAiNoteVisualContextDTO(frames=[])
        self.payload = {"markdown": ["# DDS 可靠通信讲义", "", "## 实验顺序与范围",
            "先停止原订阅端，再启动新的订阅端；只记录演示中观察到的通信结果。[1]",
            "", "画面上展示本地测试节点。[2]"],
            "visual_evidence": [{"timestamp_seconds": 12.345, "text": "画面上展示本地测试节点。"}],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 12.345},
                {"citation_id": 2, "source_type": "visual", "timestamp_seconds": 12.345}]}
        self.requests = []
        self.streams = []
        self.plan = []
        self.recorder = Mock()
        self.budget = Mock()
        self.budget.reserve.return_value = "offline-reservation"
        self.sync = Mock(side_effect=AssertionError("Unexpected sync model call"))
        self.gateway = LiteLLMCompletionGateway(provider="openai", model="offline-note-model",
            base_url="https://offline.invalid/v1", api_key="synthetic-test-key", reasoning_effort="high",
            completion_fn=self.sync, acompletion_fn=self._provider,
            usage_recorder=self.recorder, usage_category=LlmUsageCategory.GENERATION)
        self.generator = LiteLLMNoteGenerator(self.gateway)
        self.workspace = Mock()
        self.workspace.get_video_source.return_value = None
        self.workspace.get_video_transcript.return_value = self.transcript
        self.published = SimpleNamespace(title="DDS 可靠通信讲义", content="完整正文")
        self.workspace.save_video_ai_summary.return_value = self.published
        self.index = Mock()
        self.application = self._application()
        clear_structured_mode_cache()
        self.addCleanup(clear_structured_mode_cache)
        self.log_patch = patch(GATEWAY_MODULE + ".log_llm_event")
        self.events = self.log_patch.start()
        self.addCleanup(self.log_patch.stop)
        note_log_patch = patch(NOTE_MODULE + ".log_llm_event")
        note_log_patch.start()
        self.addCleanup(note_log_patch.stop)

    async def _provider(self, **request):
        self.requests.append(request)
        if not self.plan:
            raise AssertionError("Unexpected additional provider call")
        result = self.plan.pop(0)
        if callable(result):
            result = result(request)
        if isinstance(result, BaseException):
            raise result
        if isinstance(result, _Stream):
            self.streams.append(result)
        return result

    def _application(self):
        configured = SimpleNamespace(arun_ai_summary=partial(self.generator.arun_ai_summary,
            multimodal_enabled=True, note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5))
        return GenerateVideoAiSummary(self.workspace, configured, self.index, multimodal_enabled=True,
            saved_visual_context=lambda _series, _video: self.context)

    def _arguments(self):
        return dict(transcript=self.transcript, summary=None, visual_context=self.context, template="detailed",
            multimodal_enabled=True, note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)

    async def _run(self, job="job", application=None):
        with bind_workspace_context(WorkspaceContext("test-workspace", "test-actor", "offline-request")), \
                bind_resource_budget(self.budget, operation_id="offline-note-operation"), \
                bind_generation_checkpoints(self.root / job, job):
            return await (application or self.application).arun("series", "video", template="detailed")

    def _checkpoint(self, job="job"):
        return self.root / job / "llm-checkpoints" / job / "ai-summary.json"

    def _assert_no_publication(self, job="job", successful_steps=0):
        self.workspace.save_video_ai_summary.assert_not_called()
        self.index.upsert_video.assert_not_called()
        if successful_steps:
            checkpoint = json.loads(self._checkpoint(job).read_text(encoding="utf-8"))["payload"]
            self.assertEqual(checkpoint["checkpoint_kind"], "ai-summary-steps")
            self.assertEqual(len(checkpoint["steps"]), successful_steps)
            self.assertNotIn("content", checkpoint)
        else:
            self.assertFalse(self._checkpoint(job).exists())

    def _assert_stream_settings(self, request, timeout=600):
        self.assertTrue(request["stream"])
        self.assertEqual(request["stream_options"], {"include_usage": True})
        self.assertEqual(request["reasoning_effort"], "high")
        self.assertEqual(request["timeout"], timeout)
        self.assertNotIn("max_tokens", request)
        self.assertNotIn("max_completion_tokens", request)

    async def test_full_multimodal_note_content_only_usage_once_and_success_checkpoint_survives_publish_failure(self):
        self.context = VideoAiNoteVisualContextDTO(frames=[
            VideoVisualInputFrameDTO("frame", 12.345, self.image.name, self.image,
                evidence_timestamps=(12.345,))], evidence_timestamps=(12.345,))
        self.application = self._application()
        self.plan = [
            _stream_payload({"images": [{"image_id": "image-1", "facts": [
                {"timestamp_seconds": 12.345, "text": "画面上展示本地测试节点。"},
            ], "uncertainty": ""}]}),
            self._part_reply,
        ]
        self.workspace.save_video_ai_summary.side_effect = [OSError("offline publish failure"), self.published]
        with self.assertRaisesRegex(OSError, "offline publish failure"):
            await self._run()
        with patch(
            NOTE_MODULE + ".implementation_fingerprint",
            wraps=implementation_fingerprint,
        ) as fingerprint:
            snapshot_generator = LiteLLMNoteGenerator(self.gateway)
            snapshot_generator._checkpoint_identities(self._arguments())
        implementation_paths = [Path(path) for path in fingerprint.call_args.args[0]]
        self.assertNotIn(ROOT / "src/backend/shared/llm/litellm_gateway.py", implementation_paths,
            "Transport timeout policy must not invalidate already validated note content")
        self.assertIn(ROOT / "src/backend/video_summary/infrastructure/visual_frame_pool.py", implementation_paths,
            "Model-image preparation changes must invalidate prior note checkpoints")
        self.assertTrue(self._checkpoint().exists())
        checkpoint = json.loads(self._checkpoint().read_text(encoding="utf-8"))
        checkpoint_content = checkpoint["payload"]["content"]
        for segment in self.transcript.segments:
            self.assertIn(segment.text, checkpoint_content)
        self.assertIn("画面上展示本地测试节点。", checkpoint_content)
        self.assertNotIn("错误示例", self._checkpoint().read_text(encoding="utf-8"))
        self.index.upsert_video.assert_not_called()
        result = await self._run()
        self.assertIs(result, self.published)
        self.assertEqual(len(self.requests), 2, "A successful checkpoint must avoid repeating every billed generation")
        visual_request, text_request = self.requests
        self._assert_stream_settings(visual_request)
        self._assert_stream_settings(text_request)
        prompt = _request_text(text_request)
        for segment in self.transcript.segments:
            self.assertIn(segment.text, prompt)
            self.assertIn(f"start={segment.start_seconds:.3f}", prompt)
        images = [part for message in visual_request["messages"] if isinstance(message["content"], list)
            for part in message["content"] if part.get("type") == "image_url"]
        self.assertEqual(len(images), 1)
        derivative_bytes = base64.b64decode(images[0]["image_url"]["url"].split(",", 1)[1])
        self.assertNotEqual(images[0]["image_url"]["url"].split(",", 1)[1], base64.b64encode(self.image.read_bytes()).decode("ascii"))
        with Image.open(BytesIO(derivative_bytes)) as derivative:
            self.assertEqual(derivative.format, "JPEG")
            self.assertEqual(derivative.size, (48, 32))
        saved = self.workspace.save_video_ai_summary.call_args.kwargs
        self.assertNotIn("错误示例", saved["content"])
        self.assertIn(self.transcript.segments[1].text, saved["content"])
        self.assertTrue(any(citation.source_type == "transcript" for citation in saved["citations"]))
        self.assertTrue(any(citation.source_type == "visual" for citation in saved["citations"]))
        self.assertEqual(saved["visual_evidence"][0].timestamp_seconds, 12.345)
        self.index.upsert_video.assert_called_once_with("series", "video")
        self.assertEqual(self.recorder.record.call_count, 2)
        record = self.recorder.record.call_args.args[0]
        self.assertEqual((record.prompt_tokens, record.completion_tokens, record.total_tokens), (123, 456, 579))
        self.assertEqual(self.budget.reserve.call_count, 2)
        self.assertEqual(self.budget.settle.call_count, 2)
        actual = self.budget.settle.call_args.args[1]
        self.assertFalse(actual.estimated)
        self.assertEqual((actual.input_tokens, actual.output_tokens), (123, 456))
        self.assertTrue(all(stream.closed for stream in self.streams))
        self.assertNotIn(REASONING_JSON, str(self.events.call_args_list))

    async def test_missing_unknown_filtered_tool_or_length_finish_never_publish_or_repair(self):
        for reason in (None, "unknown", "content_filter", "tool_calls", "length"):
            with self.subTest(reason=reason):
                self.requests.clear()
                self.plan = [_stream_payload(self.payload, finish=reason)]
                with self.assertRaises(UserVisibleError) as caught:
                    await self._run(job=str(reason))
                expected = "llm_output_truncated" if reason == "length" else "llm_stream_incomplete"
                self.assertEqual(caught.exception.code, expected)
                self.assertEqual(len(self.requests), 1)
                self._assert_no_publication(job=str(reason))
                self.assertTrue(self.streams[-1].closed)

    async def test_partial_timeout_or_disconnect_after_stop_never_publishes_and_does_not_regenerate(self):
        bodies = [
            _Stream([_chunk('{"markdown":["# 半截')], failure=TimeoutError("offline read timeout")),
            _stream_payload(self.payload, failure=ConnectionError("offline disconnect after stop")),
        ]
        for index, body in enumerate(bodies):
            with self.subTest(index=index):
                self.requests.clear()
                self.plan = [body]
                with self.assertRaises((TimeoutError, ConnectionError)):
                    await self._run(job=f"failure-{index}")
                self.assertEqual(len(self.requests), 1)
                self.assertTrue(body.closed)
                self._assert_no_publication(job=f"failure-{index}")

    async def test_default_wall_timeout_closes_stalled_partial_stream_without_publication(self):
        body = _Stream([_chunk('{"markdown":["# 半截')], wait=asyncio.Event())
        self.plan = [body]
        with patch(GATEWAY_MODULE + "._STRUCTURED_STREAM_TIMEOUT_SECONDS", 0.03):
            with self.assertRaises(TimeoutError):
                await asyncio.wait_for(self._run(), 1)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0]["timeout"], 0.03)
        self.assertTrue(body.closed)
        self._assert_no_publication()

    async def test_cancellation_during_partial_stream_closes_request_without_repair_or_publication(self):
        reached = asyncio.Event()
        body = _Stream([_chunk('{"markdown":["# 半截')], wait=asyncio.Event(), reached=reached)
        self.plan = [body]
        task = asyncio.create_task(self._run())
        try:
            await asyncio.wait_for(reached.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(body.closed)
        self.assertEqual(len(self.requests), 1)
        self._assert_no_publication()

    async def test_cancellation_at_completed_invalid_reply_does_not_start_format_repair(self):
        self.plan = [_stream_payload({"wrong_schema": "do not repair after cancellation"})]
        self.recorder.record.side_effect = lambda _record: asyncio.current_task().cancel()
        task = asyncio.create_task(self._run())
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(self.streams[0].closed)
        self._assert_no_publication()

    async def test_completed_bad_schema_is_repaired_with_full_sources_images_validator_and_usage_per_call(self):
        self.plan = [_stream_payload({"wrong_schema": True}), _stream_payload(self.payload)]
        validations = []
        original_factory = self.generator._request_validator

        def validator(image_tokens):
            validate = original_factory(image_tokens)
            def check(messages, response_format):
                validations.append((messages, response_format))
                validate(messages, response_format)
            return check

        with patch.object(self.generator, "_request_validator", side_effect=validator):
            await self._run()
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(len(validations), 2)
        self.assertGreater(len(self.requests[1]["messages"]), len(self.requests[0]["messages"]))
        self.assertEqual(self.requests[1]["messages"][0], self.requests[0]["messages"][0])
        self.assertTrue(all(request["stream"] for request in self.requests))
        self.assertEqual(self.recorder.record.call_count, 2)
        self.assertEqual(self.budget.settle.call_count, 2)
        self.workspace.save_video_ai_summary.assert_called_once()

    async def test_retry_request_validator_blocks_oversized_repair_before_second_call(self):
        self.plan = [_stream_payload({"wrong_schema": True})]
        original_factory = self.generator._request_validator
        validation_count = 0

        def validator(image_tokens):
            validate = original_factory(image_tokens)
            def check(messages, response_format):
                nonlocal validation_count
                validation_count += 1
                validate(messages, response_format)
                if validation_count > 1:
                    raise UserVisibleError("ai_note_context_too_small", "offline repair budget exhausted")
            return check

        with patch.object(self.generator, "_request_validator", side_effect=validator):
            with self.assertRaises(UserVisibleError) as caught:
                await self._run()
        self.assertEqual(caught.exception.code, "ai_note_context_too_small")
        self.assertEqual(validation_count, 2)
        self.assertEqual(len(self.requests), 1)
        self._assert_no_publication()

    async def test_review_stream_uses_existing_420_second_budget_and_only_reviewed_result_is_cached(self):
        self.generator = LiteLLMNoteGenerator(self.gateway, review_enabled=True)
        self.application = self._application()

        def review(request):
            self.assertIs(request["response_format"], NoteQualityReviewPayload)
            data = json.loads(_request_text(request).split("审查材料JSON：\n", 1)[1])
            self.assertFalse(data["claims"], "Fixture intentionally contains no universal claims")
            paragraph_id = data["paragraphs"][0]["paragraph_id"]
            return _stream_payload({"draft_sha256": data["draft_sha256"],
                "coverage": [{"source_id": source["source_id"], "status": "covered",
                    "paragraph_ids": [paragraph_id]} for source in data["sources"]],
                "patches": [], "claim_reviews": [], "remaining_issues": []})

        self.plan = [_stream_payload(self.payload), review]
        await self._run()
        self.assertEqual(len(self.requests), 2)
        self._assert_stream_settings(self.requests[0])
        self._assert_stream_settings(self.requests[1], timeout=420)
        self.assertEqual(self.requests[1]["temperature"], 0)
        self.assertTrue(self._checkpoint().exists())
        self.workspace.save_video_ai_summary.assert_called_once()

    async def test_review_timeout_keeps_draft_step_without_publishing_it(self):
        self.generator = LiteLLMNoteGenerator(self.gateway, review_enabled=True)
        self.application = self._application()
        self.plan = [_stream_payload(self.payload), _Stream([_chunk("{")], failure=TimeoutError("review timed out"))]
        with self.assertRaises(UserVisibleError) as caught:
            await self._run()
        self.assertEqual(caught.exception.code, "ai_note_review_timeout")
        self.assertEqual(len(self.requests), 2)
        self._assert_stream_settings(self.requests[1], timeout=420)
        self._assert_no_publication(successful_steps=1)

    async def test_multivisual_batch_failure_retries_only_second_batch_then_publishes_complete_note(self):
        extra_images = []
        frames = []
        for index, timestamp in enumerate((12.345, 20.125, 30.5), 1):
            path = self.image if index == 1 else self.root / f"evidence-{index}.jpg"
            if index != 1:
                Image.new("RGB", (48, 32), (200 + index * 10, 220, 180)).save(path)
                extra_images.append(path)
            frames.append(VideoVisualInputFrameDTO(
                "frame", timestamp, path.name, path, evidence_timestamps=(timestamp,),
            ))
        self.context = VideoAiNoteVisualContextDTO(
            frames=frames,
            evidence_timestamps=tuple(frame.timestamp_seconds for frame in frames),
        )
        self.application = self._application()

        def visual_reply(request):
            catalog = re.findall(r"(image-\d+): 允许时间 ([\d.]+)", _request_text(request))
            self.assertGreaterEqual(len(catalog), 1)
            return _stream_payload({"images": [{
                "image_id": image_id,
                "facts": [{"timestamp_seconds": float(timestamp),
                           "text": f"{image_id} 展示离线验证步骤。"}],
                "uncertainty": "",
            } for image_id, timestamp in catalog]})

        first_done = asyncio.Event()

        def first_visual_reply(request):
            stream = visual_reply(request)
            stream.after = first_done.set
            return stream

        self.plan = [
            first_visual_reply,
            _Stream(
                [_chunk('{"images":')],
                wait=first_done,
                failure=TimeoutError("second visual batch interrupted"),
            ),
        ]
        with self.assertRaisesRegex(TimeoutError, "second visual batch interrupted"):
            await self._run()
        self.assertEqual(len(self.requests), 2)
        self._assert_no_publication()
        fragment = json.loads(
            (
                self.root
                / "job"
                / "llm-checkpoints"
                / "job"
                / "ai-summary-visual-fragments.json"
            ).read_text(encoding="utf-8")
        )["payload"]
        self.assertEqual(len(fragment["responses"]), 1)
        self.assertEqual(
            fragment["checkpoint_kind"],
            "ai-summary-visual-fragments",
        )
        first_batch = self.requests[0]["messages"]
        failed_second_batch = self.requests[1]["messages"]
        self.assertEqual(len(first_batch[0]["content"]) - 1, 2)
        self.assertEqual(len(failed_second_batch[0]["content"]) - 1, 1)

        self.plan = [visual_reply, self._part_reply]
        await self._run()
        self.assertEqual(self.requests[2]["messages"], failed_second_batch)
        self.assertEqual(sum(request["messages"] == first_batch for request in self.requests), 1)
        self.workspace.save_video_ai_summary.assert_called_once()
        saved = self.workspace.save_video_ai_summary.call_args.kwargs
        self.assertEqual(len(saved["visual_evidence"]), 3)
        self.assertIn("末尾独有条件", saved["content"])
        self.assertNotIn("checkpoint_kind", json.loads(self._checkpoint().read_text(encoding="utf-8"))["payload"])
        self.assertTrue(extra_images)

    async def test_stalled_multiimage_batch_is_recovered_by_single_image_requests(self):
        frames = []
        for index, timestamp in enumerate((12.345, 20.125, 30.5), 1):
            path = self.image if index == 1 else self.root / f"split-evidence-{index}.jpg"
            if index != 1:
                Image.new("RGB", (48, 32), (200 + index * 10, 220, 180)).save(path)
            frames.append(VideoVisualInputFrameDTO(
                "frame", timestamp, path.name, path, evidence_timestamps=(timestamp,),
            ))
        self.context = VideoAiNoteVisualContextDTO(
            frames=frames,
            evidence_timestamps=tuple(frame.timestamp_seconds for frame in frames),
        )
        self.application = self._application()

        def visual_reply(request):
            catalog = re.findall(r"(image-\d+): 允许时间 ([\d.]+)", _request_text(request))
            self.assertEqual(len(catalog), 1)
            image_id, timestamp = catalog[0]
            return _stream_payload({"images": [{
                "image_id": image_id,
                "facts": [{"timestamp_seconds": float(timestamp),
                           "text": f"{image_id} 展示单图恢复步骤。"}],
                "uncertainty": "",
            }]})

        stalled = _Stream([], reached=asyncio.Event(), wait=asyncio.Event())
        self.plan = [
            stalled,
            visual_reply,
            visual_reply,
            visual_reply,
            self._part_reply,
        ]
        with patch(
            NOTE_MODULE + ".VISUAL_BATCH_FIRST_CHUNK_TIMEOUT_SECONDS",
            0.05,
        ):
            await self._run()
        self.assertTrue(stalled.closed)

        visual_requests = [
            request for request in self.requests
            if isinstance(request["messages"][0]["content"], list)
            and any(
                part.get("type") == "image_url"
                for part in request["messages"][0]["content"]
            )
        ]
        self.assertEqual(len(visual_requests), 4)
        self.assertEqual(len(visual_requests[0]["messages"][0]["content"]) - 1, 2)
        self.assertEqual(len(visual_requests[1]["messages"][0]["content"]) - 1, 1)
        self.assertEqual(len(visual_requests[2]["messages"][0]["content"]) - 1, 1)
        self.assertEqual(len(visual_requests[3]["messages"][0]["content"]) - 1, 1)
        saved = self.workspace.save_video_ai_summary.call_args.kwargs
        self.assertEqual(len(saved["visual_evidence"]), 3)
        self.assertIn("末尾独有条件", saved["content"])

    def _long_application(self):
        segments = [TranscriptSegmentDTO(index * 10, (index + 1) * 10,
            f"第{index + 1}段独有条件。\n" + "先停止旧节点再启动新节点，记录实际结果。" * 12 + "\n尾部条件必须保留。  ")
            for index in range(12)]
        self.transcript = replace(self.transcript, duration_seconds=120, segments=segments)
        self.workspace.get_video_transcript.return_value = self.transcript
        self.context = VideoAiNoteVisualContextDTO(frames=[])
        self.generator = LiteLLMNoteGenerator(self.gateway, context_window_tokens=8000, reserved_output_tokens=1000)
        self.application = self._application()

    def _part_reply(self, request):
        sources = re.findall(r"<source source_id=(\S+) source_type=(\S+) start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>",
            _request_text(request))
        self.assertTrue(sources)
        markdown = ["# 当前片段完整说明", ""]
        citations = []
        for index, (source_id, source_type, start, _end, source) in enumerate(sources, 1):
            markdown.extend([source + f" [{index}]", ""])
            citations.append({"citation_id": index, "source_id": source_id, "source_type": source_type,
                "timestamp_seconds": float(start)})
        return _stream_payload({"markdown": markdown, "visual_evidence": [], "citations": citations})

    async def test_long_streamed_parts_keep_every_source_character_then_publish_one_complete_document(self):
        self._long_application()
        self.plan = [self._part_reply] * 30
        await self._run()
        self.assertGreater(len(self.requests), 1)
        sources = [source for request in self.requests for source in re.findall(
            r"<source source_id=(\S+) source_type=transcript start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>",
            _request_text(request))]
        self.assertEqual([source[0] for source in sources], [f"transcript-{index}" for index in range(1, 13)])
        self.assertEqual([source[3] for source in sources], [segment.text for segment in self.transcript.segments])
        self.assertEqual([(float(source[1]), float(source[2])) for source in sources],
            [(segment.start_seconds, segment.end_seconds) for segment in self.transcript.segments])
        self.workspace.save_video_ai_summary.assert_called_once()
        saved = self.workspace.save_video_ai_summary.call_args.kwargs
        self.assertEqual([citation.slots[1].text for citation in saved["citations"]],
            [segment.text for segment in self.transcript.segments])
        self.assertIn("第12段独有条件", saved["content"])
        self.assertNotIn("错误示例", saved["content"])
        self.assertTrue(self._checkpoint().exists())
        self.assertEqual(self.recorder.record.call_count, len(self.requests))
        for request in self.requests:
            self._assert_stream_settings(request)

    async def test_later_streamed_part_failure_preserves_only_successful_step_and_reuses_it(self):
        self._long_application()
        self.plan = [self._part_reply, _Stream([_chunk('{"markdown":')], failure=TimeoutError("later part interrupted"))]
        with self.assertRaisesRegex(TimeoutError, "later part interrupted"):
            await self._run()
        self.assertEqual(len(self.requests), 2)
        self._assert_no_publication(successful_steps=1)
        self.assertTrue(all(stream.closed for stream in self.streams))
        failed_request = self.requests[1]["messages"]
        self.plan = [self._part_reply] * 30
        await self._run()
        self.assertEqual(self.requests[2]["messages"], failed_request)
        self.assertEqual(sum(request["messages"] == self.requests[0]["messages"] for request in self.requests), 1)
        self.workspace.save_video_ai_summary.assert_called_once()
        self.assertIn("第12段独有条件", self.workspace.save_video_ai_summary.call_args.kwargs["content"])
        self.assertNotIn("checkpoint_kind", json.loads(self._checkpoint().read_text(encoding="utf-8"))["payload"])

    async def test_later_complete_json_without_finish_never_enters_successful_prefix(self):
        self._long_application()
        self.plan = [self._part_reply, _stream_payload(self.payload, finish=None)]
        with self.assertRaises(UserVisibleError) as caught:
            await self._run()
        self.assertEqual(caught.exception.code, "llm_stream_incomplete")
        self.assertEqual(len(self.requests), 2)
        self._assert_no_publication(successful_steps=1)
        self.assertTrue(self.streams[-1].closed)

    async def test_cancelling_later_stream_keeps_only_prior_complete_step_for_retry(self):
        self._long_application()
        reached = asyncio.Event()
        body = _Stream([_chunk('{"markdown":["# 半截')], wait=asyncio.Event(), reached=reached)
        self.plan = [self._part_reply, body]
        task = asyncio.create_task(self._run())
        try:
            await asyncio.wait_for(reached.wait(), 2)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(body.closed)
        self._assert_no_publication(successful_steps=1)
        self.plan = [self._part_reply] * 30
        await self._run()
        self.assertEqual(self.requests[2]["messages"], self.requests[1]["messages"])
        self.workspace.save_video_ai_summary.assert_called_once()

    async def test_sync_note_and_unrelated_default_async_structured_remain_nonstreaming(self):
        payload = {"markdown": ["# 普通非流式", "完整正文"], "visual_evidence": [], "citations": []}
        response = {"choices": [{"message": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}],
            "usage": dict(USAGE)}
        self.sync.side_effect = None
        self.sync.return_value = response
        note = self.generator.run_ai_summary(**self._arguments())
        self.assertIn("普通非流式", note.content)
        self.assertFalse(self.sync.call_args.kwargs.get("stream", False))
        self.plan = [response]
        result = await self.gateway.acomplete_structured([{"role": "user", "content": "unrelated caller"}],
            response_model=AiSummaryPayload)
        self.assertIn("普通非流式", result.markdown)
        self.assertFalse(self.requests[0].get("stream", False))
        self.assertEqual(self.requests[0]["reasoning_effort"], "high")


if __name__ == "__main__":
    unittest.main()
