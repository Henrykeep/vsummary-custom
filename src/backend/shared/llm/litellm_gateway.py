"""LiteLLM 模型调用网关——vsummary 中所有 LLM 调用的唯一入口。

本模块把 ``litellm.completion`` / ``litellm.acompletion`` 封装为统一的
``LiteLLMCompletionGateway``，对外提供：

* 同步/异步的纯文本补全与流式补全；
* 结构化输出（Pydantic schema → json_object → prompt 三级降级协商）；
* OPENAI_BASE_URL 自动归一化（``{origin}/v1``）；
* reasoning_effort 支持与错误识别；
* 连接测试（``test_connection``）。

网关在初始化时完成所有模型名/密钥/base URL 的校验与归一化，
之后的每次调用只需传 messages 与可选参数。
"""

from __future__ import annotations

import asyncio
import errno
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import aclosing, closing, contextmanager
from contextvars import ContextVar, copy_context
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import httpx
import json
import math
import os
from queue import Empty, Queue
import socket
import ssl
import time
import types
from time import perf_counter
from threading import Event, Lock, Thread
from typing import Any, Literal, TypeVar
from urllib.error import URLError

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import requests

from backend.core.concurrency import (
    RequestLimitTimeout,
    RequestReadmissionRequired,
    bind_request_admission,
    limited_async_completion,
    limited_completion,
    report_request_feedback,
    request_attempt_offset,
    request_retry_waited_seconds,
    request_transport_generation,
)
from backend.core.errors import UserVisibleError
from backend.core.ids import new_ulid
from pydantic import BaseModel, ValidationError

from backend.shared.llm.chat_stream import ChatCompletionStreamChunk
from backend.shared.llm.base_url import resolve_provider_api_base_url
from backend.shared.llm.json_mode import describe_validation_error, validate_json_response
from backend.shared.llm.mistral_transport import MistralHTTPTransport, uses_official_mistral_transport
from backend.shared.llm.usage import LlmUsageCategory, LlmUsageRecord, LlmUsageRecorder
from backend.shared.llm.diagnostics import log_llm_event


StructuredResponseT = TypeVar("StructuredResponseT", bound=BaseModel)
CompletionFn = Callable[..., Any]
AsyncCompletionFn = Callable[..., Awaitable[Any]]
StructuredModeName = str
StructuredMode = tuple[StructuredModeName, list[dict[str, Any]], dict[str, Any] | type[BaseModel] | None]
StructuredRequestValidator = Callable[[Sequence[dict[str, Any]], dict[str, Any] | type[BaseModel] | None], None]
StructuredStreamTerminalCallback = Callable[
    [str, str | None, dict[str, int]],
    Awaitable[None],
]
StructuredStreamPhase = Literal["first_reasoning", "first_content"]
StructuredStreamPhaseCallback = Callable[[StructuredStreamPhase], None]
StructuredResponseFinalizer = Callable[[Any], None]
AsyncStructuredResponseFinalizer = Callable[[Any], Awaitable[None]]
LLMProgressSink = Callable[[str, dict[str, object]], None]
_ACTIVE_CALL_ID: ContextVar[str | None] = ContextVar("active_llm_call_id", default=None)
_PROGRESS_SINK: ContextVar[LLMProgressSink | None] = ContextVar("llm_progress_sink", default=None)
_CANCELLATION_EVENT: ContextVar[Event | None] = ContextVar("llm_cancellation_event", default=None)
_MAX_ATTEMPTS = 3
_TOTAL_RETRY_BUDGET_SECONDS = 75.0
_MAX_RETRY_AFTER_SECONDS = 120.0
_TPM_FALLBACK_WAIT_SECONDS = 15.0
_RPM_FALLBACK_WAIT_SECONDS = 5.0
_TRANSIENT_FALLBACK_WAIT_SECONDS = 2.0
_STRUCTURED_STREAM_TIMEOUT_SECONDS = 600.0
# A provider can leave a proxy/stream connection open while never sending a
# byte.  Keep the generous total stream budget for real long generations, but
# let callers bound the quiet period before the first provider chunk.
_STRUCTURED_STREAM_FIRST_CHUNK_TIMEOUT_SECONDS = 180.0
# Some reasoning models can emit reasoning promptly and then stall before any
# answer content. Reasoning is useful telemetry, but it is not a complete
# structured response and must not consume the full ten-minute stream budget.
_STRUCTURED_STREAM_FIRST_CONTENT_TIMEOUT_SECONDS = 360.0
_CANCELLATION_POLL_SECONDS = 0.025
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
STRUCTURED_MODE_SCHEMA = "schema"
STRUCTURED_MODE_JSON_OBJECT = "json_object"
STRUCTURED_MODE_PROMPT = "prompt"
STRUCTURED_RESPONSE_FORMAT_ERROR_MARKERS = (
    "response_format",
    "json_schema",
    "json_object",
    "invalid json schema",
    "schema is not supported",
    "not support schema",
    "circular structure",
    "converting circular structure",
)
_STRUCTURED_MODE_CACHE: dict[str, StructuredModeName] = {}
_STRUCTURED_MODE_CACHE_LOCK = Lock()


class StructuredOutputValidationError(RuntimeError):
    """A received model response failed JSON or response-schema validation."""

    code = "llm_output_invalid"
    retryable = False


class LLMRequestCancelled(RuntimeError):
    """The caller cancelled before the next request or stream chunk."""


class LLMOutputTruncatedError(UserVisibleError):
    """The provider ended generation at its output limit, not a completed answer."""

    def __init__(self) -> None:
        super().__init__("llm_output_truncated",
            "模型输出达到长度上限，回答不完整；已停止发布。请提高模型输出上限或使用支持更长输出的模型。")


class LLMStreamIncompleteError(UserVisibleError):
    """A structured stream did not explicitly complete a normal message."""

    def __init__(self, *, retryable: bool = True) -> None:
        # A transport that ends without a terminal reason may be retried safely.
        # An explicit provider rejection, content filter, tool call, or unknown
        # terminal state is deterministic and must not be retried blindly.
        self.retryable = retryable
        super().__init__("llm_stream_incomplete", "模型流式响应未完整结束，本次结果未发布；可稍后重试或检查模型服务。")


class LLMFirstChunkTimeoutError(TimeoutError):
    """The provider kept the stream open but never began a real response.

    This is a transport timeout with a narrower meaning than a generic
    ``TimeoutError``: only reasoning/content, a terminal reason, or a tool-call
    payload counts as the first provider chunk. Usage-only heartbeat objects do
    not.
    """


class LLMFirstContentTimeoutError(TimeoutError):
    """The provider emitted reasoning but never began answer content."""


class _StructuredResultInvalid(RuntimeError):
    """A fully received structured stream failed schema validation.

    This exception intentionally crosses the admission boundary so a
    syntactically successful but semantically unusable response cannot raise
    the local concurrency success streak.
    """

    def __init__(self, raw_text: str, error: BaseException) -> None:
        super().__init__("Structured model output did not match its schema.")
        self.raw_text = raw_text
        self.validation_error = error


@dataclass
class _StructuredStreamState:
    received: bool = False
    content_received: bool = False
    terminal_callback_used: bool = False
    validated_result: BaseModel | None = None


class _StreamTiming:
    def __init__(self, *, call_id: str, model: str, started: float) -> None:
        self.call_id = call_id
        self.model = model
        self.started = started
        self.first_token_ms: int | None = None
        self.first_reasoning_ms: int | None = None
        self.first_content_ms: int | None = None

    def observe(self, reasoning: str, content: str) -> None:
        if not reasoning and not content:
            return
        elapsed_ms = round((perf_counter() - self.started) * 1000)
        if self.first_token_ms is None:
            self.first_token_ms = elapsed_ms
            log_llm_event("llm_first_token", call_id=self.call_id, model=self.model,
                first_token_ms=elapsed_ms, token_kind="reasoning" if reasoning else "content")
        if reasoning and self.first_reasoning_ms is None:
            self.first_reasoning_ms = elapsed_ms
            log_llm_event("llm_first_reasoning", call_id=self.call_id, model=self.model,
                first_reasoning_ms=elapsed_ms)
        if content and self.first_content_ms is None:
            self.first_content_ms = elapsed_ms
            log_llm_event("llm_first_content", call_id=self.call_id, model=self.model,
                first_content_ms=elapsed_ms)

    def metrics(self) -> dict[str, int | None]:
        reasoning_to_content_ms = (
            max(0, self.first_content_ms - self.first_reasoning_ms)
            if self.first_content_ms is not None
            and self.first_reasoning_ms is not None
            else None
        )
        return {
            "first_token_ms": self.first_token_ms,
            "first_reasoning_ms": self.first_reasoning_ms,
            "first_content_ms": self.first_content_ms,
            "reasoning_to_content_ms": reasoning_to_content_ms,
        }


class LiteLLMCompletionGateway:
    """LiteLLM 网关——vsummary 中所有 LLM 调用的唯一入口。

    业务意图：把 ``litellm`` 库的调用的细节（模型名归一化、base URL 归一化、
    结构化输出降级策略、reasoning_effort 校验、响应内容提取）封装在单一类中，
    高层用例只需传入 messages 即可获得文本/结构化/流式结果。

    URL 归一化流程：
    1. 调用 ``resolve_openai_compatible_api_base_url`` 剥离尾部端点；
    2. 确保路径以 ``/v1`` 结尾（已包含版本号则不再追加）；
    3. 最终存入 ``self._base_url`` 供每次调用使用。

    结构化输出协商（json_schema → json_object → prompt）：
    1. 优先用 Pydantic model 的 JSON Schema 作为 ``response_format``；
    2. 若提供商报错（不支持 schema），回退到 ``{"type": "json_object"}``；
    3. 若仍失败，在提示词中注入 JSON Schema 文本、关闭结构化参数；
    4. 每种模式的协商结果会按 ``(provider, base_url, model, api_key)`` 缓存，
       后续请求直接使用已验证成功的模式。

    reasoning_effort 支持：
    仅当构造参数为非空且非 ``"none"`` 时才注入 ``reasoning_effort`` 参数，
    并设置 ``allowed_openai_params`` 以允许 litellm 透传该参数；
    若 LLM 返回不支持 reasoning_effort 的错误，会捕获并转为中文 RuntimeError。

    关键不变量：实例创建后所有配置冻结，不可变。
    """

    def __init__(
        self,
        *,
        provider: str,
        model: str,
        base_url: str,
        api_key: str,
        reasoning_effort: str | None = None,
        completion_fn: CompletionFn | None = None,
        acompletion_fn: AsyncCompletionFn | None = None,
        usage_recorder: LlmUsageRecorder | None = None,
        usage_category: LlmUsageCategory | None = None,
    ) -> None:
        self._provider = provider.strip().lower()
        if not self._provider:
            raise RuntimeError("缺少模型类型，无法调用模型。")
        normalized_api_key = api_key.strip()
        if not normalized_api_key and not _allows_empty_api_key(self._provider):
            raise RuntimeError("缺少 API Key，无法调用模型。")
        self._model = model.strip()
        if not self._model:
            raise RuntimeError("缺少模型名称，无法调用模型。")
        self._base_url = resolve_provider_api_base_url(self._provider, base_url)
        self._api_key = normalized_api_key or None
        self._reasoning_effort = _normalize_reasoning_effort(reasoning_effort)
        self._structured_mode_cache_key = _build_structured_mode_cache_key(
            provider=self._provider,
            base_url=self._base_url,
            model=self._model,
            api_key=self._api_key,
        )
        self.cache_identity = "|".join(
            [
                type(self).__module__,
                type(self).__qualname__,
                self._provider,
                self._base_url.rstrip("/"),
                self._model,
                self._reasoning_effort or "",
            ]
        )
        mistral_transport = MistralHTTPTransport() if uses_official_mistral_transport(self._provider, self._base_url) else None
        sync_completion = completion_fn or (mistral_transport.completion if mistral_transport else _load_litellm_completion())
        async_completion = acompletion_fn or (mistral_transport.acompletion if mistral_transport else _load_litellm_acompletion())
        self._completion = limited_completion(_retrying_completion(sync_completion), max_attempts=_MAX_ATTEMPTS)
        self._acompletion = limited_async_completion(_retrying_acompletion(async_completion), max_attempts=_MAX_ATTEMPTS)
        self._usage_recorder = usage_recorder
        self._usage_category = usage_category

    def complete_text(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float = 0,
        response_format: dict[str, Any] | type[BaseModel] | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
        _structured_response_model: type[BaseModel] | None = None,
    ) -> str:
        """同步纯文本补全，返回模型输出（去除首尾空白）。

        从 ``choices[0].message.content`` 提取文本；若为空白则自动回退到
        同步流式调用再拼接结果。若仍为空则抛出 RuntimeError。

        Args:
            messages: 对话消息列表，每项为 ``{"role": ..., "content": ...}``。
            temperature: 采样温度，默认 0（确定性输出）。
            response_format: 可选的响应格式约束（dict 或 Pydantic model 类）。
            max_tokens: 最大生成 token 数；若为 ``None`` 则由模型决定。
            timeout: 请求超时秒数；若为 ``None`` 则不设超时。

        Returns:
            模型返回的纯文本（已去除首尾空白）。

        Raises:
            RuntimeError: 模型返回缺少 message.content 或不支持 reasoning_effort。
        """
        request = _build_completion_request(
            model=self._model,
            provider=self._provider,
            messages=_dump_messages(messages),
            api_base=self._base_url,
            api_key=self._api_key,
            temperature=temperature,
            response_format=response_format,
            max_tokens=max_tokens,
            timeout=timeout,
            reasoning_effort=self._reasoning_effort,
        )
        call_id = new_ulid()
        started = perf_counter()
        structured_response_finalizer: StructuredResponseFinalizer | None = None
        if _structured_response_model is not None:
            def finalize_structured_response(response: Any) -> None:
                self._record_usage(_extract_usage(response))
                check_llm_cancellation()
                _validate_complete_response_for_schema(
                    response,
                    response_model=_structured_response_model,
                    call_id=call_id,
                    model=self._model,
                )

            structured_response_finalizer = finalize_structured_response
        log_llm_event("llm_call_started", call_id=call_id, model=self._model,
            reasoning_effort=self._reasoning_effort, structured=response_format is not None,
            **_prompt_metrics(messages))
        try:
            with _active_llm_call(call_id), _observe_request_admission(call_id, self._model):
                response = self._completion(
                    **request,
                    **(
                        {
                            "structured_response_model": _structured_response_model,
                            "structured_response_finalizer": structured_response_finalizer,
                        }
                        if _structured_response_model is not None
                        else {}
                    ),
                )
        except Exception as error:
            log_llm_event("llm_call_failed", call_id=call_id, model=self._model,
                elapsed_seconds=round(perf_counter() - started, 3),
                error_type=type(error).__name__, **_rate_limit_diagnostics(error))
            if _is_unsupported_reasoning_effort_error(error):
                raise RuntimeError("此模型不支持思考强度。") from error
            raise
        usage = _extract_usage(response)
        if _structured_response_model is None:
            self._record_usage(usage)
        check_llm_cancellation()
        finish_reason = _extract_finish_reason(response)
        _require_complete_output(finish_reason, call_id=call_id, model=self._model)
        log_llm_event("llm_call_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3),
            finish_reason=finish_reason,
            prompt_tokens=usage.get("prompt_tokens"), completion_tokens=usage.get("completion_tokens"))
        content = _extract_completion_content(response)
        if content.strip():
            return content.strip()
        log_llm_event("llm_empty_output_stream_fallback", call_id=call_id, model=self._model)
        fallback_chunks = list(self.stream_text(messages, temperature=temperature, response_format=response_format,
            max_tokens=max_tokens, timeout=timeout))
        fallback_content = "".join(fallback_chunks).strip()
        if fallback_content:
            return fallback_content
        raise RuntimeError("模型返回缺少 message.content。")

    async def acomplete_text(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float = 0,
        response_format: dict[str, Any] | type[BaseModel] | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
        _structured_response_model: type[BaseModel] | None = None,
    ) -> str:
        """异步纯文本补全，返回模型输出（去除首尾空白）。

        与 ``complete_text`` 的语义一致，但使用 ``litellm.acompletion``；
        若响应内容为空则回退到异步流式调用。

        Args:
            messages: 对话消息列表。
            temperature: 采样温度，默认 0。
            response_format: 可选的响应格式约束。
            max_tokens: 最大生成 token 数。
            timeout: 请求超时秒数。

        Returns:
            模型返回的纯文本（已去除首尾空白）。

        Raises:
            RuntimeError: 模型返回缺少 message.content 或不支持 reasoning_effort。
        """
        request = _build_completion_request(
            model=self._model,
            provider=self._provider,
            messages=_dump_messages(messages),
            api_base=self._base_url,
            api_key=self._api_key,
            temperature=temperature,
            response_format=response_format,
            max_tokens=max_tokens,
            timeout=timeout,
            reasoning_effort=self._reasoning_effort,
        )
        call_id = new_ulid()
        started = perf_counter()
        structured_response_finalizer: AsyncStructuredResponseFinalizer | None = None
        if _structured_response_model is not None:
            async def finalize_structured_response(response: Any) -> None:
                self._record_usage(_extract_usage(response))
                # Let a cancellation caused by the durable usage ledger run
                # before schema validation can mark the admission successful.
                await asyncio.sleep(0)
                check_llm_cancellation()
                _validate_complete_response_for_schema(
                    response,
                    response_model=_structured_response_model,
                    call_id=call_id,
                    model=self._model,
                )

            structured_response_finalizer = finalize_structured_response
        log_llm_event("llm_call_started", call_id=call_id, model=self._model,
            reasoning_effort=self._reasoning_effort, structured=response_format is not None,
            **_prompt_metrics(messages))
        try:
            with _active_llm_call(call_id), _observe_request_admission(call_id, self._model):
                response = await self._acompletion(
                    **request,
                    **(
                        {
                            "structured_response_model": _structured_response_model,
                            "structured_response_finalizer": structured_response_finalizer,
                        }
                        if _structured_response_model is not None
                        else {}
                    ),
                )
        except Exception as error:
            log_llm_event("llm_call_failed", call_id=call_id, model=self._model,
                elapsed_seconds=round(perf_counter() - started, 3),
                error_type=type(error).__name__, **_rate_limit_diagnostics(error))
            if _is_unsupported_reasoning_effort_error(error):
                raise RuntimeError("此模型不支持思考强度。") from error
            raise
        usage = _extract_usage(response)
        if _structured_response_model is None:
            self._record_usage(usage)
        check_llm_cancellation()
        finish_reason = _extract_finish_reason(response)
        _require_complete_output(finish_reason, call_id=call_id, model=self._model)
        log_llm_event("llm_call_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3),
            finish_reason=finish_reason,
            prompt_tokens=usage.get("prompt_tokens"), completion_tokens=usage.get("completion_tokens"))
        content = _extract_completion_content(response)
        if content.strip():
            return content.strip()
        log_llm_event("llm_empty_output_stream_fallback", call_id=call_id, model=self._model)
        fallback_chunks = [
            chunk
            async for chunk in self.astream_text(
                messages,
                temperature=temperature,
                response_format=response_format,
                max_tokens=max_tokens,
                timeout=timeout,
            )
        ]
        fallback_content = "".join(fallback_chunks).strip()
        if fallback_content:
            return fallback_content
        raise RuntimeError("模型返回缺少 message.content。")

    def stream_text(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float = 0,
        response_format: dict[str, Any] | type[BaseModel] | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        """同步流式补全，逐个产出增量文本片段。

        每次迭代返回一个 delta 字符串（可能为空则跳过）；调用方可用
        ``"".join(iterator)`` 得到完整响应。

        Args:
            messages: 对话消息列表。
            temperature: 采样温度，默认 0。
            response_format: 可选的响应格式约束。
            max_tokens: 可选的输出上限，空响应回退时保留原请求预算。
            timeout: 可选的单次请求超时秒数。

        Yields:
            每个非空增量文本片段（str）。

        Raises:
            RuntimeError: 模型不支持 reasoning_effort。
        """
        call_id = new_ulid()
        started = perf_counter()
        timing = _StreamTiming(call_id=call_id, model=self._model, started=started)
        log_llm_event("llm_stream_started", call_id=call_id, model=self._model,
            **_prompt_metrics(messages))
        try:
            stream = _iter_with_call_id(self._completion(
                **_build_stream_request(
                    model=self._model,
                    provider=self._provider,
                    messages=_dump_messages(messages),
                    api_base=self._base_url,
                    api_key=self._api_key,
                    temperature=temperature,
                    response_format=response_format,
                    reasoning_effort=self._reasoning_effort,
                    max_tokens=max_tokens,
                    timeout=timeout,
                ),
                stream=True,
            ), call_id, model=self._model, started=started)
        except Exception as error:
            log_llm_event("llm_stream_open_failed", call_id=call_id, model=self._model,
                error_type=type(error).__name__, **_rate_limit_diagnostics(error))
            if _is_unsupported_reasoning_effort_error(error):
                raise RuntimeError("此模型不支持思考强度。") from error
            raise
        in_think_block = False
        final_usage = {}
        finish_reason = None
        with closing(stream):
            for chunk in stream:
                final_usage = _extract_usage(chunk) or final_usage
                finish_reason = _extract_finish_reason(chunk) or finish_reason
                reasoning_delta, content_delta = _extract_stream_deltas(chunk)
                timing.observe(reasoning_delta, content_delta)
                if reasoning_delta:
                    if not in_think_block:
                        yield "<think>"
                        in_think_block = True
                    yield reasoning_delta
                if content_delta:
                    if in_think_block:
                        yield "</think>"
                        in_think_block = False
                    yield content_delta
        if in_think_block:
            yield "</think>"
        if final_usage:
            self._record_usage(final_usage)
        _require_complete_output(finish_reason, call_id=call_id, model=self._model)
        log_llm_event("llm_stream_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3),
            finish_reason=finish_reason,
            **timing.metrics(),
            prompt_tokens=final_usage.get("prompt_tokens"),
            completion_tokens=final_usage.get("completion_tokens"))

    def stream_text_with_metadata(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float = 0,
        response_format: dict[str, Any] | type[BaseModel] | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[ChatCompletionStreamChunk]:
        """同步流式补全，产出带 token 用量元数据的 ``ChatCompletionStreamChunk``。

        与 ``stream_text`` 的区别在于：会开启 ``stream_options={"include_usage": True}``
        并从流中提取 ``usage`` 信息，在流的末尾追加一个仅含 usage 的 chunk。

        Args:
            messages: 对话消息列表。
            temperature: 采样温度，默认 0。
            response_format: 可选的响应格式约束。
            max_tokens: 可选的输出上限。
            timeout: 可选的单次请求超时秒数。

        Yields:
            ``ChatCompletionStreamChunk`` 对象：文本增量块或末尾的 usage 块。

        Raises:
            RuntimeError: 模型不支持 reasoning_effort。
        """
        call_id = new_ulid()
        started = perf_counter()
        timing = _StreamTiming(call_id=call_id, model=self._model, started=started)
        log_llm_event("llm_stream_started", call_id=call_id, model=self._model,
            structured=response_format is not None, **_prompt_metrics(messages))
        try:
            stream = _iter_with_call_id(self._completion(
                **_build_stream_request(
                    model=self._model,
                    provider=self._provider,
                    messages=_dump_messages(messages),
                    api_base=self._base_url,
                    api_key=self._api_key,
                    temperature=temperature,
                    response_format=response_format,
                    reasoning_effort=self._reasoning_effort,
                    max_tokens=max_tokens,
                    timeout=timeout,
                ),
                stream=True,
                stream_options={"include_usage": True},
            ), call_id, model=self._model, started=started)
        except Exception as error:
            log_llm_event("llm_stream_open_failed", call_id=call_id, model=self._model,
                error_type=type(error).__name__, **_rate_limit_diagnostics(error))
            if _is_unsupported_reasoning_effort_error(error):
                raise RuntimeError("此模型不支持思考强度。") from error
            raise
        final_usage: dict[str, int] = {}
        in_think_block = False
        finish_reason = None
        with closing(stream):
            for chunk in stream:
                finish_reason = _extract_finish_reason(chunk) or finish_reason
                reasoning_delta, delta = _extract_stream_deltas(chunk)
                usage = _extract_usage(chunk)
                if usage:
                    final_usage = usage
                timing.observe(reasoning_delta, delta)
                if reasoning_delta:
                    if not in_think_block:
                        yield ChatCompletionStreamChunk(delta="<think>")
                        in_think_block = True
                    yield ChatCompletionStreamChunk(delta=reasoning_delta)
                if delta:
                    if in_think_block:
                        yield ChatCompletionStreamChunk(delta="</think>")
                        in_think_block = False
                    yield ChatCompletionStreamChunk(delta=delta)
        if in_think_block:
            yield ChatCompletionStreamChunk(delta="</think>")
        if final_usage:
            self._record_usage(final_usage)
        _require_complete_output(finish_reason, call_id=call_id, model=self._model)
        if final_usage:
            yield ChatCompletionStreamChunk(usage=final_usage)
        log_llm_event("llm_stream_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3),
            finish_reason=finish_reason,
            **timing.metrics(),
            prompt_tokens=final_usage.get("prompt_tokens"),
            completion_tokens=final_usage.get("completion_tokens"))

    def test_connection(self) -> str:
        """发送一条极简 prompt 以验证 LLM 连接是否畅通。

        发送 ``"Reply with exactly: ok"`` 并要求模型回复 ``ok``；
        单次请求超时为 45 秒；推理模型预留 2048 tokens，其他模型预留 64。

        Returns:
            模型返回的文本（预期为 ``"ok"``）。

        Raises:
            RuntimeError: LLM 连接失败或返回异常。
        """
        return self.complete_text(
            [{"role": "user", "content": "Reply with exactly: ok"}],
            temperature=0,
            max_tokens=2048 if self._reasoning_effort is not None else 64,
            timeout=45,
        )

    def _record_usage(self, usage: dict[str, int]) -> None:
        if self._usage_recorder is None or self._usage_category is None or not usage:
            return
        prompt_tokens = usage.get("prompt_tokens")
        completion_tokens = usage.get("completion_tokens")
        total_tokens = usage.get("total_tokens")
        if prompt_tokens is None or completion_tokens is None or total_tokens is None:
            return
        self._usage_recorder.record(
            LlmUsageRecord(
                created_at=datetime.now(timezone.utc),
                category=self._usage_category,
                provider=self._provider,
                base_url=self._base_url,
                model=self._model,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
            )
        )

    async def astream_text(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float = 0,
        response_format: dict[str, Any] | type[BaseModel] | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ):
        """异步流式补全，逐个产出增量文本片段。

        与 ``stream_text`` 语义一致但使用 async 迭代；适合在 asyncio
        协程中配合 ``async for`` 使用。

        Args:
            messages: 对话消息列表。
            temperature: 采样温度，默认 0。
            response_format: 可选的响应格式约束。
            max_tokens: 可选的输出上限，空响应回退时保留原请求预算。
            timeout: 可选的单次请求超时秒数。

        Yields:
            每个非空增量文本片段（str）。

        Raises:
            RuntimeError: 模型不支持 reasoning_effort。
        """
        call_id = new_ulid()
        started = perf_counter()
        timing = _StreamTiming(call_id=call_id, model=self._model, started=started)
        log_llm_event("llm_stream_started", call_id=call_id, model=self._model,
            structured=response_format is not None, **_prompt_metrics(messages))
        try:
            stream = await self._acompletion(
                **_build_stream_request(
                    model=self._model,
                    provider=self._provider,
                    messages=_dump_messages(messages),
                    api_base=self._base_url,
                    api_key=self._api_key,
                    temperature=temperature,
                    response_format=response_format,
                    reasoning_effort=self._reasoning_effort,
                    max_tokens=max_tokens,
                    timeout=timeout,
                ),
                stream=True,
            )
        except Exception as error:
            log_llm_event("llm_stream_open_failed", call_id=call_id, model=self._model,
                error_type=type(error).__name__, **_rate_limit_diagnostics(error))
            if _is_unsupported_reasoning_effort_error(error):
                raise RuntimeError("此模型不支持思考强度。") from error
            raise
        in_think_block = False
        final_usage = {}
        finish_reason = None
        async with aclosing(_aiter_with_call_id(stream, call_id, model=self._model, started=started)) as observed_stream:
            async for chunk in observed_stream:
                final_usage = _extract_usage(chunk) or final_usage
                finish_reason = _extract_finish_reason(chunk) or finish_reason
                reasoning_delta, content_delta = _extract_stream_deltas(chunk)
                timing.observe(reasoning_delta, content_delta)
                if reasoning_delta:
                    if not in_think_block:
                        yield "<think>"
                        in_think_block = True
                    yield reasoning_delta
                if content_delta:
                    if in_think_block:
                        yield "</think>"
                        in_think_block = False
                    yield content_delta
        if in_think_block:
            yield "</think>"
        if final_usage:
            self._record_usage(final_usage)
        _require_complete_output(finish_reason, call_id=call_id, model=self._model)
        log_llm_event("llm_stream_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3),
            finish_reason=finish_reason,
            **timing.metrics(),
            prompt_tokens=final_usage.get("prompt_tokens"),
            completion_tokens=final_usage.get("completion_tokens"))

    def complete_structured(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        response_model: type[StructuredResponseT],
        temperature: float = 0,
        retries: int = 2,
        timeout: float | None = None,
        request_validator: StructuredRequestValidator | None = None,
    ) -> StructuredResponseT:
        """同步结构化输出：要求 LLM 返回符合 Pydantic schema 的对象。

        核心流程：
        1. 构建三级降级模式列表（json_schema → json_object → prompt）；
        2. 逐个模式尝试调用 LLM，成功则缓存该模式供后续使用；
        3. 对返回文本调用 ``validate_json_response`` 做 Pydantic 校验；
        4. 校验失败则在下一轮重试的消息中追加校验错误信息。

        Args:
            messages: 对话消息列表。
            response_model: 期望的 Pydantic 模型类。
            temperature: 采样温度，默认 0。
            retries: 首次请求后的最大校验重试次数，默认 2 次（共 3 轮）。
            request_validator: 每次实际格式请求发送前校验完整消息与响应格式，包括重试。

        Returns:
            通过校验的 Pydantic 模型实例。

        Raises:
            RuntimeError: 所有 response_format 模式均不可用，或重试耗尽
                后仍校验失败（错误消息不包含模型原始输出）。
        """
        validation_error: str | None = None
        last_raw_text = ""

        for attempt_index in range(retries + 1):
            modes = _build_structured_request_modes(
                cache_key=self._structured_mode_cache_key,
                messages=messages,
                response_model=response_model,
                validation_error=validation_error,
            )
            mode_errors: list[str] = []
            transport_validation_error: ValueError | ValidationError | None = None
            for mode_name, structured_messages, response_format in modes:
                if request_validator is not None:
                    request_validator(structured_messages, response_format)
                log_llm_event("structured_round_started", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1, mode=mode_name)
                try:
                    last_raw_text = self.complete_text(
                        structured_messages,
                        temperature=temperature,
                        response_format=response_format,
                        _structured_response_model=response_model,
                        **({"timeout": timeout} if timeout is not None else {}),
                    )
                    _remember_structured_mode(self._structured_mode_cache_key, mode_name)
                    break
                except _StructuredResultInvalid as error:
                    last_raw_text = error.raw_text
                    transport_validation_error = error.validation_error
                    log_llm_event(
                        "structured_validation_failed",
                        model=self._model,
                        response_model=response_model.__name__,
                        round=attempt_index + 1,
                        mode=mode_name,
                        error_type=type(error.validation_error).__name__,
                        error_count=(
                            error.validation_error.error_count()
                            if isinstance(error.validation_error, ValidationError)
                            else 1
                        ),
                        action="regenerate" if attempt_index < retries else "fail",
                    )
                    break
                except Exception as error:
                    log_llm_event("structured_mode_failed", model=self._model,
                        response_model=response_model.__name__, round=attempt_index + 1,
                        mode=mode_name, error_type=type(error).__name__,
                        action="try_next_format" if _is_response_format_error(error) and response_format is not None else "fail")
                    if not _is_response_format_error(error) or response_format is None:
                        raise
                    mode_errors.append(str(error))
            else:
                raise RuntimeError(
                    "LiteLLM 结构化请求失败: 所有 response_format 模式均不可用。"
                    f"{'; '.join(mode_errors)}"
                )
            if transport_validation_error is not None:
                validation_error = describe_validation_error(transport_validation_error)
                if attempt_index == retries:
                    raise StructuredOutputValidationError(
                        "模型返回的结构化内容未通过校验，未发布结果。"
                    ) from ValueError("结构化输出校验失败。")
                continue
            try:
                validated = validate_json_response(
                    raw_text=last_raw_text,
                    response_model=response_model,
                )
                log_llm_event("structured_validation_passed", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1)
                return validated  # type: ignore[return-value]
            except (ValueError, ValidationError) as error:
                log_llm_event("structured_validation_failed", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1,
                    error_type=type(error).__name__,
                    error_count=error.error_count() if isinstance(error, ValidationError) else 1,
                    action="fail" if attempt_index == retries else "regenerate")
                validation_error = describe_validation_error(error)
            if attempt_index == retries:
                raise StructuredOutputValidationError(
                    "模型返回的结构化内容未通过校验，未发布结果。"
                ) from ValueError("结构化输出校验失败。")

        raise RuntimeError("LiteLLM 结构化请求失败: 未知错误。")

    async def _acomplete_structured_stream(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        temperature: float,
        response_format: dict[str, Any] | type[BaseModel] | None,
        response_model: type[BaseModel],
        timeout: float | None,
        first_chunk_timeout: float | None,
        first_content_timeout: float | None,
        stream_phase_callback: StructuredStreamPhaseCallback | None,
        state: _StructuredStreamState,
    ) -> str:
        """Buffer only message content until explicit stop and clean EOF.

        A failed or interrupted stream is never parsed, repaired or silently
        repeated using non-streaming transport. Reasoning is timed, not retained.
        """
        call_id = new_ulid()
        started = perf_counter()
        timing = _StreamTiming(call_id=call_id, model=self._model, started=started)
        request_timeout = timeout if timeout is not None else _STRUCTURED_STREAM_TIMEOUT_SECONDS
        initial_response_timeout = (
            first_chunk_timeout
            if first_chunk_timeout is not None
            else _STRUCTURED_STREAM_FIRST_CHUNK_TIMEOUT_SECONDS
        )
        initial_content_timeout = (
            first_content_timeout
            if first_content_timeout is not None
            else _STRUCTURED_STREAM_FIRST_CONTENT_TIMEOUT_SECONDS
        )
        if (
            not math.isfinite(initial_response_timeout)
            or initial_response_timeout <= 0
        ):
            raise ValueError("first_chunk_timeout must be finite and positive")
        if (
            not math.isfinite(initial_content_timeout)
            or initial_content_timeout <= 0
        ):
            raise ValueError("first_content_timeout must be finite and positive")
        initial_response_timeout = min(request_timeout, initial_response_timeout)
        initial_content_timeout = min(request_timeout, initial_content_timeout)
        content: list[str] = []
        final_usage: dict[str, int] = {}
        pending_usages: list[dict[str, int]] = []
        finish_reason = None
        failed = False
        reasoning_phase_reported = False
        content_phase_reported = False
        first_admitted_at: float | None = None
        content_deadline_at: float | None = None
        transport_generation = request_transport_generation()

        async def finalize_terminal(
            raw_text: str,
            terminal_reason: str | None,
            terminal_usage: dict[str, int],
        ) -> None:
            """Finish inside the admission slot, before a success tick is issued."""
            state.terminal_callback_used = True
            if pending_usages:
                # Clear before attempting writes: a ledger error must not be
                # retried from the outer finally and duplicate an earlier
                # usage-only stream that was reconnected successfully.
                usages = tuple(pending_usages)
                pending_usages.clear()
                for usage in usages:
                    self._record_usage(usage)
            # A usage recorder may synchronously cancel the task when its durable
            # write fails. Let that cancellation become observable before parsing
            # or schema repair turns the response into a "success".
            await asyncio.sleep(0)
            check_llm_cancellation()
            if terminal_reason != "stop":
                raise LLMStreamIncompleteError(retryable=terminal_reason is None)
            if not raw_text:
                error = ValueError("模型返回了空正文。")
                raise _StructuredResultInvalid(raw_text, error) from error
            try:
                state.validated_result = validate_json_response(
                    raw_text=raw_text,
                    response_model=response_model,
                )
            except (ValueError, ValidationError) as error:
                raise _StructuredResultInvalid(raw_text, error) from error

        def report_stream_phase(phase: StructuredStreamPhase) -> None:
            if stream_phase_callback is None:
                return
            try:
                # Phase-only telemetry is deliberately content-free. A
                # consumer cannot inspect or leak a reasoning/content token.
                stream_phase_callback(phase)
            except Exception as error:
                log_llm_event(
                    "llm_stream_phase_callback_failed",
                    call_id=call_id,
                    model=self._model,
                    phase=phase,
                    error_type=type(error).__name__,
                )

        log_llm_event("llm_stream_started", call_id=call_id, model=self._model,
            structured=True, reasoning_effort=self._reasoning_effort, **_prompt_metrics(messages))
        try:
            async with asyncio.timeout(None) as deadline:
                def start_transport_timeout() -> None:
                    nonlocal first_admitted_at, transport_generation
                    now = asyncio.get_running_loop().time()
                    generation = request_transport_generation()
                    if (
                        first_admitted_at is None
                        or generation != transport_generation
                    ):
                        first_admitted_at = now
                        transport_generation = generation
                    # Empty usage/keepalive chunks release and reacquire the
                    # local slot for every read. They are not new transport
                    # attempts, so they must not restart the first-chunk
                    # watchdog. A genuinely new provider request is created
                    # with a fresh state and therefore gets a fresh budget.
                    deadline.reschedule(
                        first_admitted_at
                        + (request_timeout if state.received else initial_response_timeout)
                    )

                def clear_transport_timeout() -> None:
                    # Provider reads keep their lease until EOF. A released
                    # heartbeat read is resumed by on_admitted below without
                    # extending its original budget.
                    return None

                def pause_transport_timeout() -> None:
                    # Local model admission can be slow when a provider changes
                    # capacity. Queue time is not provider silence and must not
                    # consume the first-chunk/first-content watchdog.
                    deadline.reschedule(None)

                def promote_after_first_chunk(reasoning: str, content_delta: str) -> None:
                    nonlocal content_deadline_at
                    state.received = True
                    if first_admitted_at is not None:
                        total_deadline = first_admitted_at + request_timeout
                        if content_delta.strip():
                            state.content_received = True
                            deadline.reschedule(total_deadline)
                        elif reasoning.strip():
                            if content_deadline_at is None:
                                content_deadline_at = (
                                    asyncio.get_running_loop().time()
                                    + initial_content_timeout
                                )
                            deadline.reschedule(min(total_deadline, content_deadline_at))
                        else:
                            # A terminal/tool signal is handled immediately.
                            deadline.reschedule(total_deadline)

                def promote_after_content() -> None:
                    state.content_received = True
                    if first_admitted_at is not None:
                        deadline.reschedule(first_admitted_at + request_timeout)

                with _active_llm_call(call_id):
                    provider_stream = await self._acompletion(
                        **_build_stream_request(
                            model=self._model, provider=self._provider, messages=_dump_messages(messages),
                            api_base=self._base_url, api_key=self._api_key, temperature=temperature,
                            response_format=response_format, reasoning_effort=self._reasoning_effort,
                            timeout=request_timeout,
                        ),
                        stream=True,
                        stream_options={"include_usage": True},
                        structured_response_model=response_model,
                        structured_terminal_callback=finalize_terminal,
                    )
                async with aclosing(_aiter_with_call_id(
                    provider_stream, call_id, model=self._model, started=started,
                    on_wait=pause_transport_timeout, on_admitted=start_transport_timeout,
                    on_released=clear_transport_timeout,
                )) as observed:
                    async for chunk in observed:
                        usage = _extract_usage(chunk)
                        if usage:
                            final_usage = usage
                            pending_usages.append(dict(usage))
                        choices = _lookup(chunk, "choices")
                        if not isinstance(choices, Sequence) or not choices:
                            continue
                        choice = choices[0]
                        delta = _lookup(choice, "delta")
                        tool_call = _lookup(delta, "tool_calls") or _lookup(delta, "function_call")
                        reasoning = _lookup(delta, "reasoning_content")
                        reasoning = reasoning if isinstance(reasoning, str) else ""
                        raw_content = _lookup(delta, "content")
                        if isinstance(raw_content, str):
                            content_delta = raw_content
                        elif isinstance(raw_content, Sequence):
                            content_delta = "".join(_extract_text_part(item) for item in raw_content)
                        else:
                            content_delta = ""
                        reason = _extract_finish_reason(chunk)
                        first_provider_chunk = not state.received and (
                            reasoning.strip()
                            or content_delta.strip()
                            or reason is not None
                            or tool_call
                        )
                        if first_provider_chunk:
                            promote_after_first_chunk(reasoning, content_delta)
                        elif content_delta.strip() and not state.content_received:
                            promote_after_content()
                        if tool_call:
                            raise LLMStreamIncompleteError(retryable=False)
                        timing.observe(reasoning, content_delta)
                        if reasoning.strip() and not reasoning_phase_reported:
                            report_stream_phase("first_reasoning")
                            reasoning_phase_reported = True
                        if content_delta.strip() and not content_phase_reported:
                            report_stream_phase("first_content")
                            content_phase_reported = True
                        # A stop marker ends the message, while usage may follow.
                        # New answer/reasoning tokens after it are not a valid tail.
                        if finish_reason is not None and (reasoning or content_delta):
                            raise LLMStreamIncompleteError(retryable=False)
                        if content_delta:
                            content.append(content_delta)
                        if reason is not None:
                            _require_complete_output(reason, call_id=call_id, model=self._model)
                            if reason != "stop":
                                raise LLMStreamIncompleteError(retryable=False)
                            finish_reason = reason
            check_llm_cancellation()
            if finish_reason != "stop":
                raise LLMStreamIncompleteError()
        except asyncio.CancelledError:
            failed = True
            log_llm_event("llm_stream_cancelled", call_id=call_id, model=self._model,
                elapsed_seconds=round(perf_counter() - started, 3), error_type="CancelledError")
            raise
        except RequestLimitTimeout:
            # Waiting for a local model slot is not an upstream silent stream.
            # Preserve the queue/requeue semantics so callers can distinguish
            # capacity pressure from a connected provider that never responded.
            failed = True
            raise
        except TimeoutError as error:
            failed = True
            if not deadline.expired():
                # A provider transport can raise TimeoutError itself. Preserve
                # that exact error and its retry metadata. Only a deadline
                # created by this watchdog may be reclassified.
                log_llm_event("llm_stream_provider_timeout", call_id=call_id, model=self._model,
                    elapsed_seconds=round(perf_counter() - started, 3),
                    error_type=type(error).__name__)
                raise
            if not state.received:
                log_llm_event("llm_first_chunk_timeout", call_id=call_id, model=self._model,
                    elapsed_seconds=round(perf_counter() - started, 3),
                    first_chunk_timeout=initial_response_timeout,
                    error_type=type(error).__name__)
                raise LLMFirstChunkTimeoutError(
                    f"模型连接已建立，但 {initial_response_timeout:g} 秒内没有返回有效内容。"
                ) from error
            if not state.content_received:
                log_llm_event("llm_first_content_timeout", call_id=call_id, model=self._model,
                    elapsed_seconds=round(perf_counter() - started, 3),
                    first_content_timeout=initial_content_timeout,
                    has_reasoning=timing.first_reasoning_ms is not None,
                    **timing.metrics(), error_type=type(error).__name__)
                raise LLMFirstContentTimeoutError(
                    f"模型已开始思考，但 {initial_content_timeout:g} 秒内没有返回正文。"
                ) from error
            log_llm_event("llm_stream_timeout", call_id=call_id, model=self._model,
                elapsed_seconds=round(perf_counter() - started, 3),
                total_timeout=request_timeout, error_type=type(error).__name__)
            raise
        except Exception as error:
            failed = True
            if not state.received:
                log_llm_event("llm_stream_open_failed", call_id=call_id, model=self._model,
                    error_type=type(error).__name__, **_rate_limit_diagnostics(error))
                if _is_unsupported_reasoning_effort_error(error):
                    raise RuntimeError("此模型不支持思考强度。") from error
            elif isinstance(error, (TimeoutError, LLMStreamIncompleteError, LLMOutputTruncatedError)):
                log_llm_event("llm_stream_failed", call_id=call_id, model=self._model,
                    elapsed_seconds=round(perf_counter() - started, 3), error_type=type(error).__name__)
            raise
        finally:
            if pending_usages and not state.terminal_callback_used:
                usages = tuple(pending_usages)
                pending_usages.clear()
                if failed:
                    for usage in usages:
                        try:
                            self._record_usage(usage)
                        except Exception:
                            log_llm_event(
                                "llm_usage_record_failed",
                                call_id=call_id,
                                model=self._model,
                            )
                else:
                    for usage in usages:
                        self._record_usage(usage)
        await asyncio.sleep(0)
        check_llm_cancellation()
        log_llm_event("llm_stream_completed", call_id=call_id, model=self._model,
            elapsed_seconds=round(perf_counter() - started, 3), finish_reason=finish_reason,
            **timing.metrics(), prompt_tokens=final_usage.get("prompt_tokens"),
            completion_tokens=final_usage.get("completion_tokens"))
        return "".join(content).strip()

    async def acomplete_structured(
        self,
        messages: Sequence[dict[str, Any]],
        *,
        response_model: type[StructuredResponseT],
        temperature: float = 0,
        retries: int = 2,
        timeout: float | None = None,
        first_chunk_timeout: float | None = None,
        first_content_timeout: float | None = None,
        stream_phase_callback: StructuredStreamPhaseCallback | None = None,
        request_validator: StructuredRequestValidator | None = None,
        stream: bool = False,
    ) -> StructuredResponseT:
        """异步结构化输出：要求 LLM 返回符合 Pydantic schema 的对象。

        与 ``complete_structured`` 语义一致，但使用 ``acomplete_text``
        做底层 LLM 调用；适合在 asyncio 协程中并发使用。

        Args:
            messages: 对话消息列表。
            response_model: 期望的 Pydantic 模型类。
            temperature: 采样温度，默认 0。
            retries: 首次请求后的最大校验重试次数，默认 2 次。
            timeout: 请求超时秒数，透传给 litellm；流式调用在请求获准发送后开始计时。
            first_chunk_timeout: 流式调用收到第一个上游片段的最大等待秒数。收到
                任一片段后恢复为 ``timeout`` 的完整预算；默认 180 秒，且不超过
                ``timeout``。
            first_content_timeout: 流式调用收到 reasoning 后，等待正文首个
                非空片段的独立上限；默认 360 秒，且不超过 ``timeout``。该
                上限不会因后续空心跳或重复 reasoning 延长。
            stream_phase_callback: 可选的只读进度回调，只在本次流首次收到
                reasoning 或正文时各通知一次；不携带 reasoning、正文或凭据。
            request_validator: 每次实际格式请求发送前校验完整消息与响应格式，包括重试。
            stream: 可选的结构化流式传输。只收集正文，须显式 stop 与正常
                EOF 后才校验；每次流请求默认总上限 600 秒，不改变重试轮数。

        Returns:
            通过校验的 Pydantic 模型实例。

        Raises:
            RuntimeError: 所有 response_format 模式均不可用，或重试耗尽
                后仍校验失败。
        """
        validation_error: str | None = None
        last_raw_text = ""

        for attempt_index in range(retries + 1):
            modes = _build_structured_request_modes(
                cache_key=self._structured_mode_cache_key,
                messages=messages,
                response_model=response_model,
                validation_error=validation_error,
            )
            mode_errors: list[str] = []
            validated_from_transport: BaseModel | None = None
            transport_validation_error: ValueError | ValidationError | None = None
            for mode_name, structured_messages, response_format in modes:
                if stream:
                    await asyncio.sleep(0)
                    check_llm_cancellation()
                if request_validator is not None:
                    request_validator(structured_messages, response_format)
                log_llm_event("structured_round_started", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1, mode=mode_name)
                stream_state = _StructuredStreamState()
                try:
                    if stream:
                        last_raw_text = await self._acomplete_structured_stream(
                            structured_messages, temperature=temperature, response_format=response_format,
                            response_model=response_model, timeout=timeout,
                            first_chunk_timeout=first_chunk_timeout,
                            first_content_timeout=first_content_timeout,
                            stream_phase_callback=stream_phase_callback,
                            state=stream_state,
                        )
                        validated_from_transport = stream_state.validated_result
                    else:
                        last_raw_text = await self.acomplete_text(
                            structured_messages,
                            temperature=temperature,
                            response_format=response_format,
                            _structured_response_model=response_model,
                            timeout=timeout,
                        )
                    _remember_structured_mode(self._structured_mode_cache_key, mode_name)
                    break
                except _StructuredResultInvalid as error:
                    # The provider ended normally, but the complete response did
                    # not match the requested schema. Reuse the normal repair
                    # loop while leaving local admission without a success tick.
                    last_raw_text = error.raw_text
                    transport_validation_error = error.validation_error
                    log_llm_event(
                        "structured_validation_failed", model=self._model,
                        response_model=response_model.__name__, round=attempt_index + 1,
                        mode=mode_name, error_type=type(error.validation_error).__name__,
                        error_count=(
                            error.validation_error.error_count()
                            if isinstance(error.validation_error, ValidationError)
                            else 1
                        ),
                        action="regenerate" if attempt_index < retries else "fail",
                    )
                    break
                except Exception as error:
                    can_fallback = not stream_state.received and _is_response_format_error(error) and response_format is not None
                    log_llm_event("structured_mode_failed", model=self._model,
                        response_model=response_model.__name__, round=attempt_index + 1,
                        mode=mode_name, error_type=type(error).__name__,
                        action="try_next_format" if can_fallback else "fail")
                    if not can_fallback:
                        raise
                    mode_errors.append(str(error))
            else:
                raise RuntimeError(
                    "LiteLLM 结构化请求失败: 所有 response_format 模式均不可用。"
                    f"{'; '.join(mode_errors)}"
                )
            if validated_from_transport is not None:
                log_llm_event("structured_validation_passed", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1)
                return validated_from_transport  # type: ignore[return-value]
            if transport_validation_error is not None:
                validation_error = describe_validation_error(transport_validation_error)
                if attempt_index == retries:
                    raise StructuredOutputValidationError(
                        "模型返回的结构化内容未通过校验，未发布结果。"
                    ) from ValueError("结构化输出校验失败。")
                continue
            try:
                validated = validate_json_response(
                    raw_text=last_raw_text,
                    response_model=response_model,
                )
                log_llm_event("structured_validation_passed", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1)
                return validated  # type: ignore[return-value]
            except (ValueError, ValidationError) as error:
                log_llm_event("structured_validation_failed", model=self._model,
                    response_model=response_model.__name__, round=attempt_index + 1,
                    error_type=type(error).__name__,
                    error_count=error.error_count() if isinstance(error, ValidationError) else 1,
                    action="fail" if attempt_index == retries else "regenerate")
                validation_error = describe_validation_error(error)
            if attempt_index == retries:
                raise StructuredOutputValidationError(
                    "模型返回的结构化内容未通过校验，未发布结果。"
                ) from ValueError("结构化输出校验失败。")

        raise RuntimeError("LiteLLM 结构化请求失败: 未知错误。")


def _load_litellm_completion() -> CompletionFn:
    """尝试导入 ``litellm.completion``，失败时抛出中文 RuntimeError。

    Returns:
        ``litellm.completion`` 函数引用。

    Raises:
        RuntimeError: litellm 包未安装。
    """
    try:
        from litellm import completion
    except ModuleNotFoundError as error:
        raise RuntimeError("缺少 litellm 依赖，无法调用模型。") from error
    return completion


def _load_litellm_acompletion() -> AsyncCompletionFn:
    """尝试导入 ``litellm.acompletion``（异步版本），失败时抛出中文 RuntimeError。

    Returns:
        ``litellm.acompletion`` 函数引用。

    Raises:
        RuntimeError: litellm 包未安装。
    """
    try:
        from litellm import acompletion
    except ModuleNotFoundError as error:
        raise RuntimeError("缺少 litellm 依赖，无法调用模型。") from error
    return acompletion


def _allows_empty_api_key(provider: str) -> bool:
    return provider.strip().lower() == "ollama"


def _dump_messages(messages: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """将消息序列浅拷贝为普通 list，供 litellm 参数化使用。

    Args:
        messages: 对话消息序列。

    Returns:
        浅拷贝后的消息列表。
    """
    return [dict(message) for message in messages]


def _prompt_metrics(messages: Sequence[dict[str, Any]]) -> dict[str, int]:
    """Report prompt size without writing prompt content to logs."""
    serialized = json.dumps(list(messages), ensure_ascii=False, separators=(",", ":"))
    return {
        "message_count": len(messages),
        "prompt_bytes": len(serialized.encode("utf-8")),
    }


@contextmanager
def _active_llm_call(call_id: str):
    """Expose the logical call id to the shared retry wrapper."""
    token = _ACTIVE_CALL_ID.set(call_id)
    try:
        yield
    finally:
        _ACTIVE_CALL_ID.reset(token)


@contextmanager
def capture_llm_progress(sink: LLMProgressSink):
    """Route safe LLM lifecycle progress to the caller without exposing content."""
    token = _PROGRESS_SINK.set(sink)
    try:
        yield
    finally:
        _PROGRESS_SINK.reset(token)


@contextmanager
def bind_llm_cancellation(cancelled: Event):
    token = _CANCELLATION_EVENT.set(cancelled)
    try:
        yield
    finally:
        _CANCELLATION_EVENT.reset(token)


def check_llm_cancellation() -> None:
    cancelled = _CANCELLATION_EVENT.get()
    if cancelled is not None and cancelled.is_set():
        raise LLMRequestCancelled("对话已取消。")


def _wait_for_retry(wait_seconds: float) -> None:
    check_llm_cancellation()
    cancelled = _CANCELLATION_EVENT.get()
    if cancelled is None:
        time.sleep(wait_seconds)
    else:
        cancelled.wait(wait_seconds)
    check_llm_cancellation()


async def _wait_for_retry_async(wait_seconds: float) -> None:
    check_llm_cancellation()
    if _CANCELLATION_EVENT.get() is None:
        await asyncio.sleep(wait_seconds)
    else:
        deadline = time.monotonic() + wait_seconds
        while (remaining := deadline - time.monotonic()) > 0:
            await asyncio.sleep(min(remaining, 0.1))
            check_llm_cancellation()
    check_llm_cancellation()


def _emit_llm_progress(event_type: str, **payload: object) -> None:
    sink = _PROGRESS_SINK.get()
    if sink is None:
        return
    try:
        sink(event_type, payload)
    except Exception:
        log_llm_event("llm_progress_sink_failed", progress_event=event_type)


@contextmanager
def _observe_request_admission(call_id: str, model: str, *, on_wait=None, on_admitted=None,
                               on_released=None, on_lease=None):
    waiting_since: float | None = None
    failure: BaseException | None = None

    def waiting() -> None:
        nonlocal waiting_since
        if on_wait is not None:
            on_wait()
        waiting_since = perf_counter()
        log_llm_event("llm_queue_wait", call_id=call_id, model=model)
        _emit_llm_progress("llm_queue_wait", call_id=call_id)

    def admitted() -> None:
        nonlocal waiting_since
        if waiting_since is not None:
            duration_ms = round((perf_counter() - waiting_since) * 1000)
            waiting_since = None
            log_llm_event("llm_queue_ready", call_id=call_id, model=model, duration_ms=duration_ms)
            _emit_llm_progress("llm_queue_ready", call_id=call_id, duration_ms=duration_ms)
        if on_admitted is not None:
            on_admitted()

    try:
        try:
            with bind_request_admission(
                admitted,
                on_wait=waiting,
                on_released=on_released,
                on_lease=on_lease,
            ):
                yield
        except BaseException as error:
            failure = error
            raise
    finally:
        if waiting_since is not None:
            if isinstance(failure, LLMRequestCancelled):
                event = "llm_queue_cancelled"
            elif isinstance(failure, asyncio.CancelledError):
                # Library/task cleanup often uses CancelledError for technical
                # interruption. It is not evidence that the user cancelled.
                event = "llm_queue_interrupted"
            else:
                event = "llm_queue_requeued"
            log_llm_event(event, call_id=call_id, model=model)
            _emit_llm_progress(event, call_id=call_id)


class _CancellableAdmissionLease:
    """Release a local model slot even if a provider read thread is stuck."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._lease = None
        self._released = False

    def attach(self, lease) -> None:
        if lease is None:
            return
        release_now = False
        with self._lock:
            if self._released:
                release_now = True
            else:
                self._lease = lease
        if release_now:
            try:
                lease.release()
            except Exception:
                pass

    def release(self) -> None:
        with self._lock:
            self._released = True
            lease, self._lease = self._lease, None
        if lease is not None:
            try:
                lease.release()
            except Exception:
                log_llm_event("llm_cancelled_lease_release_failed")


def _close_blocked_sync_provider(iterator) -> None:
    """Best-effort close of the provider object beneath a blocked generator."""
    pending = [iterator]
    seen: set[int] = set()
    providers = []
    while pending and len(seen) < 32:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        frame = getattr(current, "gi_frame", None)
        if frame is None:
            continue
        for name in ("response", "result", "stream", "chunks", "source"):
            child = frame.f_locals.get(name)
            if child is None or child is current:
                continue
            if hasattr(child, "gi_frame"):
                pending.append(child)
                continue
            if hasattr(child, "close") and isinstance(
                child,
                (types.GeneratorType, types.AsyncGeneratorType),
            ) is False:
                providers.append(child)
    if not providers:
        return

    def close_provider() -> None:
        for provider in providers:
            try:
                provider.close()
            except Exception:
                pass

    closer = Thread(
        target=close_provider,
        name="llm-stream-close",
        daemon=True,
    )
    closer.start()
    closer.join(timeout=0.25)


def _iter_with_call_id(iterator, call_id: str, *, model: str, started: float):
    """Keep retry logs correlated with the caller while a stream is consumed."""
    cancellation = _CANCELLATION_EVENT.get()
    if cancellation is not None:
        lease = _CancellableAdmissionLease()
        yield from _iter_with_call_id_cancellable(
            iterator, call_id, model=model, started=started, cancellation=cancellation,
            lease=lease,
        )
        return
    opened = False
    try:
        while True:
            check_llm_cancellation()
            try:
                with _active_llm_call(call_id), _observe_request_admission(call_id, model):
                    chunk = next(iterator)
            except StopIteration:
                return
            opened = True
            check_llm_cancellation()
            yield chunk
    except Exception as error:
        _log_stream_failure(error, call_id=call_id, model=model, started=started, opened=opened)
        if not opened and _is_unsupported_reasoning_effort_error(error):
            raise RuntimeError("此模型不支持思考强度。") from error
        raise
    finally:
        if hasattr(iterator, "close"):
            iterator.close()


def _iter_with_call_id_cancellable(iterator, call_id: str, *, model: str,
                                   started: float, cancellation: Event, lease=None):
    """Consume a blocking sync stream without losing cancellation."""
    results: Queue[tuple[str, object]] = Queue(maxsize=1)
    stop = Event()
    allow_read = Event()
    allow_read.set()
    opened = False
    cancelled = False

    def consume() -> None:
        nonlocal opened
        while not stop.is_set():
            if not allow_read.wait(_CANCELLATION_POLL_SECONDS):
                continue
            allow_read.clear()
            try:
                with _active_llm_call(call_id), _observe_request_admission(
                    call_id,
                    model,
                    on_lease=lease.attach if lease is not None else None,
                ):
                    chunk = next(iterator)
                opened = True
                result = ("chunk", chunk)
            except StopIteration:
                result = ("stop", None)
            except BaseException as error:
                result = ("error", error)
            while not stop.is_set():
                try:
                    results.put(result, timeout=_CANCELLATION_POLL_SECONDS)
                    break
                except Exception:
                    continue
            if result[0] in {"stop", "error"}:
                return

    context = copy_context()
    worker = Thread(target=lambda: context.run(consume), name=f"llm-stream-{call_id[:8]}", daemon=True)
    worker.start()
    try:
        while True:
            if cancellation.is_set():
                cancelled = True
                raise LLMRequestCancelled("对话已取消。")
            try:
                kind, value = results.get(timeout=_CANCELLATION_POLL_SECONDS)
            except Empty:
                if not worker.is_alive():
                    raise RuntimeError("LLM stream worker stopped without a terminal result.")
                continue
            if kind == "stop":
                return
            if kind == "error":
                cancelled = isinstance(value, LLMRequestCancelled)
                raise value  # type: ignore[misc]
            if cancellation.is_set():
                cancelled = True
                raise LLMRequestCancelled("对话已取消。")
            yield value
            allow_read.set()
    except Exception as error:
        _log_stream_failure(error, call_id=call_id, model=model, started=started, opened=opened)
        if not opened and _is_unsupported_reasoning_effort_error(error):
            raise RuntimeError("此模型不支持思考强度。") from error
        raise
    finally:
        stop.set()
        if cancelled and lease is not None:
            lease.release()
        try:
            results.get_nowait()
        except Empty:
            pass
        if cancelled:
            _close_blocked_sync_provider(iterator)
        if hasattr(iterator, "close"):
            try:
                iterator.close()
            except Exception:
                pass
        worker.join(timeout=0.25)


async def _aiter_with_call_id(iterator, call_id: str, *, model: str, started: float,
                              on_wait=None, on_admitted=None, on_released=None):
    cancellation = _CANCELLATION_EVENT.get()
    if cancellation is not None:
        async for chunk in _aiter_with_call_id_cancellable(
            iterator,
            call_id,
            model=model,
            started=started,
            cancellation=cancellation,
            on_wait=on_wait,
            on_admitted=on_admitted,
            on_released=on_released,
        ):
            yield chunk
        return
    opened = False
    try:
        while True:
            check_llm_cancellation()
            try:
                with _active_llm_call(call_id), _observe_request_admission(
                    call_id, model, on_wait=on_wait, on_admitted=on_admitted,
                    on_released=on_released,
                ):
                    chunk = await anext(iterator)
            except StopAsyncIteration:
                return
            opened = True
            check_llm_cancellation()
            yield chunk
    except Exception as error:
        _log_stream_failure(error, call_id=call_id, model=model, started=started, opened=opened)
        if not opened and _is_unsupported_reasoning_effort_error(error):
            raise RuntimeError("此模型不支持思考强度。") from error
        raise
    finally:
        if hasattr(iterator, "aclose"):
            await iterator.aclose()


async def _aiter_with_call_id_cancellable(iterator, call_id: str, *, model: str,
        started: float, cancellation: Event, on_wait=None, on_admitted=None,
        on_released=None):
    """Keep all provider reads and cancellation cleanup in one asyncio context."""
    results: asyncio.Queue[tuple[str, object]] = asyncio.Queue(maxsize=1)
    opened = False

    async def consume() -> None:
        nonlocal opened
        try:
            while True:
                with _active_llm_call(call_id), _observe_request_admission(
                    call_id, model, on_wait=on_wait, on_admitted=on_admitted,
                    on_released=on_released,
                ):
                    chunk = await anext(iterator)
                opened = True
                await results.put(("chunk", chunk))
        except StopAsyncIteration:
            await results.put(("stop", None))
        except BaseException as error:
            await results.put(("error", error))
        finally:
            if hasattr(iterator, "aclose"):
                await iterator.aclose()

    reader = asyncio.create_task(consume())
    monitor = asyncio.create_task(_wait_for_cancellation(cancellation))
    try:
        while True:
            check_llm_cancellation()
            get_result = asyncio.create_task(results.get())
            done, _pending = await asyncio.wait(
                (get_result, monitor), return_when=asyncio.FIRST_COMPLETED,
            )
            if monitor in done:
                get_result.cancel()
                await asyncio.gather(get_result, return_exceptions=True)
                raise LLMRequestCancelled("对话已取消。")
            kind, value = get_result.result()
            if kind == "stop":
                return
            if kind == "error":
                raise value  # type: ignore[misc]
            check_llm_cancellation()
            yield value
    except Exception as error:
        _log_stream_failure(error, call_id=call_id, model=model, started=started, opened=opened)
        if not opened and _is_unsupported_reasoning_effort_error(error):
            raise RuntimeError("此模型不支持思考强度。") from error
        raise
    finally:
        monitor.cancel()
        reader.cancel()
        await asyncio.gather(monitor, reader, return_exceptions=True)


async def _wait_for_cancellation(cancellation: Event) -> None:
    while not cancellation.is_set():
        await asyncio.sleep(_CANCELLATION_POLL_SECONDS)


def _log_stream_failure(error: Exception, *, call_id: str, model: str, started: float, opened: bool) -> None:
    event = "llm_stream_cancelled" if isinstance(error, LLMRequestCancelled) else (
        "llm_stream_failed" if opened else "llm_stream_open_failed"
    )
    log_llm_event(event, call_id=call_id, model=model,
        elapsed_seconds=round(perf_counter() - started, 3),
        error_type=type(error).__name__, **_rate_limit_diagnostics(error))


def _retrying_completion(call: CompletionFn) -> CompletionFn:
    """Disable SDK-hidden retries and apply one observable retry policy."""
    def invoke(**kwargs):
        structured_response_model = kwargs.pop("structured_response_model", None)
        if structured_response_model is not None and not isinstance(structured_response_model, type):
            raise TypeError("structured_response_model must be a Pydantic model class.")
        structured_response_finalizer = kwargs.pop("structured_response_finalizer", None)
        if structured_response_finalizer is not None and not callable(structured_response_finalizer):
            raise TypeError("structured_response_finalizer must be callable.")
        return _call_with_retries(
            call,
            kwargs,
            structured_response_model=structured_response_model,
            structured_response_finalizer=structured_response_finalizer,
        )

    return invoke


def _retrying_acompletion(call: AsyncCompletionFn) -> AsyncCompletionFn:
    """Async equivalent of :func:`_retrying_completion`."""
    async def invoke(**kwargs):
        structured_response_model = kwargs.pop("structured_response_model", None)
        if structured_response_model is not None and not isinstance(structured_response_model, type):
            raise TypeError("structured_response_model must be a Pydantic model class.")
        structured_response_finalizer = kwargs.pop("structured_response_finalizer", None)
        if structured_response_finalizer is not None and not callable(structured_response_finalizer):
            raise TypeError("structured_response_finalizer must be callable.")
        structured_terminal_callback = kwargs.pop("structured_terminal_callback", None)
        if structured_terminal_callback is not None and not callable(structured_terminal_callback):
            raise TypeError("structured_terminal_callback must be callable.")
        return await _call_with_retries_async(
            call,
            kwargs,
            structured_response_model=structured_response_model,
            structured_response_finalizer=structured_response_finalizer,
            structured_terminal_callback=structured_terminal_callback,
        )

    return invoke


def _validate_complete_response_for_schema(
    response: object,
    *,
    response_model: type[BaseModel],
    call_id: str,
    model: str,
) -> None:
    """Validate a completed response before local admission records success."""
    _require_complete_output(_extract_finish_reason(response), call_id=call_id, model=model)
    raw_text = ""
    try:
        raw_text = _extract_completion_content(response).strip()
        if not raw_text:
            raise ValueError("模型返回了空正文。")
        validate_json_response(raw_text=raw_text, response_model=response_model)
    except (ValueError, ValidationError) as error:
        raise _StructuredResultInvalid(raw_text, error) from error


def _call_with_retries(
    call: CompletionFn,
    kwargs: dict[str, Any],
    *,
    structured_response_model: type[BaseModel] | None = None,
    structured_response_finalizer: StructuredResponseFinalizer | None = None,
):
    call_id = _ACTIVE_CALL_ID.get() or new_ulid()
    waited_seconds = request_retry_waited_seconds()
    request = _disable_sdk_retries(kwargs)
    for attempt in range(request_attempt_offset() + 1, _MAX_ATTEMPTS + 1):
        check_llm_cancellation()
        attempt_started = time.monotonic()
        log_llm_event(
            "llm_attempt_started",
            call_id=call_id,
            model=kwargs.get("model"),
            attempt=attempt,
            max_attempts=_MAX_ATTEMPTS,
            stream=bool(kwargs.get("stream")),
        )
        try:
            response = call(**request)
        except Exception as error:
            diagnostics = _rate_limit_diagnostics(error)
            log_llm_event(
                "llm_attempt_failed",
                call_id=call_id,
                model=kwargs.get("model"),
                attempt=attempt,
                elapsed_seconds=round(time.monotonic() - attempt_started, 3),
                error_type=type(error).__name__,
                **diagnostics,
            )
            wait_seconds = _retry_wait_seconds(
                error=error,
                diagnostics=diagnostics,
                attempt=attempt,
                waited_seconds=waited_seconds,
            )
            readmit = _report_request_failure(error, diagnostics, minimum_delay=wait_seconds)
            if wait_seconds is None:
                raise
            if readmit:
                raise RequestReadmissionRequired(
                    error,
                    consumed_attempts=attempt,
                    consumed_wait_seconds=waited_seconds + wait_seconds,
                ) from error
            log_llm_event(
                "llm_retry_scheduled",
                call_id=call_id,
                model=kwargs.get("model"),
                attempt=attempt,
                next_attempt=attempt + 1,
                wait_seconds=round(wait_seconds, 3),
                **diagnostics,
            )
            progress = _retry_progress_payload(
                attempt=attempt,
                wait_seconds=wait_seconds,
                diagnostics=diagnostics,
            )
            _emit_llm_progress(
                "llm_retry_wait",
                call_id=call_id,
                model=kwargs.get("model"),
                **progress,
            )
            _wait_for_retry(wait_seconds)
            waited_seconds += wait_seconds
            _emit_llm_progress(
                "llm_retry_ready",
                call_id=call_id,
                model=kwargs.get("model"),
                **progress,
            )
            continue
        if structured_response_model is not None and not kwargs.get("stream"):
            if structured_response_finalizer is not None:
                structured_response_finalizer(response)
            else:
                _validate_complete_response_for_schema(
                    response,
                    response_model=structured_response_model,
                    call_id=call_id,
                    model=str(kwargs.get("model") or ""),
                )
        log_llm_event(
            "llm_attempt_succeeded",
            call_id=call_id,
            model=kwargs.get("model"),
            attempt=attempt,
            elapsed_seconds=round(time.monotonic() - attempt_started, 3),
        )
        if kwargs.get("stream"):
            return _observe_provider_stream(response, attempt=attempt, started_at=attempt_started)
        return response
    raise RuntimeError("LLM retry loop exhausted without a result.")


async def _call_with_retries_async(call: AsyncCompletionFn, kwargs: dict[str, Any], *,
        structured_response_model: type[BaseModel] | None = None,
        structured_response_finalizer: AsyncStructuredResponseFinalizer | None = None,
        structured_terminal_callback: StructuredStreamTerminalCallback | None = None):
    call_id = _ACTIVE_CALL_ID.get() or new_ulid()
    waited_seconds = request_retry_waited_seconds()
    request = _disable_sdk_retries(kwargs)
    for attempt in range(request_attempt_offset() + 1, _MAX_ATTEMPTS + 1):
        check_llm_cancellation()
        attempt_started = time.monotonic()
        log_llm_event(
            "llm_attempt_started",
            call_id=call_id,
            model=kwargs.get("model"),
            attempt=attempt,
            max_attempts=_MAX_ATTEMPTS,
            stream=bool(kwargs.get("stream")),
        )
        try:
            response = await call(**request)
        except asyncio.CancelledError:
            log_llm_event(
                "llm_attempt_cancelled",
                call_id=call_id,
                model=kwargs.get("model"),
                attempt=attempt,
                elapsed_seconds=round(time.monotonic() - attempt_started, 3),
                phase="request",
            )
            raise
        except Exception as error:
            diagnostics = _rate_limit_diagnostics(error)
            log_llm_event(
                "llm_attempt_failed",
                call_id=call_id,
                model=kwargs.get("model"),
                attempt=attempt,
                elapsed_seconds=round(time.monotonic() - attempt_started, 3),
                error_type=type(error).__name__,
                **diagnostics,
            )
            wait_seconds = _retry_wait_seconds(
                error=error,
                diagnostics=diagnostics,
                attempt=attempt,
                waited_seconds=waited_seconds,
            )
            readmit = _report_request_failure(error, diagnostics, minimum_delay=wait_seconds)
            if wait_seconds is None:
                raise
            if readmit:
                raise RequestReadmissionRequired(
                    error,
                    consumed_attempts=attempt,
                    consumed_wait_seconds=waited_seconds + wait_seconds,
                ) from error
            log_llm_event(
                "llm_retry_scheduled",
                call_id=call_id,
                model=kwargs.get("model"),
                attempt=attempt,
                next_attempt=attempt + 1,
                wait_seconds=round(wait_seconds, 3),
                **diagnostics,
            )
            progress = _retry_progress_payload(
                attempt=attempt,
                wait_seconds=wait_seconds,
                diagnostics=diagnostics,
            )
            _emit_llm_progress(
                "llm_retry_wait",
                call_id=call_id,
                model=kwargs.get("model"),
                **progress,
            )
            try:
                await _wait_for_retry_async(wait_seconds)
            except asyncio.CancelledError:
                log_llm_event(
                    "llm_attempt_cancelled",
                    call_id=call_id,
                    model=kwargs.get("model"),
                    attempt=attempt,
                    elapsed_seconds=round(time.monotonic() - attempt_started, 3),
                    phase="retry_wait",
                )
                raise
            waited_seconds += wait_seconds
            _emit_llm_progress(
                "llm_retry_ready",
                call_id=call_id,
                model=kwargs.get("model"),
                **progress,
            )
            continue
        if structured_response_model is not None and not kwargs.get("stream"):
            if structured_response_finalizer is not None:
                await structured_response_finalizer(response)
            else:
                _validate_complete_response_for_schema(
                    response,
                    response_model=structured_response_model,
                    call_id=call_id,
                    model=str(kwargs.get("model") or ""),
                )
        log_llm_event(
            "llm_attempt_succeeded",
            call_id=call_id,
            model=kwargs.get("model"),
            attempt=attempt,
            elapsed_seconds=round(time.monotonic() - attempt_started, 3),
        )
        if kwargs.get("stream"):
            return _observe_provider_stream_async(
                response, attempt=attempt, started_at=time.monotonic(),
                structured_response_model=structured_response_model,
                structured_terminal_callback=structured_terminal_callback,
            )
        return response
    raise RuntimeError("LLM retry loop exhausted without a result.")


def _disable_sdk_retries(kwargs: dict[str, Any]) -> dict[str, Any]:
    return {**kwargs, "max_retries": 0, "num_retries": 0}


def _observe_provider_stream(response, *, attempt: int, started_at: float):
    received = False
    try:
        for chunk in response:
            received = True
            yield chunk
    except Exception as error:
        _report_stream_failure(error, received=received, attempt=attempt, started_at=started_at)
        raise
    finally:
        if hasattr(response, "close"):
            response.close()


async def _observe_provider_stream_async(response, *, attempt: int, started_at: float,
        structured_response_model: type[BaseModel] | None = None,
        structured_terminal_callback: StructuredStreamTerminalCallback | None = None):
    received = False
    structured_content: list[str] = []
    structured_usage: dict[str, int] = {}
    finish_reason = None
    try:
        async for chunk in response:
            if _stream_chunk_has_provider_content(chunk):
                received = True
            if structured_response_model is not None:
                finish_reason = _extract_finish_reason(chunk) or finish_reason
                structured_usage = _extract_usage(chunk) or structured_usage
                _, content_delta = _extract_stream_deltas(chunk)
                if content_delta:
                    structured_content.append(content_delta)
            yield chunk
        if structured_response_model is not None:
            raw_text = "".join(structured_content).strip()
            if structured_terminal_callback is not None:
                await structured_terminal_callback(raw_text, finish_reason, structured_usage)
            else:
                check_llm_cancellation()
                if finish_reason != "stop":
                    raise LLMStreamIncompleteError(retryable=finish_reason is None)
                try:
                    if not raw_text:
                        raise ValueError("模型返回了空正文。")
                    validate_json_response(raw_text=raw_text, response_model=structured_response_model)
                except (ValueError, ValidationError) as error:
                    # Raise before the admission context records transport success.
                    # acomplete_structured catches this marker and still performs
                    # its normal safe repair/retry rounds.
                    raise _StructuredResultInvalid(raw_text, error) from error
    except Exception as error:
        _report_stream_failure(error, received=received, attempt=attempt, started_at=started_at)
        raise
    finally:
        if hasattr(response, "aclose"):
            await response.aclose()


def _stream_chunk_has_provider_content(chunk: Any) -> bool:
    """Whether a chunk contains answer/reasoning/terminal signal rather than usage only."""
    choices = _lookup(chunk, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return False
    reasoning, content = _extract_stream_deltas(chunk)
    if reasoning.strip() or content.strip():
        return True
    if _extract_finish_reason(chunk) is not None:
        return True
    delta = _lookup(choices[0], "delta")
    return bool(_lookup(delta, "tool_calls") or _lookup(delta, "function_call"))


def _report_stream_failure(error: Exception, *, received: bool, attempt: int, started_at: float) -> None:
    diagnostics = _rate_limit_diagnostics(error)
    wait_seconds = None if received else _retry_wait_seconds(
        error=error,
        diagnostics=diagnostics,
        attempt=attempt,
        waited_seconds=request_retry_waited_seconds(),
    )
    readmit = _report_request_failure(error, diagnostics, minimum_delay=wait_seconds)
    if readmit and wait_seconds is not None:
        raise RequestReadmissionRequired(
            error,
            consumed_attempts=attempt,
            consumed_wait_seconds=request_retry_waited_seconds() + wait_seconds,
        ) from error


def _report_request_failure(error: Exception, diagnostics: dict[str, object], *, minimum_delay: float | None) -> bool:
    status = _provider_http_status(error)
    if status in _TRANSIENT_HTTP_STATUSES - {429}:
        kind = "transient"
    elif status == 429 or (status is None and diagnostics.get("provider_status") == 429):
        kind = str(diagnostics.get("rate_limit_kind", "rate_limit"))
    elif _is_transient_network_error(error):
        # Connection/TLS/DNS interruptions only cool admission down. They are
        # not proof that the provider cannot handle the learned concurrency.
        kind = "transient"
    else:
        return False
    reported_delay = _provider_retry_after(error) or 0.0
    return report_request_feedback(kind, max(reported_delay, minimum_delay or 0.0))


def _retry_progress_payload(
    *,
    attempt: int,
    wait_seconds: float,
    diagnostics: dict[str, object],
) -> dict[str, object]:
    wait_rounded = max(1, int(round(wait_seconds)))
    kind = str(diagnostics.get("rate_limit_kind", "")).strip()
    reason = "模型服务限流" if kind in {"tpm", "rpm", "concurrency"} else "模型服务暂时不可用"
    payload: dict[str, object] = {
        "attempt": attempt,
        "next_attempt": attempt + 1,
        "max_attempts": _MAX_ATTEMPTS,
        "wait_seconds": wait_rounded,
        "message": f"{reason}，等待 {wait_rounded} 秒后重试（第 {attempt + 1}/{_MAX_ATTEMPTS} 次）",
    }
    if kind:
        payload["rate_limit_kind"] = kind
    retry_after = diagnostics.get("retry_after_seconds")
    if retry_after is not None:
        payload["retry_after_seconds"] = retry_after
    return payload


def _retry_wait_seconds(
    *,
    error: Exception,
    diagnostics: dict[str, object],
    attempt: int,
    waited_seconds: float,
) -> float | None:
    if attempt >= _MAX_ATTEMPTS or not _is_retryable_llm_error(error, diagnostics):
        return None
    retry_after = diagnostics.get("retry_after_seconds")
    if isinstance(retry_after, (int, float)) and not isinstance(retry_after, bool):
        wait_seconds = max(1.0, float(retry_after))
        if wait_seconds > _MAX_RETRY_AFTER_SECONDS:
            return None
    else:
        kind = str(diagnostics.get("rate_limit_kind", "")).strip()
        if kind == "tpm":
            base = _TPM_FALLBACK_WAIT_SECONDS
        elif kind == "rpm":
            base = _RPM_FALLBACK_WAIT_SECONDS
        else:
            base = _TRANSIENT_FALLBACK_WAIT_SECONDS
        wait_seconds = base * attempt
    # The budget covers intentional backoff, not time spent waiting for the
    # provider itself. A slow but otherwise transient 524 must remain retryable.
    if waited_seconds + wait_seconds > _TOTAL_RETRY_BUDGET_SECONDS:
        return None
    return wait_seconds


def _is_retryable_llm_error(error: Exception, diagnostics: dict[str, object]) -> bool:
    if diagnostics.get("rate_limit_kind") == "quota":
        return False
    if _is_permanent_certificate_error(error) or _is_permanent_dns_error(error):
        return False
    status_code = _provider_http_status(error)
    if status_code in _TRANSIENT_HTTP_STATUSES:
        return True
    return _is_transient_network_error(error)


def _build_completion_request(
    *,
    model: str,
    provider: str,
    messages: list[dict[str, Any]],
    api_base: str,
    api_key: str | None,
    temperature: float,
    response_format: dict[str, Any] | type[BaseModel] | None,
    max_tokens: int | None,
    timeout: float | None,
    reasoning_effort: str | None,
) -> dict[str, Any]:
    """构建 litellm completion 调用所需的请求参数字典。

    会自动跳过 ``None`` 的可选参数（``max_tokens``、``timeout``、
    ``reasoning_effort``）；若 reasoning_effort 不为空则设置
    ``allowed_openai_params`` 以允许 litellm 透传该参数。

    Args:
        model: 用户配置的模型名，命名空间由提供商解析。
        provider: 显式选择的 LiteLLM 提供商。
        messages: 对话消息列表。
        api_base: 归一化后的 API base URL。
        api_key: API 密钥。
        temperature: 采样温度。
        response_format: 可选的响应格式约束。
        max_tokens: 最大生成 token 数；若为 ``None`` 则省略该参数。
        timeout: 请求超时秒数；若为 ``None`` 则省略该参数。
        reasoning_effort: 思考强度；若为 ``None`` 则省略。

    Returns:
        litellm ``completion(**kwargs)`` 可直接使用的参数字典。
    """
    request: dict[str, Any] = {
        "model": model,
        "custom_llm_provider": provider,
        "messages": messages,
        "api_key": api_key,
        "temperature": temperature,
        "response_format": response_format,
    }
    if api_base:
        request["api_base"] = api_base
    if max_tokens is not None:
        request["max_tokens"] = max_tokens
    if timeout is not None:
        request["timeout"] = timeout
    if reasoning_effort is not None:
        request["reasoning_effort"] = reasoning_effort
        request["allowed_openai_params"] = ["reasoning_effort"]
    return request


def _build_stream_request(
    *,
    model: str,
    provider: str,
    messages: list[dict[str, Any]],
    api_base: str,
    api_key: str,
    temperature: float,
    response_format: dict[str, Any] | type[BaseModel] | None,
    reasoning_effort: str | None,
    max_tokens: int | None = None,
    timeout: float | None = None,
) -> dict[str, Any]:
    """构建 litellm 流式 completion 调用的请求参数字典。

    显式提供时保留 ``max_tokens`` 与 ``timeout``，避免空响应回退丢失预算。

    Args:
        model: 用户配置的模型名，命名空间由提供商解析。
        provider: 显式选择的 LiteLLM 提供商。
        messages: 对话消息列表。
        api_base: 归一化后的 API base URL。
        api_key: API 密钥。
        temperature: 采样温度。
        response_format: 可选的响应格式约束。
        reasoning_effort: 思考强度；若为 ``None`` 则省略。
        max_tokens: 可选的输出上限。
        timeout: 可选的单次请求超时秒数。

    Returns:
        可用于 ``completion(**kwargs, stream=True)`` 的参数字典。
    """
    request: dict[str, Any] = {
        "model": model,
        "custom_llm_provider": provider,
        "messages": messages,
        "api_key": api_key,
        "temperature": temperature,
        "response_format": response_format,
    }
    if api_base:
        request["api_base"] = api_base
    if max_tokens is not None:
        request["max_tokens"] = max_tokens
    if timeout is not None:
        request["timeout"] = timeout
    if reasoning_effort is not None:
        request["reasoning_effort"] = reasoning_effort
        request["allowed_openai_params"] = ["reasoning_effort"]
    return request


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


def _rate_limit_diagnostics(error: Exception) -> dict[str, object]:
    """Extract safe provider rate-limit metadata without prompt or key content."""
    status_code = _provider_http_status(error)
    message = _safe_error_text(error)
    rate_limited = status_code == 429 or (
        status_code is None and ("rate limit" in message or "too many requests" in message)
    )
    if not rate_limited:
        if status_code in _TRANSIENT_HTTP_STATUSES:
            diagnostics: dict[str, object] = {"provider_status": status_code}
            retry_after = _provider_retry_after(error)
            if retry_after is not None:
                diagnostics["retry_after_seconds"] = retry_after
            return diagnostics
        return {}

    response = getattr(error, "response", None)
    headers = getattr(response, "headers", None)
    retry_after = _provider_retry_after(error)
    request_id = None
    if headers is not None:
        try:
            request_id = headers.get("x-request-id")
        except (AttributeError, TypeError):
            pass

    diagnostics: dict[str, object] = {"provider_status": 429}
    if retry_after is not None:
        diagnostics["retry_after_seconds"] = retry_after
    if request_id:
        diagnostics["provider_request_id"] = str(request_id)
    if "tpm" in message or "tokens per minute" in message or "token per minute" in message:
        diagnostics["rate_limit_kind"] = "tpm"
    elif "rpm" in message or "requests per minute" in message:
        diagnostics["rate_limit_kind"] = "rpm"
    elif "quota" in message or "budget" in message:
        diagnostics["rate_limit_kind"] = "quota"
    elif "concurren" in message:
        diagnostics["rate_limit_kind"] = "concurrency"
    return diagnostics


def _build_structured_request_modes(
    *,
    cache_key: str,
    messages: Sequence[dict[str, Any]],
    response_model: type[BaseModel],
    validation_error: str | None,
) -> list[StructuredMode]:
    """构建结构化输出的三级降级模式列表。

    生成本次请求需要用到的全部模式（json_schema → json_object → prompt），
    按优先级排序；若已有缓存的成功模式，将其提升到列表首位以跳过不必要的降级尝试。

    Args:
        cache_key: 用于查询缓存的键（由 provider/base_url/model/api_key 生成）。
        messages: 原始对话消息。
        response_model: 期望的 Pydantic 模型类。
        validation_error: 上一次校验失败的错误信息（重试时追加到消息末尾）；
            若为 ``None`` 则说明是首次尝试。

    Returns:
        ``(模式名, 处理后消息, response_format)`` 元组列表，按尝试顺序排列。
    """
    modes = [
        (
            STRUCTURED_MODE_SCHEMA,
            _append_validation_retry_messages(messages, validation_error),
            response_model,
        ),
        (
            STRUCTURED_MODE_JSON_OBJECT,
            _build_json_mode_messages(
                messages=messages,
                response_model=response_model,
                validation_error=validation_error,
            ),
            {"type": "json_object"},
        ),
        (
            STRUCTURED_MODE_PROMPT,
            _build_prompt_fallback_messages(
                messages=messages,
                response_model=response_model,
                validation_error=validation_error,
            ),
            None,
        ),
    ]
    cached_mode = _lookup_structured_mode(cache_key)
    if cached_mode is None:
        return modes
    selected = [mode for mode in modes if mode[0] == cached_mode]
    if not selected:
        return modes
    remaining = [mode for mode in modes if mode[0] != cached_mode]
    return [*selected, *remaining]


def _build_json_mode_messages(
    *,
    messages: Sequence[dict[str, Any]],
    response_model: type[BaseModel],
    validation_error: str | None,
) -> list[dict[str, Any]]:
    """为 json_object 模式构造消息列表。

    在原始消息前插入一条角色为 ``user`` 的指令，要求 LLM 按目标 Pydantic
    Schema 输出单一 JSON 对象。``json_object`` 只保证响应是 JSON，不会把
    Schema 发送给部分提供商；因此必须显式注入 Schema，避免缺失必填字段。
    若为校验失败后的重试，则在末尾追加一条校验错误提示消息。

    Args:
        messages: 原始对话消息。
        response_model: 目标 Pydantic 模型，用于注入 JSON Schema。
        validation_error: 上一轮的校验错误（重试时使用）；若为 ``None`` 则
            不追加错误提示。

    Returns:
        处理后的消息列表，可直接传入 completion 调用。
    """
    schema = json.dumps(response_model.model_json_schema(), ensure_ascii=False)
    structured_messages = [
        {
            "role": "user",
            "content": (
                "这是 JSON mode 请求。只输出一个 JSON 对象，不要输出 Markdown、解释、代码块或额外文本。\n"
                f"JSON 对象必须匹配 {response_model.__name__} 的 JSON Schema：\n{schema}"
            ),
        },
        *_dump_messages(messages),
    ]
    if validation_error:
        structured_messages.append(_build_validation_retry_message(validation_error))
    return structured_messages


def _build_prompt_fallback_messages(
    *,
    messages: Sequence[dict[str, Any]],
    response_model: type[BaseModel],
    validation_error: str | None,
) -> list[dict[str, Any]]:
    """为 prompt 降级模式构造消息列表。

    在原始消息前插入一条指令，其中包含 ``response_model`` 的 JSON Schema
    全文，让不支持结构化输出的 LLM 也能按 Schema 生成 JSON；
    ``response_format`` 参数将被设为 ``None``。

    Args:
        messages: 原始对话消息。
        response_model: 期望的 Pydantic 模型类（用于生成 Schema 文本）。
        validation_error: 上一轮的校验错误信息（重试时追加）。

    Returns:
        处理后的消息列表，其中第一条 user 消息包含 JSON Schema 指令。
    """
    schema = response_model.model_json_schema()
    instruction = (
        "这是结构化输出请求。只输出一个 JSON 对象，不要输出 Markdown、解释、代码块、引用清单或额外文本。\n"
        f"JSON 对象必须匹配 {response_model.__name__} 的 JSON Schema：\n"
        f"{json.dumps(schema, ensure_ascii=False)}"
    )
    structured_messages = [
        {
            "role": "user",
            "content": instruction,
        },
        *_dump_messages(messages),
    ]
    if validation_error:
        structured_messages.append(_build_validation_retry_message(validation_error))
    return structured_messages


def _append_validation_retry_messages(
    messages: Sequence[dict[str, Any]],
    validation_error: str | None,
) -> list[dict[str, Any]]:
    """为 json_schema 模式的校验重试追加错误提示消息。

    json_schema 模式不需要重写前置指令，只需在原始消息末尾追加校验
    错误的提示即可。

    Args:
        messages: 原始对话消息。
        validation_error: 校验错误信息；若为 ``None`` 则不做任何追加。

    Returns:
        处理后的消息列表。
    """
    structured_messages = _dump_messages(messages)
    if validation_error:
        structured_messages.append(_build_validation_retry_message(validation_error))
    return structured_messages


def _build_validation_retry_message(validation_error: str) -> dict[str, str]:
    """构造一条 user 角色的校验重试提示消息。

    告知 LLM 上一轮输出未通过本地校验，并附上校验错误详情；
    要求模型修正后仅输出一个 JSON 对象。

    Args:
        validation_error: 校验失败的错误描述。

    Returns:
        形如 ``{"role": "user", "content": "..."}`` 的重试提示消息。
    """
    return {
        "role": "user",
        "content": (
            "上一轮结构化输出没有通过本地校验，请修正后重新输出。\n"
            f"校验错误：{validation_error}\n"
            "仍然只输出一个 JSON 对象，不要输出任何额外文本。"
        ),
    }


def _is_response_format_error(error: Exception) -> bool:
    """判断异常是否因 response_format（json_schema/json_object）不受支持。

    通过检查异常消息中是否包含 ``"response_format"``、``"json_schema"``、
    ``"json_object"``、``"schema is not supported"`` 等标记词来判断。

    Args:
        error: 捕获的异常对象。

    Returns:
        若错误与不受支持的 response_format 相关则返回 ``True``。
    """
    text = str(error).lower()
    return any(marker in text for marker in STRUCTURED_RESPONSE_FORMAT_ERROR_MARKERS)


def _build_structured_mode_cache_key(
    *,
    provider: str,
    base_url: str,
    model: str,
    api_key: str,
) -> str:
    """基于 provider、base_url、model 与 api_key 生成结构化模式缓存键。

    api_key 使用 SHA-256 哈希的前 12 个十六进制字符代替原文，
    避免在日志/调试输出中泄露密钥。

    Args:
        provider: 提供商名称。
        base_url: 归一化后的 API base URL。
        model: 归一化后的模型名。
        api_key: API 密钥（原文，仅用于哈希）。

    Returns:
        形如 ``"openai|https://api.openai.com/v1|gpt-4o|a1b2c3d4e5f6"`` 的缓存键。
    """
    key_hash = hashlib.sha256((api_key or "").encode("utf-8")).hexdigest()[:12]
    return "|".join([provider.strip(), base_url.rstrip("/"), model.strip(), key_hash])


def _lookup_structured_mode(cache_key: str) -> StructuredModeName | None:
    """线程安全地查询结构化模式缓存。

    Args:
        cache_key: 由 ``_build_structured_mode_cache_key`` 生成的缓存键。

    Returns:
        缓存的成功模式名（如 ``"json_object"``）；若未命中则返回 ``None``。
    """
    with _STRUCTURED_MODE_CACHE_LOCK:
        return _STRUCTURED_MODE_CACHE.get(cache_key)


def _remember_structured_mode(cache_key: str, mode_name: StructuredModeName) -> None:
    """线程安全地将成功的结构化模式写入缓存。

    Args:
        cache_key: 缓存键。
        mode_name: 已验证成功的模式名。
    """
    with _STRUCTURED_MODE_CACHE_LOCK:
        _STRUCTURED_MODE_CACHE[cache_key] = mode_name


def clear_structured_mode_cache() -> None:
    """清空全局结构化模式缓存（供测试环境使用）。"""
    with _STRUCTURED_MODE_CACHE_LOCK:
        _STRUCTURED_MODE_CACHE.clear()


def _extract_finish_reason(response: Any) -> str | None:
    choices = _lookup(response, "choices")
    if not isinstance(choices, Sequence) or not choices:
        return None
    reason = _lookup(choices[0], "finish_reason")
    return reason if isinstance(reason, str) else None


def _require_complete_output(finish_reason: str | None, *, call_id: str, model: str) -> None:
    if finish_reason in {"length", "max_tokens", "max_output_tokens", "model_length"}:
        log_llm_event("llm_output_incomplete", call_id=call_id, model=model, finish_reason=finish_reason,
            action="fail_without_publishing")
        raise LLMOutputTruncatedError()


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
    三个字段（仅当值为 int 时）、忽略非整数值。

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
