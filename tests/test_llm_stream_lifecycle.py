import unittest
from threading import Event
from unittest.mock import AsyncMock, Mock, patch

from backend.shared.llm.litellm_gateway import (
    LLMRequestCancelled,
    LiteLLMCompletionGateway,
    bind_llm_cancellation,
)


def _chunk(*, reasoning="", content=""):
    return {"choices": [{"delta": {"reasoning_content": reasoning, "content": content}}]}


def _gateway(completion=None, acompletion=None):
    return LiteLLMCompletionGateway(
        provider="openai", model="offline-stream-lifecycle",
        base_url="https://invalid.example/v1", api_key="test-not-a-real-key",
        completion_fn=completion or Mock(), acompletion_fn=acompletion or AsyncMock(),
    )


class LlmStreamLifecycleTests(unittest.TestCase):
    def test_empty_structured_completion_keeps_format_contract_on_stream_fallback(self):
        response_format = {"type": "json_object"}
        completion = Mock(side_effect=[
            {"choices": [{"message": {"content": ""}}]},
            iter([_chunk(content='{"answer":"完整回答"}')]),
        ])
        answer = _gateway(completion).complete_text([{"role": "user", "content": "完整问题"}], response_format=response_format)
        self.assertEqual(answer, '{"answer":"完整回答"}')
        self.assertEqual(completion.call_count, 2)
        self.assertEqual(completion.call_args.kwargs["response_format"], response_format)

    def test_lazy_stream_open_error_is_logged_and_preserved_in_both_sync_apis(self):
        for method_name in ("stream_text", "stream_text_with_metadata"):
            with self.subTest(method=method_name):
                failure = ValueError("Provider refused request")
                completion = Mock(side_effect=failure)
                stream = getattr(_gateway(completion), method_name)([{"role": "user", "content": "完整问题"}])
                completion.assert_not_called()
                with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                    with self.assertRaises(ValueError) as caught:
                        list(stream)
                self.assertIs(caught.exception, failure)
                events = [call.args[0] for call in log.call_args_list]
                self.assertEqual(events.count("llm_stream_open_failed"), 1)
                self.assertNotIn("llm_stream_completed", events)
                completion.assert_called_once()

    def test_unsupported_reasoning_is_mapped_when_lazy_provider_call_fails(self):
        completion = Mock(side_effect=ValueError("reasoning_effort is not supported"))
        with self.assertRaisesRegex(RuntimeError, "此模型不支持思考强度"):
            list(_gateway(completion).stream_text([{"role": "user", "content": "问题"}]))

    def test_timing_distinguishes_first_reasoning_from_first_answer_without_changing_text(self):
        for method_name in ("stream_text", "stream_text_with_metadata"):
            with self.subTest(method=method_name):
                completion = Mock(return_value=iter([_chunk(reasoning="完整思考"), _chunk(content="完整答案")]))
                with patch("backend.shared.llm.litellm_gateway.perf_counter", side_effect=[10.0, 10.1, 10.8, 11.0]):
                    with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                        chunks = list(getattr(_gateway(completion), method_name)([{"role": "user", "content": "问题"}]))
                text = "".join(chunk if isinstance(chunk, str) else chunk.delta for chunk in chunks)
                self.assertEqual(text, "<think>完整思考</think>完整答案")
                events = {call.args[0]: call.kwargs for call in log.call_args_list}
                self.assertEqual(events["llm_first_token"]["token_kind"], "reasoning")
                self.assertEqual(events["llm_first_reasoning"]["first_reasoning_ms"], 100)
                self.assertEqual(events["llm_first_content"]["first_content_ms"], 800)
                self.assertEqual(events["llm_stream_completed"]["first_content_ms"], 800)
                self.assertEqual(events["llm_stream_completed"]["first_reasoning_ms"], 100)

    def test_midstream_failure_does_not_retry_or_duplicate_already_delivered_content(self):
        failure = ConnectionError("stream interrupted")
        closed = Event()

        def chunks():
            try:
                yield _chunk(content="已经输出的答案")
                raise failure
            finally:
                closed.set()

        completion = Mock(return_value=chunks())
        stream = _gateway(completion).stream_text([{"role": "user", "content": "问题"}])
        with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
            self.assertEqual(next(stream), "已经输出的答案")
            with self.assertRaises(ConnectionError) as caught:
                next(stream)
        self.assertIs(caught.exception, failure)
        self.assertTrue(closed.is_set())
        completion.assert_called_once()
        self.assertIn("llm_stream_failed", [call.args[0] for call in log.call_args_list])

    def test_cancellation_between_chunks_closes_provider_without_reading_more(self):
        cancelled = Event()
        closed = Event()
        after_first = Mock()

        def chunks():
            try:
                yield _chunk(content="第一块")
                after_first()
                yield _chunk(content="不应读取")
            finally:
                closed.set()

        stream = _gateway(Mock(return_value=chunks())).stream_text([{"role": "user", "content": "问题"}])
        with bind_llm_cancellation(cancelled):
            self.assertEqual(next(stream), "第一块")
            cancelled.set()
            with self.assertRaises(LLMRequestCancelled):
                next(stream)
        self.assertTrue(closed.is_set())
        after_first.assert_not_called()

    def test_explicit_close_releases_provider_stream(self):
        closed = Event()

        def chunks():
            try:
                yield _chunk(content="第一块")
                yield _chunk(content="第二块")
            finally:
                closed.set()

        stream = _gateway(Mock(return_value=chunks())).stream_text_with_metadata([{"role": "user", "content": "问题"}])
        next(stream)
        stream.close()
        self.assertTrue(closed.is_set())


class AsyncLlmStreamLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_lazy_async_open_error_is_logged_and_preserved(self):
        failure = ValueError("Provider refused request")
        completion = AsyncMock(side_effect=failure)
        with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
            with self.assertRaises(ValueError) as caught:
                async for _ in _gateway(acompletion=completion).astream_text([{"role": "user", "content": "问题"}]):
                    self.fail("unexpected chunk")
        self.assertIs(caught.exception, failure)
        self.assertIn("llm_stream_open_failed", [call.args[0] for call in log.call_args_list])

    async def test_async_timing_preserves_reasoning_and_answer_and_records_both(self):
        async def chunks():
            yield _chunk(reasoning="完整思考")
            yield _chunk(content="完整答案")

        with patch("backend.shared.llm.litellm_gateway.perf_counter", side_effect=[10.0, 10.1, 10.8, 11.0]):
            with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                text = "".join([chunk async for chunk in _gateway(acompletion=AsyncMock(return_value=chunks())).astream_text(
                    [{"role": "user", "content": "问题"}],
                )])
        self.assertEqual(text, "<think>完整思考</think>完整答案")
        events = {call.args[0]: call.kwargs for call in log.call_args_list}
        self.assertEqual(events["llm_stream_completed"]["first_reasoning_ms"], 100)
        self.assertEqual(events["llm_stream_completed"]["first_content_ms"], 800)


if __name__ == "__main__":
    unittest.main()
