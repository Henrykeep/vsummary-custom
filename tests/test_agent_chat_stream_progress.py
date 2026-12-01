import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.agent.memory.context import AgentContext
from backend.agent.schemas.stream_events import AgentStreamEvent
from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.di.container import get_container
from backend.api.routes.agent import router
from backend.core.context import WorkspaceContext
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway


class _RateLimitError(Exception):
    def __init__(self):
        super().__init__("Cluster TPM rate limit exceeded")
        self.status_code = 429
        self.response = SimpleNamespace(headers={"retry-after": "17"})


class AgentChatStreamProgressTests(unittest.TestCase):
    def test_stream_forwards_retry_progress_and_operation_id(self):
        completion = Mock(side_effect=[_RateLimitError(), {
            "choices": [{"message": {"content": "完整回答"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
        }])
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="offline-route-test",
            base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key",
            completion_fn=completion,
            acompletion_fn=Mock(),
        )

        class FakeService:
            def stream_with_context(self, **_):
                def events():
                    answer = gateway.complete_text([{"role": "user", "content": "问题"}])
                    yield AgentStreamEvent(type="answer_started", payload={"message": "正在组织回答"})
                    yield AgentStreamEvent(type="answer_completed", payload={"message": answer, "citations": []})

                return events()

        context = AgentContext(
            session_id="video|course|lesson",
            scope_type="video",
            series_id="course",
            video_id="lesson",
        )
        container = SimpleNamespace(
            debug_mode=False,
            get_video_summary=SimpleNamespace(run=lambda *_: object()),
            get_agent_graph_service=lambda: FakeService(),
        )
        host = SimpleNamespace(chat_queue=None)
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_container] = lambda: host
        app.dependency_overrides[get_workspace_context] = lambda: WorkspaceContext("workspace", "actor", "request")
        app.dependency_overrides[get_workspace_services] = lambda: container
        client = TestClient(app)
        self.addCleanup(client.close)

        with patch("backend.api.routes.agent._authorized_session_context", return_value=(None, context)):
            with patch("backend.shared.llm.litellm_gateway._wait_for_retry"):
                response = client.post("/api/agent/chat/stream", json={
                    "session_id": "video|course|lesson",
                    "message": "问题",
                    "context": {
                        "scope_type": "video",
                        "series_id": "course",
                        "video_id": "lesson",
                    },
                })

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["x-accel-buffering"], "no")
        self.assertIn("event: stage_started", response.text)
        self.assertIn("event: stage_completed", response.text)

        payloads = [
            json.loads(line.removeprefix("data: "))
            for line in response.text.splitlines()
            if line.startswith("data: ")
        ]
        self.assertTrue(payloads)
        self.assertTrue(all(payload["operation_id"] for payload in payloads))
        self.assertTrue(all(payload["operation_id"] == payloads[0]["operation_id"] for payload in payloads))
        retry_stage = next(payload for payload in payloads if payload.get("node_id") == "model_provider")
        self.assertRegex(retry_stage["stage_id"], r"^model-retry-.+-2$")
        self.assertIn("等待 17 秒", retry_stage["label"])


if __name__ == "__main__":
    unittest.main()
