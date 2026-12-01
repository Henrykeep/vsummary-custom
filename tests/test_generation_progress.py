import asyncio
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock

from backend.video_summary.domain.models import ManualTranscriptInput, SummaryDocument, Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.usecases.generate_mindmap import GenerateMindmap
from backend.video_summary.generation.usecases.generate_series_mindmap import GenerateSeriesMindmap
from backend.video_summary.generation.usecases.generate_summary import GenerateVideoSummary, _attach_chapter_screenshots, _handle_transcribe_progress


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
TRANSCRIPT = Transcript(language="zh", segments=[TranscriptSegment(0.0, 60.0, "这是足够长的一段视频讲话，用来测试阶段进度上报，不会调用真实识别服务。")])


class _Reporter:
    def __init__(self):
        self.events = []

    def update(self, stage, progress=None, detail=None):
        self.events.append((stage, progress, detail))

    def is_cancel_requested(self):
        return False

    def completed(self, detail=None):
        self.update("completed", 100.0, detail)

    def raise_if_cancelled(self):
        return None


def _summary():
    return SummaryDocument(
        markdown="summary",
        summary_data={
            "title": "测试视频", "one_sentence_summary": "测试", "core_problem": "测试问题",
            "key_takeaways": [],
            "chapters": [
                {"id": f"chapter-{index}", "title": f"章节{index}", "summary": "内容", "key_points": [],
                 "start_seconds": float(index * 10), "end_seconds": float(index * 10 + 10), "image_timestamp_seconds": float(index * 10 + 5)}
                for index in range(3)
            ],
        },
    )


class TranscribeProgressTests(unittest.TestCase):
    def test_stage_progress_is_not_preweighted(self):
        reporter = _Reporter()
        for ratio in (-0.1, 0.0, 0.5, 1.0, 1.1, float("nan")):
            _handle_transcribe_progress(reporter, ratio)
        self.assertEqual([event[1] for event in reporter.events], [0.0, 0.0, 50.0, 100.0, 100.0, None])


class GenerationProgressTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(prefix="generation-progress-", dir=TEST_ROOT)
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.video_path = self.root / "video.mp4"
        self.video_path.write_bytes(b"test video placeholder")
        self.output_dir = self.root / "output"
        self.reporter = _Reporter()

    def _application(self, **overrides):
        media = Mock()
        media.probe_duration.return_value = 60.0
        media.extract_audio.side_effect = lambda video, target, cancellation: target.write_bytes(b"audio")
        transcriber = Mock()

        def transcribe(audio_path, transcript_stem, on_progress):
            on_progress(0.25)
            on_progress(0.5)
            return TRANSCRIPT

        transcriber.transcribe.side_effect = transcribe
        arguments = {
            "media_processor": media,
            "transcriber": transcriber,
            "transcript_enhancer": None,
            "summarizer": Mock(summarize=AsyncMock(return_value=_summary())),
            "artifact_store": AsyncMock(),
            "chapter_screenshots_enabled": False,
        }
        arguments.update(overrides)
        return GenerateVideoSummary(**arguments)

    async def test_llm_starts_unknown_and_completed_transcription_reaches_100(self):
        enhancer = Mock(enhance=AsyncMock(return_value=TRANSCRIPT))
        application = self._application(transcript_enhancer=enhancer)

        await application.run(self.video_path, self.output_dir, progress_reporter=self.reporter)

        stages = {}
        for stage, progress, detail in self.reporter.events:
            stages.setdefault(stage, []).append(progress)
        self.assertEqual(stages["probe"], [None, 100.0])
        self.assertEqual(stages["extract_audio"], [None, 100.0])
        self.assertEqual(stages["transcribe"], [0.0, 25.0, 50.0, 100.0])
        self.assertEqual(stages["enhance_transcript"], [None, 100.0])
        self.assertEqual(stages["summarize"], [None, 100.0])
        self.assertEqual(stages["publish"], [None])

    async def test_manual_transcript_is_reported_as_loaded(self):
        application = self._application()
        manual = ManualTranscriptInput(TRANSCRIPT, "字幕", "manual.srt")

        await application.run(self.video_path, self.output_dir, progress_reporter=self.reporter, manual_transcript=manual, processing_mode="transcript")

        self.assertEqual([(stage, value) for stage, value, detail in self.reporter.events], [("load_manual_srt", 100.0), ("publish", None)])

    async def test_enhancement_chunk_progress_reaches_the_same_stage_without_reweighting(self):
        async def enhance(video, transcript, cancellation=None, *, on_progress=None):
            on_progress(0.0, "正在校正字幕第 1/2 块；已完成 0/2 块")
            on_progress(50.0, "字幕第 1/2 块已完成；已完成 1/2 块")
            on_progress(50.0, "正在校正字幕第 2/2 块；已完成 1/2 块")
            on_progress(100.0, "字幕第 2/2 块已完成；已完成 2/2 块")
            return transcript

        app = self._application(transcript_enhancer=Mock(enhance=enhance))
        await app.run(self.video_path, self.output_dir, progress_reporter=self.reporter)
        events = [(value, detail) for stage, value, detail in self.reporter.events if stage == "enhance_transcript"]
        self.assertEqual([value for value, detail in events], [None, 0.0, 50.0, 50.0, 100.0, 100.0])
        self.assertIn("第 2/2 块", events[3][1])
        self.assertEqual(events[-1][1], "文字与专业术语校正完成")

    async def test_enhancement_callback_obeys_cancellation_and_does_not_advance_to_summary(self):
        from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
        cancelled = False
        self.reporter.is_cancel_requested = lambda: cancelled
        def raise_if_cancelled():
            if cancelled:
                raise RuntimeError("用户已取消")
        self.reporter.raise_if_cancelled = raise_if_cancelled

        async def enhance(video, transcript, cancellation=None, *, on_progress=None):
            nonlocal cancelled
            on_progress(50.0, "已完成 1/2 块")
            cancelled = True
            on_progress(50.0, "正在校正第 2/2 块")
            self.fail("Cancellation must stop before continuing")

        app = self._application(transcript_enhancer=Mock(enhance=enhance))
        with self.assertRaises(GenerateCancelledError):
            await app.run(self.video_path, self.output_dir, progress_reporter=self.reporter)
        self.assertFalse(any(stage == "summarize" for stage, _, _ in self.reporter.events))

    async def test_both_mindmap_generators_report_unknown_llm_progress(self):
        for application, arguments in (
            (GenerateMindmap, {"title": "测试", "duration_seconds": 60.0, "summary_data": {}}),
            (GenerateSeriesMindmap, {"series_title": "测试", "catalog": None, "video_summaries": []}),
        ):
            with self.subTest(generator=application.__name__):
                reporter = _Reporter()
                generator = Mock(generate=AsyncMock(return_value={"nodes": []}))
                await application(generator, AsyncMock()).run(**arguments, output_dir=self.output_dir, progress_reporter=reporter)
                self.assertEqual([(stage, value) for stage, value, detail in reporter.events], [("generate", None), ("generate", 100.0), ("save", None), ("completed", 100.0)])

    async def test_parallel_marker_precedes_either_lane_and_wait_is_unknown(self):
        runner_started = asyncio.Event()
        release_runner = asyncio.Event()

        async def runner(**arguments):
            arguments["on_progress"]("generate_ai_summary", 25.0, "生成中")
            runner_started.set()
            await release_runner.wait()
            arguments["on_progress"]("ai_summary_completed", 100.0, "完成")

        async def summarize(*arguments):
            await runner_started.wait()
            return _summary()

        application = self._application(ai_summary_runner=runner, summarizer=Mock(summarize=summarize))
        task = asyncio.create_task(application.run(self.video_path, self.output_dir, progress_reporter=self.reporter))
        try:
            for attempt in range(1000):
                if any(stage == "finalize_ai_summary" for stage, value, detail in self.reporter.events):
                    break
                await asyncio.sleep(0.001)
            self.assertFalse(task.done())
            self.assertIn(("finalize_ai_summary", None), [(stage, value) for stage, value, detail in self.reporter.events])
            release_runner.set()
            await asyncio.wait_for(task, timeout=3)
        finally:
            release_runner.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        stages = [stage for stage, value, detail in self.reporter.events]
        self.assertLess(stages.index("parallel_generation"), stages.index("summarize"))
        self.assertLess(stages.index("parallel_generation"), stages.index("generate_ai_summary"))
        self.assertLess(stages.index("ai_summary_completed"), stages.index("publish"))
        generated = [(value, detail) for stage, value, detail in self.reporter.events if stage == "generate_ai_summary"]
        self.assertEqual(generated, [(25.0, "生成中")])

    async def test_screenshot_progress_counts_processed_frames_even_when_one_fails(self):
        extractor = Mock()
        extractor.extract_frame.side_effect = [None, RuntimeError("frame error"), None]
        video = VideoAsset(self.video_path, "测试", 60.0)

        with self.assertLogs("backend.video_summary.generation.usecases.generate_summary", level="ERROR"):
            document, frames = await _attach_chapter_screenshots(
                _summary(), video=video, staging_dir=self.root, frame_extractor=extractor,
                progress_reporter=self.reporter, cancellation=None, max_visual_frames=6,
            )

        self.assertEqual(len(frames), 2)
        values = [progress for stage, progress, detail in self.reporter.events]
        self.assertEqual(values[0], 0.0)
        self.assertEqual(values[-1], 100.0)
        self.assertEqual(values, sorted(values))
        self.assertEqual(self.reporter.events[-1][2], "已处理章节插图 3/3；成功 2 张")

    async def test_failed_main_lane_cancels_and_joins_background_lane(self):
        runner_started = asyncio.Event()
        runner_finished = asyncio.Event()

        async def runner(**arguments):
            runner_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                runner_finished.set()

        async def summarize(*arguments):
            await runner_started.wait()
            raise TimeoutError("model temporarily unavailable")

        application = self._application(ai_summary_runner=runner, summarizer=Mock(summarize=summarize))
        with self.assertRaises(RuntimeError):
            await application.run(self.video_path, self.output_dir, progress_reporter=self.reporter)

        self.assertTrue(runner_finished.is_set())
        self.assertFalse(application._ai_summary_tasks)


if __name__ == "__main__":
    unittest.main()
