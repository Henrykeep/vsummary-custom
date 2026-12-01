import asyncio
import json
from threading import Event
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
from pydantic import BaseModel

from backend.shared.llm.litellm_gateway import LLMRequestCancelled, LiteLLMCompletionGateway, bind_llm_cancellation
from backend.shared.llm.mistral_transport import MistralHTTPError, MistralHTTPTransport, uses_official_mistral_transport
from backend.shared.llm.usage import LlmUsageCategory


class Answer(BaseModel):
    answer: str


def _content(text='{"answer":"完整答案"}'):
    return [{"type": "thinking", "thinking": [{"type": "text", "text": "独立思考，不混进 JSON"}], "closed": True},
        {"type": "text", "text": text}]


def _response():
    return {"id": "model-response", "choices": [{"index": 0, "finish_reason": "stop",
        "message": {"role": "assistant", "content": _content()}}],
        "usage": {"prompt_tokens": 21, "completion_tokens": 13, "total_tokens": 34,
            "completion_tokens_details": {"reasoning_tokens": 8}}}


def _stream_body():
    chunks = [
        {"choices": [{"delta": {"content": _content("第一段\n完整答案")}, "finish_reason": None}]},
        {"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": _response()["usage"]},
    ]
    return "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


class _TransportSetup:
    def make_transport(self, handler):
        clients = []
        def sync_factory(**kwargs):
            client = httpx.Client(transport=httpx.MockTransport(handler), **kwargs)
            clients.append(client)
            return client
        def async_factory(**kwargs):
            client = httpx.AsyncClient(transport=httpx.MockTransport(handler), **kwargs)
            clients.append(client)
            return client
        return MistralHTTPTransport(client_factory=sync_factory, async_client_factory=async_factory), clients

    def gateway(self, transport, *, usage=None):
        with patch("backend.shared.llm.litellm_gateway.MistralHTTPTransport", return_value=transport):
            return LiteLLMCompletionGateway(provider="openai", model="deepseek-v4-1-flash-1017",
                base_url="https://api.mistral.ai/v1", api_key="test-secret", reasoning_effort="high",
                usage_recorder=usage, usage_category=LlmUsageCategory.CHAT if usage else None)


class MistralTransportTests(_TransportSetup, unittest.TestCase):
    def test_routing_is_limited_to_exact_official_https_endpoint(self):
        for provider in ("openai", "mistral"):
            self.assertTrue(uses_official_mistral_transport(provider, "https://api.mistral.ai/v1"))
        for address in ("http://api.mistral.ai/v1", "https://api.mistral.ai.evil.test/v1", "https://proxy.test/v1",
                "https://api.mistral.ai/alternate/v1", "https://user:secret@api.mistral.ai/v1", "https://api.mistral.ai:8443/v1",
                "https://api.mistral.ai:invalid/v1", "https://[invalid/v1", "https://api.mistral.ai/v1?key=value",
                "https://api.mistral.ai/v1#fragment"):
            self.assertFalse(uses_official_mistral_transport("openai", address))
        self.assertFalse(uses_official_mistral_transport("azure", "https://api.mistral.ai/v1"))

    def test_official_endpoint_bypasses_broken_litellm_but_injected_completion_still_wins(self):
        transport, _ = self.make_transport(lambda request: httpx.Response(200, json=_response()))
        with patch("backend.shared.llm.litellm_gateway._load_litellm_completion") as sync_loader:
            with patch("backend.shared.llm.litellm_gateway._load_litellm_acompletion") as async_loader:
                self.gateway(transport).complete_text([])
        sync_loader.assert_not_called()
        async_loader.assert_not_called()
        injected = Mock(return_value=_response() | {"choices": [{"message": {"content": "injected"}}]})
        gateway = LiteLLMCompletionGateway(provider="openai", model="test", base_url="https://api.mistral.ai/v1",
            api_key="test-secret", completion_fn=injected, acompletion_fn=AsyncMock())
        self.assertEqual(gateway.complete_text([]), "injected")
        injected.assert_called_once()

    def test_schema_high_thinking_parts_and_usage_are_preserved_without_retries(self):
        requests = []
        def handler(request):
            requests.append(request)
            return httpx.Response(200, json=_response())
        transport, clients = self.make_transport(handler)
        usage = Mock()
        result = self.gateway(transport, usage=usage).complete_structured(
            [{"role": "user", "content": "问题\n完整材料"}], response_model=Answer)
        self.assertEqual(result.answer, "完整答案")
        self.assertEqual(len(requests), 1)
        body = json.loads(requests[0].content)
        self.assertEqual(body["reasoning_effort"], "high")
        self.assertTrue(body["response_format"]["json_schema"]["strict"])
        self.assertFalse(body["response_format"]["json_schema"]["schema"]["additionalProperties"])
        self.assertNotIn("custom_llm_provider", body)
        self.assertNotIn("max_retries", body)
        self.assertNotIn("allowed_openai_params", body)
        self.assertNotIn("api_key", body)
        self.assertEqual(body["messages"][0]["content"], "问题\n完整材料")
        recorded = usage.record.call_args.args[0]
        self.assertEqual((recorded.prompt_tokens, recorded.completion_tokens, recorded.total_tokens), (21, 13, 34))
        self.assertTrue(all(client.is_closed for client in clients))

    def test_real_rate_limit_retries_once_and_preserves_safe_headers(self):
        count = 0
        def handler(request):
            nonlocal count
            count += 1
            if count == 1:
                return httpx.Response(429, json={"error": {"message": "TPM rate limit exceeded"}}, headers={"retry-after": "1"})
            return httpx.Response(200, json=_response())
        transport, clients = self.make_transport(handler)
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            self.gateway(transport).complete_structured([], response_model=Answer)
        self.assertEqual(count, 2)
        sleep.assert_called_once_with(1.0)
        self.assertTrue(all(client.is_closed for client in clients))

    def test_permanent_dns_text_in_wrapped_open_error_fails_without_retry(self):
        calls = 0
        def handler(request):
            nonlocal calls
            calls += 1
            raise httpx.ConnectError("[Errno -2] Name or service not known")
        transport, clients = self.make_transport(handler)
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            with self.assertRaises(ConnectionError) as caught:
                self.gateway(transport).complete_text([])
        self.assertIsInstance(caught.exception.__cause__, httpx.ConnectError)
        self.assertEqual(calls, 1)
        sleep.assert_not_called()
        self.assertTrue(all(client.is_closed for client in clients))

    def test_auth_error_is_not_retried_and_secret_url_are_redacted(self):
        handler = Mock(return_value=httpx.Response(401, json={"error": {"code": "invalid_key",
            "message": "Bearer test-secret https://api.mistral.ai/private?key=test-secret"}},
            headers={"x-request-id": "request-1", "authorization": "test-secret"}))
        transport, clients = self.make_transport(handler)
        with self.assertRaises(MistralHTTPError) as caught:
            self.gateway(transport).complete_text([])
        self.assertEqual(caught.exception.status_code, 401)
        self.assertEqual(caught.exception.code, "invalid_key")
        self.assertEqual(caught.exception.response.headers, {"x-request-id": "request-1"})
        self.assertNotIn("test-secret", str(caught.exception))
        self.assertNotIn("https://", str(caught.exception))
        handler.assert_called_once()
        self.assertTrue(all(client.is_closed for client in clients))

    def test_successful_but_malformed_payload_is_not_fake_500_or_retried(self):
        handler = Mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": [{"type": "unknown"}]}}]}))
        transport, clients = self.make_transport(handler)
        with self.assertRaises(ValueError) as caught:
            self.gateway(transport).complete_text([])
        self.assertFalse(hasattr(caught.exception, "status_code"))
        handler.assert_called_once()
        self.assertTrue(all(client.is_closed for client in clients))

    def test_multiple_text_parts_preserve_full_long_multiline_answer(self):
        answer = "# 讲义\n\n" + "## 条件与操作\n参数不能省略。\n\n```python\nvalue = '完整内容'\n```\n\n" * 120
        encoded = json.dumps({"answer": answer}, ensure_ascii=False)
        midpoint = len(encoded) // 2
        response = _response()
        response["choices"][0]["message"]["content"] = [
            {"type": "thinking", "thinking": [{"type": "text", "text": "独立思考"}]},
            {"type": "text", "text": encoded[:midpoint]},
            {"type": "text", "text": encoded[midpoint:]},
        ]
        handler = Mock(return_value=httpx.Response(200, json=response))
        transport, clients = self.make_transport(handler)
        result = self.gateway(transport).complete_structured([], response_model=Answer)
        self.assertEqual(result.answer, answer)
        handler.assert_called_once()
        self.assertTrue(all(client.is_closed for client in clients))

    def test_stream_parses_thinking_and_text_lists_with_usage_and_closes(self):
        transport, clients = self.make_transport(lambda request: httpx.Response(200, text=_stream_body()))
        usage = Mock()
        chunks = list(self.gateway(transport, usage=usage).stream_text_with_metadata([]))
        self.assertEqual("".join(chunk.delta for chunk in chunks), "<think>独立思考，不混进 JSON</think>第一段\n完整答案")
        self.assertEqual(chunks[-1].usage["total_tokens"], 34)
        usage.record.assert_called_once()
        self.assertTrue(all(client.is_closed for client in clients))

    def test_stream_multiline_event_separate_usage_and_eof_done_are_preserved(self):
        body = (
            'data: {"choices":\n'
            'data: [{"delta":{"content":"完整正文"},"finish_reason":"stop"}]}\n\n'
            'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":3,"total_tokens":7}}\n\n'
            'data: [DONE]'
        )
        transport, clients = self.make_transport(lambda request: httpx.Response(200, text=body))
        chunks = list(self.gateway(transport).stream_text_with_metadata([]))
        self.assertEqual("".join(chunk.delta for chunk in chunks), "完整正文")
        self.assertEqual(chunks[-1].usage["total_tokens"], 7)
        self.assertTrue(all(client.is_closed for client in clients))

    def test_stream_open_rate_limit_is_retried_but_midstream_eof_is_not(self):
        count = 0
        def handler(request):
            nonlocal count
            count += 1
            if count == 1:
                return httpx.Response(429, json={"message": "TPM rate limit"}, headers={"retry-after": "1"})
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"部分正文"}}]}\n\n')
        transport, clients = self.make_transport(handler)
        stream = self.gateway(transport).stream_text([])
        with patch("backend.shared.llm.litellm_gateway.time.sleep"):
            self.assertEqual(next(stream), "部分正文")
            with self.assertRaises(ConnectionError):
                next(stream)
        self.assertEqual(count, 2)
        self.assertTrue(all(client.is_closed for client in clients))

    def test_stream_cancel_releases_transport_without_next_request(self):
        handler = Mock(return_value=httpx.Response(200, text=_stream_body()))
        transport, clients = self.make_transport(handler)
        cancelled = Event()
        stream = self.gateway(transport).stream_text([])
        with bind_llm_cancellation(cancelled):
            self.assertEqual(next(stream), "<think>")
            cancelled.set()
            stream.close()
        self.assertTrue(all(client.is_closed for client in clients))
        handler.assert_called_once()

    def test_response_close_failure_still_closes_client(self):
        response = Mock(is_success=True)
        response.json.return_value = _response()
        response.close.side_effect = RuntimeError("close failed")
        client = Mock()
        client.send.return_value = response
        transport = MistralHTTPTransport(client_factory=Mock(return_value=client))
        with self.assertRaisesRegex(RuntimeError, "close failed"):
            transport.completion(model="test", messages=[], api_key="test-secret")
        client.close.assert_called_once()


class AsyncMistralTransportTests(_TransportSetup, unittest.IsolatedAsyncioTestCase):
    async def test_async_structured_and_streaming_keep_high_and_full_usage(self):
        requests = []
        def handler(request):
            requests.append(json.loads(request.content))
            return httpx.Response(200, text=_stream_body()) if requests[-1].get("stream") else httpx.Response(200, json=_response())
        transport, clients = self.make_transport(handler)
        gateway = self.gateway(transport)
        result = await gateway.acomplete_structured([], response_model=Answer)
        self.assertEqual(result.answer, "完整答案")
        text = "".join([chunk async for chunk in gateway.astream_text([])])
        self.assertEqual(text, "<think>独立思考，不混进 JSON</think>第一段\n完整答案")
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(request["reasoning_effort"] == "high" for request in requests))
        self.assertTrue(all(client.is_closed for client in clients))

    async def test_async_http_error_uses_existing_retry_policy_and_closes_each_attempt(self):
        handler = Mock(return_value=httpx.Response(429, json={"message": "RPM rate limit"}, headers={"retry-after": "1"}))
        transport, clients = self.make_transport(handler)
        with patch("backend.shared.llm.litellm_gateway.asyncio.sleep", new_callable=AsyncMock) as sleep:
            with self.assertRaises(MistralHTTPError) as caught:
                await self.gateway(transport).acomplete_text([])
        self.assertEqual(caught.exception.status_code, 429)
        self.assertEqual(handler.call_count, 3)
        self.assertEqual(sleep.await_count, 2)
        self.assertTrue(all(client.is_closed for client in clients))

    async def test_async_permanent_dns_text_in_wrapped_open_error_fails_without_retry(self):
        calls = 0
        async def handler(request):
            nonlocal calls
            calls += 1
            raise httpx.ConnectError("[Errno -2] Name or service not known")
        transport, clients = self.make_transport(handler)
        with patch("backend.shared.llm.litellm_gateway.asyncio.sleep", new_callable=AsyncMock) as sleep:
            with self.assertRaises(ConnectionError) as caught:
                await self.gateway(transport).acomplete_text([])
        self.assertIsInstance(caught.exception.__cause__, httpx.ConnectError)
        self.assertEqual(calls, 1)
        sleep.assert_not_awaited()
        self.assertTrue(all(client.is_closed for client in clients))

    async def test_async_cancel_during_http_request_closes_client(self):
        started = asyncio.Event()
        async def handler(request):
            started.set()
            await asyncio.Event().wait()
        transport, clients = self.make_transport(handler)
        task = asyncio.create_task(self.gateway(transport).acomplete_text([]))
        await started.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(all(client.is_closed for client in clients))

    async def test_response_close_failure_still_closes_async_client(self):
        response = Mock(is_success=True)
        response.json.return_value = _response()
        response.aclose = AsyncMock(side_effect=RuntimeError("close failed"))
        client = Mock()
        client.send = AsyncMock(return_value=response)
        client.aclose = AsyncMock()
        transport = MistralHTTPTransport(async_client_factory=Mock(return_value=client))
        with self.assertRaisesRegex(RuntimeError, "close failed"):
            await transport.acompletion(model="test", messages=[], api_key="test-secret")
        client.aclose.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
