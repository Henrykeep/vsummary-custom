import asyncio
import unittest
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

from backend.agent.schemas.stream_events import AgentStreamEvent
from backend.api.routes.agent import _AgentStreamingResponse, _bridge_agent_stream
from backend.api.schemas.sse import context_bound_iterator
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway


class _RateLimitError(Exception):
    status_code = 429
    response = SimpleNamespace(headers={"retry-after": "17"})


class AgentStreamDisconnectTests(unittest.IsolatedAsyncioTestCase):
    async def test_http_disconnect_cancels_retry_and_closes_source_for_both_asgi_versions(self):
        for version in ("2.3", "2.4"):
            with self.subTest(version=version):
                cancelled = Event()
                graph_closed = Event()
                progress_sent = asyncio.Event()
                completion = Mock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))
                gateway = LiteLLMCompletionGateway(
                    provider="openai", model="offline-disconnect-test",
                    base_url="https://invalid.example/v1", api_key="test-not-a-real-key",
                    completion_fn=completion, acompletion_fn=Mock(),
                )

                def events():
                    try:
                        gateway.complete_text([{"role": "user", "content": "问题"}])
                        yield AgentStreamEvent(type="answer_completed", payload={"message": "不应继续"})
                    finally:
                        graph_closed.set()

                bridge = _bridge_agent_stream(events, operation_id="disconnect-test", cancelled=cancelled)

                def content():
                    try:
                        for item in bridge:
                            yield f"event: {item.type}\n\n" if isinstance(item, AgentStreamEvent) else item
                    finally:
                        bridge.close()

                response = _AgentStreamingResponse(context_bound_iterator(content()), cancelled=cancelled)

                async def send(message):
                    if message["type"] == "http.response.body" and message.get("body"):
                        progress_sent.set()

                async def receive():
                    await progress_sent.wait()
                    return {"type": "http.disconnect"}

                await asyncio.wait_for(response({"type": "http", "asgi": {"spec_version": version}}, receive, send), timeout=2)
                self.assertTrue(cancelled.is_set())
                self.assertTrue(graph_closed.wait(1), "provider retry did not stop on disconnect")
                completion.assert_called_once()

    async def test_send_failure_closes_source_and_sets_cancellation(self):
        cancelled = Event()
        source_closed = Event()

        def content():
            try:
                yield "event: started\n\n"
                yield "event: unreachable\n\n"
            finally:
                source_closed.set()

        response = _AgentStreamingResponse(context_bound_iterator(content()), cancelled=cancelled)

        async def send(message):
            if message["type"] == "http.response.body":
                raise OSError("socket closed")

        async def receive():
            await asyncio.Event().wait()

        await asyncio.wait_for(response({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send), timeout=2)
        self.assertTrue(cancelled.is_set())
        self.assertTrue(source_closed.is_set())


if __name__ == "__main__":
    unittest.main()
