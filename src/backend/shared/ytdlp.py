"""yt-dlp 平台共享的 Cookie 文件工具。"""

from __future__ import annotations

import re
import tempfile
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TypeVar
from backend.core.errors import UserVisibleError
from backend.shared.request_pacing import RequestPacer


T = TypeVar("T")


def request_sleep_flags(pacer: RequestPacer | None) -> list[str]:
    if pacer is None:
        return []
    delay = str(pacer.interval_seconds)
    return ["--sleep-requests", delay, "--sleep-interval", delay]


def capped_format_selector(max_height: int) -> str:
    """Best stream no taller than ``max_height``, falling back to the smallest one.

    ``<=?`` keeps formats whose height is unknown (common on Douyin) eligible.
    """
    if max_height <= 0:
        raise ValueError("max_height must be positive.")
    return f"bv*[height<=?{max_height}]+ba/b[height<=?{max_height}]/wv*+ba/w"


class CookieRequiredError(RuntimeError):
    """An extractor explicitly reported that authentication is required."""


class DownloadCancelledError(RuntimeError):
    """The user cancelled an extractor or media download."""


class YtDlpDownloadError(UserVisibleError):
    """A classified extractor failure with a safe public description."""

    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(code, message)
        self.retryable = retryable


class RiskControlError(CookieRequiredError):
    """A provider's WAF/risk-control response that a configured cookie may bypass."""

    status_code = 412
    retryable = True
    retry_after_seconds = 30


def is_risk_control(error: Exception) -> bool:
    """Return whether an extractor error looks like a Bilibili-style WAF rejection."""
    if isinstance(error, RiskControlError):
        return True
    message = str(error).lower()
    return "http error 412" in message or "412: precondition failed" in message or "precondition failed" in message


def requires_cookie(error: Exception) -> bool:
    if isinstance(error, YtDlpDownloadError) and error.code == "download_auth_required":
        return True
    if isinstance(error, CookieRequiredError) or is_risk_control(error):
        return True
    message = str(error).lower()
    # yt-dlp CLI exposes extractor errors as text, not structured error codes.
    return any(marker in message for marker in (
        "login required", "log in to", "please log in", "sign in to", "not logged in",
        "only available when logged in", "fresh cookies", "cookies are needed",
        "cookies are no longer valid", "cookie_required", "for the authentication",
        "only available for registered users", "http error 401", "401 unauthorized",
    ))


def is_format_unavailable(error: Exception) -> bool:
    if isinstance(error, YtDlpDownloadError):
        return error.code == "download_format_unavailable"
    message = str(error).lower()
    return "requested format is not available" in message or "no video formats" in message


def classify_download_error(diagnostic: str) -> RuntimeError:
    """Classify a final yt-dlp error line without exposing its raw credentials or URLs."""
    error = RuntimeError(diagnostic)
    message = diagnostic.lower()
    status_codes = {
        int(match)
        for match in re.findall(r"\bhttp(?: error)?\s*[:=]?\s*(\d{3})\b", message)
    }
    if is_risk_control(error):
        return RiskControlError("B 站风控拦截（HTTP 412），请更新 Cookie 或稍后重试。")
    if requires_cookie(error) or status_codes & {401, 403}:
        return YtDlpDownloadError("download_auth_required", "视频下载需要有效登录或访问权限，请更新 Cookie 并确认账号有权观看。")
    if status_codes & {404, 410, 451} or any(marker in message for marker in (
        "private video", "video unavailable", "has been removed", "not available in your country",
    )):
        return YtDlpDownloadError("download_source_unavailable", "视频不可用、已删除或受到地区限制，请确认原链接仍可访问。")
    if "no space left on device" in message or "disk full" in message:
        return YtDlpDownloadError("storage_full", "下载磁盘空间不足，请释放项目所在磁盘的空间后重试。")
    if "permission denied" in message or "access is denied" in message:
        return YtDlpDownloadError("storage_permission_denied", "下载目录没有写入权限，请检查目录权限后重试。")
    if any(marker in message for marker in (
        "unsupported url", "ffmpeg not found", "ffprobe not found", "no such file or directory",
        "certificate verify failed",
    )):
        return YtDlpDownloadError("download_configuration_error", "下载工具、链接或证书配置有误，请检查配置后重试。")
    if is_format_unavailable(error):
        return YtDlpDownloadError("download_format_unavailable", "当前清晰度没有可用媒体流。")
    if status_codes & {408, 429, 500, 502, 503, 504} or any(marker in message for marker in (
        "connection timed out", "read timed out", "read timeout", "connect timeout",
        "urlopen error timed out", "request timed out",
        "the read operation timed out", "connection reset", "connection refused", "connection aborted",
        "remote end closed connection without response", "temporary failure in name resolution",
        "[winerror 10054]", "[winerror 10060]", "[winerror 10061]",
    )):
        return YtDlpDownloadError("download_temporarily_unavailable", "视频下载连接暂时中断或服务繁忙，请检查网络或稍后重试。", retryable=True)
    return YtDlpDownloadError("download_failed", "视频下载失败，请检查原链接和下载工具配置；任务错误码可用于排查。")


def safe_download_diagnostic(lines: Iterable[str], *, returncode: int | None) -> dict[str, object]:
    """Retain only numeric codes and allowlisted categories, never provider text."""
    text = "\n".join(lines).lower()
    categories = {
        "python_traceback": "traceback (most recent call last)",
        "python_missing_module": "modulenotfounderror",
        "python_import_error": "importerror",
        "extractor_error": "extractorerror",
        "extractor_parse_error": "unable to extract",
        "ffmpeg_error": "ffmpeg",
        "ffprobe_error": "ffprobe",
        "certificate_error": "certificate verify failed",
        "network_timeout": "timed out",
        "network_reset": "connection reset",
        "disk_full": "no space left on device",
        "permission_denied": "permission denied",
    }
    return {
        "exit_code": returncode,
        "http_statuses": sorted({int(value) for value in re.findall(r"\bhttp(?: error)?\s*[:=]?\s*(\d{3})\b", text)}),
        "os_error_codes": sorted({int(value) for value in re.findall(r"\[(?:winerror|errno)\s+(-?\d{1,6})\]", text)}),
        "categories": [category for category, marker in categories.items() if marker in text],
        "has_error_line": any(line.lstrip().lower().startswith("error:") for line in text.splitlines()),
    }


def run_with_cookie_fallback(operation: Callable[[str], T], cookie: str) -> T:
    """Try anonymously, then retry an explicit authentication failure once."""
    try:
        return operation("")
    except InterruptedError:
        raise
    except Exception as error:
        if not cookie.strip() or not requires_cookie(error):
            raise
    return operation(cookie)


@contextmanager
def temporary_cookie_file(cookie: str, domain: str) -> Iterator[Path | None]:
    path = write_cookies_file(cookie, domain)
    if cookie.strip() and path is None:
        raise ValueError("Configured Cookie contains no cookie pairs.")
    try:
        yield path
    finally:
        if path is not None:
            path.unlink(missing_ok=True)


def parse_cookie_pairs(cookie: str) -> list[tuple[str, str]]:
    """解析 HTTP Cookie header，保留有名称的键值对。"""
    pairs: list[tuple[str, str]] = []
    for part in cookie.split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        normalized_name = name.strip()
        if normalized_name:
            pairs.append((normalized_name, value.strip()))
    return pairs


def write_cookies_file(cookie: str, domain: str) -> Path | None:
    """将 Cookie header 写为 yt-dlp 可读取的 Netscape 文件。"""
    pairs = parse_cookie_pairs(cookie)
    if not pairs:
        return None
    normalized_domain = domain.strip().lstrip(".")
    if not normalized_domain:
        raise ValueError("cookie domain must not be blank")
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False, suffix=".cookies.txt")
    with handle:
        handle.write("# Netscape HTTP Cookie File\n")
        for name, value in pairs:
            handle.write(f".{normalized_domain}\tTRUE\t/\tTRUE\t0\t{name}\t{value}\n")
    return Path(handle.name)
