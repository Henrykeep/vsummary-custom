"""Exercise transcript chunk recovery through the real generation use case.

All media, provider and persistence effects are isolated to temporary test files;
the completion gateway is an in-memory fake and no service is contacted.
"""

import asyncio
import json
from dataclasses import replace
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.video_summary.domain.models import SummaryDocument, Transcript, TranscriptSegment
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.generation.schemas import TranscriptEnhancementPatchPayload
from backend.video_summary.generation.stage_cache import GenerationStageCache
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError, GenerateVideoSummary
from backend.video_summary.infrastructure.llm.litellm_transcript_enhancer import LiteLLMTranscriptEnhancer, _chunk_segments
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
ENHANCER_MODULE = "backend.video_summary.infrastructure.llm.litellm_transcript_enhancer"


class _Reporter:
    def __init__(self, reject=None):
        self.events = []
        self.reject = reject

    def update(self, stage, progress=None, detail=None):
        self.events.append((stage, progress, detail))
        if self.reject and self.reject(stage, progress, detail):
            raise JobLeaseLostError("test lease replaced")

    def is_cancel_requested(self):
        return False

    def raise_if_cancelled(self):
        return None


class TranscriptEnhancerWorkflowCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="enhancer-workflow-cache-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.video = self.root / "video.mp4"
        self.video.write_bytes(b"isolated mock media")
        self.cache = self.root / "cache"
        self.output = self.root / "output"
        self.transcript = Transcript("zh", [
            TranscriptSegment(index * 4.0, (index + 1) * 4.0,
                f"第 {index + 1} 段发布 rose 节点。" + "保留完整源句、条件与顺序。" * 570)
            for index in range(3)
        ])
        self.chunks = _chunk_segments(self.transcript.segments)
        self.assertEqual(len(self.chunks), 3)
        self.calls = []
        self.invalid_chunk = None
        self.gateway = SimpleNamespace(cache_identity="test-provider|test-endpoint|test-model|high",
            acomplete_structured=AsyncMock(side_effect=self._complete))
        self.enhancer = LiteLLMTranscriptEnhancer(self.gateway)
        self.document = SummaryDocument(markdown="# 测试\n完整内容", summary_data={
            "title": "测试课程", "core_problem": "源句完整保留", "key_takeaways": [],
            "chapters": [{"id": "one", "title": "源句", "start_seconds": 0.0, "end_seconds": 12.0,
                "summary": "测试源句", "key_points": []}],
        })
        self.summary = Mock(summarize=AsyncMock(return_value=self.document))
        self.store = AsyncMock()
        self.media = SimpleNamespace(cache_identity="test-media-v1", probe_duration=Mock(return_value=12.0),
            extract_audio=Mock(side_effect=lambda source, target, cancellation: target.write_bytes(b"audio")))
        self.transcriber = SimpleNamespace(cache_identity="test-transcriber-v1", transcribe=Mock(return_value=self.transcript))
        self.application = GenerateVideoSummary(media_processor=self.media, transcriber=self.transcriber,
            transcript_enhancer=self.enhancer, summarizer=self.summary, artifact_store=self.store,
            chapter_screenshots_enabled=False)

    async def _complete(self, messages, **kwargs):
        content = messages[0]["content"]
        supplied = json.loads(content.split("待校对转写：\n", 1)[1])["segments"]
        index = int(re.search(r"当前片段块：(\d+)/", content).group(1))
        self.calls.append(index)
        await asyncio.sleep(0)
        if index == self.invalid_chunk:
            return TranscriptEnhancementPatchPayload(reviewed_segments=0, edits=[])
        return TranscriptEnhancementPatchPayload.model_validate({"reviewed_segments": len(supplied), "edits": [
            {"segment_id": segment["segment_id"], "original_text": segment["text"],
             "text": segment["text"].replace("rose", "ROS")} for segment in supplied
        ]})

    async def run_attempt(self, job_id="same-job", title="课程标题", reporter=None, cancellation=None):
        with bind_generation_checkpoints(self.cache, job_id):
            return await self.application.run(self.video, self.output, cache_dir=self.cache, video_title=title,
                progress_reporter=reporter, cancellation=cancellation or GenerationCancellationContext(job_id))

    def assert_complete_enhanced_input(self, transcript=None):
        expected = transcript or self.transcript
        actual = self.summary.summarize.call_args.args[1]
        self.assertEqual(actual.language, expected.language)
        self.assertEqual(actual.segments, [replace(segment, text=segment.text.replace("rose", "ROS"))
            for segment in expected.segments])

    async def test_fallback_does_not_create_whole_cache_and_retry_only_regenerates_invalid_chunk(self):
        self.invalid_chunk = 1
        self.summary.summarize.side_effect = [RuntimeError("later stage failed"), self.document]
        with self.assertRaisesRegex(RuntimeError, "later stage failed"):
            await self.run_attempt()
        self.assertEqual(len(self.calls), 3)
        checkpoint = json.loads((self.cache / "llm-checkpoints/same-job/transcript-enhance.json").read_text(encoding="utf-8"))
        self.assertEqual(set(checkpoint["payload"]["chunks"]), {"2", "3"})
        self.assertFalse((self.cache / "transcript-enhance/manifest.json").exists(),
            "The parent whole cache must not convert a rejected chunk into a permanent cache hit")
        self.invalid_chunk = None
        self.calls.clear()
        reporter = _Reporter()
        await self.run_attempt(reporter=reporter)
        self.assertEqual(self.calls, [1])
        self.assertTrue(any("已恢复字幕校正第 2/3" in (detail or "") for _, _, detail in reporter.events))
        completed = [value for stage, value, _ in reporter.events if stage == "enhance_transcript" and value is not None]
        self.assertEqual(completed, sorted(completed), "Restoring later chunks must not make progress go backwards")
        self.assert_complete_enhanced_input()

    async def test_valid_whole_cache_is_reused_across_jobs_without_duplicate_model_calls(self):
        await self.run_attempt("first-job")
        self.assertEqual(len(self.calls), 3)
        self.calls.clear()
        await self.run_attempt("new-job")
        self.assertEqual(self.calls, [])
        self.assert_complete_enhanced_input()

    async def test_complete_title_change_invalidates_whole_cache_before_chunk_lookup(self):
        await self.run_attempt()
        self.calls.clear()
        await self.run_attempt(title="另一门课程的新上下文")
        self.assertEqual(len(self.calls), 3)
        self.assert_complete_enhanced_input()

    async def test_new_raw_source_invalidates_whole_cache_even_when_provider_identity_is_unchanged(self):
        await self.run_attempt()
        changed = replace(self.transcript, segments=[*self.transcript.segments[:-1],
            replace(self.transcript.segments[-1], text=self.transcript.segments[-1].text + "新增源句")])
        GenerationStageCache(self.cache, self.video).store_transcript("whisper", changed, identity=self.transcriber.cache_identity)
        self.calls.clear()
        await self.run_attempt()
        self.assertEqual(len(self.calls), 3)
        self.assert_complete_enhanced_input(changed)

    async def test_language_and_segment_times_invalidate_whole_cache(self):
        await self.run_attempt()
        changed = replace(self.transcript, language="auto", segments=[
            replace(self.transcript.segments[0], start_seconds=0.5), *self.transcript.segments[1:]])
        GenerationStageCache(self.cache, self.video).store_transcript("whisper", changed, identity=self.transcriber.cache_identity)
        self.calls.clear()
        await self.run_attempt()
        self.assertEqual(len(self.calls), 3)
        self.assert_complete_enhanced_input(changed)

    async def test_implementation_fingerprint_invalidates_whole_cache_as_well_as_chunks(self):
        await self.run_attempt()
        self.calls.clear()
        with patch(f"{ENHANCER_MODULE}.implementation_fingerprint", return_value="new-implementation"):
            await self.run_attempt()
        self.assertEqual(len(self.calls), 3)
        self.assert_complete_enhanced_input()

    async def test_lease_callback_error_blocks_current_chunk_and_whole_cache_but_keeps_prior_chunk(self):
        second_started = asyncio.Event()
        third_started = asyncio.Event()
        third_drained = asyncio.Event()

        async def controlled_complete(messages, **kwargs):
            content = messages[0]["content"]
            index = int(re.search(r"当前片段块：(\d+)/", content).group(1))
            if index == 1:
                await second_started.wait()
            elif index == 2:
                second_started.set()
                await third_started.wait()
            else:
                third_started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    third_drained.set()
            return await self._complete(messages, **kwargs)

        self.gateway.acomplete_structured.side_effect = controlled_complete
        reporter = _Reporter(lambda stage, progress, detail:
            stage == "enhance_transcript" and (detail or "").startswith("已完成字幕校正 2/3 块"))
        with self.assertRaises(RuntimeError) as failure:
            await asyncio.wait_for(self.run_attempt(reporter=reporter), 3)
        causes = []
        error = failure.exception
        while error is not None and error not in causes:
            causes.append(error)
            error = error.__cause__ or error.__context__
        self.assertTrue(any(isinstance(cause, JobLeaseLostError) for cause in causes))
        self.assertFalse((self.cache / "transcript-enhance/manifest.json").exists())
        checkpoint = json.loads((self.cache / "llm-checkpoints/same-job/transcript-enhance.json").read_text(encoding="utf-8"))
        self.assertEqual(set(checkpoint["payload"]["chunks"]), {"1"})
        self.assertTrue(third_drained.is_set(), "Failed ownership must cancel and drain the in-flight sibling")
        self.summary.summarize.assert_not_awaited()
        self.calls.clear()
        self.gateway.acomplete_structured.side_effect = self._complete
        await self.run_attempt()
        self.assertEqual(self.calls, [2, 3])
        self.assert_complete_enhanced_input()

    async def test_cancellation_drains_both_requests_and_does_not_cache_or_summarize_partial_input(self):
        started = [asyncio.Event(), asyncio.Event()]
        drained = []

        async def wait_until_cancelled(messages, **kwargs):
            index = int(re.search(r"当前片段块：(\d+)/", messages[0]["content"]).group(1))
            self.assertLessEqual(index, 2, "Cancellation must not start a third request")
            started[index - 1].set()
            try:
                await asyncio.Event().wait()
            finally:
                drained.append(index)

        self.gateway.acomplete_structured.side_effect = wait_until_cancelled
        cancellation = GenerationCancellationContext("cancelled-workflow")
        task = asyncio.create_task(self.run_attempt(cancellation=cancellation))
        try:
            await asyncio.wait_for(asyncio.gather(*(event.wait() for event in started)), 3)
            cancellation.request_cancel()
            with self.assertRaises(GenerateCancelledError):
                await asyncio.wait_for(task, 3)
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertCountEqual(drained, [1, 2])
        self.assertFalse((self.cache / "transcript-enhance/manifest.json").exists())
        self.assertFalse((self.cache / "llm-checkpoints/same-job/transcript-enhance.json").exists())
        self.summary.summarize.assert_not_awaited()
        self.store.save_enhanced_transcript.assert_not_awaited()
        self.gateway.acomplete_structured.side_effect = self._complete
        await self.run_attempt()
        self.assertEqual(self.calls, [1, 2, 3])
        self.assert_complete_enhanced_input()


if __name__ == "__main__":
    unittest.main()
