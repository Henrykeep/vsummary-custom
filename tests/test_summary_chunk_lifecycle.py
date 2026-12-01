import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend.video_summary.domain.models import VideoAsset
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer


class SummaryChunkLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def _summarizer(self, completion):
        return LiteLLMCompletionSummarizer(
            SimpleNamespace(acomplete_text=completion), context_window_tokens=10000,
            reserved_output_tokens=1000, direct_summary_threshold_ratio=0.8,
            summary_chunk_concurrency=2,
        )

    async def test_failed_chunk_joins_running_sibling_and_prevents_queued_requests(self):
        sibling_started = asyncio.Event()
        sibling_finished = asyncio.Event()
        requested = []

        async def completion(messages):
            index = int(messages[0]["content"])
            requested.append(index)
            if index == 1:
                await sibling_started.wait()
                raise TimeoutError("first chunk failed")
            sibling_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                sibling_finished.set()

        with patch("backend.video_summary.infrastructure.llm.litellm_summarizer.build_chunk_prompt", side_effect=lambda video, chunk, index: str(index)):
            with self.assertRaisesRegex(TimeoutError, "first chunk failed"):
                await asyncio.wait_for(self._summarizer(completion)._summarize_chunks(
                    VideoAsset(Path("D:/course.mp4"), "课程", 60), [(index, []) for index in range(1, 6)], None,
                ), timeout=2)
        self.assertEqual(requested, [1, 2])
        self.assertTrue(sibling_finished.is_set())

    async def test_parent_cancellation_joins_every_started_request(self):
        started = set()
        finished = set()
        both_started = asyncio.Event()

        async def completion(messages):
            index = int(messages[0]["content"])
            started.add(index)
            if len(started) == 2:
                both_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                finished.add(index)

        with patch("backend.video_summary.infrastructure.llm.litellm_summarizer.build_chunk_prompt", side_effect=lambda video, chunk, index: str(index)):
            task = asyncio.create_task(self._summarizer(completion)._summarize_chunks(
                VideoAsset(Path("D:/course.mp4"), "课程", 60), [(index, []) for index in range(1, 6)], None,
            ))
            try:
                await asyncio.wait_for(both_started.wait(), timeout=2)
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        self.assertEqual(started, {1, 2})
        self.assertEqual(finished, started)

    async def test_success_retains_original_order_and_full_outputs(self):
        second_finished = asyncio.Event()

        async def completion(messages):
            index = int(messages[0]["content"])
            if index == 1:
                await second_finished.wait()
            if index == 2:
                second_finished.set()
            return f"第{index}片完整前提、推导、例子和边界"

        with patch("backend.video_summary.infrastructure.llm.litellm_summarizer.build_chunk_prompt", side_effect=lambda video, chunk, index: str(index)):
            result = await asyncio.wait_for(self._summarizer(completion)._summarize_chunks(
                VideoAsset(Path("D:/course.mp4"), "课程", 60), [(index, []) for index in range(1, 4)], None,
            ), timeout=2)
        self.assertEqual(result, [f"第{index}片完整前提、推导、例子和边界" for index in range(1, 4)])


if __name__ == "__main__":
    unittest.main()
