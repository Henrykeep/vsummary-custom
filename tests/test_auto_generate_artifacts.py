import asyncio
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.metering import bind_operation_id, current_operation_id
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError, JobLeaseLostError
from backend.video_summary.library.usecases.auto_generate_artifacts import AutoGenerateVideoArtifacts


class AutoArtifactRecoveryTests(unittest.IsolatedAsyncioTestCase):
    def runner(self, mindmap, cards, **kwargs):
        return AutoGenerateVideoArtifacts(load_enabled_artifacts=lambda: ("mindmap", "knowledge_cards"),
            generate_mindmap=mindmap, generate_knowledge_cards=cards, **kwargs)

    async def test_control_failure_before_generation_does_not_start_any_artifact(self):
        for error in (GenerateCancelledError("cancel"), JobLeaseLostError("lease"),
                ContentVersionConflictError("stale"), asyncio.CancelledError()):
            mindmap = AsyncMock()
            cards = AsyncMock()
            wait = AsyncMock(side_effect=error)
            runner = self.runner(mindmap, cards, requires_visual_evidence=lambda artifact: artifact == "mindmap",
                wait_for_visual_evidence=wait)
            with self.subTest(error=type(error).__name__), patch(
                    "backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"):
                with self.assertRaises(type(error)) as caught:
                    await runner.run("series", "video")
                self.assertIs(caught.exception, error)
                mindmap.assert_not_awaited()
                cards.assert_not_awaited()

    async def test_control_failure_during_generation_cancels_and_joins_sibling(self):
        for error in (GenerateCancelledError("cancel"), JobLeaseLostError("lease"),
                ContentVersionConflictError("stale"), asyncio.CancelledError()):
            sibling_started = asyncio.Event()
            sibling_finished = asyncio.Event()
            published = Mock()
            tasks = []

            async def fail(series_id, video_id):
                tasks.append(asyncio.current_task())
                await sibling_started.wait()
                raise error

            async def sibling(series_id, video_id):
                tasks.append(asyncio.current_task())
                sibling_started.set()
                try:
                    await asyncio.Event().wait()
                    published()
                finally:
                    sibling_finished.set()

            progress = Mock()
            runner = self.runner(fail, sibling)
            with self.subTest(error=type(error).__name__), patch(
                    "backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"):
                try:
                    with self.assertRaises(type(error)) as caught:
                        await asyncio.wait_for(runner.run("series", "video", on_progress=progress), 0.5)
                    self.assertIs(caught.exception, error)
                    self.assertTrue(sibling_finished.is_set())
                    self.assertTrue(all(task.done() for task in tasks))
                    published.assert_not_called()
                    self.assertEqual(progress.call_count, 1)
                finally:
                    for task in tasks:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)

    async def test_parent_cancellation_joins_artifacts_and_never_reports_success(self):
        all_started = asyncio.Event()
        tasks = []
        completed = []

        async def generation(series_id, video_id):
            current = asyncio.current_task()
            tasks.append(current)
            if len(tasks) == 2:
                all_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                completed.append(current)

        progress = Mock()
        parent = asyncio.create_task(self.runner(generation, generation).run("series", "video", on_progress=progress))
        await asyncio.wait_for(all_started.wait(), 0.5)
        parent.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await parent
        self.assertEqual(len(completed), 2)
        self.assertTrue(all(task.done() for task in tasks))
        self.assertEqual(progress.call_count, 1)

    async def test_immediate_control_failure_does_not_start_next_model_call(self):
        for error in (GenerateCancelledError("cancel"), JobLeaseLostError("lease"),
                ContentVersionConflictError("stale"), asyncio.CancelledError()):
            cards = AsyncMock()
            with self.subTest(error=type(error).__name__), self.assertRaises(type(error)) as caught:
                await self.runner(AsyncMock(side_effect=error), cards).run("series", "video")
            self.assertIs(caught.exception, error)
            cards.assert_not_awaited()

    async def test_progress_lease_failure_also_cancels_remaining_artifact(self):
        sibling_started = asyncio.Event()
        sibling_finished = asyncio.Event()
        tasks = []
        error = JobLeaseLostError("lease")

        async def complete(series_id, video_id):
            tasks.append(asyncio.current_task())
            await sibling_started.wait()

        async def sibling(series_id, video_id):
            tasks.append(asyncio.current_task())
            sibling_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                sibling_finished.set()

        progress = Mock(side_effect=[None, error])
        try:
            with self.assertRaises(JobLeaseLostError) as caught:
                await self.runner(complete, sibling).run("series", "video", on_progress=progress)
            self.assertIs(caught.exception, error)
            self.assertTrue(sibling_finished.is_set())
            self.assertTrue(all(task.done() for task in tasks))
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def test_optional_model_failure_keeps_completed_sibling_and_operation_identity(self):
        operation_ids = []
        published = Mock()

        async def fail(series_id, video_id):
            operation_ids.append(current_operation_id())
            raise TimeoutError("optional model timeout")

        async def complete(series_id, video_id):
            operation_ids.append(current_operation_id())
            published()

        with bind_operation_id("job"), patch("backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"):
            failed = await self.runner(fail, complete).run("series", "video")
            self.assertEqual(current_operation_id(), "job")
        self.assertEqual(failed, ["mindmap"])
        self.assertEqual(operation_ids, ["job:mindmap", "job:knowledge_cards"])
        published.assert_called_once()

    async def test_optional_visual_failure_keeps_nonvisual_artifact_available(self):
        mindmap = AsyncMock()
        cards = AsyncMock()
        runner = self.runner(mindmap, cards, requires_visual_evidence=lambda artifact: artifact == "mindmap",
            wait_for_visual_evidence=AsyncMock(side_effect=TimeoutError("optional visual unavailable")))
        with patch("backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"):
            failed = await runner.run("series", "video")
        self.assertEqual(failed, ["mindmap"])
        mindmap.assert_not_awaited()
        cards.assert_awaited_once_with("series", "video")

    async def test_success_and_disabled_artifacts_keep_existing_completion_contract(self):
        for enabled in ((), ("mindmap", "knowledge_cards"), ("unsupported",)):
            mindmap = AsyncMock()
            cards = AsyncMock()
            progress = Mock()
            runner = AutoGenerateVideoArtifacts(load_enabled_artifacts=lambda: enabled,
                generate_mindmap=mindmap, generate_knowledge_cards=cards)
            with self.subTest(enabled=enabled):
                self.assertEqual(await runner.run("series", "video", on_progress=progress), [])
                if enabled == ("mindmap", "knowledge_cards"):
                    mindmap.assert_awaited_once_with("series", "video")
                    cards.assert_awaited_once_with("series", "video")
                    self.assertEqual(progress.call_count, 2)
                else:
                    mindmap.assert_not_awaited()
                    cards.assert_not_awaited()
                    progress.assert_not_called()

    async def test_enqueue_mode_returns_without_running_optional_models_inline(self):
        mindmap = AsyncMock()
        cards = AsyncMock()
        queued = []

        async def enqueue(series_id, video_id, artifact):
            queued.append((series_id, video_id, artifact))

        progress = Mock()
        runner = self.runner(
            mindmap,
            cards,
            enqueue_artifact=enqueue,
        )

        self.assertEqual(
            await runner.run("series", "video", on_progress=progress),
            [],
        )
        self.assertEqual(
            queued,
            [
                ("series", "video", "mindmap"),
                ("series", "video", "knowledge_cards"),
            ],
        )
        mindmap.assert_not_awaited()
        cards.assert_not_awaited()
        progress.assert_called_once_with(
            "auto_artifacts",
            "正在安排后台生成思维导图和知识卡片",
        )

    async def test_enqueue_failure_is_auxiliary_and_does_not_block_sibling(self):
        queued = []

        def enqueue(series_id, video_id, artifact):
            if artifact == "mindmap":
                raise RuntimeError("queue unavailable")
            queued.append((series_id, video_id, artifact))

        with patch(
            "backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"
        ):
            failed = await self.runner(
                AsyncMock(),
                AsyncMock(),
                enqueue_artifact=enqueue,
            ).run("series", "video")

        self.assertEqual(failed, ["mindmap"])
        self.assertEqual(queued, [("series", "video", "knowledge_cards")])


if __name__ == "__main__":
    unittest.main()
