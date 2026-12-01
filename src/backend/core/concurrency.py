"""Same-host request budgets shared by API and worker processes."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import aclosing, asynccontextmanager, closing, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol

from filelock import FileLock, Timeout
from backend.core.metering import ResourceUsage, resource_budget_enabled, resource_call, response_usage


class RequestLimitTimeout(TimeoutError):
    """The host could not admit a request before its acquisition deadline."""


class RequestReadmissionRequired(Exception):
    """Retry a rejected request in a fresh slot, within its original attempt limit."""

    def __init__(self, original_error: Exception, *, consumed_attempts: int, consumed_wait_seconds: float = 0.0):
        super().__init__("Model request must re-enter the admission queue.")
        self.original_error = original_error
        self.consumed_attempts = consumed_attempts
        self.consumed_wait_seconds = max(0.0, float(consumed_wait_seconds))


class RequestLimiter(Protocol):
    def try_acquire(self, resource: str) -> FileLock | None: ...

    acquisition_timeout: float
    poll_seconds: float


class FileRequestLimiter:
    """OS file locks bound concurrent work on one server, including crashes.

    Every process must use the same root and budget file. Budget changes require
    stopping all processes and removing budgets.json before restarting them.
    """

    def __init__(
        self,
        root: Path,
        limits: dict[str, int],
        *,
        acquisition_timeout: float = 60,
        poll_seconds: float = 0.05,
    ):
        if not limits or any(
            not name.isidentifier() or count < 1 for name, count in limits.items()
        ):
            raise ValueError(
                "Request budgets require resource names and positive limits."
            )
        if acquisition_timeout <= 0 or poll_seconds <= 0:
            raise ValueError("Request limiter timeouts must be positive.")
        self.root = root
        self.limits = dict(limits)
        self.acquisition_timeout = acquisition_timeout
        self.poll_seconds = poll_seconds
        root.mkdir(parents=True, exist_ok=True)
        with FileLock(str(root / "budgets.lock")):
            manifest = root / "budgets.json"
            if manifest.exists():
                if json.loads(manifest.read_text(encoding="utf-8")) != self.limits:
                    raise ValueError(
                        "Server request budgets differ from the existing deployment."
                    )
            else:
                manifest.write_text(
                    json.dumps(self.limits, sort_keys=True), encoding="utf-8"
                )

    def try_acquire(self, resource: str) -> FileLock | None:
        count = self.limits[resource]
        for index in range(count):
            lock = FileLock(
                str(self.root / f"{resource}-{index}.lock"), thread_local=False
            )
            try:
                lock.acquire(timeout=0)
                return lock
            except Timeout:
                continue
        return None


_limiter: ContextVar[RequestLimiter | None] = ContextVar(
    "request_limiter", default=None
)
_request_feedback: ContextVar[Callable | None] = ContextVar("request_feedback", default=None)
_request_attempt: ContextVar[int] = ContextVar("request_attempt_offset", default=0)
_request_waited: ContextVar[float] = ContextVar("request_waited_seconds", default=0.0)
_request_transport_generation: ContextVar[int] = ContextVar(
    "request_transport_generation", default=0
)


@dataclass(frozen=True)
class _AdmissionEvents:
    admitted: Callable[[], None]
    wait: Callable[[], None] | None
    released: Callable[[], None] | None
    lease: Callable[[object], None] | None


_request_admission: ContextVar[_AdmissionEvents | None] = ContextVar("request_admission", default=None)


@contextmanager
def bind_request_admission(on_admitted: Callable[[], None], *, on_wait: Callable[[], None] | None = None,
                           on_released: Callable[[], None] | None = None,
                           on_lease: Callable[[object], None] | None = None):
    """Start an optional transport deadline only after local queue admission."""
    token = _request_admission.set(_AdmissionEvents(on_admitted, on_wait, on_released, on_lease))
    try:
        yield
    finally:
        _request_admission.reset(token)


def request_attempt_offset() -> int:
    """Network attempts already consumed by this request before readmission."""
    return _request_attempt.get()


def request_retry_waited_seconds() -> float:
    """Intentional backoff already consumed across admission re-entries."""
    return _request_waited.get()


def request_transport_generation() -> int:
    """Provider-call generation within one logical streamed completion."""
    return _request_transport_generation.get()


def _begin_provider_request() -> None:
    _request_transport_generation.set(_request_transport_generation.get() + 1)


@contextmanager
def _attempt_offset(offset: int, waited_seconds: float = 0.0):
    attempt_token = _request_attempt.set(offset)
    waited_token = _request_waited.set(max(0.0, float(waited_seconds)))
    try:
        yield
    finally:
        _request_waited.reset(waited_token)
        _request_attempt.reset(attempt_token)


def _readmission_state(
    error: RequestReadmissionRequired,
    previous: int,
    previously_waited: float,
    max_attempts: int,
    *,
    delivered=False,
) -> tuple[int, float]:
    if delivered or not previous < error.consumed_attempts < max_attempts:
        raise error.original_error from None
    return error.consumed_attempts, max(previously_waited, error.consumed_wait_seconds)


def report_request_feedback(kind: str, retry_after: float | None = None) -> bool:
    """Pass safe outcome metadata to an opted-in host; other hosts are unchanged."""
    feedback = _request_feedback.get()
    return bool(feedback(kind, retry_after)) if feedback is not None else False


def _request_limiter(resource, request):
    limiter = _limiter.get()
    select = getattr(limiter, "for_llm_request", None)
    return select(request) if resource == "llm" and request is not None and select else limiter


def _check_queue_cancellation(limiter):
    check = getattr(limiter, "check_cancelled", None)
    if check is not None:
        check()


@contextmanager
def _admitted_request(resource, lock):
    token = _request_feedback.set(getattr(lock, "feedback", None))
    events = _request_admission.get() if resource == "llm" else None
    try:
        if events is not None:
            if events.lease is not None:
                events.lease(lock)
            events.admitted()
        yield
    except BaseException:
        raise
    else:
        success = getattr(lock, "record_success", None)
        if success is not None:
            success()
    finally:
        _request_feedback.reset(token)
        if events is not None and events.released is not None:
            events.released()


def _request_waiting(resource: str):
    events = _request_admission.get() if resource == "llm" else None
    if events is not None and events.wait is not None:
        events.wait()


@contextmanager
def bind_request_limiter(limiter: RequestLimiter | None):
    token = _limiter.set(limiter)
    try:
        yield
    finally:
        _limiter.reset(token)


@contextmanager
def request_slot(resource: str, *, request: dict | None = None):
    limiter = _request_limiter(resource, request)
    if limiter is None:
        with _admitted_request(resource, None):
            yield
        return
    deadline = time.monotonic() + limiter.acquisition_timeout
    reported_wait = False
    while True:
        _check_queue_cancellation(limiter)
        lock = limiter.try_acquire(resource)
        if lock is not None:
            break
        if not reported_wait:
            _request_waiting(resource)
            reported_wait = True
        # An already-expired first poll must still emit a visible wait before
        # the requeue error; otherwise the timeout is indistinguishable from a
        # silent internal interruption.
        if time.monotonic() >= deadline:
            raise RequestLimitTimeout(f"Request budget exhausted: {resource}")
        time.sleep(limiter.poll_seconds)
    try:
        _check_queue_cancellation(limiter)
        with _admitted_request(resource, lock):
            yield
    finally:
        lock.release()


@asynccontextmanager
async def async_request_slot(resource: str, *, request: dict | None = None):
    limiter = _request_limiter(resource, request)
    if limiter is None:
        with _admitted_request(resource, None):
            yield
        return
    deadline = time.monotonic() + limiter.acquisition_timeout
    reported_wait = False
    while True:
        _check_queue_cancellation(limiter)
        lock = limiter.try_acquire(resource)
        if lock is not None:
            break
        if not reported_wait:
            _request_waiting(resource)
            reported_wait = True
        if time.monotonic() >= deadline:
            raise RequestLimitTimeout(f"Request budget exhausted: {resource}")
        await asyncio.sleep(limiter.poll_seconds)
    try:
        _check_queue_cancellation(limiter)
        with _admitted_request(resource, lock):
            yield
    finally:
        lock.release()


def limited_completion(call, *, max_attempts: int = 3):
    def invoke(**kwargs):
        if kwargs.get("stream"):
            return stream(**kwargs)
        offset = 0
        waited_seconds = 0.0
        while True:
            try:
                with request_slot("llm", request=kwargs), _attempt_offset(offset, waited_seconds):
                    if not resource_budget_enabled():
                        return call(**kwargs)
                    with resource_call(_llm_estimate(kwargs)) as measurement:
                        result = call(**kwargs)
                        incoming, outgoing = response_usage(result, require_output=True)
                        measurement.complete(input_tokens=incoming, output_tokens=outgoing)
                        return result
            except RequestReadmissionRequired as error:
                offset, waited_seconds = _readmission_state(error, offset, waited_seconds, max_attempts)

    def stream(**kwargs):
        offset = 0
        waited_seconds = 0.0
        while True:
            delivered = False
            try:
                with request_slot("llm", request=kwargs), closing(
                    stream_slot(offset, waited_seconds, kwargs)
                ) as chunks:
                    for item in chunks:
                        if _stream_chunk_delivered_payload(item):
                            delivered = True
                        yield item
                return
            except RequestReadmissionRequired as error:
                offset, waited_seconds = _readmission_state(
                    error, offset, waited_seconds, max_attempts, delivered=delivered,
                )

    def stream_slot(offset, waited_seconds, kwargs):
        if not resource_budget_enabled():
            with _attempt_offset(offset, waited_seconds):
                _begin_provider_request()
                result = call(**kwargs)
                try:
                    yield from result
                finally:
                    if hasattr(result, "close"):
                        result.close()
            return
        kwargs["stream_options"] = {**kwargs.get("stream_options", {}), "include_usage": True}
        with resource_call(_llm_estimate(kwargs)) as measurement:
            with _attempt_offset(offset, waited_seconds):
                _begin_provider_request()
                result = call(**kwargs)
                usage = None
                try:
                    for chunk in result:
                        if (chunk.get("usage") if isinstance(chunk, dict) else getattr(chunk, "usage", None)) is not None:
                            usage = response_usage(chunk, require_output=True)
                        yield chunk
                    if usage is None:
                        raise ValueError("Streaming provider did not return billable usage.")
                    measurement.complete(input_tokens=usage[0], output_tokens=usage[1])
                finally:
                    if hasattr(result, "close"):
                        result.close()

    return invoke


def limited_async_completion(call, *, max_attempts: int = 3):
    async def invoke(**kwargs):
        if kwargs.get("stream"):
            return stream(**kwargs)
        offset = 0
        waited_seconds = 0.0
        while True:
            try:
                async with async_request_slot("llm", request=kwargs):
                    with _attempt_offset(offset, waited_seconds):
                        if not resource_budget_enabled():
                            return await call(**kwargs)
                        with resource_call(_llm_estimate(kwargs)) as measurement:
                            result = await call(**kwargs)
                            incoming, outgoing = response_usage(result, require_output=True)
                            measurement.complete(input_tokens=incoming, output_tokens=outgoing)
                            return result
            except RequestReadmissionRequired as error:
                offset, waited_seconds = _readmission_state(error, offset, waited_seconds, max_attempts)

    async def stream(**kwargs):
        offset = 0
        waited_seconds = 0.0
        while True:
            delivered = False
            try:
                async with async_request_slot("llm", request=kwargs):
                    async with aclosing(stream_slot(offset, waited_seconds, kwargs)) as chunks:
                        async for item in chunks:
                            if _stream_chunk_delivered_payload(item):
                                delivered = True
                            yield item
                return
            except RequestReadmissionRequired as error:
                offset, waited_seconds = _readmission_state(
                    error, offset, waited_seconds, max_attempts, delivered=delivered,
                )

    async def stream_slot(offset, waited_seconds, kwargs):
        if not resource_budget_enabled():
            with _attempt_offset(offset, waited_seconds):
                _begin_provider_request()
                result = await call(**kwargs)
                try:
                    async for item in result:
                        yield item
                finally:
                    if hasattr(result, "aclose"):
                        await result.aclose()
            return
        kwargs["stream_options"] = {**kwargs.get("stream_options", {}), "include_usage": True}
        with resource_call(_llm_estimate(kwargs)) as measurement:
            with _attempt_offset(offset, waited_seconds):
                _begin_provider_request()
                result = await call(**kwargs)
                usage = None
                try:
                    async for item in result:
                        if (item.get("usage") if isinstance(item, dict) else getattr(item, "usage", None)) is not None:
                            usage = response_usage(item, require_output=True)
                        yield item
                    if usage is None:
                        raise ValueError("Streaming provider did not return billable usage.")
                    measurement.complete(input_tokens=usage[0], output_tokens=usage[1])
                finally:
                    if hasattr(result, "aclose"):
                        await result.aclose()

    return invoke


def _llm_estimate(kwargs):
    incoming = len(json.dumps(kwargs.get("messages", []), ensure_ascii=False).encode("utf-8"))
    return ResourceUsage("llm", str(kwargs["model"]), input_tokens=incoming,
                         output_tokens=kwargs.get("max_tokens", kwargs.get("max_completion_tokens")))


def _stream_chunk_delivered_payload(chunk) -> bool:
    """Distinguish real model output from usage-only or empty stream heartbeats."""
    choices = chunk.get("choices") if isinstance(chunk, dict) else getattr(chunk, "choices", None)
    if choices is None:
        # Unknown provider chunk shapes stay conservative: replaying them could
        # duplicate already delivered output.
        return True
    if not isinstance(choices, (list, tuple)) or not choices:
        return False
    choice = choices[0]
    finish_reason = (
        choice.get("finish_reason") if isinstance(choice, dict)
        else getattr(choice, "finish_reason", None)
    )
    if finish_reason is not None:
        return True
    delta = choice.get("delta") if isinstance(choice, dict) else getattr(choice, "delta", None)
    if delta is None:
        return False
    reasoning = delta.get("reasoning_content") if isinstance(delta, dict) else getattr(delta, "reasoning_content", None)
    if isinstance(reasoning, str) and reasoning.strip():
        return True
    content = delta.get("content") if isinstance(delta, dict) else getattr(delta, "content", None)
    if isinstance(content, str):
        if content.strip():
            return True
    elif isinstance(content, (list, tuple)):
        for part in content:
            text = part.get("text") if isinstance(part, dict) else getattr(part, "text", None)
            if isinstance(text, str) and text.strip():
                return True
    tool_calls = delta.get("tool_calls") if isinstance(delta, dict) else getattr(delta, "tool_calls", None)
    function_call = delta.get("function_call") if isinstance(delta, dict) else getattr(delta, "function_call", None)
    return bool(tool_calls or function_call)
