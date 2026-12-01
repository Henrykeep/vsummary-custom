import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from backend.video_summary.domain.models import ManualTranscriptInput, SummaryDocument, Transcript, TranscriptSegment
from backend.video_summary.generation.usecases.generate_summary import GenerateVideoSummary
from backend.video_summary.infrastructure.video_summary_workflow import ConfiguredVideoSummaryWorkflow


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "test-temp"
TRANSCRIPT = Transcript("zh", [TranscriptSegment(0, 60, "这是课程的完整内容，说明节点与话题的关系，并在最后介绍限制条件。")])


class VideoSourceTitleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="source-title-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.video_path = self.root / "source.mp4"
        self.video_path.write_bytes(b"isolated test media")

    async def test_source_name_reaches_every_transcript_lane_and_summary(self):
        for lane in ("manual", "saved", "subtitle", "asr"):
            with self.subTest(lane=lane):
                media = Mock(probe_duration=Mock(return_value=60))
                media.extract_audio.side_effect = lambda source, target, cancellation: target.write_bytes(b"audio")
                transcriber = Mock(transcribe=Mock(return_value=TRANSCRIPT))
                summarizer = Mock(summarize=AsyncMock(return_value=SummaryDocument("# 内容", {"title": "主题", "chapters": []})))
                store = AsyncMock()
                application = GenerateVideoSummary(media, transcriber, None, summarizer, store,
                    saved_transcript_provider=Mock(load=Mock(return_value=TRANSCRIPT)) if lane == "saved" else None,
                    subtitle_provider=Mock(load=Mock(return_value=TRANSCRIPT)) if lane == "subtitle" else None,
                    chapter_screenshots_enabled=False)
                await application.run(self.video_path, self.root / lane, video_title="  第七节：节点  ",
                    manual_transcript=ManualTranscriptInput(TRANSCRIPT, "", "manual.srt") if lane == "manual" else None)
                self.assertEqual(summarizer.summarize.await_args.args[0].title, "第七节：节点")
                self.assertEqual(store.save_cleaned_transcript.await_args.kwargs["video"].title, "第七节：节点")

    async def test_missing_source_name_keeps_standalone_filename_fallback(self):
        summarizer = Mock(summarize=AsyncMock(return_value=SummaryDocument("# 内容", {"title": "主题", "chapters": []})))
        application = GenerateVideoSummary(Mock(), Mock(), None, summarizer, AsyncMock(), chapter_screenshots_enabled=False)
        await application.run(self.video_path, self.root / "standalone",
            manual_transcript=ManualTranscriptInput(TRANSCRIPT, "", "manual.srt"))
        self.assertEqual(summarizer.summarize.await_args.args[0].title, "source")

    async def test_configured_workflow_forwards_the_explicit_source_name(self):
        workflow = ConfiguredVideoSummaryWorkflow(self.root)
        use_case = SimpleNamespace(run=AsyncMock())
        workflow._get_application = Mock(return_value=SimpleNamespace(settings=SimpleNamespace(debug=SimpleNamespace(mode=False)), use_case=use_case))
        await workflow.run(self.video_path, self.root / "configured", video_title="第七节：节点")
        self.assertEqual(use_case.run.await_args.kwargs["video_title"], "第七节：节点")


if __name__ == "__main__":
    unittest.main()
