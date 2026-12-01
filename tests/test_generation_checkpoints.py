import asyncio
from dataclasses import replace
import json
import os
from pathlib import Path
import tempfile
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.citations import CitationReference, CitationSlot
from backend.video_summary.domain.models import SummaryDocument, Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints, checkpoint_identity, clear_generation_checkpoints, implementation_fingerprint, load_checkpoint, store_checkpoint
from backend.video_summary.generation.schemas import SummaryPayload
from backend.video_summary.generation.usecases.generate_summary import GenerateVideoSummary
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer
from backend.video_summary.infrastructure.llm.litellm_note_generator import AiSummaryPayload, LiteLLMNoteGenerator, _note_checkpoint_payload, _note_from_checkpoint
from backend.video_summary.library.models import GeneratedVideoAiNoteDTO, VideoAiNoteVisualContextDTO, VideoTranscriptDTO, TranscriptSegmentDTO, VideoVisualInputFrameDTO


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"


def _checkpoint_file(cache: Path, job_id: str, stage: str = "summary") -> Path:
    return cache / "llm-checkpoints" / job_id / f"{stage}.json"


class CheckpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="checkpoints-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.video_path = self.root / "video.mp4"
        self.video_path.write_bytes(b"video")
        self.video = VideoAsset(self.video_path, "课程", 20.0)
        self.transcript = Transcript("zh", [TranscriptSegment(0.0, 20.0, "定义、例子和关键步骤。")])
        self.payload = SummaryPayload(title="课程", chapters=[{"id": "one", "title": "第一章", "start_seconds": 0, "end_seconds": 20, "summary": "定义、例子和步骤"}])
        self.gateway = Mock(cache_identity="provider|endpoint|model|high", acomplete_structured=AsyncMock(return_value=self.payload))
        self.summarizer = LiteLLMCompletionSummarizer(self.gateway, context_window_tokens=100000, reserved_output_tokens=10000, direct_summary_threshold_ratio=0.8)

    async def test_same_job_retry_reuses_full_success_but_new_job_regenerates(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            first = await self.summarizer.summarize(self.video, self.transcript)
        with bind_generation_checkpoints(self.root, "job-one"):
            second = await self.summarizer.summarize(self.video, self.transcript)
        self.assertEqual(first, second)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 1)
        with bind_generation_checkpoints(self.root, "job-two"):
            await self.summarizer.summarize(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 2)

    async def test_inputs_model_and_timestamps_invalidate_checkpoint(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.summarizer.summarize(self.video, self.transcript)
            await self.summarizer.summarize(self.video, replace(self.transcript, language="en"))
            await self.summarizer.summarize(self.video, replace(self.transcript, segments=[TranscriptSegment(1, 20, "定义、例子和关键步骤。")]))
            await self.summarizer.summarize(self.video, replace(self.transcript, segments=[TranscriptSegment(1, 20, "修改后的内容")]))
            self.gateway.cache_identity = "provider|new-endpoint|model|high"
            await self.summarizer.summarize(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 5)

    async def test_failed_later_stage_reuses_successful_model_on_retry(self):
        artifact_store = AsyncMock()
        artifact_store.save_summary_document.side_effect = [OSError("disk failure"), None]
        application = GenerateVideoSummary(
            media_processor=Mock(), transcriber=Mock(), transcript_enhancer=None,
            summarizer=self.summarizer, artifact_store=artifact_store,
            saved_transcript_provider=Mock(load=Mock(return_value=self.transcript)),
            chapter_screenshots_enabled=False,
        )
        with bind_generation_checkpoints(self.root, "job-one"):
            with self.assertRaises(OSError):
                await application.run(self.video_path, self.root / "first-output")
        with bind_generation_checkpoints(self.root, "job-one"):
            await application.run(self.video_path, self.root / "retry-output")
        self.assertEqual(self.gateway.acomplete_structured.await_count, 1)

    async def test_no_checkpoint_without_durable_job_or_known_model_identity(self):
        await self.summarizer.summarize(self.video, self.transcript)
        await self.summarizer.summarize(self.video, self.transcript)
        self.assertFalse((self.root / "llm-checkpoints").exists())
        self.gateway.cache_identity = None
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.summarizer.summarize(self.video, self.transcript)
            await self.summarizer.summarize(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 4)

    async def test_failure_and_cancel_never_publish_checkpoint(self):
        for failure in (RuntimeError("failed"), asyncio.CancelledError()):
            with self.subTest(failure=type(failure).__name__):
                self.gateway.acomplete_structured.side_effect = failure
                with bind_generation_checkpoints(self.root, "job-one"):
                    with self.assertRaises(type(failure)):
                        await self.summarizer.summarize(self.video, self.transcript)
                self.assertFalse(_checkpoint_file(self.root, "job-one").exists())

    async def test_corrupt_or_schema_invalid_checkpoint_is_a_cache_miss(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            await self.summarizer.summarize(self.video, self.transcript)
            target = _checkpoint_file(self.root, "job-one")
            target.write_text("{partial", encoding="utf-8")
            await self.summarizer.summarize(self.video, self.transcript)
            identity = self.summarizer._checkpoint_identity(self.video, self.transcript)
            store_checkpoint("summary", identity, {"markdown": 12, "summary_data": {"chapters": "broken"}})
            await self.summarizer.summarize(self.video, self.transcript)
        self.assertEqual(self.gateway.acomplete_structured.await_count, 3)

    def test_new_job_never_overwrites_or_loads_previous_ai_summary_checkpoint(self):
        identity = checkpoint_identity({"same": "input"})
        first = {"markdown": "# 旧任务", "summary_data": {"chapters": [{"id": "old"}]}}
        second = {"markdown": "# 新任务", "summary_data": {"chapters": [{"id": "new"}]}}
        with bind_generation_checkpoints(self.root, "job-one"):
            store_checkpoint("ai-summary", identity, first)
        with bind_generation_checkpoints(self.root, "job-two"):
            self.assertIsNone(load_checkpoint("ai-summary", identity))
            store_checkpoint("ai-summary", identity, second)
            self.assertEqual(load_checkpoint("ai-summary", identity), second)
        with bind_generation_checkpoints(self.root, "job-one"):
            self.assertEqual(load_checkpoint("ai-summary", identity), first)
        self.assertNotEqual(
            _checkpoint_file(self.root, "job-one", "ai-summary"),
            _checkpoint_file(self.root, "job-two", "ai-summary"),
        )

    def test_published_cleanup_does_not_delete_another_job_checkpoint(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            store_checkpoint("summary", "identity", {"body": "完整正文"})
        clear_generation_checkpoints(self.root, "job-two")
        with bind_generation_checkpoints(self.root, "job-one"):
            self.assertEqual(load_checkpoint("summary", "identity"), {"body": "完整正文"})
        clear_generation_checkpoints(self.root, "job-one")
        self.assertFalse(_checkpoint_file(self.root, "job-one").exists())

    def test_hot_prompt_changes_invalidate_implementation_fingerprint(self):
        prompt = self.root / "prompt.txt"
        prompt.write_text("old prompt", encoding="utf-8")
        first = implementation_fingerprint((str(prompt),))
        prompt.write_text("new complete prompt", encoding="utf-8")
        self.assertNotEqual(first, implementation_fingerprint((str(prompt),)))

    def test_same_size_and_mtime_prompt_change_still_invalidates_fingerprint(self):
        prompt = self.root / "prompt.txt"
        prompt.write_text("old prompt", encoding="utf-8")
        metadata = prompt.stat()
        first = implementation_fingerprint((str(prompt),))
        prompt.write_text("new prompt", encoding="utf-8")
        os.utime(prompt, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        self.assertEqual(prompt.stat().st_size, metadata.st_size)
        self.assertEqual(prompt.stat().st_mtime_ns, metadata.st_mtime_ns)
        self.assertNotEqual(first, implementation_fingerprint((str(prompt),)))

    def test_checkpoint_is_bounded_expiring_and_integrity_checked(self):
        with bind_generation_checkpoints(self.root, "job-one"):
            with patch("backend.video_summary.generation.checkpoints.MAX_CHECKPOINT_BYTES", 30):
                store_checkpoint("summary", "identity", {"body": "text"})
            self.assertIsNone(load_checkpoint("summary", "identity"))
            with patch("backend.video_summary.generation.checkpoints.time.time", return_value=1):
                store_checkpoint("summary", "identity", {"body": "text"})
            self.assertIsNone(load_checkpoint("summary", "identity"))
            store_checkpoint("summary", "identity", {"body": "text"})
            target = _checkpoint_file(self.root, "job-one")
            envelope = json.loads(target.read_text(encoding="utf-8"))
            envelope["payload"]["body"] = "changed"
            target.write_text(json.dumps(envelope), encoding="utf-8")
            self.assertIsNone(load_checkpoint("summary", "identity"))

    def test_checkpoint_read_write_and_clear_reject_reparse_ancestors(self):
        cache = self.root / "cache" / "generation-stages" / "video"
        with bind_generation_checkpoints(cache, "job-one"):
            store_checkpoint("summary", "identity", {"body": "original"})
        target_path = _checkpoint_file(cache, "job-one")
        original = target_path.read_text(encoding="utf-8")
        original_lstat = Path.lstat
        for target in (self.root, self.root / "cache", cache.parent, cache, target_path.parent, target_path):
            def redirected(path, *args, **kwargs):
                metadata = original_lstat(path, *args, **kwargs)
                return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT) if path == target else metadata
            with self.subTest(target=target), patch.object(Path, "lstat", redirected):
                with bind_generation_checkpoints(cache, "job-one"):
                    self.assertIsNone(load_checkpoint("summary", "identity"))
                    store_checkpoint("summary", "identity", {"body": "changed"})
                clear_generation_checkpoints(cache, "job-one")
            self.assertEqual(target_path.read_text(encoding="utf-8"), original)

    async def test_note_checkpoint_preserves_citations_and_invalidates_visual_input(self):
        note = GeneratedVideoAiNoteDTO(
            "# 标题\n完整解释[1]",
            "off",
            10,
            5.0,
            citations=(
                CitationReference(
                    id="1",
                    label="课程",
                    source_type="transcript",
                    search_scope="transcript",
                    slots=[
                        CitationSlot(
                            slot=1,
                            target_type="video",
                            series_id="",
                            video_id="",
                            video_title="课程",
                            start_seconds=0,
                            end_seconds=20,
                        ),
                        CitationSlot(
                            slot=2,
                            target_type="transcript",
                            series_id="",
                            video_id="",
                            video_title="课程",
                            start_seconds=0,
                            end_seconds=20,
                            text="详细步骤",
                        ),
                    ],
                ),
            ),
        )
        self.gateway.acomplete_structured.return_value = AiSummaryPayload(markdown=note.content)
        self.assertEqual(_note_from_checkpoint(_note_checkpoint_payload(note)), note)
        generator = LiteLLMNoteGenerator(self.gateway)
        requests = Mock()

        def workflow(**arguments):
            requests(**arguments)
            yield [{"role": "user", "content": "完整输入"}]
            return note

        generator._ai_summary_requests = workflow
        arguments = dict(transcript=VideoTranscriptDTO("", "", "课程", 20.0, [TranscriptSegmentDTO(0, 20, "详细步骤")]), summary=None, visual_context=VideoAiNoteVisualContextDTO(frames=[]), template="detailed", multimodal_enabled=False, note_visual_mode="off", note_max_images=10, note_image_min_gap_seconds=5.0)
        with bind_generation_checkpoints(self.root, "job-one"):
            first = await generator.arun_ai_summary(**arguments)
            second = await generator.arun_ai_summary(**arguments)
            self.assertEqual(first, second)
            self.assertEqual(requests.call_count, 1)
            await generator.arun_ai_summary(**{**arguments, "template": "tutorial"})
            self.assertEqual(requests.call_count, 2)
            image = self.root / "frame.jpg"
            image.write_bytes(b"first image")
            context = VideoAiNoteVisualContextDTO(frames=[VideoVisualInputFrameDTO("one", 10.0, image.name, image)])
            await generator.arun_ai_summary(**{**arguments, "visual_context": context, "multimodal_enabled": True})
            image.write_bytes(b"new image")
            await generator.arun_ai_summary(**{**arguments, "visual_context": context, "multimodal_enabled": True})
            self.assertEqual(requests.call_count, 4)


if __name__ == "__main__":
    unittest.main()
