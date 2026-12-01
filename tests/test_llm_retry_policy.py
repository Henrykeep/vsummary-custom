import asyncio
import httpx
import requests
import socket
import ssl
import unittest
from threading import Event
from types import SimpleNamespace
from urllib.error import URLError
from unittest.mock import AsyncMock, Mock, patch

from backend.shared.llm.litellm_gateway import (
    LLMRequestCancelled,
    LiteLLMCompletionGateway,
    _retry_wait_seconds,
    bind_llm_cancellation,
    capture_llm_progress,
)


class _RateLimitError(Exception):
    def __init__(self, message, *, status_code=429, retry_after="17"):
        super().__init__(message)
        self.status_code = status_code
        self.response = SimpleNamespace(headers={"retry-after": retry_after})


def _response(text="ok"):
    return {
        "choices": [{"message": {"content": text}}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 1, "total_tokens": 11},
    }


class LlmRetryPolicyTests(unittest.TestCase):
    def _gateway(self, completion):
        return LiteLLMCompletionGateway(
            provider="openai",
            model="offline-retry-test",
            base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key",
            completion_fn=completion,
            acompletion_fn=Mock(),
        )

    def test_rate_limit_uses_application_retry_and_disables_hidden_sdk_retries(self):
        completion = Mock(side_effect=[_RateLimitError("Cluster TPM rate limit exceeded"), _response()])
        gateway = self._gateway(completion)
        progress = Mock()
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            with capture_llm_progress(progress):
                with self.assertLogs("backend.shared.llm.diagnostics", level="INFO") as captured:
                    self.assertEqual(gateway.complete_text([{"role": "user", "content": "问题"}]), "ok")

        self.assertEqual(completion.call_count, 2)
        first_request = completion.call_args_list[0].kwargs
        self.assertEqual(first_request["max_retries"], 0)
        self.assertEqual(first_request["num_retries"], 0)
        sleep.assert_called_once_with(17.0)
        self.assertEqual(
            [call.args[0] for call in progress.call_args_list],
            ["llm_retry_wait", "llm_retry_ready"],
        )
        wait_payload = progress.call_args_list[0].args[1]
        self.assertEqual(wait_payload["wait_seconds"], 17)
        self.assertEqual(wait_payload["next_attempt"], 2)
        self.assertEqual(wait_payload["rate_limit_kind"], "tpm")
        self.assertIn("等待 17 秒", wait_payload["message"])
        logs = "\n".join(captured.output)
        self.assertIn("llm_retry_scheduled", logs)
        self.assertIn('"retry_after_seconds": 17', logs)
        self.assertIn('"prompt_bytes":', logs)

    def test_408_500_and_524_retry_without_rate_limit_diagnostic(self):
        for status_code in (408, 500, 524):
            with self.subTest(status_code=status_code):
                error = _RateLimitError("provider temporarily unavailable", status_code=status_code, retry_after=None)
                completion = Mock(side_effect=[error, _response("恢复")])
                progress = []
                with patch("backend.shared.llm.litellm_gateway.time.sleep"):
                    with capture_llm_progress(lambda event, payload: progress.append((event, payload))):
                        self.assertEqual(
                            self._gateway(completion).complete_text([{"role": "user", "content": "问题"}]),
                            "恢复",
                        )
                self.assertEqual(completion.call_count, 2)
                retry = next(payload for event, payload in progress if event == "llm_retry_wait")
                self.assertNotIn("rate_limit_kind", retry)
                self.assertIn("暂时不可用", retry["message"])

    def test_retry_budget_counts_only_intentional_backoff(self):
        error = _RateLimitError("HTTP 524", status_code=524, retry_after=None)

        wait = _retry_wait_seconds(
            error=error,
            diagnostics={"provider_status": 524},
            attempt=1,
            waited_seconds=0.0,
        )

        self.assertEqual(wait, 2.0)

    def test_temporary_dns_and_short_tls_failures_retry(self):
        for error in (
            socket.gaierror(socket.EAI_AGAIN, "temporary DNS failure"),
            socket.gaierror(getattr(socket, "EAI_TRYAGAIN", socket.EAI_AGAIN), "try again"),
            URLError(socket.gaierror(socket.EAI_AGAIN, "temporary DNS failure")),
            ssl.SSLEOFError("unexpected eof"),
            requests.exceptions.ConnectionError("connection reset"),
            requests.exceptions.SSLError("unexpected eof in SSL"),
            httpx.RemoteProtocolError("server disconnected"),
            httpx.ConnectError("Temporary failure in name resolution"),
            requests.exceptions.ConnectionError("temporary failure in name resolution"),
        ):
            with self.subTest(error=type(error).__name__):
                completion = Mock(side_effect=[error, _response("恢复")])
                with patch("backend.shared.llm.litellm_gateway.time.sleep"):
                    self.assertEqual(
                        self._gateway(completion).complete_text([{"role": "user", "content": "问题"}]),
                        "恢复",
                    )
                self.assertEqual(completion.call_count, 2)

    def test_permanent_certificate_and_unknown_host_fail_fast(self):
        for error in (
            ssl.SSLCertVerificationError("certificate verify failed"),
            socket.gaierror(socket.EAI_NONAME, "unknown host"),
            URLError(socket.gaierror(socket.EAI_NONAME, "unknown host")),
            requests.exceptions.SSLError("certificate invalid"),
            httpx.ConnectError("[Errno -2] Name or service not known"),
            requests.exceptions.ConnectionError("nodename nor servname provided, or not known"),
            ConnectionError("getaddrinfo failed"),
        ):
            with self.subTest(error=type(error).__name__):
                completion = Mock(side_effect=error)
                with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
                    with self.assertRaises(type(error)):
                        self._gateway(completion).complete_text([{"role": "user", "content": "问题"}])
                completion.assert_called_once()
                sleep.assert_not_called()

    def test_account_quota_is_not_retried(self):
        completion = Mock(side_effect=_RateLimitError("Account quota exceeded"))
        gateway = self._gateway(completion)
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            with self.assertRaises(_RateLimitError):
                gateway.complete_text([{"role": "user", "content": "问题"}])
        self.assertEqual(completion.call_count, 1)
        sleep.assert_not_called()

    def test_retry_after_beyond_local_safety_limit_fails_fast(self):
        completion = Mock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded", retry_after="121"))
        gateway = self._gateway(completion)
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            with self.assertRaises(_RateLimitError):
                gateway.complete_text([{"role": "user", "content": "问题"}])
        self.assertEqual(completion.call_count, 1)
        sleep.assert_not_called()

    def test_exhausted_retries_preserve_last_provider_error_without_final_sleep(self):
        errors = [_RateLimitError(f"Cluster TPM rate limit exceeded: {attempt}") for attempt in range(3)]
        completion = Mock(side_effect=errors)
        progress = Mock()
        with patch("backend.shared.llm.litellm_gateway.time.sleep") as sleep:
            with capture_llm_progress(progress), self.assertRaises(_RateLimitError) as caught:
                self._gateway(completion).complete_text([{"role": "user", "content": "完整问题"}])
        self.assertIs(caught.exception, errors[-1])
        self.assertEqual(completion.call_count, 3)
        self.assertEqual(sleep.call_count, 2)
        waits = [call.args[1] for call in progress.call_args_list if call.args[0] == "llm_retry_wait"]
        self.assertEqual([wait["next_attempt"] for wait in waits], [2, 3])
        self.assertTrue(all("4/3" not in wait["message"] for wait in waits))

    def test_cancellation_before_call_never_contacts_provider_and_context_is_reset(self):
        cancelled = Event()
        cancelled.set()
        completion = Mock(return_value=_response())
        gateway = self._gateway(completion)
        with bind_llm_cancellation(cancelled), self.assertRaises(LLMRequestCancelled):
            gateway.complete_text([{"role": "user", "content": "问题"}])
        completion.assert_not_called()
        self.assertEqual(gateway.complete_text([{"role": "user", "content": "独立调用"}]), "ok")

    def test_cancellation_at_retry_notification_skips_wait_and_next_call(self):
        cancelled = Event()
        completion = Mock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))
        progress = []

        def cancel_wait(event_type, payload):
            progress.append(event_type)
            if event_type == "llm_retry_wait":
                cancelled.set()

        with patch.object(cancelled, "wait", wraps=cancelled.wait) as wait:
            with bind_llm_cancellation(cancelled), capture_llm_progress(cancel_wait):
                with self.assertRaises(LLMRequestCancelled):
                    self._gateway(completion).complete_text([{"role": "user", "content": "问题"}])
        completion.assert_called_once()
        wait.assert_not_called()
        self.assertEqual(progress, ["llm_retry_wait"])

    def test_cancellation_on_retry_ready_is_checked_again_before_next_call(self):
        cancelled = Event()
        completion = Mock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))

        def cancel_ready(event_type, payload):
            if event_type == "llm_retry_ready":
                cancelled.set()

        with patch.object(cancelled, "wait", return_value=False):
            with bind_llm_cancellation(cancelled), capture_llm_progress(cancel_ready):
                with self.assertRaises(LLMRequestCancelled):
                    self._gateway(completion).complete_text([{"role": "user", "content": "问题"}])
        completion.assert_called_once()


class AsyncLlmRetryPolicyTests(unittest.IsolatedAsyncioTestCase):
    def _gateway(self, completion):
        return LiteLLMCompletionGateway(
            provider="openai", model="offline-async-retry-test",
            base_url="https://invalid.example/v1", api_key="test-not-a-real-key",
            completion_fn=Mock(), acompletion_fn=completion,
        )

    async def test_text_only_permanent_dns_errors_fail_without_repeating_provider_call(self):
        for error in (
            httpx.ConnectError("[Errno -2] Name or service not known"),
            requests.exceptions.ConnectionError("nodename nor servname provided, or not known"),
            ConnectionError("getaddrinfo failed"),
        ):
            with self.subTest(error=type(error).__name__, text=str(error)):
                completion = AsyncMock(side_effect=error)
                with patch("backend.shared.llm.litellm_gateway.asyncio.sleep", new_callable=AsyncMock) as sleep:
                    with self.assertRaises(type(error)):
                        await self._gateway(completion).acomplete_text([{"role": "user", "content": "问题"}])
                completion.assert_awaited_once()
                sleep.assert_not_awaited()

    async def test_task_cancellation_during_provider_call_is_logged_once_without_retry(self):
        started = asyncio.Event()
        blocked = asyncio.Event()

        async def pending_response(**kwargs):
            started.set()
            await blocked.wait()

        completion = AsyncMock(side_effect=pending_response)
        with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log, \
                patch("backend.shared.llm.litellm_gateway._wait_for_retry_async", new_callable=AsyncMock) as wait:
            task = asyncio.create_task(self._gateway(completion).acomplete_text(
                [{"role": "user", "content": "private-request-content"}]))
            await asyncio.wait_for(started.wait(), timeout=1)
            task.cancel("private-cancellation-reason")
            with self.assertRaises(asyncio.CancelledError):
                await task
        completion.assert_awaited_once()
        wait.assert_not_awaited()
        events = [call.args[0] for call in log.call_args_list]
        cancellations = [call.kwargs for call in log.call_args_list if call.args[0] == "llm_attempt_cancelled"]
        self.assertEqual(len(cancellations), 1)
        entry = cancellations[0]
        self.assertEqual(set(entry), {"call_id", "model", "attempt", "elapsed_seconds", "phase"})
        self.assertEqual(entry["model"], "offline-async-retry-test")
        self.assertEqual(entry["attempt"], 1)
        self.assertEqual(entry["phase"], "request")
        self.assertGreaterEqual(entry["elapsed_seconds"], 0)
        self.assertEqual(entry["call_id"], next(call.kwargs["call_id"] for call in log.call_args_list if call.args[0] == "llm_call_started"))
        for event in ("llm_attempt_failed", "llm_attempt_succeeded", "llm_retry_scheduled", "llm_call_completed", "llm_call_failed"):
            self.assertNotIn(event, events)
        for private in ("private-request-content", "private-cancellation-reason", "test-not-a-real-key"):
            self.assertNotIn(private, str(log.call_args_list))

    async def test_task_cancellation_during_retry_wait_is_logged_without_next_attempt(self):
        waiting = asyncio.Event()
        blocked = asyncio.Event()

        async def pending_wait(seconds):
            waiting.set()
            await blocked.wait()

        completion = AsyncMock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))
        progress = Mock()
        with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log, \
                patch("backend.shared.llm.litellm_gateway._wait_for_retry_async", side_effect=pending_wait) as wait, \
                capture_llm_progress(progress):
            task = asyncio.create_task(self._gateway(completion).acomplete_text([{"role": "user", "content": "完整问题"}]))
            await asyncio.wait_for(waiting.wait(), timeout=1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        completion.assert_awaited_once()
        wait.assert_awaited_once_with(17.0)
        self.assertEqual([call.args[0] for call in progress.call_args_list], ["llm_retry_wait"])
        events = [call.args[0] for call in log.call_args_list]
        self.assertEqual(events.count("llm_attempt_started"), 1)
        self.assertEqual(events.count("llm_attempt_failed"), 1)
        cancellations = [call.kwargs for call in log.call_args_list if call.args[0] == "llm_attempt_cancelled"]
        self.assertEqual(len(cancellations), 1)
        self.assertEqual(cancellations[0]["attempt"], 1)
        self.assertEqual(cancellations[0]["phase"], "retry_wait")
        self.assertGreaterEqual(cancellations[0]["elapsed_seconds"], 0)
        self.assertEqual(cancellations[0]["call_id"], next(call.kwargs["call_id"] for call in log.call_args_list if call.args[0] == "llm_attempt_started"))
        self.assertNotIn("llm_attempt_succeeded", events)
        self.assertNotIn("llm_call_completed", events)

    async def test_success_and_nonretryable_error_keep_existing_terminal_events(self):
        for failure in (None, ValueError("invalid model configuration")):
            with self.subTest(failure=type(failure).__name__):
                completion = AsyncMock(side_effect=failure, return_value=_response("完整回答"))
                with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log, \
                        patch("backend.shared.llm.litellm_gateway._wait_for_retry_async", new_callable=AsyncMock) as wait:
                    if failure is None:
                        self.assertEqual(await self._gateway(completion).acomplete_text([{"role": "user", "content": "完整问题"}]), "完整回答")
                    else:
                        with self.assertRaises(ValueError) as caught:
                            await self._gateway(completion).acomplete_text([{"role": "user", "content": "完整问题"}])
                        self.assertIs(caught.exception, failure)
                completion.assert_awaited_once()
                wait.assert_not_awaited()
                events = [call.args[0] for call in log.call_args_list]
                self.assertNotIn("llm_attempt_cancelled", events)
                self.assertEqual(events.count("llm_attempt_succeeded" if failure is None else "llm_attempt_failed"), 1)
                self.assertEqual(events.count("llm_call_completed" if failure is None else "llm_call_failed"), 1)

    async def test_exhaustion_waits_only_between_attempts_and_preserves_error(self):
        errors = [_RateLimitError(f"Cluster TPM rate limit exceeded: {attempt}") for attempt in range(3)]
        completion = AsyncMock(side_effect=errors)
        progress = Mock()
        with patch("backend.shared.llm.litellm_gateway.asyncio.sleep", new_callable=AsyncMock) as sleep:
            with capture_llm_progress(progress), self.assertRaises(_RateLimitError) as caught:
                await self._gateway(completion).acomplete_text([{"role": "user", "content": "完整问题"}])
        self.assertIs(caught.exception, errors[-1])
        self.assertEqual(completion.await_count, 3)
        self.assertEqual(sleep.await_count, 2)
        self.assertEqual(
            [call.args[1]["next_attempt"] for call in progress.call_args_list if call.args[0] == "llm_retry_wait"],
            [2, 3],
        )

    async def test_cancellation_interrupts_retry_wait_without_second_provider_call(self):
        cancelled = Event()
        waiting = asyncio.Event()
        completion = AsyncMock(side_effect=_RateLimitError("Cluster TPM rate limit exceeded"))

        def track_wait(event_type, payload):
            if event_type == "llm_retry_wait":
                waiting.set()

        with bind_llm_cancellation(cancelled), capture_llm_progress(track_wait):
            task = asyncio.create_task(self._gateway(completion).acomplete_text([{"role": "user", "content": "问题"}]))
            await asyncio.wait_for(waiting.wait(), timeout=1)
            cancelled.set()
            with self.assertRaises(LLMRequestCancelled):
                await asyncio.wait_for(task, timeout=1)
        completion.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
