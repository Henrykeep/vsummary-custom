import unittest
from types import SimpleNamespace

from backend.api.routes.agent import _format_agent_error
from backend.shared.llm.litellm_gateway import _rate_limit_diagnostics


class _RateLimitError(Exception):
    def __init__(self, message, *, status_code=429, headers=None):
        super().__init__(message)
        self.status_code = status_code
        self.response = SimpleNamespace(headers=headers or {})


class LlmRateLimitDiagnosticsTests(unittest.TestCase):
    def test_extracts_tpm_retry_after_and_request_id(self):
        error = _RateLimitError(
            "Cluster TPM rate limit exceeded",
            headers={"retry-after": "11", "x-request-id": "req_cluster_123"},
        )

        self.assertEqual(
            _rate_limit_diagnostics(error),
            {
                "provider_status": 429,
                "retry_after_seconds": 11,
                "provider_request_id": "req_cluster_123",
                "rate_limit_kind": "tpm",
            },
        )

    def test_classifies_rpm_and_quota_without_provider_headers(self):
        rpm = _rate_limit_diagnostics(_RateLimitError("Requests per minute limit exceeded"))
        quota = _rate_limit_diagnostics(_RateLimitError("Account quota exceeded"))

        self.assertEqual(rpm, {"provider_status": 429, "rate_limit_kind": "rpm"})
        self.assertEqual(quota, {"provider_status": 429, "rate_limit_kind": "quota"})

    def test_transient_http_errors_retain_status_without_guessing_rate_kind(self):
        for status_code in (408, 500, 502, 503, 504, 520, 521, 522, 523, 524):
            with self.subTest(status_code=status_code):
                error = _RateLimitError("Upstream unavailable", status_code=status_code)

                self.assertEqual(
                    _rate_limit_diagnostics(error),
                    {"provider_status": status_code},
                )

    def test_permanent_http_errors_remain_undiagnosed(self):
        error = _RateLimitError("Invalid request", status_code=400)

        self.assertEqual(_rate_limit_diagnostics(error), {})

    def test_user_facing_tpm_error_explains_the_real_constraint(self):
        message = _format_agent_error(_RateLimitError("Cluster TPM rate limit exceeded"))

        self.assertIn("每分钟 Token（TPM）限流", message)
        self.assertIn("等待约 1 分钟", message)


if __name__ == "__main__":
    unittest.main()
