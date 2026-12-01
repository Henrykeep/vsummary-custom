import unittest
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch

from backend.agent.schemas.stream_events import AgentStreamEvent
from backend.api.routes.agent import _bridge_agent_stream, _retry_progress_event
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway, _emit_llm_progress, capture_llm_progress, check_llm_cancellation


class _RateLimitError(Exception):
    def __init__(self, message, *, status_code=429, retry_after="17"):
        super().__init__(message)
        self.status_code = status_code
        self.response = SimpleNamespace(headers={"retry-after": retry_after})


class AgentStreamBridgeTests(unittest.TestCase):
    def test_retry_wait_is_forwarded_as_visible_stages_before_answer(self):
        completion = Mock(side_effect=[_RateLimitError("Cluster TPM rate limit exceeded"), {
            "choices": [{"message": {"content": "完整回答"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
        }])
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="offline-bridge-test",
            base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key",
            completion_fn=completion,
            acompletion_fn=Mock(),
        )

        def events():
            answer = gateway.complete_text([{"role": "user", "content": "问题"}])
            yield AgentStreamEvent(type="answer_completed", payload={"message": answer})

        with patch("backend.shared.llm.litellm_gateway._wait_for_retry"):
            items = list(_bridge_agent_stream(events, operation_id="operation-test"))

        stream_events = [item for item in items if isinstance(item, AgentStreamEvent)]
        self.assertEqual(
            [event.type for event in stream_events],
            ["stage_started", "stage_completed", "answer_completed"],
        )
        self.assertIn("等待 17 秒", stream_events[0].payload["label"])
        self.assertRegex(stream_events[0].payload["stage_id"], r"^model-retry-.+-2$")
        self.assertEqual(stream_events[1].payload["stage_id"], stream_events[0].payload["stage_id"])
        self.assertEqual(stream_events[1].payload["duration_ms"], 17000)
        self.assertEqual(stream_events[-1].payload["message"], "完整回答")

    def test_cancel_during_retry_wait_stops_worker_and_closes_graph_without_next_request(self):
        completion = Mock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))
        gateway = LiteLLMCompletionGateway(
            provider="openai", model="offline-cancel-test", base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key", completion_fn=completion, acompletion_fn=Mock(),
        )
        graph_closed = Event()
        wait_entered = Event()
        cancelled = Event()
        actual_wait = cancelled.wait

        def wait_for_cancel(timeout):
            wait_entered.set()
            return actual_wait(timeout)

        def events():
            try:
                gateway.complete_text([{"role": "user", "content": "问题"}])
                yield AgentStreamEvent(type="answer_completed", payload={"message": "不应继续"})
            finally:
                graph_closed.set()

        with patch.object(cancelled, "wait", side_effect=wait_for_cancel):
            bridge = _bridge_agent_stream(events, operation_id="cancel-test", cancelled=cancelled)
            try:
                event = next(bridge)
                self.assertEqual(event.type, "stage_started")
                self.assertTrue(wait_entered.wait(1), "worker did not enter retry wait")
            finally:
                bridge.close()
            self.assertTrue(graph_closed.wait(1), "cancellation did not wake retry wait")
        completion.assert_called_once()

    def test_retry_stages_are_unique_per_model_call_and_ready_completes_matching_stage(self):
        first = {"call_id": "planner-call", "next_attempt": 2, "wait_seconds": 17}
        second = {"call_id": "answer-call", "next_attempt": 2, "wait_seconds": 17}
        first_wait = _retry_progress_event("llm_retry_wait", first)
        first_ready = _retry_progress_event("llm_retry_ready", first)
        second_wait = _retry_progress_event("llm_retry_wait", second)
        self.assertNotEqual(first_wait.payload["stage_id"], second_wait.payload["stage_id"])
        self.assertEqual(first_wait.payload["stage_id"], first_ready.payload["stage_id"])
        self.assertEqual(first_ready.type, "stage_completed")

    def test_wait_closes_only_the_matching_call_and_does_not_reopen_after_answer(self):
        outside = Mock()

        def events():
            _emit_llm_progress("llm_queue_ready", call_id="never-queued")
            _emit_llm_progress("llm_queue_wait", call_id="planner", message="private-value")
            _emit_llm_progress("llm_queue_wait", call_id="planner")
            _emit_llm_progress("llm_queue_wait", call_id="retrieval")
            _emit_llm_progress("llm_queue_ready", call_id="planner", duration_ms=123)
            _emit_llm_progress("llm_queue_interrupted", call_id="retrieval")
            _emit_llm_progress("llm_queue_wait", call_id="requeued")
            _emit_llm_progress("llm_queue_requeued", call_id="requeued")
            _emit_llm_progress("llm_queue_cancelled", call_id="retrieval")
            yield AgentStreamEvent(type="answer_delta", payload={"delta": "回答"})
            _emit_llm_progress("llm_queue_wait", call_id="late-call")
            yield AgentStreamEvent(type="answer_completed", payload={"message": "回答"})
            _emit_llm_progress("llm_queue_wait", call_id="terminal-call")

        with capture_llm_progress(outside):
            emitted = list(_bridge_agent_stream(events, operation_id="queue-progress"))
            _emit_llm_progress("llm_queue_wait", call_id="outer-call")

        self.assertEqual([event.type for event in emitted], [
            "stage_started", "stage_started", "stage_completed", "stage_completed",
            "stage_started", "stage_completed", "answer_delta", "answer_completed",
        ])
        self.assertEqual(emitted[2].payload["stage_id"], emitted[0].payload["stage_id"])
        self.assertEqual(emitted[3].payload["stage_id"], emitted[1].payload["stage_id"])
        self.assertEqual(emitted[3].payload["label"], "模型排队中断，将重新连接")
        self.assertEqual(emitted[5].payload["label"], "模型排队中断，将重新连接")
        self.assertEqual(emitted[2].payload["duration_ms"], 123)
        self.assertNotIn("private-value", str(emitted))
        outside.assert_called_once_with("llm_queue_wait", {"call_id": "outer-call"})

    def test_cancelled_queued_chat_exits_without_admission_progress(self):
        cancelled = Event()
        graph_closed = Event()

        def events():
            try:
                _emit_llm_progress("llm_queue_wait", call_id="queued-chat")
                cancelled.wait(2)
                check_llm_cancellation()
                _emit_llm_progress("llm_queue_ready", call_id="queued-chat")
                yield AgentStreamEvent(type="answer_completed", payload={"message": "不应继续"})
            finally:
                graph_closed.set()

        bridge = _bridge_agent_stream(events, operation_id="cancel-queued-chat", cancelled=cancelled)
        try:
            self.assertEqual(next(bridge).type, "stage_started")
            cancelled.set()
            self.assertEqual(list(bridge), [])
            self.assertTrue(graph_closed.wait(1))
        finally:
            bridge.close()


if __name__ == "__main__":
    unittest.main()
