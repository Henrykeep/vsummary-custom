import asyncio
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from backend.api.adapters.legacy_generation_progress import LegacyGenerationProgressAdapter
from backend.video_summary.infrastructure.in_memory_progress_tracker import InMemoryProgressTracker
from backend.video_summary.library.usecases.summary_generation import GenerateSeriesSummaryFromLibrary, GenerateVideoSummaryFromLibrary


class LegacyGenerationProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_stage_completion_does_not_complete_whole_task(self):
        tracker = InMemoryProgressTracker()
        snapshots = []

        async def generate(**arguments):
            reporter = arguments["progress_reporter"]
            reporter.update("transcribe", 100.0, "ASR done")
            snapshots.append(tracker.get_snapshot("series/video"))
            reporter.update("parallel_generation", None)
            reporter.update("ai_summary_completed", 100.0)
            snapshots.append(tracker.get_snapshot("series/video"))
            reporter.completed("producer finished")
            snapshots.append(tracker.get_snapshot("series/video"))

        reporter = tracker.create_reporter("series/video")
        await LegacyGenerationProgressAdapter(SimpleNamespace(run=generate)).run(progress_reporter=reporter)
        self.assertEqual([snapshot.progress for snapshot in snapshots], [55.0, 75.0, 99.0])
        self.assertEqual([snapshot.status for snapshot in snapshots], ["running"] * 3)
        reporter.completed("published")
        self.assertEqual(tracker.get_snapshot("series/video").progress, 100.0)

    async def test_legacy_series_receives_weighted_child_progress_once(self):
        tracker = InMemoryProgressTracker()
        values = []
        workspace = Mock()
        workspace.list_series.return_value = [SimpleNamespace(id="series", videos=[SimpleNamespace(id="video", processed=False, status="ready", title="title")])]
        workspace.get_video_summary.return_value = SimpleNamespace(title="result")

        async def generate(**arguments):
            arguments["progress_reporter"].update("transcribe", 100.0)
            values.append(tracker.get_snapshot("series/series").progress)

        single = GenerateVideoSummaryFromLibrary(workspace, LegacyGenerationProgressAdapter(SimpleNamespace(run=generate)), tracker)
        batch = GenerateSeriesSummaryFromLibrary(workspace, single, tracker)
        result = await batch.run("series")
        self.assertEqual(len(values), 1)
        self.assertAlmostEqual(values[0], 55.0)
        self.assertEqual(result.completed_videos, ["video"])
        self.assertEqual(tracker.get_snapshot("series/series").progress, 100.0)

    async def test_cancellation_and_failure_are_forwarded(self):
        reporter = Mock()
        reporter.is_cancel_requested.return_value = True

        async def generate(**arguments):
            wrapped = arguments["progress_reporter"]
            self.assertTrue(wrapped.is_cancel_requested())
            wrapped.raise_if_cancelled()
            wrapped.failed("failure")
            wrapped.cancelled("cancelled")

        await LegacyGenerationProgressAdapter(SimpleNamespace(run=generate)).run(progress_reporter=reporter)
        reporter.raise_if_cancelled.assert_called_once()
        reporter.failed.assert_called_once_with("failure")
        reporter.cancelled.assert_called_once_with("cancelled")


if __name__ == "__main__":
    unittest.main()
