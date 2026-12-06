import asyncio
import errno
import socket
import ssl
import unittest
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

import httpx
import requests

from backend.bilibili.ytdlp_bilibili import BilibiliDownloader, DownloadCancelled, _BilibiliStreamProgress
from backend.core.errors import UserVisibleError
from backend.external.ytdlp import DownloadCancelled as ExternalDownloadCancelled
from backend.shared.llm.litellm_gateway import LLMStreamIncompleteError, StructuredOutputValidationError
from backend.shared.ytdlp import (
    CookieRequiredError,
    RiskControlError,
    YtDlpDownloadError,
    classify_download_error,
    is_format_unavailable,
    safe_download_diagnostic,
)
from backend.video_summary.generation.errors import MediaSourceUnavailableError
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.persistence.job_worker import (
    _JobModelQueueProgress,
    SqlJobWorker,
    WorkerOptions,
    _artifact_progress,
    _classified_error,
    _failure_code,
    _public_failure_detail,
    _retry_delay_seconds,
)


def _wrapped(error, *, implicit=False):
    wrapper = RuntimeError("AI 概况生成失败")
    if implicit:
        wrapper.__context__ = error
    else:
        wrapper.__cause__ = error
    return wrapper


class _ModelError(RuntimeError):
    def __init__(self, code, *, retryable, retry_after=None):
        super().__init__("provider response containing secret-token")
        self.code = code
        self.retryable = retryable
        self.retry_after = retry_after


class JobRetryClassificationTests(unittest.TestCase):
    def test_incomplete_stream_is_retried_while_schema_failure_is_not(self):
        incomplete = LLMStreamIncompleteError()

        self.assertEqual(_failure_code(incomplete), "llm_stream_incomplete")
        self.assertGreaterEqual(_retry_delay_seconds(incomplete), 15)
        self.assertIsNone(_retry_delay_seconds(StructuredOutputValidationError()))

    def test_optional_artifact_progress_keeps_unknown_stage_percentage(self):
        reporter = Mock()

        _artifact_progress(reporter)("auto_mindmap", "正在生成思维导图")

        reporter.update.assert_called_once_with("auto_mindmap", None, "正在生成思维导图")

    def test_wrapped_model_error_preserves_code_and_retry_after(self):
        error = _wrapped(_wrapped(_ModelError("provider_rate_limited", retryable=True, retry_after=61.2)))

        self.assertEqual(_failure_code(error), "provider_rate_limited")
        self.assertEqual(_retry_delay_seconds(error), 62)
        self.assertNotIn("secret-token", _public_failure_detail(error))

    def test_explicit_permanent_error_overrides_transient_cause(self):
        error = _ModelError("provider_request_rejected", retryable=False)
        error.__cause__ = TimeoutError("earlier request")

        self.assertIsNone(_retry_delay_seconds(_wrapped(error)))
        self.assertEqual(_failure_code(_wrapped(error)), "provider_request_rejected")

    def test_structured_output_failure_has_safe_model_message_and_never_retries(self):
        expected = "模型返回的内容格式未通过校验，本次结果未发布；可手动重试或检查模型服务。"
        for cause in (None, ValueError("private-validation-detail"), TimeoutError("private-previous-timeout")):
            error = StructuredOutputValidationError("private-output-must-not-be-a-public-error")
            error.__cause__ = cause
            for wrapper in (error, _wrapped(error), _wrapped(_wrapped(error)), _wrapped(error, implicit=True)):
                with self.subTest(cause=type(cause).__name__, direct=wrapper is error, implicit=wrapper.__context__ is error):
                    self.assertIsInstance(error, RuntimeError)
                    self.assertNotIsInstance(error, UserVisibleError)
                    self.assertIs(_classified_error(wrapper), error)
                    self.assertEqual(_failure_code(wrapper), "llm_output_invalid")
                    self.assertIsNone(_retry_delay_seconds(wrapper))
                    detail = _public_failure_detail(wrapper)
                    self.assertEqual(detail, expected)
                    self.assertNotIn("private-", detail)
                    self.assertNotIn("参数", detail)

    def test_wrapped_network_errors_are_retryable(self):
        for error in (
            TimeoutError(), ConnectionResetError(), httpx.ReadTimeout("timeout"),
            httpx.ConnectError("connection"), httpx.RemoteProtocolError("server disconnected"),
            OSError(errno.ENETUNREACH, "unreachable"), ssl.SSLEOFError("unexpected eof"),
        ):
            with self.subTest(error=type(error).__name__):
                self.assertEqual(_retry_delay_seconds(_wrapped(error)), 15)
                self.assertEqual(_failure_code(_wrapped(error)), "provider_unavailable")

    def test_requests_and_urllib_http_status_precedes_oserror(self):
        for status in (408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 401, 403, 404):
            response = requests.Response()
            response.status_code = status
            response.headers["Retry-After"] = "45"
            errors = (
                requests.exceptions.HTTPError("secret-token", response=response),
                HTTPError("https://example.invalid/?token=secret-token", status, "failure", {"Retry-After": "45"}, None),
            )
            for error in errors:
                with self.subTest(status=status, error=type(error).__name__):
                    wrapped = _wrapped(error)
                    transient = status in {408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524}
                    self.assertEqual(_retry_delay_seconds(wrapped), 45 if transient else None)
                    self.assertEqual(
                        _failure_code(wrapped),
                        "provider_unavailable" if transient else "provider_request_rejected",
                    )
                    self.assertNotIn("secret-token", _public_failure_detail(wrapped))

    def test_gateway_timeout_is_retryable_and_not_reported_as_invalid_credentials(self):
        request = httpx.Request("POST", "https://example.invalid/v1/chat/completions")
        for status in (520, 521, 522, 523, 524):
            response = httpx.Response(status, request=request)
            error = _wrapped(httpx.HTTPStatusError("private-provider-diagnostic", request=request, response=response))
            with self.subTest(status=status):
                self.assertEqual(_retry_delay_seconds(error), 15)
                self.assertEqual(_failure_code(error), "provider_unavailable")
                detail = _public_failure_detail(error)
                self.assertNotIn("API Key", detail)
                self.assertNotIn("private-provider-diagnostic", detail)
                if status == 524:
                    self.assertIn("超时（HTTP 524）", detail)

    def test_requests_and_urllib_network_errors_are_retryable(self):
        for error in (
            requests.exceptions.ConnectionError("connection"), requests.exceptions.ReadTimeout("timeout"),
            requests.exceptions.ConnectTimeout("timeout"), URLError(TimeoutError("timeout")),
            URLError(ConnectionResetError("reset")), URLError(socket.gaierror(socket.EAI_AGAIN, "temporary DNS failure")),
        ):
            with self.subTest(error=error):
                self.assertEqual(_retry_delay_seconds(_wrapped(error)), 15)
                self.assertEqual(_failure_code(_wrapped(error)), "provider_unavailable")

    def test_tls_and_permanent_network_configuration_errors_are_not_retried(self):
        httpx_error = httpx.ConnectError("connection")
        httpx_error.__cause__ = ssl.SSLCertVerificationError("certificate invalid")
        for error in (
            requests.exceptions.SSLError("certificate invalid"),
            URLError(ssl.SSLCertVerificationError("certificate invalid")), httpx_error,
        ):
            with self.subTest(error=error):
                self.assertIsNone(_retry_delay_seconds(_wrapped(error)))
                self.assertEqual(_failure_code(_wrapped(error)), "provider_tls_error")
        for error in (requests.exceptions.InvalidURL("invalid"), URLError(socket.gaierror(socket.EAI_NONAME, "unknown host"))):
            with self.subTest(error=error):
                self.assertIsNone(_retry_delay_seconds(_wrapped(error)))

    def test_text_only_permanent_dns_errors_are_not_retried_or_misreported_as_local_io(self):
        for error in (
            httpx.ConnectError("[Errno -2] Name or service not known"),
            requests.exceptions.ConnectionError("nodename nor servname provided, or not known"),
            ConnectionError("getaddrinfo failed"),
        ):
            with self.subTest(error=type(error).__name__, text=str(error)):
                wrapped = _wrapped(error)
                self.assertIsNone(_retry_delay_seconds(wrapped))
                self.assertEqual(_failure_code(wrapped), "provider_dns_error")
                self.assertIn("域名解析失败（DNS）", _public_failure_detail(wrapped))
                self.assertNotIn("API Key", _public_failure_detail(wrapped))

    def test_provider_500_wrapping_dns_failure_reports_connection_not_credentials(self):
        # Match the observed SDK chain: provider 500 -> HTTP client connection
        # error -> resolver failure. The outer status is not an HTTP rejection.
        resolver = socket.gaierror(11001, "getaddrinfo failed private-host")
        client = httpx.ConnectError("private-provider-url")
        client.__cause__ = resolver
        provider = RuntimeError("OpenAIException - Connection error. private-token")
        provider.status_code = 500
        provider.__cause__ = client
        for error in (provider, _wrapped(provider)):
            with self.subTest(wrapped=error is not provider):
                self.assertEqual(_failure_code(error), "provider_dns_error")
                self.assertIsNone(_retry_delay_seconds(error))
                detail = _public_failure_detail(error)
                self.assertIn("DNS", detail)
                self.assertNotIn("API Key", detail)
                self.assertNotIn("private-", detail)

        temporary = socket.gaierror(socket.EAI_AGAIN, "temporary failure in name resolution")
        client.__cause__ = temporary
        self.assertEqual(_failure_code(provider), "provider_unavailable")
        self.assertEqual(_retry_delay_seconds(provider), 15)

    def test_timeout_with_technical_cancelled_cause_is_provider_retry_not_user_cancel(self):
        timeout = TimeoutError("model stream timed out")
        timeout.__cause__ = asyncio.CancelledError()

        self.assertEqual(_retry_delay_seconds(_wrapped(timeout)), 15)
        self.assertEqual(_failure_code(_wrapped(timeout)), "provider_unavailable")
        self.assertNotEqual(_failure_code(_wrapped(timeout)), "cancelled")

    def test_backoff_is_bounded_and_retry_after_is_not_shortened(self):
        self.assertEqual([_retry_delay_seconds(TimeoutError(), attempt_no=attempt) for attempt in (1, 2, 3, 5, 6, 20)], [15, 30, 60, 240, 300, 300])
        self.assertEqual(_retry_delay_seconds(_ModelError("provider_unavailable", retryable=True, retry_after=600), attempt_no=10), 600)
        self.assertEqual(_retry_delay_seconds(RiskControlError("private diagnostic")), 30)

    def test_bad_retry_after_values_do_not_break_error_handling(self):
        for value in (None, -1, 0, float("nan"), float("inf"), 10 ** 400, "bad value", True):
            with self.subTest(value=value):
                self.assertEqual(_retry_delay_seconds(_ModelError("provider_unavailable", retryable=True, retry_after=value)), 15)

    def test_permanent_provider_error_is_not_described_as_temporary(self):
        error = _wrapped(_ModelError("provider_invalid_response", retryable=False))

        self.assertIsNone(_retry_delay_seconds(error))
        self.assertNotIn("暂时", _public_failure_detail(error))

    def test_response_retry_after_is_respected(self):
        request = httpx.Request("GET", "https://example.invalid")
        response = httpx.Response(429, request=request, headers={"Retry-After": "45"})
        error = httpx.HTTPStatusError("private diagnostic", request=request, response=response)

        self.assertEqual(_retry_delay_seconds(_wrapped(error)), 45)
        response.headers["Retry-After"] = format_datetime(datetime.now(timezone.utc) + timedelta(seconds=120))
        self.assertGreaterEqual(_retry_delay_seconds(_wrapped(error)), 119)

    def test_permanent_os_errors_are_not_retried(self):
        for error, code in (
            (OSError(errno.ENOSPC, "full"), "storage_full"),
            (PermissionError(errno.EACCES, "denied"), "storage_permission_denied"),
            (FileNotFoundError(errno.ENOENT, "ffmpeg.exe"), "local_resource_missing"),
            (OSError(errno.EINVAL, "invalid argument"), "local_io_error"),
            (OSError("unknown IO failure"), "local_io_error"),
        ):
            with self.subTest(error=error):
                wrapped = _wrapped(error)
                self.assertIsNone(_retry_delay_seconds(wrapped))
                self.assertEqual(_failure_code(wrapped), code)

    def test_permanent_http_errors_are_not_retried_even_when_marked_retryable(self):
        for status in (400, 401, 403, 404, 409, 410, 422):
            with self.subTest(status=status):
                error = _ModelError("provider_request_rejected", retryable=True)
                error.status_code = status
                self.assertIsNone(_retry_delay_seconds(_wrapped(error)))

    def test_permanent_domain_errors_preserve_public_message(self):
        for error in (
            UserVisibleError("no_speech", "未检测到讲话，请检查视频。"),
            MediaSourceUnavailableError("视频原媒体不可用，请重新上传后再处理。"),
        ):
            with self.subTest(error=error):
                self.assertIsNone(_retry_delay_seconds(_wrapped(error)))
                self.assertEqual(_public_failure_detail(_wrapped(error)), str(error))
        for error in (ValueError("bad argument"), LookupError("missing"), CookieRequiredError("secret-token")):
            with self.subTest(error=error):
                self.assertIsNone(_retry_delay_seconds(_wrapped(error)))
                self.assertNotIn("secret-token", _public_failure_detail(_wrapped(error)))

    def test_cancelled_work_is_never_retried(self):
        for error in (GenerateCancelledError(), DownloadCancelled(), ExternalDownloadCancelled()):
            error.__cause__ = TimeoutError("previous request")
            wrapped = _wrapped(error)
            with self.subTest(error=type(error).__name__):
                self.assertIsNone(_retry_delay_seconds(wrapped))
                self.assertEqual(_failure_code(wrapped), "cancelled")

        for error in (asyncio.CancelledError(), _wrapped(asyncio.CancelledError())):
            with self.subTest(error=type(error).__name__):
                self.assertEqual(_retry_delay_seconds(error), 15)
                self.assertEqual(_failure_code(error), "provider_unavailable")

    def test_implicit_context_is_used_unless_suppressed(self):
        error = _wrapped(TimeoutError(), implicit=True)
        self.assertEqual(_retry_delay_seconds(error), 15)
        error.__suppress_context__ = True
        self.assertIsNone(_retry_delay_seconds(error))

    def test_cyclic_exception_chain_terminates(self):
        error = RuntimeError("outer")
        cause = RuntimeError("inner")
        error.__cause__ = cause
        cause.__cause__ = error

        self.assertIsNone(_retry_delay_seconds(error))
        self.assertEqual(_failure_code(error), "internal_error")


class YtDlpRetryTests(unittest.TestCase):
    def test_safe_diagnostic_retains_codes_and_categories_without_raw_text(self):
        diagnostic = safe_download_diagnostic([
            "ERROR: HTTP Error 567: [WinError 10054] https://cdn.invalid/?token=secret-token Cookie: SESSDATA=secret-cookie",
            "Traceback (most recent call last):",
            "ModuleNotFoundError: No module named yt_dlp",
        ], returncode=1)

        self.assertEqual(diagnostic["http_statuses"], [567])
        self.assertEqual(diagnostic["os_error_codes"], [10054])
        self.assertEqual(diagnostic["exit_code"], 1)
        self.assertIn("python_missing_module", diagnostic["categories"])
        self.assertIn("python_traceback", diagnostic["categories"])
        self.assertNotIn("secret", str(diagnostic))
        self.assertNotIn("cdn.invalid", str(diagnostic))

    def test_only_reliable_transient_failures_are_retryable(self):
        for diagnostic in (
            "HTTP Error 429: Too Many Requests", "HTTP Error 503: Service Unavailable",
            "HTTP Error 408: Request Timeout", "[Errno 104] Connection reset by peer",
            "Unable to download webpage: <urlopen error timed out>",
            "The read operation timed out", "Temporary failure in name resolution",
        ):
            with self.subTest(diagnostic=diagnostic):
                error = classify_download_error(diagnostic)
                self.assertEqual(error.code, "download_temporarily_unavailable")
                self.assertEqual(_retry_delay_seconds(_wrapped(error)), 15)

    def test_permanent_or_unknown_download_failures_are_not_retryable(self):
        for diagnostic in (
            "HTTP Error 403: Forbidden", "HTTP Error 404: Not Found", "Please log in",
            "Requested format is not available", "Unsupported URL", "ffmpeg not found",
            "No space left on device", "Permission denied", "CERTIFICATE_VERIFY_FAILED: certificate verify failed",
            "unknown extraction error", "HTTP Error 567: CDN rejected request",
        ):
            with self.subTest(diagnostic=diagnostic):
                self.assertIsNone(_retry_delay_seconds(classify_download_error(diagnostic)))

    def test_format_fallback_still_recognizes_classified_failure(self):
        self.assertTrue(is_format_unavailable(classify_download_error("Requested format is not available")))

    def test_download_error_does_not_expose_tokens_or_signed_urls(self):
        diagnostic = "HTTP Error 503: https://cdn.invalid/video?token=secret-token Cookie: SESSDATA=secret-cookie"
        error = classify_download_error(diagnostic)

        self.assertIsInstance(error, YtDlpDownloadError)
        self.assertNotIn("secret", str(error))
        self.assertEqual(_public_failure_detail(_wrapped(error)), str(error))

    def _process_failure(self, lines):
        process = Mock(stdout=iter(lines), returncode=1)
        process.poll.return_value = 1
        reporter = Mock()
        reporter.is_cancel_requested.return_value = False
        with patch("backend.bilibili.ytdlp_bilibili.subprocess.Popen", return_value=process):
            with self.assertRaises(RuntimeError) as caught:
                BilibiliDownloader()._run_process(["unused"], reporter, progress=_BilibiliStreamProgress(reporter))
        return caught.exception

    def test_downloader_classifies_final_error_not_prior_recovered_timeout(self):
        error = self._process_failure([
            "WARNING: Connection timed out; retrying\n",
            "ERROR: HTTP Error 403: Forbidden https://cdn.invalid/?token=secret-token\n",
        ])

        self.assertEqual(_failure_code(error), "download_auth_required")
        self.assertIsNone(_retry_delay_seconds(error))
        self.assertNotIn("secret", str(error))
        self.assertNotIn("secret", str(error.__cause__))

    def test_downloader_recognizes_transient_final_error(self):
        error = self._process_failure(["ERROR: HTTP Error 503: Service Unavailable\n"])

        self.assertEqual(_failure_code(error), "download_temporarily_unavailable")
        self.assertEqual(_retry_delay_seconds(error), 15)

    def test_downloader_retains_error_after_long_progress_output_without_exposing_secrets(self):
        diagnostic = (
            "ERROR: HTTP Error 503: The read operation timed out [WinError 10054] "
            "https://cdn.invalid/video?token=secret-token Cookie: SESSDATA=secret-cookie\n"
        )
        for trailing_lines in (49, 50, 60, 1001):
            with self.subTest(trailing_lines=trailing_lines):
                progress = [f"[download] {index * 100 / trailing_lines:.1f}%\n" for index in range(trailing_lines)]
                with self.assertLogs("backend.bilibili.ytdlp_bilibili", level="WARNING") as logs:
                    error = self._process_failure([diagnostic, *progress])

                self.assertEqual(_failure_code(error), "download_temporarily_unavailable")
                self.assertEqual(_retry_delay_seconds(error), 15)
                safe_diagnostic = logs.records[0].args[1]
                self.assertEqual(safe_diagnostic["http_statuses"], [503])
                self.assertEqual(safe_diagnostic["os_error_codes"], [10054])
                self.assertIn("network_timeout", safe_diagnostic["categories"])
                self.assertTrue(safe_diagnostic["has_error_line"])
                public_output = str(error) + str(error.__cause__) + str(logs.output)
                for secret in ("cdn.invalid", "secret-token", "secret-cookie", "SESSDATA"):
                    self.assertNotIn(secret, public_output)

    def test_downloader_uses_latest_terminal_error_after_long_progress_output(self):
        transient = "ERROR: HTTP Error 503: Service Unavailable\n"
        permanent = "ERROR: HTTP Error 403: Forbidden\n"
        unknown = "ERROR: unrecognized downloader failure\n"
        progress = [f"[download] {index}.0%\n" for index in range(60)]
        for first, last, code, retry_delay in (
            (transient, permanent, "download_auth_required", None),
            (permanent, transient, "download_temporarily_unavailable", 15),
            (transient, unknown, "download_failed", None),
        ):
            with self.subTest(code=code):
                error = self._process_failure([first, *progress, last, *progress])

                self.assertEqual(_failure_code(error), code)
                self.assertEqual(_retry_delay_seconds(error), retry_delay)

    def test_downloader_does_not_retry_unclassified_exit(self):
        for lines in (
            ["WARNING: Connection timed out; retrying\n"],
            ["process failed\n"],
            ["WARNING: Connection timed out; retrying\n", "process failed\n"],
        ):
            with self.subTest(lines=lines):
                error = self._process_failure(lines)

                self.assertEqual(_failure_code(error), "download_failed")
                self.assertIsNone(_retry_delay_seconds(error))

    def test_downloader_accepts_success_after_an_earlier_error(self):
        process = Mock(stdout=iter(["ERROR: HTTP Error 503: Service Unavailable\n"]), returncode=0)
        process.poll.return_value = 0
        reporter = Mock()
        with patch("backend.bilibili.ytdlp_bilibili.subprocess.Popen", return_value=process), \
                self.assertNoLogs("backend.bilibili.ytdlp_bilibili", level="WARNING"):
            BilibiliDownloader()._run_process(["unused"], reporter, progress=_BilibiliStreamProgress(reporter))

        process.wait.assert_called_once_with()

    def test_downloader_cancellation_takes_precedence_over_retained_error(self):
        reporter = Mock()

        def output():
            yield "ERROR: HTTP Error 503: Service Unavailable\n"
            reporter.raise_if_cancelled.side_effect = DownloadCancelled("cancelled")
            yield "[download] 10.0%\n"

        process = Mock(stdout=output(), returncode=1)
        process.poll.return_value = 1
        with patch("backend.bilibili.ytdlp_bilibili.subprocess.Popen", return_value=process), \
                self.assertNoLogs("backend.bilibili.ytdlp_bilibili", level="WARNING"):
            with self.assertRaises(DownloadCancelled):
                BilibiliDownloader()._run_process(["unused"], reporter, progress=_BilibiliStreamProgress(reporter))

        process.terminate.assert_called_once_with()


class WorkerRetryIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def _run_failure(self, error, *, attempt_no=1):
        repository = Mock()
        repository.cancel_requested.return_value = False
        repository.get.return_value = None

        async def handler(claim, reporter):
            raise error

        worker = SqlJobWorker(
            repository=repository,
            get_execution_services=lambda workspace_id: SimpleNamespace(job_operation_handlers={"download_linked_video": handler}),
            options=WorkerOptions.local(),
        )
        claim = SimpleNamespace(id="job-1", workspace_id="workspace-1", operation="download_linked_video", attempt_no=attempt_no)
        with patch("backend.video_summary.infrastructure.persistence.job_worker.LOGGER"):
            await worker._execute_owned(claim)
        return repository

    async def test_worker_persists_retry_classification_and_attempt_delay(self):
        repository = await self._run_failure(_wrapped(_ModelError("provider_rate_limited", retryable=True)), attempt_no=3)

        failure = repository.fail.call_args.kwargs
        self.assertEqual(failure["failure_code"], "provider_rate_limited")
        self.assertEqual(failure["retry_delay_seconds"], 60)
        self.assertNotIn("secret-token", failure["failure_detail"])
        repository.mark_cancelled.assert_not_called()

    async def test_worker_marks_wrapped_cancellation_without_failure_or_retry(self):
        repository = await self._run_failure(_wrapped(GenerateCancelledError()))

        repository.mark_cancelled.assert_called_once()
        repository.fail.assert_not_called()

    async def test_worker_marks_permanent_storage_failure_without_retry(self):
        repository = await self._run_failure(_wrapped(OSError(errno.ENOSPC, "full")))

        failure = repository.fail.call_args.kwargs
        self.assertEqual(failure["failure_code"], "storage_full")
        self.assertIsNone(failure["retry_delay_seconds"])

    async def test_worker_retries_timeout_with_nested_technical_cancel_without_user_cancel(self):
        timeout = TimeoutError("model stream timed out")
        timeout.__cause__ = asyncio.CancelledError()

        repository = await self._run_failure(_wrapped(timeout))

        failure = repository.fail.call_args.kwargs
        self.assertEqual(failure["failure_code"], "provider_unavailable")
        self.assertEqual(failure["retry_delay_seconds"], 15)
        repository.mark_cancelled.assert_not_called()

    async def test_worker_retries_wrapped_technical_cancel_without_user_cancel(self):
        repository = await self._run_failure(_wrapped(asyncio.CancelledError()))

        failure = repository.fail.call_args.kwargs
        self.assertEqual(failure["failure_code"], "provider_unavailable")
        self.assertEqual(failure["retry_delay_seconds"], 15)
        repository.mark_cancelled.assert_not_called()


class QueueProgressSemanticsTests(unittest.TestCase):
    def test_internal_queue_interruption_is_not_rendered_as_user_cancel(self):
        reporter = Mock()
        reporter.is_cancel_requested.return_value = False
        progress = _JobModelQueueProgress(reporter)
        progress("llm_queue_wait", {"call_id": "call-1"})

        progress("llm_queue_cancelled", {"call_id": "call-1"})

        reporter.update.assert_called_with(
            "llm_request_interrupted",
            None,
            "模型请求中断，正在重新建立调用。",
        )
        self.assertNotIn("取消", reporter.update.call_args.args[2])

    def test_durable_user_cancel_keeps_cancelled_notice(self):
        reporter = Mock()
        reporter.is_cancel_requested.return_value = True
        progress = _JobModelQueueProgress(reporter)
        progress("llm_queue_wait", {"call_id": "call-2"})

        progress("llm_queue_cancelled", {"call_id": "call-2"})

        reporter.update.assert_called_with("cancelled", None, "任务已取消。")


if __name__ == "__main__":
    unittest.main()
