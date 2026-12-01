import asyncio
from dataclasses import replace
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.checkpoints import (
    bind_generation_checkpoints,
    clear_generation_checkpoints,
    store_checkpoint,
)
from backend.video_summary.generation.schemas import TranscriptEnhancementPatchPayload
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm.litellm_transcript_enhancer import (
    LiteLLMTranscriptEnhancer,
    _chunk_segments,
)


MODULE = "backend.video_summary.infrastructure.llm.litellm_transcript_enhancer"
TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"


def _payload(segments):
    return TranscriptEnhancementPatchPayload.model_validate({
        "reviewed_segments": len(segments),
        "edits": [{"segment_id": index, "original_text": segment.text,
            "text": segment.text.replace("rose", "ROS")}
            for index, segment in enumerate(segments, start=1) if "rose" in segment.text],
    })


class TranscriptEnhancerCheckpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="transcript-checkpoints-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "llm-checkpoints" / "job-one" / "transcript-enhance.json"
        self.video = VideoAsset(self.root / "video.mp4", "ROS 课程", 12.0)
        self.transcript = Transcript("zh", [
            TranscriptSegment(index * 4.0, (index + 1) * 4.0, f"第 {index + 1} 段发布 rose 节点。" + "背景内容" * 1600)
            for index in range(3)
        ])
        self.chunks = _chunk_segments(self.transcript.segments)
        self.payloads = [_payload(chunk) for chunk in self.chunks]
        self.gateway = SimpleNamespace(
            cache_identity="provider|endpoint|model|high",
            acomplete_structured=AsyncMock(side_effect=self.payloads),
        )
        self.enhancer = LiteLLMTranscriptEnhancer(self.gateway, chunk_concurrency=1)

    async def test_progress_only_advances_after_completed_chunks(self):
        started = [asyncio.Event() for _ in self.chunks]
        release = [asyncio.Event() for _ in self.chunks]
        progress = []
        call_index = 0

        async def complete(*args, **kwargs):
            nonlocal call_index
            index = call_index
            call_index += 1
            started[index].set()
            await release[index].wait()
            return self.payloads[index]

        self.gateway.acomplete_structured.side_effect = complete
        task = asyncio.create_task(self.enhancer.enhance(
            self.video, self.transcript, on_progress=lambda value, detail: progress.append((value, detail)),
        ))
        try:
            for index in range(3):
                await asyncio.wait_for(started[index].wait(), 1)
                self.assertAlmostEqual(progress[-1][0], index * 100 / 3)
                self.assertIn(f"第 {index + 1}/3 块", progress[-1][1])
                self.assertIn("等待模型返回", progress[-1][1])
                snapshot = list(progress)
                await asyncio.sleep(0)
                self.assertEqual(progress, snapshot)
                release[index].set()
            result = await asyncio.wait_for(task, 1)
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertEqual([round(value, 2) for value, _ in progress], [0, 33.33, 33.33, 66.67, 66.67, 100])
        self.assertTrue(all(call.kwargs["timeout"] == 600 for call in self.gateway.acomplete_structured.call_args_list))
        self.assertTrue(result.cacheable)
        self.assertEqual([segment.start_seconds for segment in result.transcript.segments], [0.0, 4.0, 8.0])
        self.assertEqual([segment.end_seconds for segment in result.transcript.segments], [4.0, 8.0, 12.0])

    async def test_retry_reuses_prior_success_and_new_job_regenerates(self):
        self.gateway.acomplete_structured.side_effect = [self.payloads[0], RuntimeError("provider failed")]
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaisesRegex(RuntimeError, "provider failed"):
                await self.enhancer.enhance(self.video, self.transcript)
        envelope = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(list(envelope["payload"]["chunks"]), ["1"])
        self.assertEqual(envelope["payload"]["chunks"]["1"]["result"]["edits"][0]["original_text"], self.transcript.segments[0].text)

        self.gateway.acomplete_structured.reset_mock(side_effect=True)
        self.gateway.acomplete_structured.side_effect = self.payloads[1:]
        progress = []
        with bind_generation_checkpoints(self.root, "job-one"):
            result = await self.enhancer.enhance(
                self.video, self.transcript, on_progress=lambda value, detail: progress.append((value, detail)),
            )
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)
        self.assertIn("已恢复字幕校正第 1/3 块", progress[0][1])
        self.assertAlmostEqual(progress[0][0], 100 / 3)
        self.assertIn("当前片段块：2/3", self.gateway.acomplete_structured.call_args_list[0].args[0][0]["content"])
        self.assertTrue(all("ROS" in segment.text for segment in result.transcript.segments))
        self.assertTrue(result.cacheable)

        self.gateway.acomplete_structured.reset_mock(side_effect=True)
        self.gateway.acomplete_structured.side_effect = self.payloads
        with bind_generation_checkpoints(self.root, "job-two"):
            await self.enhancer.enhance(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 3)

    async def test_entire_source_title_language_and_timing_invalidate_earlier_chunks(self):
        changed_last = replace(self.transcript.segments[-1], text=self.transcript.segments[-1].text + "改")
        cases = [
            (replace(self.video, title="另一课程标题"), self.transcript),
            (replace(self.video, source_path=self.root / "another.mp4"), self.transcript),
            (replace(self.video, duration_seconds=13), self.transcript),
            (self.video, replace(self.transcript, language="en")),
            (self.video, replace(self.transcript, segments=[*self.transcript.segments[:-1], changed_last])),
            (self.video, replace(self.transcript, segments=[replace(self.transcript.segments[0], start_seconds=0.5), *self.transcript.segments[1:]])),
            (self.video, replace(self.transcript, segments=[*self.transcript.segments, TranscriptSegment(12, 13, "  ")])),
        ]
        for video, transcript in cases:
            with self.subTest(video=video, language=transcript.language):
                self.gateway.acomplete_structured.side_effect = self.payloads
                with bind_generation_checkpoints(self.root, "job-one"):
                    await self.enhancer.enhance(self.video, self.transcript)
                self.gateway.acomplete_structured.reset_mock(side_effect=True)
                self.gateway.acomplete_structured.side_effect = [_payload(chunk) for chunk in _chunk_segments(transcript.segments)]
                with bind_generation_checkpoints(self.root, "job-one"):
                    await self.enhancer.enhance(video, transcript)
                self.assertEqual(self.gateway.acomplete_structured.await_count, 3)
                clear_generation_checkpoints(self.root, "job-one")

    async def test_gateway_prompt_and_implementation_changes_invalidate(self):
        for change in ("gateway", "prompt", "code"):
            with self.subTest(change=change):
                self.gateway.cache_identity = "provider|endpoint|model|high"
                self.gateway.acomplete_structured.side_effect = self.payloads
                with bind_generation_checkpoints(self.root, "job-one"):
                    await self.enhancer.enhance(self.video, self.transcript)
                self.gateway.acomplete_structured.reset_mock(side_effect=True)
                self.gateway.acomplete_structured.side_effect = self.payloads
                target = "implementation_fingerprint" if change == "code" else "TRANSCRIPT_ENHANCER_PROMPT_VERSION"
                value = "changed-implementation" if change == "code" else "context-terms-sparse-v4"
                if change == "gateway":
                    self.gateway.cache_identity = "provider|endpoint|new-model|high"
                    target, value = "TRANSCRIPT_ENHANCER_PROMPT_VERSION", "context-terms-sparse-v3"
                with patch(f"{MODULE}.{target}", **({"return_value": value} if change == "code" else {"new": value})):
                    with bind_generation_checkpoints(self.root, "job-one"):
                        await self.enhancer.enhance(self.video, self.transcript)
                self.assertEqual(self.gateway.acomplete_structured.await_count, 3)
                clear_generation_checkpoints(self.root, "job-one")

    async def test_chunk_layout_changes_invalidate_checkpoint(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.enhancer.enhance(self.video, self.transcript)
        different_layout = [self.transcript.segments[:2], self.transcript.segments[2:]]
        self.gateway.acomplete_structured.reset_mock(side_effect=True)
        self.gateway.acomplete_structured.side_effect = [_payload(chunk) for chunk in different_layout]
        with patch(f"{MODULE}._chunk_segments", return_value=different_layout):
            with bind_generation_checkpoints(self.root, "job-one"):
                await self.enhancer.enhance(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)

    async def test_invalid_fallback_chunk_is_not_cached_but_later_success_is(self):
        invalid = [TranscriptEnhancementPatchPayload(reviewed_segments=0, edits=[])] + [
            TranscriptEnhancementPatchPayload(reviewed_segments=1, edits=[{
                "segment_id": 1, "original_text": self.transcript.segments[0].text, "text": value,
            }]) for value in (" ", "短", "额外内容" * 5000)
        ]
        for bad in invalid:
            with self.subTest(text=bad.edits[0].text[:10] if bad.edits else "bad-count"):
                self.gateway.acomplete_structured.side_effect = [bad, *self.payloads[1:]]
                with bind_generation_checkpoints(self.root, "job-one"):
                    first = await self.enhancer.enhance(self.video, self.transcript)
                self.assertEqual(first.transcript.segments[0], self.transcript.segments[0])
                self.assertFalse(first.cacheable)
                envelope = json.loads(self.path.read_text(encoding="utf-8"))
                self.assertEqual(set(envelope["payload"]["chunks"]), {"2", "3"})
                self.gateway.acomplete_structured.reset_mock(side_effect=True)
                self.gateway.acomplete_structured.side_effect = [self.payloads[0]]
                with bind_generation_checkpoints(self.root, "job-one"):
                    result = await self.enhancer.enhance(self.video, self.transcript)
                self.assertEqual(self.gateway.acomplete_structured.await_count, 1)
                self.assertIn("ROS", result.transcript.segments[0].text)
                self.assertTrue(result.cacheable)
                clear_generation_checkpoints(self.root, "job-one")

    async def test_corrupt_schema_unsafe_and_wrong_chunk_identity_are_misses(self):
        for damage in ("json", "schema", "unsafe", "identity", "index"):
            with self.subTest(damage=damage):
                self.gateway.acomplete_structured.side_effect = self.payloads
                with bind_generation_checkpoints(self.root, "job-one"):
                    await self.enhancer.enhance(self.video, self.transcript)
                    envelope = json.loads(self.path.read_text(encoding="utf-8"))
                    payload = envelope["payload"]
                    if damage == "json":
                        self.path.write_text("{incomplete", encoding="utf-8")
                    else:
                        if damage == "schema":
                            payload["chunks"]["1"]["result"] = {"reviewed_segments": 1, "edits": "bad"}
                        elif damage == "unsafe":
                            payload["chunks"]["1"]["result"]["edits"][0]["text"] = ""
                        elif damage == "identity":
                            payload["chunks"]["1"]["identity"] = "another-chunk"
                        else:
                            payload["chunks"]["1"], payload["chunks"]["2"] = payload["chunks"]["2"], payload["chunks"]["1"]
                        store_checkpoint("transcript-enhance", envelope["identity"], payload)
                    expected = 3 if damage == "json" else 2 if damage == "index" else 1
                    self.gateway.acomplete_structured.reset_mock(side_effect=True)
                    self.gateway.acomplete_structured.side_effect = self.payloads[:expected]
                    await self.enhancer.enhance(self.video, self.transcript)
                    self.assertEqual(self.gateway.acomplete_structured.await_count, expected)
                clear_generation_checkpoints(self.root, "job-one")

    async def test_cancel_before_call_and_after_response_never_store_current_chunk(self):
        context = GenerationCancellationContext("test-task")
        context.request_cancel()
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaises(GenerateCancelledError):
                await self.enhancer.enhance(self.video, self.transcript, context)
        self.gateway.acomplete_structured.assert_not_awaited()
        self.assertFalse(self.path.exists())

        context = GenerationCancellationContext("test-task")

        async def cancel_after_reply(*args, **kwargs):
            context.request_cancel()
            return self.payloads[0]

        self.gateway.acomplete_structured.side_effect = cancel_after_reply
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaises(GenerateCancelledError):
                await self.enhancer.enhance(self.video, self.transcript, context)
        self.assertFalse(self.path.exists())

    async def test_callback_cancellation_is_propagated_and_prior_chunks_survive(self):
        def progress(value, detail):
            if "已完成字幕校正 2/3" in detail:
                raise GenerateCancelledError("lease cancelled")

        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaisesRegex(GenerateCancelledError, "lease cancelled"):
                await self.enhancer.enhance(self.video, self.transcript, on_progress=progress)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)
        self.assertEqual(set(json.loads(self.path.read_text(encoding="utf-8"))["payload"]["chunks"]), {"1"})
        self.gateway.acomplete_structured.reset_mock(side_effect=True)
        self.gateway.acomplete_structured.side_effect = self.payloads[1:]
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.enhancer.enhance(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)

    async def test_start_callback_failure_prevents_provider_call_and_checkpoint(self):
        def progress(value, detail):
            raise GenerateCancelledError("lease lost before request")

        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaisesRegex(GenerateCancelledError, "lease lost before request"):
                await self.enhancer.enhance(self.video, self.transcript, on_progress=progress)
        self.gateway.acomplete_structured.assert_not_awaited()
        self.assertFalse(self.path.exists())

    async def test_cancel_during_wait_cancels_provider_and_keeps_first_chunk(self):
        context = GenerationCancellationContext("test-task")
        started = asyncio.Event()
        ended = asyncio.Event()
        calls = 0

        async def complete(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                return self.payloads[0]
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                ended.set()

        self.gateway.acomplete_structured.side_effect = complete
        with bind_generation_checkpoints(self.root, "job-one"):
            task = asyncio.create_task(self.enhancer.enhance(self.video, self.transcript, context))
            await asyncio.wait_for(started.wait(), 1)
            context.request_cancel()
            with self.assertRaises(GenerateCancelledError):
                await asyncio.wait_for(task, 1)
        self.assertTrue(ended.is_set())
        self.assertEqual(set(json.loads(self.path.read_text(encoding="utf-8"))["payload"]["chunks"]), {"1"})

    async def test_whole_chunk_deadline_bounds_internal_retry_waits(self):
        retry_attempts = []
        ended = asyncio.Event()

        async def retrying_provider(*args, **kwargs):
            try:
                while True:
                    retry_attempts.append(len(retry_attempts) + 1)
                    await asyncio.sleep(0.005)
            finally:
                ended.set()

        self.gateway.acomplete_structured.side_effect = retrying_provider
        enhancer = LiteLLMTranscriptEnhancer(self.gateway, chunk_timeout_seconds=0.03, chunk_concurrency=1)
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaisesRegex(TimeoutError, "第 1/3 块超过 0.03 秒"):
                await asyncio.wait_for(enhancer.enhance(self.video, self.transcript), 1)
        self.assertGreaterEqual(len(retry_attempts), 1)
        self.assertTrue(ended.is_set())
        self.assertFalse(self.path.exists())
        self.assertEqual(self.gateway.acomplete_structured.call_args.kwargs["timeout"], 600)

    async def test_provider_timeout_is_preserved_and_not_cached(self):
        error = TimeoutError("provider request timeout")
        self.gateway.acomplete_structured.side_effect = error
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaises(TimeoutError) as captured:
                await self.enhancer.enhance(self.video, self.transcript)
        self.assertIs(captured.exception, error)
        self.assertFalse(self.path.exists())

    async def test_timed_out_later_chunk_keeps_prior_results_for_retry(self):
        calls = 0

        async def complete(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                return self.payloads[0]
            await asyncio.Event().wait()

        self.gateway.acomplete_structured.side_effect = complete
        enhancer = LiteLLMTranscriptEnhancer(self.gateway, chunk_timeout_seconds=0.3, chunk_concurrency=1)
        progress = []
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaisesRegex(TimeoutError, "第 2/3 块超过 0.3 秒"):
                await asyncio.wait_for(enhancer.enhance(
                    self.video, self.transcript,
                    GenerationCancellationContext("test-task"),
                    on_progress=lambda value, detail: progress.append((value, detail)),
                ), 1)
        self.assertAlmostEqual(progress[-1][0], 100 / 3)
        self.assertIn("等待模型返回", progress[-1][1])
        self.assertEqual(set(json.loads(self.path.read_text(encoding="utf-8"))["payload"]["chunks"]), {"1"})
        self.gateway.acomplete_structured.reset_mock(side_effect=True)
        self.gateway.acomplete_structured.side_effect = self.payloads[1:]
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.enhancer.enhance(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)

    async def test_missing_job_or_gateway_identity_disables_checkpoint(self):
        await self.enhancer.enhance(self.video, self.transcript)
        self.assertFalse(self.path.exists())
        self.gateway.cache_identity = None
        self.gateway.acomplete_structured.side_effect = self.payloads * 2
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.enhancer.enhance(self.video, self.transcript)
            await self.enhancer.enhance(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 9)
        self.assertFalse(self.path.exists())

    async def test_new_stage_preserves_size_integrity_age_and_cleanup_guards(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            with patch("backend.video_summary.generation.checkpoints.MAX_CHECKPOINT_BYTES", 30):
                await self.enhancer.enhance(self.video, self.transcript)
            self.assertFalse(self.path.exists())
            self.gateway.acomplete_structured.side_effect = self.payloads
            await self.enhancer.enhance(self.video, self.transcript)
            envelope = json.loads(self.path.read_text(encoding="utf-8"))
            envelope["payload"]["chunks"]["1"]["result"]["edits"][0]["text"] = "tampered"
            self.path.write_text(json.dumps(envelope), encoding="utf-8")
            self.gateway.acomplete_structured.reset_mock(side_effect=True)
            self.gateway.acomplete_structured.side_effect = self.payloads
            await self.enhancer.enhance(self.video, self.transcript)
            self.assertEqual(self.gateway.acomplete_structured.await_count, 3)
            envelope = json.loads(self.path.read_text(encoding="utf-8"))
            envelope["created_at"] = 1
            self.path.write_text(json.dumps(envelope), encoding="utf-8")
            self.gateway.acomplete_structured.reset_mock(side_effect=True)
            self.gateway.acomplete_structured.side_effect = self.payloads
            await self.enhancer.enhance(self.video, self.transcript)
            self.assertEqual(self.gateway.acomplete_structured.await_count, 3)
        clear_generation_checkpoints(self.root, "job-two")
        self.assertTrue(self.path.exists())
        clear_generation_checkpoints(self.root, "job-one")
        self.assertFalse(self.path.exists())

    def test_deadline_must_be_finite_positive(self):
        for invalid in (0, -1, float("inf"), float("nan")):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ValueError):
                    LiteLLMTranscriptEnhancer(self.gateway, chunk_timeout_seconds=invalid)

    def test_public_cache_identity_works_without_job_scope_and_uses_complete_input(self):
        identity = self.enhancer.input_cache_identity(self.video, self.transcript)
        self.assertIsInstance(identity, str)
        self.assertEqual(identity, self.enhancer._checkpoint_identity(self.video, self.transcript, self.chunks))
        variants = [
            (replace(self.video, title="另一标题"), self.transcript),
            (self.video, replace(self.transcript, language="en")),
            (self.video, replace(self.transcript, segments=[
                *self.transcript.segments[:-1],
                replace(self.transcript.segments[-1], text=self.transcript.segments[-1].text + "改"),
            ])),
        ]
        for video, transcript in variants:
            self.assertNotEqual(identity, self.enhancer.input_cache_identity(video, transcript))
        with patch(f"{MODULE}.implementation_fingerprint", return_value="changed-code"):
            self.assertNotEqual(identity, self.enhancer.input_cache_identity(self.video, self.transcript))
        self.gateway.cache_identity = None
        self.assertIsNone(self.enhancer.input_cache_identity(self.video, self.transcript))


class TranscriptEnhancerConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="transcript-parallel-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "llm-checkpoints" / "job" / "transcript-enhance.json"
        self.video = VideoAsset(self.root / "video.mp4", "完整字幕课程", 16)
        self.transcript = Transcript("zh", [
            TranscriptSegment(index * 4.0, (index + 1) * 4.0, f"{index + 1}: rose。" + "完整原文" * 1600)
            for index in range(4)
        ])
        self.chunks = _chunk_segments(self.transcript.segments)
        self.payloads = [_payload(chunk) for chunk in self.chunks]
        self.gateway = SimpleNamespace(cache_identity="concurrency-test|high", acomplete_structured=AsyncMock())
        self.enhancer = LiteLLMTranscriptEnhancer(self.gateway)

    @staticmethod
    def chunk_index(messages):
        content = messages[0]["content"]
        return int(content.split("当前片段块：", 1)[1].split("/", 1)[0]) - 1

    async def finish_or_cancel(self, task):
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def test_two_requests_overlap_finish_out_of_order_and_preserve_order(self):
        started = [asyncio.Event() for _ in self.chunks]
        release = [asyncio.Event() for _ in self.chunks]
        finished = [asyncio.Event() for _ in self.chunks]
        active = 0
        peak = 0
        progress = []

        async def complete(messages, **kwargs):
            nonlocal active, peak
            index = self.chunk_index(messages)
            active += 1
            peak = max(peak, active)
            started[index].set()
            try:
                await release[index].wait()
                return self.payloads[index]
            finally:
                active -= 1

        def report(value, detail):
            progress.append((value, detail))
            if "当前第 " in detail:
                index = int(detail.split("当前第 ")[1].split("/")[0]) - 1
                finished[index].set()

        self.gateway.acomplete_structured.side_effect = complete
        with bind_generation_checkpoints(self.root, "job"):
            task = asyncio.create_task(self.enhancer.enhance(self.video, self.transcript, on_progress=report))
            try:
                await asyncio.wait_for(asyncio.gather(started[0].wait(), started[1].wait()), 2)
                self.assertFalse(started[2].is_set())
                self.assertEqual(peak, 2)
                self.assertTrue(all(value == 0 for value, _ in progress))
                release[1].set()
                await asyncio.wait_for(started[2].wait(), 2)
                self.assertEqual(progress[-1][0], 25)
                release[2].set()
                await asyncio.wait_for(started[3].wait(), 2)
                self.assertEqual(progress[-1][0], 50)
                release[3].set()
                await asyncio.wait_for(finished[3].wait(), 2)
                self.assertEqual(progress[-1][0], 75)
                self.assertFalse(finished[0].is_set())
                release[0].set()
                result = await asyncio.wait_for(task, 2)
            finally:
                await self.finish_or_cancel(task)
        self.assertEqual(peak, 2)
        self.assertEqual(active, 0)
        self.assertEqual([value for value, _ in progress], sorted(value for value, _ in progress))
        self.assertEqual(progress[-1][0], 100)
        self.assertEqual(result.transcript.segments, [replace(segment, text=segment.text.replace("rose", "ROS")) for segment in self.transcript.segments])
        envelope = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(set(envelope["payload"]["chunks"]), {"1", "2", "3", "4"})
        self.assertTrue(result.cacheable)

    async def test_failure_cancels_and_drains_sibling_preserves_only_completed_chunk(self):
        started = [asyncio.Event() for _ in self.chunks]
        ended = [asyncio.Event() for _ in self.chunks]
        fail = asyncio.Event()
        error = RuntimeError("chunk two failed")

        async def complete(messages, **kwargs):
            index = self.chunk_index(messages)
            started[index].set()
            try:
                if index == 0:
                    await started[1].wait()
                    return self.payloads[0]
                if index == 1:
                    await fail.wait()
                    raise error
                await asyncio.Event().wait()
            finally:
                ended[index].set()

        self.gateway.acomplete_structured.side_effect = complete
        with bind_generation_checkpoints(self.root, "job"):
            task = asyncio.create_task(self.enhancer.enhance(self.video, self.transcript))
            try:
                await asyncio.wait_for(started[2].wait(), 2)
                fail.set()
                with self.assertRaises(RuntimeError) as captured:
                    await asyncio.wait_for(task, 2)
                self.assertIs(captured.exception, error)
            finally:
                await self.finish_or_cancel(task)
        self.assertTrue(all(event.is_set() for event in ended[:3]))
        self.assertFalse(started[3].is_set())
        self.assertEqual(set(json.loads(self.path.read_text(encoding="utf-8"))["payload"]["chunks"]), {"1"})

        self.gateway.acomplete_structured.reset_mock(side_effect=True)

        async def retry(messages, **kwargs):
            return self.payloads[self.chunk_index(messages)]

        self.gateway.acomplete_structured.side_effect = retry
        progress = []
        with bind_generation_checkpoints(self.root, "job"):
            result = await self.enhancer.enhance(self.video, self.transcript, on_progress=lambda value, detail: progress.append((value, detail)))
        self.assertEqual(self.gateway.acomplete_structured.await_count, 3)
        self.assertTrue(any("已恢复字幕校正第 1/4" in detail for _, detail in progress))
        self.assertTrue(result.cacheable)

    async def test_cancel_progress_failure_and_task_cancellation_drain_all_requests(self):
        for mode in ("context", "callback", "task"):
            with self.subTest(mode=mode):
                started = [asyncio.Event(), asyncio.Event()]
                ended = [asyncio.Event(), asyncio.Event()]
                release = asyncio.Event()
                context = GenerationCancellationContext("parallel-cancel")

                async def complete(messages, **kwargs):
                    index = self.chunk_index(messages)
                    started[index].set()
                    try:
                        if mode == "callback" and index == 1:
                            await release.wait()
                            return self.payloads[index]
                        await asyncio.Event().wait()
                    finally:
                        ended[index].set()

                def report(value, detail):
                    if mode == "callback" and value > 0:
                        raise GenerateCancelledError("lease replaced")

                self.gateway.acomplete_structured.reset_mock(side_effect=True)
                self.gateway.acomplete_structured.side_effect = complete
                with bind_generation_checkpoints(self.root, "job"):
                    task = asyncio.create_task(self.enhancer.enhance(self.video, self.transcript, context, on_progress=report))
                    try:
                        await asyncio.wait_for(asyncio.gather(*(event.wait() for event in started)), 2)
                        if mode == "context":
                            context.request_cancel()
                        elif mode == "task":
                            task.cancel()
                        else:
                            release.set()
                        with self.assertRaises(asyncio.CancelledError if mode == "task" else GenerateCancelledError):
                            await asyncio.wait_for(task, 2)
                    finally:
                        await self.finish_or_cancel(task)
                self.assertTrue(all(event.is_set() for event in ended))
                self.assertEqual(self.gateway.acomplete_structured.await_count, 2)
                self.assertFalse(self.path.exists())

    async def test_restored_holes_advance_completed_count_without_regressing(self):
        async def complete(messages, **kwargs):
            return self.payloads[self.chunk_index(messages)]

        self.gateway.acomplete_structured.side_effect = complete
        with bind_generation_checkpoints(self.root, "job"):
            await self.enhancer.enhance(self.video, self.transcript)
            envelope = json.loads(self.path.read_text(encoding="utf-8"))
            del envelope["payload"]["chunks"]["1"]
            del envelope["payload"]["chunks"]["3"]
            store_checkpoint("transcript-enhance", envelope["identity"], envelope["payload"])
            progress = []
            self.gateway.acomplete_structured.reset_mock()
            await self.enhancer.enhance(self.video, self.transcript, on_progress=lambda value, detail: progress.append((value, detail)))
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)
        self.assertEqual([value for value, _ in progress], sorted(value for value, _ in progress))
        self.assertTrue(any("已恢复字幕校正第 2/4" in detail for _, detail in progress))
        self.assertTrue(any("已恢复字幕校正第 4/4" in detail for _, detail in progress))
        self.assertEqual(progress[-1][0], 100)

    async def test_noop_keeps_all_empty_whitespace_and_duplicate_segments(self):
        transcript = Transcript("zh", [
            TranscriptSegment(0, 0, ""), TranscriptSegment(1, 1.5, "   "),
            TranscriptSegment(2, 3, "重复原文"), TranscriptSegment(3, 4, "重复原文"),
            TranscriptSegment(4, 5, "\n\t 末尾空白  "),
        ])
        supplied = []

        async def noop(messages, **kwargs):
            segments = json.loads(messages[0]["content"].split("待校对转写：\n", 1)[1])["segments"]
            supplied.extend(segment["text"] for segment in segments)
            return TranscriptEnhancementPatchPayload(reviewed_segments=len(segments), edits=[])

        self.gateway.acomplete_structured.side_effect = noop
        with bind_generation_checkpoints(self.root, "job"):
            result = await self.enhancer.enhance(self.video, transcript)
            recovered = await self.enhancer.enhance(self.video, transcript)
        self.assertEqual(result.transcript, transcript)
        self.assertEqual(recovered.transcript, transcript)
        self.assertTrue(result.cacheable)
        self.assertEqual(supplied, [segment.text for segment in transcript.segments])
        self.assertEqual(self.gateway.acomplete_structured.await_count, 1)

    def test_concurrency_is_bounded_and_timeout_default_is_one_request_budget(self):
        self.assertEqual(self.enhancer._chunk_timeout_seconds, 600)
        self.assertEqual(self.enhancer._chunk_concurrency, 2)
        for value in (0, 3, 1.0, True):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    LiteLLMTranscriptEnhancer(self.gateway, chunk_concurrency=value)


if __name__ == "__main__":
    unittest.main()
