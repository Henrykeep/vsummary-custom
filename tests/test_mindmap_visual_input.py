import asyncio
from pathlib import Path
from types import SimpleNamespace
import threading
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.usecases.generate_mindmap import GenerateMindmap
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.mindmap_workflow import ConfiguredMindmapWorkflow
from backend.video_summary.library.usecases.mindmap_generation import GenerateVideoMindmapFromLibrary


class MindmapVisualInputTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.evidence = SimpleNamespace(frames=[SimpleNamespace(text="屏幕可确认的公式与变量")])
        self.source = SimpleNamespace(source_path=Path("D:/event/vsummary/.cache/source.mp4"), output_dir=Path("D:/event/vsummary/.cache/source"))
        self.workspace = SimpleNamespace(
            get_video_summary=Mock(return_value=SimpleNamespace(summary={"chapters": []})),
            get_video_transcript=Mock(return_value=SimpleNamespace(segments=[])),
            get_video_ai_summary_visual_evidence=Mock(side_effect=lambda *args: self.evidence),
            get_video_source=Mock(return_value=self.source),
            get_video_mindmap=Mock(return_value={"id": "root"}),
        )
        self.generator = SimpleNamespace(run=AsyncMock())
        self.progress = Mock()

    def usecase(self, *, mode="frames", pool=None, saved=None, policy=None):
        return GenerateVideoMindmapFromLibrary(self.workspace, self.generator, visual_input=mode,
            max_visual_input_images=20, frame_pool_builder=pool, saved_visual_paths=saved, visual_settings_policy=policy)

    async def test_precise_mode_keeps_frames_and_existing_visual_evidence(self):
        frames = [Path("D:/event/vsummary/.cache/frame.jpg")]
        pool = Mock(return_value=SimpleNamespace(image_paths=frames))
        await self.usecase(pool=pool).run("series", "video")
        arguments = self.generator.run.call_args.kwargs
        self.assertEqual(arguments["visual_frame_paths"], frames)
        self.assertEqual(arguments["visual_evidence_text"], "屏幕可确认的公式与变量")
        self.assertEqual(pool.call_args.kwargs["max_input_images"], 20)

    async def test_slow_frame_pool_runs_off_the_event_loop(self):
        started = threading.Event()
        release = threading.Event()
        timed_out = threading.Event()

        def blocking_pool(**_kwargs):
            started.set()
            if not release.wait(2.0):
                timed_out.set()
            return SimpleNamespace(image_paths=[Path("D:/event/vsummary/.cache/frame.jpg")])

        task = asyncio.create_task(self.usecase(pool=blocking_pool).run("series", "video"))
        self.assertTrue(await asyncio.to_thread(started.wait, 1.0))
        await asyncio.wait_for(asyncio.sleep(0), 0.5)
        release.set()
        await asyncio.wait_for(task, 2.0)

        self.assertFalse(timed_out.is_set())
        self.generator.run.assert_awaited_once()

    async def test_extraction_failure_or_empty_pool_uses_saved_images_and_notices(self):
        saved_frame = Mock(is_file=Mock(return_value=True))
        missing_frame = Mock(is_file=Mock(return_value=False))
        for pool in (Mock(side_effect=UserVisibleError("visual_frame_extraction_failed", "抽帧失败")),
                Mock(return_value=SimpleNamespace(image_paths=[]))):
            with self.subTest(pool=pool):
                self.generator.run.reset_mock()
                saved = Mock(return_value=[missing_frame, saved_frame])
                await self.usecase(pool=pool, saved=saved).run("series", "video", self.progress)
                saved.assert_called_once_with("series", "video")
                self.assertEqual(self.generator.run.call_args.kwargs["visual_frame_paths"], [saved_frame])
                self.assertTrue(any("已保存的视频画面" in call.args[-1] for call in self.progress.update.call_args_list))

    async def test_missing_images_falls_back_to_evidence_with_notice(self):
        pool = Mock(side_effect=OSError("private media path"))
        await self.usecase(pool=pool).run("series", "video", self.progress)
        arguments = self.generator.run.call_args.kwargs
        self.assertNotIn("visual_frame_paths", arguments)
        self.assertEqual(arguments["visual_evidence_text"], "屏幕可确认的公式与变量")
        self.assertTrue(any("精细画面不可用" in call.args[-1] for call in self.progress.update.call_args_list))

    async def test_no_images_or_evidence_stops_before_generation(self):
        self.evidence = None
        with self.assertRaises(UserVisibleError) as failure:
            await self.usecase(pool=Mock(return_value=SimpleNamespace(image_paths=[]))).run("series", "video")
        self.assertEqual(failure.exception.code, "mindmap_visual_input_unavailable")
        self.generator.run.assert_not_called()

    async def test_evidence_mode_without_evidence_is_not_silent_text_mode(self):
        self.evidence = SimpleNamespace(frames=[])
        with self.assertRaises(UserVisibleError) as failure:
            await self.usecase(mode="evidence").run("series", "video")
        self.assertEqual(failure.exception.code, "mindmap_visual_evidence_unavailable")
        self.generator.run.assert_not_called()

    async def test_text_mode_does_not_require_any_visual_sources(self):
        await self.usecase(mode="none").run("series", "video")
        self.workspace.get_video_source.assert_not_called()
        self.workspace.get_video_ai_summary_visual_evidence.assert_not_called()
        self.generator.run.assert_awaited_once()

    async def test_cancellation_never_becomes_visual_fallback(self):
        for failure in (asyncio.CancelledError(), GenerateCancelledError("任务已取消")):
            with self.subTest(failure=type(failure).__name__), self.assertRaises(type(failure)):
                await self.usecase(pool=Mock(side_effect=failure)).run("series", "video")
        self.generator.run.assert_not_called()

    async def test_reused_service_reads_current_visual_mode_and_limit_on_each_run(self):
        policy = Mock(side_effect=[("none", 1), ("frames", 17), ("evidence", 6)])
        pool = Mock(return_value=SimpleNamespace(image_paths=[Path("D:/event/vsummary/.cache/frame.jpg")]))
        service = self.usecase(mode="none", pool=pool, policy=policy)
        await service.run("series", "video")
        self.assertEqual(self.generator.run.call_args.kwargs["visual_mode"], "none")
        self.workspace.get_video_source.assert_not_called()
        await service.run("series", "video")
        self.assertEqual(pool.call_args.kwargs["max_input_images"], 17)
        self.assertEqual(self.generator.run.call_args.kwargs["visual_mode"], "frames")
        await service.run("series", "video")
        arguments = self.generator.run.call_args.kwargs
        self.assertEqual(arguments["visual_mode"], "evidence")
        self.assertEqual(arguments["visual_evidence_text"], "屏幕可确认的公式与变量")
        self.assertNotIn("visual_frame_paths", arguments)
        pool.assert_called_once()
        self.assertEqual(policy.call_count, 3)

    async def test_visual_snapshot_is_kept_when_settings_change_during_frame_extraction(self):
        current = {"mode": "frames", "limit": 17}
        policy = Mock(side_effect=lambda: (current["mode"], current["limit"]))

        def extract(**arguments):
            current.update(mode="none", limit=1)
            return SimpleNamespace(image_paths=[Path("D:/event/vsummary/.cache/frame.jpg")])

        pool = Mock(side_effect=extract)
        await self.usecase(pool=pool, policy=policy).run("series", "video")
        self.assertEqual(pool.call_args.kwargs["max_input_images"], 17)
        self.assertEqual(self.generator.run.call_args.kwargs["visual_mode"], "frames")
        self.assertIn("visual_frame_paths", self.generator.run.call_args.kwargs)
        policy.assert_called_once()


class MindmapVisualWorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def run_workflow(self, mode, *, frames=None, evidence="画面证据"):
        workflow = ConfiguredMindmapWorkflow(Path("D:/event/vsummary/.cache/not-loaded"))
        usecase = SimpleNamespace(run=AsyncMock())
        settings = SimpleNamespace(generation=SimpleNamespace(mindmap_visual_input=mode))
        with patch("backend.video_summary.infrastructure.mindmap_workflow.load_effective_settings", return_value=settings), \
                patch.object(workflow, "_get_application", return_value=SimpleNamespace(use_case=usecase)):
            await workflow.run(None, Path("D:/event/vsummary/.cache/not-written"),
                {"chapters": [{"end_seconds": 90}]}, title="课程", visual_frame_paths=frames, visual_evidence_text=evidence)
        return usecase.run.call_args.kwargs

    async def test_frames_mode_does_not_discard_saved_evidence(self):
        frames = [Path("D:/event/vsummary/.cache/frame.jpg")]
        arguments = await self.run_workflow("frames", frames=frames)
        self.assertEqual(arguments["visual_frame_paths"], frames)
        self.assertEqual(arguments["visual_evidence_text"], "画面证据")
        self.assertNotIn("generation_warnings", arguments)

    async def test_evidence_fallback_warning_is_passed_for_persistence(self):
        arguments = await self.run_workflow("frames", frames=[])
        self.assertEqual(arguments["visual_evidence_text"], "画面证据")
        self.assertIn("没有重新读取视频画面", arguments["generation_warnings"][0])

    async def test_precise_or_evidence_mode_without_material_fails_even_for_direct_caller(self):
        for mode in ("frames", "evidence"):
            with self.subTest(mode=mode), self.assertRaises(UserVisibleError):
                await self.run_workflow(mode, frames=[], evidence=" ")

    async def test_text_mode_discards_optional_visual_inputs(self):
        arguments = await self.run_workflow("none", frames=[Path("D:/event/vsummary/.cache/frame.jpg")])
        self.assertEqual(arguments["visual_evidence_text"], "")
        self.assertIsNone(arguments["visual_frame_paths"])

    async def test_generated_warning_is_saved_without_becoming_model_content(self):
        original = {"id": "root", "title": "课程", "children": []}
        generator = SimpleNamespace(generate=AsyncMock(return_value=original))
        store = SimpleNamespace(save_mindmap=AsyncMock())
        result = await GenerateMindmap(generator, store).run(title="课程", duration_seconds=90, summary_data={},
            output_dir=Path("D:/event/vsummary/.cache/not-written"), generation_warnings=["未重新读取画面"])
        self.assertEqual(result["generation_warnings"], ["未重新读取画面"])
        self.assertEqual(store.save_mindmap.call_args.kwargs["mindmap"], result)
        self.assertNotIn("generation_warnings", generator.generate.call_args.kwargs)
        self.assertNotIn("generation_warnings", original)

    async def test_explicit_snapshot_is_not_overridden_by_a_later_setting_change(self):
        workflow = ConfiguredMindmapWorkflow(Path("D:/event/vsummary/.cache/not-loaded"))
        usecase = SimpleNamespace(run=AsyncMock())
        frames = [Path("D:/event/vsummary/.cache/frame.jpg")]
        with patch("backend.video_summary.infrastructure.mindmap_workflow.load_effective_settings", side_effect=AssertionError("Mode must use the run snapshot")), \
                patch.object(workflow, "_get_application", return_value=SimpleNamespace(use_case=usecase)):
            await workflow.run(None, Path("D:/event/vsummary/.cache/not-written"), {"chapters": [{"end_seconds": 90}]},
                title="课程", visual_frame_paths=frames, visual_evidence_text="已有画面证据", visual_mode="frames")
        arguments = usecase.run.call_args.kwargs
        self.assertEqual(arguments["visual_frame_paths"], frames)
        self.assertEqual(arguments["visual_evidence_text"], "已有画面证据")


if __name__ == "__main__":
    unittest.main()
