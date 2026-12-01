import ast
import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from backend.api.adapters.job_status import JobProgressAccumulator, normalize_stage_progress, stage_progress_value
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.infrastructure.concurrent_ai_summary_runner import ConcurrentAiSummaryRunner
from backend.video_summary.infrastructure.llm.note_generation_progress import bind_note_generation_progress, report_note_generation_progress
from backend.video_summary.infrastructure.llm.note_quality_progress import bind_note_quality_progress, report_note_quality_progress
from backend.video_summary.library.models import GeneratedVideoAiNoteDTO


ROOT = Path(__file__).resolve().parents[1]


class NoteQualityProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_unbound_reports_are_optional_and_nested_binding_restores_on_error(self):
        report_note_quality_progress("reviewing_ai_summary", "未绑定")
        outer, inner = Mock(), Mock()
        with bind_note_quality_progress(outer):
            report_note_quality_progress("reviewing_ai_summary", "外层")
            with self.assertRaisesRegex(ValueError, "stop"):
                with bind_note_quality_progress(inner):
                    report_note_quality_progress("rechecking_ai_summary", "内层")
                    raise ValueError("stop")
            report_note_quality_progress("rechecking_ai_summary", "恢复外层")
        report_note_quality_progress("reviewing_ai_summary", "结束")
        self.assertEqual(outer.call_args_list[0].args, ("reviewing_ai_summary", "外层"))
        self.assertEqual(outer.call_args_list[1].args, ("rechecking_ai_summary", "恢复外层"))
        inner.assert_called_once_with("rechecking_ai_summary", "内层")

    async def test_concurrent_tasks_and_thread_offload_keep_their_own_sink(self):
        first, second = [], []
        async def task(label, events):
            with bind_note_quality_progress(lambda stage, detail: events.append((stage, detail))):
                await asyncio.sleep(0)
                report_note_quality_progress("reviewing_ai_summary", label)
                await asyncio.to_thread(report_note_quality_progress, "rechecking_ai_summary", label)
        await asyncio.gather(task("A", first), task("B", second))
        self.assertEqual(first, [("reviewing_ai_summary", "A"), ("rechecking_ai_summary", "A")])
        self.assertEqual(second, [("reviewing_ai_summary", "B"), ("rechecking_ai_summary", "B")])

    async def test_cancelled_scope_does_not_leak_callback(self):
        events = []
        async def cancelled():
            with bind_note_quality_progress(lambda stage, detail: events.append((stage, detail))):
                report_note_quality_progress("reviewing_ai_summary", "已开始")
                raise asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await cancelled()
        report_note_quality_progress("rechecking_ai_summary", "不应派发")
        self.assertEqual(events, [("reviewing_ai_summary", "已开始")])

    async def test_reporter_failure_is_not_silently_ignored(self):
        callback = Mock(side_effect=RuntimeError("lease lost"))
        with bind_note_quality_progress(callback), self.assertRaisesRegex(RuntimeError, "lease lost"):
            report_note_quality_progress("reviewing_ai_summary", "验证")

    async def test_concurrent_runner_reports_review_before_ready_without_new_files_or_models(self):
        events = []
        async def generate(**kwargs):
            report_note_generation_progress("understand_frames", "正在识别画面", 25.0)
            report_note_quality_progress("reviewing_ai_summary", "正在对照原文检查")
            await asyncio.sleep(0)
            report_note_quality_progress("rechecking_ai_summary", "正在补齐并复核")
            report_note_generation_progress("generate_ai_summary", "完整讲义已完成", 100.0)
            return GeneratedVideoAiNoteDTO("# 标题\n\n完整正文。", "off", 10, 5)
        generator = SimpleNamespace(arun_ai_summary=generate)
        runner = ConcurrentAiSummaryRunner(generator=generator, max_input_images=10, multimodal_enabled=False,
            note_visual_mode="off", note_max_images=10, note_image_min_gap_seconds=5, media_processor=Mock())
        with patch("backend.video_summary.infrastructure.concurrent_ai_summary_runner.atomic_write_text"), \
                patch("backend.video_summary.infrastructure.concurrent_ai_summary_runner.materialize_note_frames"):
            await runner.run(video=VideoAsset(ROOT / ".cache" / "unused.mp4", "课程", 10),
                transcript=Transcript("zh", [TranscriptSegment(0, 10, "原文")]), output_dir=ROOT / ".cache" / "unused-output",
                cache_dir=ROOT / ".cache" / "unused-cache",
                on_progress=lambda stage, progress, detail: events.append((stage, progress, detail)))
        self.assertEqual(events, [
            ("generate_ai_summary", None, "正在根据讲话内容生成概况"),
            ("understand_frames", 25.0, "正在识别画面"),
            ("reviewing_ai_summary", None, "正在对照原文检查"),
            ("rechecking_ai_summary", None, "正在补齐并复核"),
            ("generate_ai_summary", 100.0, "完整讲义已完成"),
            ("ai_summary_completed", 100.0, "AI 概况已生成"),
        ])
        report_note_quality_progress("reviewing_ai_summary", "不得泄漏")
        self.assertEqual(len(events), 6)

    async def test_real_manual_job_handler_binds_progress_and_completion(self):
        module = ast.parse((ROOT / "src/backend/api/di/bootstrap.py").read_text(encoding="utf-8"))
        handler_node = next(node for node in ast.walk(module) if isinstance(node, ast.AsyncFunctionDef) and node.name == "run_video_ai_summary_job")
        reporter = Mock()
        checkpoint_scope = Mock()
        checkpoint_scope.__enter__ = Mock(return_value=None)
        checkpoint_scope.__exit__ = Mock(return_value=False)
        bind_checkpoints = Mock(return_value=checkpoint_scope)
        clear_checkpoints = Mock()
        checkpoint_repository = Mock()
        checkpoint_repository.checkpoint_job_id_for.return_value = "checkpoint-job"
        async def generate(*arguments, **kwargs):
            report_note_generation_progress(
                "generate_ai_summary",
                "开始编写完整讲义",
                0.0,
            )
            report_note_generation_progress(
                "generate_ai_summary",
                "完整讲义初稿完成",
                100.0,
            )
            report_note_quality_progress("reviewing_ai_summary", "检查原文完整性")
            return object()
        namespace = {
            "ai_summary_use_case": SimpleNamespace(arun=generate),
            "job_repository": checkpoint_repository,
            "workspace": SimpleNamespace(cache_root=ROOT / ".cache" / "unused-note-checkpoints"),
            "bind_generation_checkpoints": bind_checkpoints,
            "bind_note_generation_progress": bind_note_generation_progress,
            "bind_note_quality_progress": bind_note_quality_progress,
            "clear_generation_checkpoints": clear_checkpoints,
        }
        exec(compile(ast.Module(body=[handler_node], type_ignores=[]), "manual-summary-job", "exec"), namespace)
        claim = SimpleNamespace(request_payload={"series_id": "series", "template": "detailed"}, resource_id="video")
        await namespace["run_video_ai_summary_job"](claim, reporter)
        self.assertEqual(reporter.update.call_args_list, [
            call(
                "generate_ai_summary",
                0.0,
                "开始编写完整讲义",
            ),
            call(
                "generate_ai_summary",
                100.0,
                "完整讲义初稿完成",
            ),
            call("reviewing_ai_summary", None, "检查原文完整性"),
            call(
                "ai_summary_completed",
                100.0,
                "AI 概括正文、引用和画面证据已完成。",
            ),
        ])
        report_note_quality_progress("rechecking_ai_summary", "解绑后")
        report_note_generation_progress("generate_ai_summary", "解绑后", 50.0)
        self.assertEqual(reporter.update.call_count, 4)
        checkpoint_repository.checkpoint_job_id_for.assert_called_once_with(claim)
        bind_checkpoints.assert_called_once_with(ROOT / ".cache" / "unused-note-checkpoints", "checkpoint-job")
        clear_checkpoints.assert_called_once_with(ROOT / ".cache" / "unused-note-checkpoints", "checkpoint-job")

    async def test_review_stages_remain_unquantified_and_do_not_complete_parallel_lane(self):
        for stage in ("reviewing_ai_summary", "rechecking_ai_summary"):
            self.assertIsNone(stage_progress_value(stage, None, "复核片段（1/2）"))
            self.assertEqual(normalize_stage_progress(stage, None, "复核片段（1/2）"), 82)
            self.assertLess(normalize_stage_progress(stage, 100), 100)
        progress = JobProgressAccumulator("generate_video_summary")
        progress.advance("parallel_generation", None)
        progress.advance("finalize_ai_summary", None)
        values = [progress.advance(stage, None) for stage in ("generate_ai_summary", "reviewing_ai_summary", "rechecking_ai_summary")]
        self.assertEqual(values, sorted(values))
        self.assertEqual(values[-1], 87.75)
        self.assertLess(values[-1], progress.advance("ai_summary_completed", None))


if __name__ == "__main__":
    unittest.main()
