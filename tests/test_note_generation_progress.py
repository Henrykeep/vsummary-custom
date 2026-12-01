import asyncio
import unittest
from unittest.mock import Mock, call

from backend.video_summary.infrastructure.llm.note_generation_progress import (
    bind_note_generation_progress,
    report_note_generation_progress,
)


class NoteGenerationProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_unbound_report_is_optional_and_scope_restores_on_error(self):
        report_note_generation_progress("generate_ai_summary", "未绑定", 0.0)
        outer, inner = Mock(), Mock()
        with bind_note_generation_progress(outer):
            report_note_generation_progress("generate_ai_summary", "外层", 25.0)
            with self.assertRaisesRegex(ValueError, "stop"):
                with bind_note_generation_progress(inner):
                    report_note_generation_progress("understand_frames", "内层", 50.0)
                    raise ValueError("stop")
            report_note_generation_progress("generate_ai_summary", "恢复外层", 75.0)
        report_note_generation_progress("generate_ai_summary", "结束", 100.0)

        self.assertEqual(outer.call_args_list, [
            call("generate_ai_summary", "外层", 25.0),
            call("generate_ai_summary", "恢复外层", 75.0),
        ])
        inner.assert_called_once_with("understand_frames", "内层", 50.0)

    async def test_concurrent_tasks_keep_their_own_numeric_progress_sink(self):
        first, second = [], []

        async def task(label, events):
            with bind_note_generation_progress(
                lambda stage, detail, progress: events.append(
                    (stage, detail, progress)
                )
            ):
                await asyncio.sleep(0)
                report_note_generation_progress(
                    "generate_ai_summary", label, 50.0
                )
                await asyncio.to_thread(
                    report_note_generation_progress,
                    "generate_ai_summary",
                    f"{label}-done",
                    100.0,
                )

        await asyncio.gather(task("A", first), task("B", second))
        self.assertEqual(first, [
            ("generate_ai_summary", "A", 50.0),
            ("generate_ai_summary", "A-done", 100.0),
        ])
        self.assertEqual(second, [
            ("generate_ai_summary", "B", 50.0),
            ("generate_ai_summary", "B-done", 100.0),
        ])

    async def test_reporter_failure_is_not_silently_ignored(self):
        callback = Mock(side_effect=RuntimeError("lease lost"))
        with bind_note_generation_progress(callback), self.assertRaisesRegex(
            RuntimeError, "lease lost"
        ):
            report_note_generation_progress(
                "generate_ai_summary", "验证", 10.0
            )
        callback.assert_called_once_with("generate_ai_summary", "验证", 10.0)


if __name__ == "__main__":
    unittest.main()
