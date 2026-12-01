import asyncio
import json
import logging
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from backend.api.adapters.job_status import JobProgressAccumulator, stage_progress_value
from backend.shared.llm.litellm_gateway import _emit_llm_progress, capture_llm_progress
from backend.shared.observability import JsonLineFormatter, bind_task_id
from backend.video_summary.infrastructure.persistence.job_worker import SqlJobWorker, WorkerOptions


def _formatted_record(**extra):
    record = logging.LogRecord("backend.test", logging.WARNING, __file__, 1, "safe event", (), None)
    for name, value in extra.items():
        setattr(record, name, value)
    return json.loads(JsonLineFormatter().format(record))


class JobObservabilityTests(unittest.IsolatedAsyncioTestCase):
    def test_identifiers_survive_formatting_but_arbitrary_payloads_do_not(self):
        payload = _formatted_record(job_id="job-1", workspace_id="workspace-1", operation="grade_video_practice",
            error_type="ConnectionError", request_payload={"answer": "private-answer", "api_key": "private-key"},
            headers={"Authorization": "private-token"}, password="private-password")
        self.assertEqual(payload["job_id"], "job-1")
        self.assertEqual(payload["workspace_id"], "workspace-1")
        self.assertEqual(payload["operation"], "grade_video_practice")
        self.assertEqual(payload["error_type"], "ConnectionError")
        self.assertNotIn("private-", json.dumps(payload))
        self.assertNotIn("request_payload", payload)

    async def test_worker_binds_task_context_in_handler_and_threads_then_restores_it(self):
        repository = Mock()
        worker = SqlJobWorker(repository=repository, get_execution_services=Mock(), options=WorkerOptions.local())
        claim = SimpleNamespace(id="owned-job", workspace_id="workspace-1", request_payload={})
        seen = []

        async def execute(_claim):
            seen.append(_formatted_record()["task_id"])
            seen.append(await asyncio.to_thread(lambda: _formatted_record()["task_id"]))

        with bind_task_id("outer-job"), patch.object(worker, "_execute_owned", side_effect=execute):
            await worker._execute(claim)
            self.assertEqual(_formatted_record()["task_id"], "outer-job")
        self.assertEqual(seen, ["owned-job", "owned-job"])
        self.assertIsNone(_formatted_record()["task_id"])

    async def test_worker_exception_does_not_leak_task_context_into_the_next_job(self):
        worker = SqlJobWorker(repository=Mock(), get_execution_services=Mock(), options=WorkerOptions.local())
        claim = SimpleNamespace(id="failed-job", workspace_id="workspace-1", request_payload={})
        with patch.object(worker, "_execute_owned", side_effect=RuntimeError("expected failure")), self.assertRaises(RuntimeError):
            await worker._execute(claim)
        self.assertIsNone(_formatted_record()["task_id"])

    async def test_parallel_model_queue_events_preserve_job_progress_and_do_not_escape_claim(self):
        repository = Mock()
        repository.cancel_requested.return_value = False
        repository.get.return_value = None
        parent_sink = Mock()
        allow_late_event = asyncio.Event()
        escaped_task = None

        async def late_event():
            await allow_late_event.wait()
            _emit_llm_progress("llm_queue_wait", call_id="expired-claim")

        async def handler(_claim, reporter):
            nonlocal escaped_task
            reporter.update("parallel_generation")
            reporter.update("summarize", 100)
            _emit_llm_progress("llm_queue_ready", call_id="not-queued")
            await asyncio.to_thread(_emit_llm_progress, "llm_queue_wait", call_id="first-call")
            _emit_llm_progress("llm_queue_wait", call_id="second-call")
            _emit_llm_progress("llm_queue_ready", call_id="first-call")
            _emit_llm_progress("llm_queue_interrupted", call_id="second-call")
            _emit_llm_progress("llm_retry_wait", call_id="retry-call")
            _emit_llm_progress("llm_retry_ready", call_id="retry-call")
            _emit_llm_progress("llm_queue_wait", call_id="next-call")
            _emit_llm_progress("llm_queue_ready", call_id="next-call")
            reporter.update("ai_summary_completed", 100)
            escaped_task = asyncio.create_task(late_event())

        worker = SqlJobWorker(repository=repository, options=WorkerOptions.local(),
            get_execution_services=lambda _: SimpleNamespace(job_operation_handlers={"generate_video_ai_summary": handler}))
        claim = SimpleNamespace(id="owned-job", workspace_id="workspace-1", operation="generate_video_ai_summary")
        with capture_llm_progress(parent_sink):
            await worker._execute_owned(claim)
            allow_late_event.set()
            await escaped_task
            _emit_llm_progress("llm_queue_wait", call_id="outer-call")

        events = [call.kwargs for call in repository.append_progress.call_args_list]
        self.assertEqual([event["stage"] for event in events], [
            "parallel_generation", "summarize", "llm_queue_wait", "llm_request_interrupted",
            "llm_retry_wait", "llm_retry_ready", "llm_queue_wait", "llm_queue_ready",
            "ai_summary_completed",
        ])
        accumulator = JobProgressAccumulator()
        progress = [accumulator.advance(event["stage"], event["progress"], event["detail"]) for event in events]
        self.assertEqual(progress[1:8], [67.5] * 7)
        self.assertGreater(progress[-1], progress[-2])
        for event in events[2:8]:
            self.assertIsNone(stage_progress_value(event["stage"], event["progress"], event["detail"]))
        parent_sink.assert_called_once_with("llm_queue_wait", {"call_id": "outer-call"})
        repository.succeed.assert_called_once()


if __name__ == "__main__":
    unittest.main()
