"""Local or cloud worker host for durable summary-generation jobs."""

from __future__ import annotations

import asyncio
import errno
import inspect
import logging
import math
import socket
import ssl
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Event, Lock, Thread
from typing import Protocol
from uuid import uuid4
from urllib.error import HTTPError, URLError
import httpx
import requests
from backend.external.ytdlp import DownloadCancelled as ExternalDownloadCancelled
from backend.core.context import WorkspaceContext
from backend.core.errors import UserVisibleError
from backend.core.request_context import bind_workspace_context
from backend.core.preferences import bind_user_preferences
from backend.core.metering import bind_resource_budget
from backend.core.concurrency import RequestLimiter, bind_request_limiter, request_slot
from backend.shared.llm.litellm_gateway import LLMRequestCancelled, capture_llm_progress
from backend.shared.ytdlp import CookieRequiredError, DownloadCancelledError, RiskControlError
from backend.shared.observability import bind_task_id
from backend.video_summary.infrastructure.persistence.execution_context import bind_execution_claim, ContentVersionConflictError

from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError, _mirror_progress_cancellation
from backend.video_summary.generation.cancellation import GenerationCancellationContext, TaskHandle
from backend.video_summary.generation.errors import MediaSourceUnavailableError
from backend.video_summary.domain.models import ManualTranscriptInput
from backend.video_summary.infrastructure.subtitle_transcripts import parse_srt_transcript
from backend.video_summary.infrastructure.persistence.job_repository import (
    ClaimedJob,
    JobLeaseLostError,
    SqlJobRepository,
)
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import SqlBackedVideoSummaryGenerator


LOGGER = logging.getLogger(__name__)


class JobExecutionServices(Protocol):
    """Workspace-owned dependencies used after a durable Job is claimed."""

    job_summary_generator: SqlBackedVideoSummaryGenerator
    job_operation_handlers: Mapping[str, Callable[[ClaimedJob, "SqlJobProgressReporter"], Awaitable[None]]]
    after_summary: Callable[..., Awaitable[list[str]]] | None


@dataclass(frozen=True)
class WorkerOptions:
    worker_id: str
    operation_filter: frozenset[str] | None = None
    resource_class: str = "general"
    lease_seconds: int = 60
    heartbeat_seconds: int = 15
    poll_seconds: float = 0.25
    maintenance_seconds: float = 5
    concurrency: int = 1

    def __post_init__(self):
        if not self.worker_id.strip() or self.poll_seconds <= 0 or self.maintenance_seconds <= 0 or self.concurrency < 1:
            raise ValueError("Worker identity and positive polling interval are required.")
        if not 0 < self.heartbeat_seconds < self.lease_seconds:
            raise ValueError("Worker heartbeat must be positive and shorter than the lease.")
        if self.operation_filter is not None and not self.operation_filter:
            raise ValueError("Worker operation filter must not be empty.")

    @classmethod
    def local(cls, *, concurrency: int = 1) -> "WorkerOptions":
        return cls(
            worker_id=f"local-{uuid4().hex}",
            operation_filter=frozenset({"generate_summary", "generate_transcript", "generate_series_batch", "generate_video_mindmap", "generate_series_mindmap", "generate_video_knowledge_cards", "generate_video_ai_summary", "generate_video_ai_summary_pipeline", "generate_video_practice", "grade_video_practice", "download_linked_video", "process_agent_video", "import_chaoxing_course", "prepare_asr_model", "prepare_rag_model", "refresh_rag_index"}),
            resource_class="local-cpu",
            lease_seconds=120,
            heartbeat_seconds=20,
            concurrency=concurrency,
        )


class SqlJobProgressReporter:
    """ProgressReporter adapter that persists events under a worker lease."""

    def __init__(self, repository: SqlJobRepository, claim: ClaimedJob) -> None:
        self._repository = repository
        self._claim = claim

    def update(self, stage: str, progress: float | None = None, detail: str | None = None) -> None:
        self._repository.append_progress(self._claim, stage=stage, progress=progress, detail=detail)

    def completed(self, detail: str | None = None) -> None:
        self.update("complete", 100.0, detail)

    def failed(self, message: str) -> None:
        self.update("failed", None, message)

    def cancelled(self, detail: str | None = None) -> None:
        self._repository.append_progress(
            self._claim,
            stage="cancelled",
            progress=None,
            detail=detail,
            allow_cancelling=True,
        )

    def is_cancel_requested(self) -> bool:
        return self._repository.cancel_requested(self._claim)

    def raise_if_cancelled(self) -> None:
        if self.is_cancel_requested():
            raise GenerateCancelledError("Job cancellation was requested.")


class _JobModelQueueProgress:
    def __init__(self, reporter: SqlJobProgressReporter) -> None:
        self._reporter = reporter
        self._waiting: set[str] = set()
        self._retrying: set[str] = set()
        self._lock = Lock()
        self._closed = False

    def __call__(self, event: str, payload: dict[str, object]) -> None:
        call_id = payload.get("call_id")
        if not isinstance(call_id, str) or not call_id:
            return
        with self._lock:
            if self._closed:
                return
            if event == "llm_queue_wait":
                already_waiting = bool(self._waiting)
                self._waiting.add(call_id)
                if already_waiting:
                    return
                stage = event
                detail = "有模型请求正在排队，等待可用名额。"
            elif event in {
                "llm_queue_ready",
                "llm_queue_cancelled",
                "llm_queue_interrupted",
                "llm_queue_requeued",
            } and call_id in self._waiting:
                self._waiting.remove(call_id)
                if self._waiting:
                    return
                if event in {"llm_queue_cancelled", "llm_queue_interrupted"}:
                    try:
                        user_cancelled = self._reporter.is_cancel_requested()
                    except JobLeaseLostError:
                        return
                    if user_cancelled:
                        stage, detail = "cancelled", "任务已取消。"
                    else:
                        stage, detail = "llm_request_interrupted", "模型请求中断，正在重新建立调用。"
                else:
                    stage = event
                    detail = (
                        "排队请求已获模型名额，正在等待响应。"
                        if event == "llm_queue_ready"
                        else "等待名额超时，将按任务重试策略重新排队。"
                    )
            elif event == "llm_retry_wait":
                stage = event
                self._retrying.add(call_id)
                detail = "模型服务暂时不可用，正在按退避策略重试。"
            elif event == "llm_retry_ready" and call_id in self._retrying:
                stage = event
                self._retrying.discard(call_id)
                detail = "正在重新发送模型请求。"
            else:
                return
            try:
                self._reporter.update(stage, None, detail)
            except JobLeaseLostError:
                return

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._waiting.clear()
        self._retrying.clear()


class SqlJobWorker:
    """Polls the durable queue and executes the currently supported operations."""

    def __init__(
        self,
        *,
        repository: SqlJobRepository,
        get_execution_services: Callable[[str], JobExecutionServices],
        options: WorkerOptions,
        request_limiter: RequestLimiter | None = None,
        preference_store=None,
        model_profiles=None,
        resource_budget=None,
        maintenance=None,
    ) -> None:
        self._maintenance = maintenance
        self._repository = repository
        self._preference_store = preference_store
        self._model_profiles = model_profiles
        self._resource_budget = resource_budget
        self._get_execution_services = get_execution_services
        self._options = options
        self._request_limiter = request_limiter
        self._stop = Event()
        self._threads: dict[Thread, Event] = {}
        self._pool_lock = Lock()
        self._running = False
        self._worker_sequence = 0
        self._maintenance_thread: Thread | None = None

    @property
    def concurrency(self) -> int:
        return self._options.concurrency

    def start(self) -> None:
        with self._pool_lock:
            if self._running or any(thread.is_alive() for thread in self._threads):
                return
            self._stop.clear()
            self._running = True
            self._resize_threads()
            if self._maintenance is not None:
                self._maintenance_thread = Thread(target=self._run_maintenance,
                    name=f"vsummary-job-maintenance:{self._options.worker_id}", daemon=True)
                self._maintenance_thread.start()

    def update_concurrency(self, concurrency: int) -> None:
        with self._pool_lock:
            self._options = replace(self._options, concurrency=concurrency)
            if self._running:
                self._resize_threads()

    def _resize_threads(self) -> None:
        self._threads = {thread: retire for thread, retire in self._threads.items() if thread.is_alive()}
        active = [(thread, retire) for thread, retire in self._threads.items() if not retire.is_set()]
        for _, retire in active[self._options.concurrency:]:
            retire.set()
        for _ in range(self._options.concurrency - len(active)):
            self._worker_sequence += 1
            worker_id = f"{self._options.worker_id}-{self._worker_sequence}"
            retire = Event()
            thread = Thread(target=self._run, args=(worker_id, retire),
                name=f"vsummary-job-worker:{worker_id}", daemon=True)
            self._threads[thread] = retire
            thread.start()

    def stop(self) -> None:
        with self._pool_lock:
            self._running = False
            self._stop.set()
            threads = list(self._threads)
            for retire in self._threads.values():
                retire.set()
            maintenance = self._maintenance_thread
        for thread in threads:
            thread.join(timeout=5)
        if maintenance is not None:
            maintenance.join(timeout=5)
        with self._pool_lock:
            self._threads = {thread: retire for thread, retire in self._threads.items() if thread.is_alive()}
            if self._maintenance_thread is maintenance:
                self._maintenance_thread = None

    def _run_maintenance(self):
        while not self._stop.is_set():
            try:
                self._repository.retry_accounting()
                self._maintenance()
            except Exception:
                LOGGER.exception("worker maintenance failed")
            self._stop.wait(self._options.maintenance_seconds)

    def _run(self, worker_id: str, retire: Event) -> None:
        with bind_request_limiter(self._request_limiter):
            while not self._stop.is_set() and not retire.is_set():
                try:
                    with request_slot("jobs"):
                        if self._stop.is_set() or retire.is_set():
                            return
                        claim = self._repository.claim(worker_id=worker_id,
                            lease_seconds=self._options.lease_seconds, operations=self._options.operation_filter)
                        if claim is not None:
                            asyncio.run(self._execute(claim))
                        if self._maintenance is None:
                            self._repository.retry_accounting()
                    if claim is None:
                        retire.wait(self._options.poll_seconds)
                except JobLeaseLostError:
                    LOGGER.warning("worker execution lease was lost")
                except Exception:
                    LOGGER.exception("worker cycle failed")
                    retire.wait(self._options.poll_seconds)

    async def _execute(self, claim: ClaimedJob) -> None:
        identity = claim.request_payload.get("_execution_context", {})
        context = WorkspaceContext(workspace_id=claim.workspace_id,
            actor_id=identity.get("actor_id") or "system-worker", request_id=identity.get("request_id") or claim.id)
        preferences = claim.request_payload.get("_user_preferences")
        if preferences is None and self._preference_store is not None:
            preferences = self._preference_store.get(context)
        with bind_task_id(claim.id), bind_execution_claim(claim), bind_workspace_context(context), bind_request_limiter(self._request_limiter), bind_user_preferences(preferences, self._model_profiles), bind_resource_budget(self._resource_budget, claim.id):
            await self._execute_owned(claim)

    async def _execute_owned(self, claim: ClaimedJob) -> None:
        reporter = SqlJobProgressReporter(self._repository, claim)
        queue_progress = _JobModelQueueProgress(reporter)
        with capture_llm_progress(queue_progress):
            try:
                await self._run_claimed_job(claim, reporter)
            finally:
                queue_progress.close()

    async def _run_claimed_job(self, claim: ClaimedJob, reporter: SqlJobProgressReporter) -> None:
        execution_task = asyncio.current_task()
        lease_interruption = asyncio.Event()
        heartbeat = asyncio.create_task(self._heartbeat(claim, execution_task, lease_interruption))
        cancellation = GenerationCancellationContext(claim.id)
        cancellation.register(TaskHandle(_task=execution_task))
        cancel_watcher = asyncio.create_task(_mirror_progress_cancellation(reporter, cancellation))
        try:
            reporter.raise_if_cancelled()
            services = self._get_execution_services(claim.workspace_id)
            after_summary = getattr(services, "after_summary", None)
            handler = services.job_operation_handlers.get(claim.operation)
            if handler is not None:
                deferred = await handler(claim, reporter)
                if deferred is False:
                    return
                detail = "任务已完成"
                should_enqueue_artifacts = (
                    claim.operation == "generate_video_ai_summary"
                    or (
                        claim.operation == "process_agent_video"
                        and claim.request_payload.get("processing_mode", "summary") == "summary"
                    )
                )
                if should_enqueue_artifacts and after_summary is not None:
                    after_kwargs = {"on_progress": _artifact_progress(reporter)}
                    if (
                        claim.operation == "generate_video_ai_summary"
                        and claim.request_payload.get("include_artifacts", True) is not False
                    ):
                        try:
                            if "artifacts_override" in inspect.signature(after_summary).parameters:
                                after_kwargs["artifacts_override"] = ("mindmap", "knowledge_cards")
                        except (TypeError, ValueError):
                            pass
                    failed = await after_summary(
                        str(claim.request_payload["series_id"]),
                        claim.resource_id,
                        **after_kwargs,
                    )
                    if failed:
                        reporter.update('auxiliary_failed',100,'视频已生成，部分附加产物生成失败。')
                        detail = "视频已生成；自动生成失败：" + ", ".join(failed)
                self._repository.succeed(claim, detail=detail)
                return
            if claim.operation not in {"generate_summary", "generate_transcript"}:
                self._repository.fail(
                    claim,
                    failure_code="invalid_request",
                    failure_detail=f"Unsupported job operation '{claim.operation}'.",
                    retry_delay_seconds=None,
                )
                return
            manual_transcript = _manual_transcript_from_payload(claim.request_payload)
            checkpoint_job_id = self._repository.checkpoint_job_id_for(claim)
            await services.job_summary_generator.run(
                series_id=str(claim.request_payload["series_id"]),
                video_id=claim.resource_id,
                processing_mode=str(claim.request_payload["processing_mode"]),
                transcript_enhancement_enabled=claim.request_payload.get("transcript_enhancement_enabled"),
                ai_summary_template=claim.request_payload.get("ai_summary_template") or None,
                manual_transcript=manual_transcript,
                use_saved_manual_transcript=bool(claim.request_payload.get("use_saved_manual_transcript", True)),
                progress_reporter=reporter,
                job_id=claim.id,
                checkpoint_job_id=checkpoint_job_id,
                worker_id=claim.worker_id,
                lease_token=claim.lease_token,
            )
            snapshot = self._repository.get(claim.id)
            if snapshot is None:
                raise JobLeaseLostError("Job disappeared after execution.")
            if snapshot.status == "running" and snapshot.result_content_version is not None:
                detail = "生成内容已保存"
                if claim.operation in {"generate_summary", "generate_video_ai_summary"} and after_summary is not None:
                    failed=await after_summary(str(claim.request_payload['series_id']),claim.resource_id,
                        on_progress=_artifact_progress(reporter))
                    if failed:
                        reporter.update('auxiliary_failed',100,'视频已生成，部分附加产物生成失败。')
                        detail = "生成内容已保存；自动生成失败：" + ", ".join(failed)
                self._repository.succeed(claim, detail=detail)
            elif snapshot.status != "succeeded":
                if snapshot.cancel_requested:
                    self._repository.mark_cancelled(claim, detail="任务已取消，未发布候选内容")
                else:
                    self._repository.fail(
                        claim,
                        failure_code="internal_error",
                        failure_detail="Generation completed without publishing content.",
                        retry_delay_seconds=None,
                    )
        except asyncio.CancelledError:
            # A heartbeat failure cancels async work. Synchronous work can finish,
            # but its persistence calls still verify the lease transactionally.
            if reporter.is_cancel_requested():
                self._repository.mark_cancelled(claim, detail="任务已取消")
                return
            if lease_interruption.is_set():
                raise JobLeaseLostError("Worker execution was interrupted by lease loss.")
            self._persist_technical_interruption(claim)
        except GenerateCancelledError:
            self._repository.mark_cancelled(claim, detail="任务已取消，未发布候选内容")
        except JobLeaseLostError:
            if reporter.is_cancel_requested():
                self._repository.mark_cancelled(claim, detail="任务已取消")
                return
            raise
        except Exception as error:
            # A nested asyncio.CancelledError can be how aiohttp/httpx clean up
            # an internal timeout or sibling task. Only the durable user signal
            # is authoritative outside the explicit GenerateCancelledError path.
            if reporter.is_cancel_requested():
                self._repository.mark_cancelled(claim, detail="任务已取消")
                return
            classified = _classified_error(error)
            if isinstance(classified, _BUSINESS_CANCELLATION_ERRORS):
                self._repository.mark_cancelled(claim, detail="任务已取消")
                return
            if isinstance(classified, asyncio.CancelledError):
                # Library/task cleanup can wrap a technical CancelledError. With
                # no durable user-cancel flag, retry this attempt and retain its
                # successful generation checkpoints.
                LOGGER.warning(
                    "job execution was interrupted without cancellation request",
                    extra={"job_id": claim.id, "workspace_id": claim.workspace_id, "operation": claim.operation},
                )
                self._persist_technical_interruption(claim)
                return
            LOGGER.exception("job execution failed", extra={"job_id": claim.id, "workspace_id": claim.workspace_id, "operation": claim.operation})
            self._repository.fail(
                claim,
                failure_code=_failure_code(error),
                failure_detail=_public_failure_detail(error),
                retry_delay_seconds=_retry_delay_seconds(error, attempt_no=claim.attempt_no),
            )
        finally:
            try:
                self._repository.finalize_accounting(claim.id, workspace_id=claim.workspace_id)
                snapshot = self._repository.get(claim.id, workspace_id=claim.workspace_id)
                if snapshot is not None and snapshot.parent_job_id is not None:
                    self._repository.finalize_accounting(snapshot.parent_job_id, workspace_id=claim.workspace_id)
            finally:
                heartbeat.cancel()
                cancel_watcher.cancel()
                try:
                    await heartbeat
                except asyncio.CancelledError:
                    pass
                try:
                    await cancel_watcher
                except asyncio.CancelledError:
                    pass

    def _persist_technical_interruption(self, claim: ClaimedJob) -> None:
        attempt_no = max(1, getattr(claim, "attempt_no", None) or getattr(claim, "attempt_count", 1))
        self._repository.fail(
            claim,
            failure_code="provider_unavailable",
            failure_detail="模型请求因连接或任务内部中断而停止，本次结果未发布。",
            retry_delay_seconds=_retry_delay_seconds(
                TimeoutError("technical cancellation"),
                attempt_no=attempt_no,
            ),
        )

    async def _heartbeat(
        self,
        claim: ClaimedJob,
        execution_task: asyncio.Task,
        lease_interruption: asyncio.Event,
    ) -> None:
        while not self._stop.is_set():
            await asyncio.sleep(self._options.heartbeat_seconds)
            for transient_attempt in range(2):
                try:
                    await asyncio.to_thread(
                        self._repository.renew_lease,
                        claim,
                        lease_seconds=self._options.lease_seconds,
                    )
                    break
                except JobLeaseLostError:
                    lease_interruption.set()
                    execution_task.cancel()
                    return
                except Exception:
                    if transient_attempt == 0:
                        LOGGER.warning("job %s heartbeat failed; retrying once", claim.id)
                        await asyncio.sleep(min(1.0, self._options.poll_seconds))
                        continue
                    LOGGER.exception("job %s heartbeat failed", claim.id)
                    lease_interruption.set()
                    execution_task.cancel()
                    return


def _artifact_progress(reporter: SqlJobProgressReporter) -> Callable[[str, str], None]:
    # The content is already published; extra artifacts run after it, still inside the job.
    return lambda stage, detail: reporter.update(stage, None, detail)


_BUSINESS_CANCELLATION_ERRORS = (
    GenerateCancelledError,
    DownloadCancelledError,
    ExternalDownloadCancelled,
    LLMRequestCancelled,
)
_CANCELLATION_ERRORS = (asyncio.CancelledError, *_BUSINESS_CANCELLATION_ERRORS)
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


def _error_chain(error: BaseException):
    visited: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        yield current
        current = current.__cause__ or (None if current.__suppress_context__ else current.__context__)


def _http_status(error: BaseException) -> int | None:
    status = error.code if isinstance(error, HTTPError) else getattr(error, "status_code", None)
    if status is None:
        status = getattr(getattr(error, "response", None), "status_code", None)
    return status if isinstance(status, int) and not isinstance(status, bool) else None


def _classified_error(error: BaseException) -> BaseException:
    # Preserve the outermost meaningful failure. In particular, asyncio.timeout
    # exposes TimeoutError with an aiohttp CancelledError in its cause chain;
    # the timeout is the provider failure, not a user cancellation.
    for candidate in _error_chain(error):
        if (
            isinstance(candidate, _CANCELLATION_ERRORS + (
                LLMRequestCancelled, UserVisibleError, CookieRequiredError, ContentVersionConflictError,
                ValueError, LookupError, OSError, httpx.TransportError,
            ))
            or isinstance(getattr(candidate, "retryable", None), bool)
            or _http_status(candidate) is not None
        ):
            return candidate
    return error


def _safe_error_text(error: BaseException) -> str:
    try:
        return str(error).lower()
    except Exception:
        return ""


def _is_permanent_certificate_error(error: BaseException) -> bool:
    for candidate in _error_chain(error):
        if isinstance(candidate, ssl.SSLCertVerificationError):
            return True
        if isinstance(candidate, ssl.CertificateError):
            return True
        message = _safe_error_text(candidate)
        if isinstance(candidate, (ssl.SSLError, requests.exceptions.SSLError)) and "certificate" in message:
            return True
        if (
            isinstance(candidate, (ssl.SSLError, requests.exceptions.SSLError))
            or "ssl" in message
            or "certificate" in message
        ) and any(marker in message for marker in _PERMANENT_CERTIFICATE_MARKERS):
            return True
    return False


def _is_transient_tls_error(error: BaseException) -> bool:
    if _is_permanent_certificate_error(error):
        return False
    for candidate in _error_chain(error):
        if isinstance(candidate, (ssl.SSLEOFError, ssl.SSLZeroReturnError)):
            return True
        if isinstance(candidate, (ssl.SSLError, requests.exceptions.SSLError)):
            message = _safe_error_text(candidate)
            if any(marker in message for marker in _TRANSIENT_TLS_MARKERS):
                return True
    return False


def _has_tls_error(error: BaseException) -> bool:
    return any(
        isinstance(candidate, (ssl.SSLError, requests.exceptions.SSLError))
        or isinstance(getattr(candidate, "reason", None), (ssl.SSLError, requests.exceptions.SSLError))
        for candidate in _error_chain(error)
    )


def _is_permanent_dns_error(error: BaseException) -> bool:
    transient_codes = {socket.EAI_AGAIN, getattr(socket, "EAI_TRYAGAIN", socket.EAI_AGAIN)}
    chain = list(_error_chain(error))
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


def _is_retryable(error: BaseException) -> bool:
    if isinstance(error, _BUSINESS_CANCELLATION_ERRORS + (ValueError, LookupError, ContentVersionConflictError)):
        return False
    if isinstance(error, asyncio.CancelledError):
        # At this layer a bare CancelledError is a technical interruption unless
        # the durable user-cancel signal was checked above by the worker.
        return True
    if _is_permanent_certificate_error(error) or _is_permanent_dns_error(error):
        return False
    status = _http_status(error)
    if status is not None and 400 <= status < 500 and status not in _TRANSIENT_HTTP_STATUSES and not isinstance(error, RiskControlError):
        return False
    retryable = getattr(error, "retryable", None)
    if isinstance(retryable, bool):
        return retryable
    if isinstance(error, (UserVisibleError, CookieRequiredError)):
        return False
    if status is not None:
        return status in _TRANSIENT_HTTP_STATUSES
    if isinstance(error, URLError):
        reason = error.reason
        return isinstance(reason, BaseException) and reason is not error and _is_retryable(reason)
    if _is_transient_tls_error(error):
        return True
    if isinstance(error, (TimeoutError, ConnectionError, httpx.TimeoutException, httpx.NetworkError,
                          httpx.RemoteProtocolError, requests.exceptions.Timeout, requests.exceptions.ConnectionError)):
        return True
    if isinstance(error, socket.gaierror):
        return error.errno == socket.EAI_AGAIN
    if isinstance(error, OSError) and error.errno in _TRANSIENT_NETWORK_ERRNOS:
        return True
    message = _safe_error_text(error)
    return any(marker in message for marker in _TRANSIENT_NETWORK_MARKERS)


def _failure_code(error: BaseException) -> str:
    error = _classified_error(error)
    if isinstance(error, _BUSINESS_CANCELLATION_ERRORS):
        return "cancelled"
    if isinstance(error, asyncio.CancelledError):
        return "provider_unavailable"
    if isinstance(error, UserVisibleError):
        return error.code
    if isinstance(error, RiskControlError):
        return "bilibili_risk_control"
    if isinstance(error, MediaSourceUnavailableError):
        return "media_source_unavailable"
    if isinstance(error, ContentVersionConflictError):
        return "content_conflict"
    if isinstance(error, CookieRequiredError):
        return "download_auth_required"
    if isinstance(getattr(error, "retryable", None), bool) and isinstance(getattr(error, "code", None), str):
        return error.code
    if isinstance(error, (ValueError, LookupError)):
        return "invalid_request"
    if _is_retryable(error):
        return "provider_unavailable"
    if _has_tls_error(error):
        return "provider_tls_error"
    if _is_permanent_dns_error(error):
        return "provider_dns_error"
    if _http_status(error) is not None or isinstance(error, (requests.exceptions.RequestException, URLError, httpx.TransportError)):
        return "provider_request_rejected"
    if isinstance(error, PermissionError):
        return "storage_permission_denied"
    if isinstance(error, FileNotFoundError):
        return "local_resource_missing"
    if isinstance(error, OSError):
        return "storage_full" if error.errno == errno.ENOSPC else "local_io_error"
    return "internal_error"


def _public_failure_detail(error: BaseException) -> str:
    error = _classified_error(error)
    if isinstance(error, UserVisibleError):
        return str(error)
    if isinstance(error, RiskControlError):
        return "B 站风控拦截（HTTP 412）。请更新 BILIBILI_COOKIE、将 BILIBILI_DOWNLOAD_CONCURRENCY 降到 1，或配置 BILIBILI_YTDLP_PROXY 后重试。"
    if isinstance(error, MediaSourceUnavailableError):
        return str(error)
    code = _failure_code(error)
    messages = {
        "cancelled": "任务已取消。",
        "download_auth_required": "视频下载需要有效登录或访问权限，请更新 Cookie 并确认账号有权观看。",
        "storage_full": "项目所在磁盘空间不足，请释放空间后重试。",
        "storage_permission_denied": "本地目录没有读写权限，请检查项目目录权限后重试。",
        "local_resource_missing": "本地文件或执行程序不存在，请检查配置路径后重试。",
        "local_io_error": "本地文件读写失败，请检查磁盘和目录状态后重试。",
        "provider_request_rejected": "服务拒绝了请求，请检查 API Key、访问权限和请求参数。",
        "provider_dns_error": "模型或外部服务的域名解析失败（DNS），请求未能建立连接，本次结果未发布；请检查服务地址、网络或代理，恢复后再重试。",
        "provider_tls_error": "服务连接的证书或 TLS 配置有误，请检查代理、系统时间和证书配置后重试。",
        "llm_output_invalid": "模型返回的内容格式未通过校验，本次结果未发布；可手动重试或检查模型服务。",
    }
    if code in messages:
        return messages[code]
    if code == "provider_unavailable" and _http_status(error) == 524:
        return "模型服务等待上游响应超时（HTTP 524），本次结果未发布；可稍后重试或检查模型服务的响应时间。"
    if code == "content_conflict":
        return "生成期间内容已修改，请基于最新内容重新提交。"
    if code == "invalid_request":
        return "任务参数或目标资源无效。"
    if code.startswith("provider_"):
        return (
            "模型或外部服务暂时不可用，请检查网络或稍后重试。"
            if _is_retryable(error)
            else "模型或外部服务请求失败，请检查配置、任务错误码或服务器日志。"
        )
    return "任务执行失败，请查看服务器日志。"


def _retry_delay_seconds(error: BaseException, *, attempt_no: int = 1) -> int | None:
    error = _classified_error(error)
    if not _is_retryable(error):
        return None
    delay = min(15 * 2 ** min(max(attempt_no - 1, 0), 5), 300)
    headers = getattr(getattr(error, "response", None), "headers", None)
    if headers is None:
        headers = getattr(error, "headers", {}) or {}
    for value in (getattr(error, "retry_after", None), getattr(error, "retry_after_seconds", None), headers.get("Retry-After")):
        if value is None or isinstance(value, bool):
            continue
        try:
            seconds = float(value)
        except (TypeError, ValueError, OverflowError):
            try:
                retry_at = parsedate_to_datetime(str(value))
                if retry_at.tzinfo is None:
                    retry_at = retry_at.replace(tzinfo=timezone.utc)
                seconds = (retry_at - datetime.now(timezone.utc)).total_seconds()
            except (TypeError, ValueError, OverflowError):
                continue
        if math.isfinite(seconds) and seconds >= 0:
            delay = max(delay, math.ceil(seconds))
    return delay


def _manual_transcript_from_payload(payload: dict[str, object]) -> ManualTranscriptInput | None:
    value = payload.get("manual_transcript")
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("manual_transcript payload must be an object.")
    raw_srt = value.get("raw_srt")
    filename = value.get("filename")
    if not isinstance(raw_srt, str) or not isinstance(filename, str):
        raise ValueError("manual_transcript payload is invalid.")
    return ManualTranscriptInput(
        transcript=parse_srt_transcript(raw_srt),
        raw_srt=raw_srt,
        filename=filename,
    )
