"""Offline real gateway → mindmap → artifact save integration."""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock

from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.litellm_gateway import (
    LLMOutputTruncatedError, LLMStreamIncompleteError, clear_structured_mode_cache,
)
from backend.video_summary.generation.artifact_generation_progress import (
    bind_artifact_generation_progress, report_artifact_generation_progress,
)
from backend.video_summary.generation.usecases.generate_mindmap import GenerateMindmap
from backend.video_summary.generation.usecases.generate_series_mindmap import GenerateSeriesMindmap
from backend.video_summary.infrastructure.llm.litellm_mindmap_generator import LiteLLMMindmapGenerator
from backend.video_summary.infrastructure.llm.litellm_series_mindmap_generator import LiteLLMSeriesMindmapGenerator


PAYLOAD = {"nodes": [
    {"id": "root", "parent_id": None, "title": "可靠通信", "summary": "原理、步骤和验证结果", "start_seconds": 0, "end_seconds": 60},
    {"id": "leaf", "parent_id": "root", "title": "先停止再修改", "summary": "先停止订阅端，再修改可靠性并重新运行。", "start_seconds": 12, "end_seconds": 38},
]}


def chunk(content="", *, reasoning=None, finish=None):
    delta = {"content": content}
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


class Stream:
    def __init__(self, *, finish="stop", failure=None, wait=None, reached=None):
        raw = json.dumps(PAYLOAD, ensure_ascii=False)
        self.chunks = iter([chunk(reasoning='{"nodes":"must-not-publish-reasoning"}'),
            *[chunk(raw[index:index + 37]) for index in range(0, len(raw), 37)], chunk(finish=finish)])
        self.failure, self.wait, self.reached = failure, wait, reached
        self.closed = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        await asyncio.sleep(0)
        try:
            return next(self.chunks)
        except StopIteration:
            if self.reached:
                self.reached.set()
            if self.wait:
                await self.wait.wait()
            if self.failure:
                raise self.failure
            raise StopAsyncIteration

    async def aclose(self):
        self.closed = True


class MindmapStructuredStreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clear_structured_mode_cache()
        self.addCleanup(clear_structured_mode_cache)
        self.requests = []
        self.options = []

    def application(self, stream, *, series=False):
        async def provider(**kwargs):
            self.requests.append(kwargs)
            return stream

        gateway = LiteLLMCompletionGateway(provider="openai", model="offline-mindmap-stream",
            base_url="https://offline.invalid/v1", api_key="synthetic-test-key", reasoning_effort="high",
            completion_fn=Mock(side_effect=AssertionError("nonstream sync transport forbidden")), acompletion_fn=provider)
        original = gateway.acomplete_structured

        async def inspect(*args, **kwargs):
            self.options.append(kwargs.copy())
            return await original(*args, **kwargs)

        gateway.acomplete_structured = inspect
        store = SimpleNamespace(save_mindmap=AsyncMock())
        progress = Mock()
        if series:
            app = GenerateSeriesMindmap(LiteLLMSeriesMindmapGenerator(gateway), store)
            arguments = dict(series_title="系列", catalog=None,
                video_summaries=[{"title": "课程", "one_sentence_summary": "教学材料", "chapters": []}])
        else:
            app = GenerateMindmap(LiteLLMMindmapGenerator(gateway), store)
            arguments = dict(title="课程", duration_seconds=60, summary_data={}, transcript_text="[12-38] 先停止订阅端，再修改并重新运行。")
        arguments.update(output_dir=Path("D:/event/vsummary/.cache/tests/no-mindmap-writes"), progress_reporter=progress)
        return app, arguments, store, progress

    async def test_video_and_series_stream_complete_before_one_save_and_report_actual_phases(self):
        for series in (False, True):
            with self.subTest(series=series):
                stream = Stream()
                app, arguments, store, progress = self.application(stream, series=series)
                result = await app.run(**arguments)
                self.assertEqual(result["children"][0]["summary"], PAYLOAD["nodes"][1]["summary"])
                self.assertNotIn("must-not-publish", json.dumps(result))
                store.save_mindmap.assert_awaited_once()
                self.assertTrue(stream.closed)
                options = self.options[-1]
                self.assertTrue(options["stream"])
                self.assertEqual((options["first_chunk_timeout"], options["first_content_timeout"], options["timeout"]), (180, 360, 600))
                self.assertEqual(options["retries"], 3)
                self.assertTrue(self.requests[-1]["stream"])
                details = [call.args[2] for call in progress.update.call_args_list]
                self.assertTrue(any("梳理" in detail for detail in details))
                self.assertTrue(any("正在接收" in detail for detail in details))
                self.assertTrue(any("完整校验后保存" in detail for detail in details))
                progress.completed.assert_called_once()

    async def test_missing_stop_truncation_disconnect_and_cancel_never_save_partial_map(self):
        cases = [
            (Stream(finish=None), LLMStreamIncompleteError),
            (Stream(finish="length"), LLMOutputTruncatedError),
            (Stream(failure=ConnectionError("offline disconnect after stop")), ConnectionError),
            (Stream(failure=asyncio.CancelledError()), asyncio.CancelledError),
        ]
        for series in (False, True):
            for initial, error in cases:
                with self.subTest(series=series, error=error.__name__):
                    # A new stream is required for each independent run.
                    stream = Stream(finish="length" if error is LLMOutputTruncatedError else None if error is LLMStreamIncompleteError else "stop", failure=initial.failure)
                    app, arguments, store, progress = self.application(stream, series=series)
                    count = len(self.requests)
                    with self.assertRaises(error):
                        await app.run(**arguments)
                    store.save_mindmap.assert_not_awaited()
                    progress.completed.assert_not_called()
                    self.assertEqual(len(self.requests), count + 1)

    async def test_cancelling_an_open_stream_releases_it_without_saving(self):
        reached, wait = asyncio.Event(), asyncio.Event()
        stream = Stream(wait=wait, reached=reached)
        app, arguments, store, progress = self.application(stream)
        task = asyncio.create_task(app.run(**arguments))
        await asyncio.wait_for(reached.wait(), 2)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(stream.closed)
        store.save_mindmap.assert_not_awaited()
        progress.completed.assert_not_called()

    async def test_progress_context_is_task_local_and_reset_after_failure(self):
        first, second = [], []
        ready = asyncio.Event()

        async def run(label, sink):
            with bind_artifact_generation_progress(lambda *event: sink.append(event)):
                ready.set()
                await asyncio.sleep(0)
                report_artifact_generation_progress("generate", label)

        await asyncio.gather(run("first", first), run("second", second))
        self.assertEqual(first, [("generate", "first", None)])
        self.assertEqual(second, [("generate", "second", None)])
        try:
            with bind_artifact_generation_progress(lambda *event: first.append(event)):
                raise ValueError("synthetic")
        except ValueError:
            pass
        report_artifact_generation_progress("generate", "must-not-leak")
        self.assertEqual(len(first), 1)


if __name__ == "__main__":
    unittest.main()
