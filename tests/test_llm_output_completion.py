import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel

from backend.shared.llm.litellm_gateway import LLMOutputTruncatedError, LiteLLMCompletionGateway
from backend.shared.llm.usage import LlmUsageCategory


class _Answer(BaseModel):
    answer: str


def _response(content, finish_reason="stop"):
    return {"choices": [{"message": {"content": content}, "finish_reason": finish_reason}],
        "usage": {"prompt_tokens": 5, "completion_tokens": 12, "total_tokens": 17}}


def _chunk(content="", finish_reason=None, usage=None):
    return {"choices": [{"delta": {"content": content}, "finish_reason": finish_reason}], "usage": usage}


def _gateway(*, completion=None, acompletion=None, reasoning=None, usage=None):
    return LiteLLMCompletionGateway(provider="openai", model="offline-output-completion",
        base_url="https://invalid.example/v1", api_key="not-a-real-key", reasoning_effort=reasoning,
        completion_fn=completion or Mock(), acompletion_fn=acompletion or AsyncMock(),
        usage_recorder=usage, usage_category=LlmUsageCategory.CHAT if usage else None)


class LlmOutputCompletionTests(unittest.TestCase):
    def test_empty_response_fallback_keeps_schema_high_and_explicit_limits(self):
        completion = Mock(side_effect=[_response(""), iter([_chunk('{"answer":"完整答案"}', "stop")])])
        result = _gateway(completion=completion, reasoning="high").complete_text([], response_format=_Answer,
            max_tokens=2048, timeout=45)
        self.assertEqual(result, '{"answer":"完整答案"}')
        self.assertEqual(completion.call_count, 2)
        for call in completion.call_args_list:
            self.assertEqual(call.kwargs["max_tokens"], 2048)
            self.assertEqual(call.kwargs["timeout"], 45)
            self.assertEqual(call.kwargs["reasoning_effort"], "high")
            self.assertIs(call.kwargs["response_format"], _Answer)

    def test_truncated_completion_records_usage_but_never_falls_back_or_publishes(self):
        for content in ("", '{"answer":"看似完整但被截断"}'):
            with self.subTest(content=content):
                usage = Mock()
                completion = Mock(return_value=_response(content, "length"))
                with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                    with self.assertRaises(LLMOutputTruncatedError) as caught:
                        _gateway(completion=completion, usage=usage).complete_structured([], response_model=_Answer)
                self.assertEqual(caught.exception.code, "llm_output_truncated")
                completion.assert_called_once()
                usage.record.assert_called_once()
                events = [call.args[0] for call in log.call_args_list]
                self.assertIn("llm_output_incomplete", events)
                self.assertNotIn("llm_call_completed", events)
                self.assertNotIn("llm_retry_scheduled", events)

    def test_object_response_length_reason_is_detected(self):
        response = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="部分内容"), finish_reason="max_tokens")])
        with self.assertRaises(LLMOutputTruncatedError):
            _gateway(completion=Mock(return_value=response)).complete_text([])

    def test_connection_probe_budget_retains_configured_high_without_limiting_generation(self):
        completion = Mock(return_value=_response("ok"))
        gateway = _gateway(completion=completion, reasoning="high")
        self.assertEqual(gateway.test_connection(), "ok")
        self.assertEqual(completion.call_args.kwargs["max_tokens"], 2048)
        self.assertEqual(completion.call_args.kwargs["timeout"], 45)
        self.assertEqual(completion.call_args.kwargs["reasoning_effort"], "high")
        gateway.complete_text([{"role": "user", "content": "正式完整输入"}])
        self.assertNotIn("max_tokens", completion.call_args.kwargs)
        self.assertNotIn("timeout", completion.call_args.kwargs)
        self.assertEqual(completion.call_args.kwargs["reasoning_effort"], "high")

    def test_sync_streams_report_terminal_truncation_without_retry_and_close_transport(self):
        for method in ("stream_text", "stream_text_with_metadata"):
            with self.subTest(method=method):
                closed = Mock()
                def chunks():
                    try:
                        yield _chunk("已经生成的部分正文")
                        yield _chunk(finish_reason="length", usage=_response("")["usage"])
                    finally:
                        closed()
                usage = Mock()
                completion = Mock(return_value=chunks())
                stream = getattr(_gateway(completion=completion, usage=usage), method)([], max_tokens=2048, timeout=45)
                with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                    first = next(stream)
                    self.assertEqual(first if isinstance(first, str) else first.delta, "已经生成的部分正文")
                    with self.assertRaises(LLMOutputTruncatedError):
                        list(stream)
                completion.assert_called_once()
                self.assertEqual(completion.call_args.kwargs["max_tokens"], 2048)
                self.assertEqual(completion.call_args.kwargs["timeout"], 45)
                usage.record.assert_called_once()
                closed.assert_called_once()
                self.assertNotIn("llm_stream_completed", [call.args[0] for call in log.call_args_list])


class AsyncLlmOutputCompletionTests(unittest.IsolatedAsyncioTestCase):
    async def test_async_empty_response_fallback_keeps_full_request_limits(self):
        async def chunks():
            yield _chunk('{"answer":"完整答案"}', "stop")
        completion = AsyncMock(side_effect=[_response(""), chunks()])
        result = await _gateway(acompletion=completion, reasoning="high").acomplete_text([],
            response_format=_Answer, max_tokens=2048, timeout=45)
        self.assertEqual(result, '{"answer":"完整答案"}')
        self.assertEqual(completion.await_count, 2)
        for call in completion.call_args_list:
            self.assertEqual(call.kwargs["max_tokens"], 2048)
            self.assertEqual(call.kwargs["timeout"], 45)
            self.assertEqual(call.kwargs["reasoning_effort"], "high")
            self.assertIs(call.kwargs["response_format"], _Answer)

    async def test_async_truncated_json_never_enters_schema_validation_retry(self):
        completion = AsyncMock(return_value=_response('{"answer":"部分内容"}', "length"))
        usage = Mock()
        with self.assertRaises(LLMOutputTruncatedError):
            await _gateway(acompletion=completion, usage=usage).acomplete_structured([], response_model=_Answer)
        completion.assert_awaited_once()
        usage.record.assert_called_once()

    async def test_async_stream_truncation_is_explicit_and_closes_stream(self):
        closed = Mock()
        async def chunks():
            try:
                yield _chunk("部分正文")
                yield _chunk(finish_reason="length", usage=_response("")["usage"])
            finally:
                closed()
        completion = AsyncMock(return_value=chunks())
        usage = Mock()
        stream = _gateway(acompletion=completion, usage=usage).astream_text([], max_tokens=2048, timeout=45)
        self.assertEqual(await anext(stream), "部分正文")
        with self.assertRaises(LLMOutputTruncatedError):
            await anext(stream)
        completion.assert_awaited_once()
        self.assertEqual(completion.call_args.kwargs["max_tokens"], 2048)
        self.assertEqual(completion.call_args.kwargs["timeout"], 45)
        usage.record.assert_called_once()
        closed.assert_called_once()


if __name__ == "__main__":
    unittest.main()
