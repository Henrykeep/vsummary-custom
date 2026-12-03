"""Transport and response-shape helpers for the LiteLLM gateway.

These helpers have no dependency on the gateway class, its context variables,
or its exception types. ``litellm_gateway`` imports them back into its own
namespace so call sites and test patch targets keep working.
"""

from __future__ import annotations

import errno
import httpx
from collections.abc import Mapping, Sequence
import math
import requests
import socket
import ssl
from typing import Any
from urllib.error import URLError


_TRANSIENT_HTTP_STATUSES = {408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524}
_TRANSIENT_NETWORK_ERRNOS = {
    errno.ECONNABORTED, errno.ECONNREFUSED, errno.ECONNRESET, errno.ETIMEDOUT,
    errno.ENETDOWN, errno.ENETRESET, errno.ENETUNREACH, errno.EHOSTUNREACH,
}
_PERMANENT_CERTIFICATE_MARKERS = (
    "certificate verify failed",
    "certificate invalid",
    "cert_verify_failed",
    "unable to get local issuer certificate",
    "self-signed certificate",
    "hostname mismatch",
    "ip address mismatch",
)
_PERMANENT_DNS_MARKERS = (
    "name or service not known",
    "nodename nor servname provided",
    "no address associated with hostname",
    "failed to resolve",
    "getaddrinfo failed",
)
_TRANSIENT_DNS_MARKERS = (
    "temporary failure in name resolution",
    "name resolution is temporarily unavailable",
    "eai_again",
    "eai_tryagain",
)
_TRANSIENT_TLS_MARKERS = (
    "ssl eof",
    "unexpected eof",
    "eof occurred in violation of protocol",
    "connection reset",
    "connection aborted",
    "bad record mac",
    "decryption failed or bad record mac",
    "ssl handshake timeout",
    "tls handshake timeout",
    "try again",
)
_TRANSIENT_NETWORK_MARKERS = (
    "timed out",
    "timeout",
    "temporary failure in name resolution",
    "connection reset",
    "connection aborted",
    "connection refused",
    "server disconnected",
    "remote end closed connection",
    "network is unreachable",
    "temporarily unavailable",
)


def _normalize_reasoning_effort(value: str | None) -> str | None:
    """校验并归一化 reasoning_effort 参数。

    仅接受 ``"low"``、``"medium"``、``"high"`` 三个有效值；
    ``None``、空字符串或 ``"none"`` 统一返回 ``None``（不启用思考强度）。

    Args:
        value: 用户配置的 reasoning_effort 字符串。

    Returns:
        小写的有效值字符串或 ``None``。

    Raises:
        RuntimeError: 传入的值不在合法范围内。
    """
    if value is None:
        return None
    normalized = value.strip().lower()
    if not normalized:
        return None
    if normalized == "none":
        return None
    if normalized not in {"low", "medium", "high"}:
        raise RuntimeError(f"unsupported reasoning_effort '{value}'")
    return normalized


def _is_unsupported_reasoning_effort_error(error: Exception) -> bool:
    """判断异常是否因模型不支持 reasoning_effort 引起。

    通过检查异常消息中是否同时包含 ``"reasoning_effort"`` 和
    ``"unsupported"`` / ``"not support"`` 等关键词来判断。

    Args:
        error: 捕获的异常对象。

    Returns:
        若错误与不受支持的 reasoning_effort 相关则返回 ``True``。
    """
    message = str(error).lower()
    return "reasoning_effort" in message and (
        "unsupported" in message
        or "does not support" in message
        or "not support" in message
        or "unsupportedparams" in message
    )


def _provider_http_status(error: Exception) -> int | None:
    for candidate in _exception_chain(error):
        status_code = getattr(candidate, "status_code", None)
        if type(status_code) is not int:
            status_code = getattr(getattr(candidate, "response", None), "status_code", None)
        if type(status_code) is int:
            return status_code
    return None


def _provider_retry_after(error: Exception) -> int | None:
    for candidate in _exception_chain(error):
        headers = getattr(getattr(candidate, "response", None), "headers", None)
        if headers is None:
            headers = getattr(candidate, "headers", None)
        try:
            value = float(headers.get("retry-after"))
            return max(0, math.ceil(value)) if math.isfinite(value) else None
        except (AttributeError, TypeError, ValueError, OverflowError):
            continue
    return None


def _exception_chain(error: BaseException):
    visited: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        yield current
        following = current.__cause__ or (None if current.__suppress_context__ else current.__context__)
        if following is None and isinstance(current, URLError) and isinstance(current.reason, BaseException):
            # URLError stores DNS/TLS failures in ``reason`` rather than in the
            # standard exception cause chain.
            following = current.reason
        current = following


def _safe_error_text(error: BaseException) -> str:
    try:
        return str(error).lower()
    except Exception:
        return ""


def _is_permanent_certificate_error(error: Exception) -> bool:
    for candidate in _exception_chain(error):
        if isinstance(candidate, ssl.SSLCertVerificationError):
            return True
        if isinstance(candidate, ssl.CertificateError):
            return True
        message = _safe_error_text(candidate)
        if isinstance(candidate, ssl.SSLError) and "certificate" in message:
            return True
        if "certificate" in message or "ssl" in message:
            return any(marker in message for marker in _PERMANENT_CERTIFICATE_MARKERS)
    return False


def _is_permanent_dns_error(error: Exception) -> bool:
    transient_codes = {socket.EAI_AGAIN, getattr(socket, "EAI_TRYAGAIN", socket.EAI_AGAIN)}
    chain = list(_exception_chain(error))
    if any(isinstance(candidate, socket.gaierror) and candidate.errno in transient_codes for candidate in chain):
        return False
    messages = [_safe_error_text(candidate) for candidate in chain]
    if any(marker in message for message in messages for marker in _TRANSIENT_DNS_MARKERS):
        return False
    for candidate in chain:
        if isinstance(candidate, socket.gaierror):
            return candidate.errno not in transient_codes
        message = _safe_error_text(candidate)
        if any(marker in message for marker in _PERMANENT_DNS_MARKERS):
            return True
    return False


def _is_transient_tls_error(error: Exception) -> bool:
    if _is_permanent_certificate_error(error):
        return False
    for candidate in _exception_chain(error):
        if isinstance(candidate, (ssl.SSLEOFError, ssl.SSLZeroReturnError)):
            return True
        if isinstance(candidate, (ssl.SSLError, requests.exceptions.SSLError)):
            message = _safe_error_text(candidate)
            if any(marker in message for marker in _TRANSIENT_TLS_MARKERS):
                return True
    return False


def _is_transient_network_error(error: Exception) -> bool:
    if _is_permanent_certificate_error(error) or _is_permanent_dns_error(error):
        return False
    if _is_transient_tls_error(error):
        return True
    for candidate in _exception_chain(error):
        if isinstance(candidate, socket.gaierror):
            if candidate.errno in {socket.EAI_AGAIN, getattr(socket, "EAI_TRYAGAIN", socket.EAI_AGAIN)}:
                return True
            continue
        if isinstance(candidate, (
            TimeoutError,
            ConnectionError,
            httpx.TimeoutException,
            httpx.NetworkError,
            httpx.RemoteProtocolError,
            requests.exceptions.Timeout,
            requests.exceptions.ConnectionError,
        )):
            return True
        if isinstance(candidate, OSError) and candidate.errno in _TRANSIENT_NETWORK_ERRNOS:
            return True
        message = _safe_error_text(candidate)
        if any(marker in message for marker in _TRANSIENT_NETWORK_MARKERS):
            return True
    return False


def _extract_finish_reason(response: Any) -> str | None:
    choices = _lookup(response, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return None
    reason = _lookup(choices[0], "finish_reason")
    return reason if isinstance(reason, str) else None


def _extract_completion_content(response: Any) -> str:
    """从 litellm 完成响应中提取文本内容。

    优先级：tool_calls 的 arguments > message.content (str) > content parts 拼接。
    兼容 dict 和对象形式的响应。

    Args:
        response: litellm 返回的完整响应对象（dict 或 object）。

    Returns:
        提取到的文本内容；若无法提取则返回空字符串。
    """
    choices = _lookup(response, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return ""
    message = _lookup(choices[0], "message")
    tool_call_content = _extract_tool_call_arguments(_lookup(message, "tool_calls"))
    if tool_call_content:
        return tool_call_content
    content = _lookup(message, "content")
    if isinstance(content, str):
        return content
    if isinstance(content, Sequence):
        parts = [part for part in (_extract_text_part(item) for item in content) if part]
        return "".join(parts)
    return ""


def _extract_stream_delta(chunk: Any) -> str:
    """从 litellm 流式 chunk 中提取增量文本。

    优先级：tool_calls arguments > delta.content (str) > content parts 拼接。

    Args:
        chunk: litellm 流式迭代产出的单个数据块。

    Returns:
        提取到的增量文本；若为空则返回空字符串。
    """
    choices = _lookup(chunk, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return ""
    delta = _lookup(choices[0], "delta")
    tool_call_content = _extract_tool_call_arguments(_lookup(delta, "tool_calls"))
    if tool_call_content:
        return tool_call_content
    content = _lookup(delta, "content")
    if isinstance(content, str):
        return content
    if isinstance(content, Sequence):
        parts = [part for part in (_extract_text_part(item) for item in content) if part]
        return "".join(parts)
    return ""


def _extract_stream_deltas(chunk: Any) -> tuple[str, str]:
    """从流式 chunk 中分别提取推理增量和回答增量。"""
    choices = _lookup(chunk, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return "", ""
    delta = _lookup(choices[0], "delta")
    reasoning_content = _lookup(delta, "reasoning_content")
    reasoning_delta = reasoning_content if isinstance(reasoning_content, str) else ""
    return reasoning_delta, _extract_stream_delta(chunk)


def _extract_usage(chunk: Any) -> dict[str, int]:
    """从流式 chunk 中提取 token 用量信息。

    提取 ``prompt_tokens``、``completion_tokens``、``total_tokens``
    三个字段（仅当值为 int 时），忽略非整数值。

    Args:
        chunk: litellm 流式数据块。

    Returns:
        以 token 类别为键的用量字典；若无用量信息则返回空字典。
    """
    usage = _lookup(chunk, "usage")
    if usage is None:
        return {}
    normalized: dict[str, int] = {}
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = _lookup(usage, key)
        if isinstance(value, int):
            normalized[key] = value
    return normalized


def _extract_text_part(item: Any) -> str:
    """从 content parts 数组的单个元素中提取文本。

    兼容纯字符串或含 ``"text"`` 键的 dict/对象两种形态。

    Args:
        item: content parts 数组中的单个元素。

    Returns:
        提取到的文本；无法提取时返回空字符串。
    """
    if isinstance(item, str):
        return item
    text = _lookup(item, "text")
    if isinstance(text, str):
        return text
    return ""


def _extract_tool_call_arguments(tool_calls: Any) -> str:
    """从 tool_calls 数组中提取所有 function arguments 的拼接文本。

    Args:
        tool_calls: ``choices[0].message.tool_calls`` 或
            ``choices[0].delta.tool_calls``（list 形式）。

    Returns:
        所有 arguments 的拼接字符串；无 tool_calls 则返回空字符串。
    """
    if not isinstance(tool_calls, Sequence):
        return ""
    parts: list[str] = []
    for tool_call in tool_calls:
        function_block = _lookup(tool_call, "function")
        arguments = _lookup(function_block, "arguments")
        if isinstance(arguments, str) and arguments.strip():
            parts.append(arguments.strip())
    return "".join(parts)


def _lookup(source: Any, key: str) -> Any:
    """兼容 dict 与对象两种形式的属性访问。

    若 source 是 Mapping 则用 ``.get(key)``，否则用 ``getattr(source, key, None)``；
    这样 litellm 返回的 dict/对象响应可以统一处理。

    Args:
        source: 待查询的源对象（dict 或任意对象）。
        key: 要访问的属性名。

    Returns:
        属性值；键不存在时返回 ``None``。
    """
    if isinstance(source, Mapping):
        return source.get(key)
    return getattr(source, key, None)
