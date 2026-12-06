"""Durable MySQL job ownership, progress and cancellation."""

from __future__ import annotations
from contextlib import nullcontext

import secrets
import hashlib
import logging
import json
from dataclasses import dataclass, asdict
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, sessionmaker

from backend.video_summary.infrastructure.persistence.control_plane_repository import (
    AiSummaryActiveConflictError,
    AiSummaryRequestConflictError,
    SqlControlPlaneRepository,
    SubmittedJob,
    _request_hash,
)
from backend.core.ids import new_ulid
from backend.core.job_queue import JobQueueFull
from backend.core.quota import QuotaGuard, QuotaReservation, UsageEstimate, UsageMeter, UsageRecord
from backend.core.context import WorkspaceContext
from backend.core.request_context import bind_workspace_context, get_workspace_context
from backend.video_summary.infrastructure.persistence.models import Job, JobAttempt, JobEvent, Workspace, Video, Series, VideoContentState, IdempotencyKey, OutboxEvent
from backend.core.preferences import current_preferences
from backend.shared.llm.usage import MySqlLlmUsageStore
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError
from backend.video_summary.infrastructure.persistence.job_queue import estimate_seconds


_PRIVATE_JOB_OPERATIONS = ("generate_video_practice", "grade_video_practice")


def _visible_job_query(query, *, workspace_id=None, actor_id=None):
    if workspace_id is not None:
        query = query.where(Job.workspace_id == workspace_id)
    if actor_id is not None:
        query = query.where(or_(Job.operation.not_in(_PRIVATE_JOB_OPERATIONS), Job.actor_id == actor_id))
    return query


@dataclass(frozen=True)
class JobSnapshot:
    id: str
    workspace_id: str
    parent_job_id: str | None
    resource_type: str
    resource_id: str
    operation: str
    status: str
    attempt_count: int
    max_attempts: int
    cancel_requested: bool
    failure_code: str | None
    failure_detail: str | None
    result_content_version: int | None
    started_at: datetime | None
    finished_at: datetime | None
    actor_id: str | None = None
    created_at: datetime | None = None
    accounting_status: str = "none"
    result_reference: dict[str, str] | None = None


@dataclass(frozen=True)
class ClaimedJob:
    id: str
    workspace_id: str
    resource_type: str
    resource_id: str
    operation: str
    request_payload: dict[str, Any]
    attempt_no: int
    worker_id: str
    lease_token: str
    lease_expires_at: datetime
    actor_id: str | None = None


@dataclass(frozen=True)
class JobEventSnapshot:
    sequence: int
    status: str
    stage: str
    progress: float | None
    detail: str | None
    occurred_at: datetime
    started_at: datetime | None


@dataclass(frozen=True)
class IndexRefreshPlan:
    revision: int
    generation: str | None
    changes: tuple[dict[str, Any], ...]
    completed_revision: int


class _SubmissionSessions:
    def __init__(self, session):
        self.session = session

    def __call__(self):
        return nullcontext(self.session)

    def begin(self):
        return nullcontext(self.session)


class SqlJobRepository:
    """MySQL-backed job protocol used by both local and cloud worker hosts."""

    def __init__(
        self,
        session_factory: sessionmaker[Session],
        *,
        quota_guard: QuotaGuard | None = None,
        usage_meter: UsageMeter | None = None,
        token_estimate=None,
        multimodal_estimate=None,
        queue_policy=None,
        usage_estimator=None,
        artifact_token_estimate=None,
    ) -> None:
        self._session_factory = session_factory
        self._control = SqlControlPlaneRepository(session_factory)
        self._quota_guard = quota_guard
        self._usage_meter = usage_meter
        self._token_estimate = token_estimate
        self._multimodal_estimate = multimodal_estimate
        self._queue_policy = queue_policy
        self._usage_estimator = usage_estimator
        self._artifact_token_estimate = artifact_token_estimate

    def submit(
        self,
        *,
        workspace_id: str,
        resource_type: str,
        resource_id: str,
        operation: str,
        request_payload: dict[str, Any],
        active_key: str,
        idempotency_scope_id: str | None,
        idempotency_key: str | None,
        parent_job_id: str | None = None,
        prepaid_reservation: QuotaReservation | None = None,
    ) -> SubmittedJob:
        context = get_workspace_context()
        reservation = prepaid_reservation
        payload = dict(request_payload)
        operation_id = new_ulid()
        for internal in ("_quota_reservation", "_execution_context", "_user_preferences", "_usage_estimate"):
            payload.pop(internal, None)
        if context is not None:
            payload["_execution_context"] = {"actor_id": context.actor_id, "request_id": context.request_id}
            if context.workspace_id != workspace_id:
                raise ValueError("request WorkspaceContext does not own the submitted Job.")
            preferences = current_preferences()
            if preferences is not None:
                payload["_user_preferences"] = preferences
            if idempotency_scope_id is not None:
                idempotency_scope_id = hashlib.sha256((idempotency_scope_id + ":" + context.actor_id).encode()).hexdigest()
                with self._session_factory.begin() as session:
                    from backend.video_summary.infrastructure.persistence.control_plane_repository import _request_hash
                    existing = self._control._find_idempotent_job(session, scope_id=idempotency_scope_id, key=idempotency_key, request_hash=_request_hash(payload))
                    if existing is not None:
                        return existing
            active = self.active_for_resource(workspace_id=workspace_id, resource_id=resource_id, operation=operation)
            if active is not None:
                return SubmittedJob(id=active.id, created=False, status=active.status)
            estimate = self.estimate_usage(
                context,
                resource_type,
                resource_id,
                operation_id,
                processing_mode=payload.get("processing_mode"),
                video_ids=payload.get('video_ids'),
                operation=operation,
            )
            if payload.get("manual_transcript") is not None:
                from dataclasses import replace
                estimate = replace(estimate, transcript_available=True)
            payload["_usage_estimate"] = asdict(estimate)
            from backend.core.preferences import AUTO_ARTIFACT_OPERATIONS
            independently_billed_child = operation in AUTO_ARTIFACT_OPERATIONS.values()
            if self._quota_guard is not None and (parent_job_id is None or independently_billed_child):
                if reservation is None:
                    reservation = self._quota_guard.reserve_job(context,operation,estimate,idempotency_key or estimate.operation_id)
                payload["_quota_reservation"] = {
                    "id": reservation.id,
                    "workspace_id": context.workspace_id,
                    "actor_id": context.actor_id,
                    "request_id": context.request_id,
                }
        try:
            admission = self._queue_policy.admit(
                actor_id=context.actor_id,
                units=max(1, estimate.units) if operation == "generate_series_batch" else 1,
                duration_seconds=estimate_seconds(payload["_usage_estimate"]) if "_usage_estimate" in payload else 0.0,
            ) if self._queue_policy is not None and context is not None and parent_job_id is None and resource_type in {"video", "series"} else nullcontext()
            with admission:
                submitted = self._control.submit_job(
                    job_id=operation_id,
                    workspace_id=workspace_id,
                    resource_type=resource_type,
                    resource_id=resource_id,
                    operation=operation,
                    request_payload=payload,
                    active_key=active_key,
                    idempotency_scope_id=idempotency_scope_id,
                    idempotency_key=idempotency_key,
                    parent_job_id=parent_job_id,
                )
        except Exception:
            self._release_reservation(reservation, "job submission failed")
            raise
        if not submitted.created:
            self._release_reservation(reservation, "existing job reused")
        return submitted

    def submit_video_ai_summary(self, context, *, series_id, video_id, template, request_id=None, include_artifacts=True) -> SubmittedJob:
        """原子受理一次付费生成意图；重放收据不再排队、占额或复用他人的任务。"""
        operation = "generate_video_ai_summary"
        payload = {
            "series_id": series_id,
            "video_id": video_id,
            "template": template,
            **({"include_artifacts": False} if include_artifacts is False else {}),
        }
        scope_id = hashlib.sha256(json.dumps([context.workspace_id, context.actor_id, operation],
            ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        fingerprint = _request_hash({"operation": operation, "resource_type": "video", "resource_id": video_id,
            "request_payload": payload})
        with self._session_factory() as session:
            self._require_ai_summary_video(session, context, series_id, video_id)
            existing = self._find_ai_summary_submission(session, context, scope_id, request_id, fingerprint, video_id)
            if existing is not None:
                return existing
        with bind_workspace_context(context):
            estimate = self.estimate_usage(context, "video", video_id, new_ulid(), operation=operation)
        duration_seconds = estimate_seconds(asdict(estimate))
        reservation = None
        submitted = None
        writing_receipt = False

        class SubmissionQuota:
            def reserve_job(_quota, *args):
                nonlocal reservation
                reservation = self._quota_guard.reserve_job(*args)
                return reservation

            def release(_quota, _reservation_id, _reason):
                return None

        try:
            with self.admission(context, 1, duration_seconds), self._session_factory.begin() as session:
                workspace = session.scalar(select(Workspace).where(Workspace.id == context.workspace_id,
                    Workspace.deleted_at.is_(None)).with_for_update(read=True))
                if workspace is None:
                    raise LookupError("video not found in workspace")
                self._require_ai_summary_video(session, context, series_id, video_id, lock=True)
                existing = self._find_ai_summary_submission(session, context, scope_id, request_id, fingerprint, video_id)
                if existing is not None:
                    return existing
                active = session.scalar(select(Job.id).where(Job.workspace_id == context.workspace_id,
                    Job.resource_type == "video", Job.resource_id == video_id, Job.operation == operation,
                    Job.status.in_(("queued", "retrying", "running", "cancelling", "waiting_children"))))
                if active is not None:
                    raise AiSummaryActiveConflictError("该视频已有AI概括任务正在执行，请等待后再提交。")
                with bind_workspace_context(context):
                    transactional_jobs = self.in_transaction(_SubmissionSessions(session))
                    if self._quota_guard is not None:
                        transactional_jobs._quota_guard = SubmissionQuota()
                    submitted = transactional_jobs.submit(
                        workspace_id=context.workspace_id, resource_type="video", resource_id=video_id,
                        operation=operation, request_payload=payload, active_key=f"video:{video_id}:{operation}",
                        idempotency_scope_id=None, idempotency_key=None,
                    )
                if not submitted.created:
                    raise AiSummaryActiveConflictError("该视频已有AI概括任务正在执行，请等待后再提交。")
                job = session.get(Job, submitted.id)
                saved_reservation = job.request_payload.get("_quota_reservation")
                if saved_reservation is not None:
                    reservation = QuotaReservation(id=saved_reservation["id"])
                if request_id is not None:
                    session.add(IdempotencyKey(id=new_ulid(), scope_id=scope_id, key=str(request_id),
                        request_hash=fingerprint, job_id=submitted.id, expires_at=None))
                    writing_receipt = True
                    session.flush()
                    writing_receipt = False
            return submitted
        except Exception as submission_error:
            driver_arguments = getattr(getattr(submission_error, "orig", None), "args", ())
            lock_conflict = (isinstance(submission_error, OperationalError)
                and not submission_error.connection_invalidated and driver_arguments
                and driver_arguments[0] in {1205, 1213})
            recover_receipt = request_id is not None and (isinstance(submission_error, JobQueueFull)
                or (writing_receipt and isinstance(submission_error, IntegrityError)) or lock_conflict)
            recovered = None
            recovery_conflict = None
            releasable_reservation = reservation
            if (submitted is not None and submitted.created) or recover_receipt:
                try:
                    with self._session_factory() as recovery:
                        job = recovery.get(Job, submitted.id) if submitted is not None and submitted.created else None
                        if job is not None:
                            if (job.workspace_id == context.workspace_id and job.actor_id == context.actor_id
                                    and job.resource_id == video_id and job.operation == operation):
                                if request_id is not None:
                                    receipt = self._find_ai_summary_submission(recovery, context, scope_id, request_id, fingerprint, video_id)
                                    if receipt is None or receipt.id != job.id:
                                        raise RuntimeError("Committed AI summary job is missing its matching submission receipt.")
                                return SubmittedJob(id=job.id, created=False, status=job.status)
                            raise RuntimeError("Committed AI summary job ownership does not match its submission.")
                        if recover_receipt:
                            self._require_ai_summary_video(recovery, context, series_id, video_id)
                            receipt = recovery.scalar(select(IdempotencyKey).where(
                                IdempotencyKey.scope_id == scope_id, IdempotencyKey.key == str(request_id)))
                            if receipt is not None:
                                winner = recovery.get(Job, receipt.job_id)
                                if (winner is None or winner.workspace_id != context.workspace_id
                                    or winner.actor_id != context.actor_id or winner.resource_type != "video"
                                    or winner.operation != operation):
                                    raise RuntimeError("Recovered AI summary receipt has inconsistent ownership.")
                                winner_reservation = winner.request_payload.get("_quota_reservation", {})
                                if reservation is not None and winner_reservation.get("id") == reservation.id:
                                    releasable_reservation = None
                                try:
                                    recovered = self._find_ai_summary_submission(
                                        recovery, context, scope_id, request_id, fingerprint, video_id)
                                except AiSummaryRequestConflictError as error:
                                    recovery_conflict = error
                except Exception:
                    raise submission_error
            self._release_reservation(releasable_reservation, "AI summary submission transaction failed")
            if recovery_conflict is not None:
                raise recovery_conflict from submission_error
            if recovered is not None:
                return recovered
            raise

    def submit_video_ai_summary_pipeline(
        self,
        context,
        *,
        series_id: str,
        video_id: str,
        template: str,
        request_id: str | None = None,
        retry_stage: str | None = None,
        checkpoint_job_id: str | None = None,
    ) -> SubmittedJob:
        """Queue one sequential summary -> mindmap -> knowledge-card job.

        A retry or a renewed generate request pins the previous failed/cancelled
        pipeline's checkpoint directory, so completed stages and already
        validated model responses remain reusable across processes.
        """

        operation = "generate_video_ai_summary_pipeline"
        if retry_stage is not None and retry_stage not in {"summary", "mindmap", "knowledge_cards"}:
            raise ValueError(f"Unsupported pipeline stage '{retry_stage}'.")
        if checkpoint_job_id is None:
            previous = self.latest_resumable_pipeline_job(
                workspace_id=context.workspace_id,
                actor_id=context.actor_id,
                video_id=video_id,
            )
            if previous is not None:
                previous_meta = self.job_request_meta(previous.id, workspace_id=context.workspace_id)
                checkpoint_job_id = str(previous_meta.get("checkpoint_job_id") or previous.id)
        payload: dict[str, Any] = {
            "series_id": series_id,
            "video_id": video_id,
            "template": template,
        }
        if retry_stage is not None:
            payload["retry_stage"] = retry_stage
        if checkpoint_job_id is not None:
            payload["_checkpoint_job_id"] = checkpoint_job_id
        with self._session_factory() as session:
            self._require_ai_summary_video(session, context, series_id, video_id)
        active = self.active_for_resource(
            workspace_id=context.workspace_id,
            resource_id=video_id,
            operation=operation,
        )
        if active is not None:
            raise AiSummaryActiveConflictError("该视频已有AI概括流水线任务正在执行，请等待后再提交。")
        scope_id = hashlib.sha256(
            json.dumps(
                [context.workspace_id, context.actor_id, operation],
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        with bind_workspace_context(context):
            return self.submit(
                workspace_id=context.workspace_id,
                resource_type="video",
                resource_id=video_id,
                operation=operation,
                request_payload=payload,
                active_key=f"video:{video_id}:{operation}",
                idempotency_scope_id=scope_id if request_id is not None else None,
                idempotency_key=str(request_id) if request_id is not None else None,
            )

    def latest_pipeline_job(self, *, workspace_id: str, actor_id: str, video_id: str):
        """Return the most recent AI-summary pipeline job for one video."""

        with self._session_factory() as session:
            job = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.actor_id == actor_id,
                    Job.resource_type == "video",
                    Job.resource_id == video_id,
                    Job.operation == "generate_video_ai_summary_pipeline",
                )
                .order_by(Job.created_at.desc(), Job.id.desc())
                .limit(1)
            )
            return _snapshot(job) if job is not None else None

    def latest_resumable_pipeline_job(self, *, workspace_id: str, actor_id: str, video_id: str):
        """Return the latest interrupted pipeline whose checkpoints may resume."""

        with self._session_factory() as session:
            job = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.actor_id == actor_id,
                    Job.resource_type == "video",
                    Job.resource_id == video_id,
                    Job.operation == "generate_video_ai_summary_pipeline",
                    Job.status.in_(("failed", "cancelled")),
                )
                .order_by(Job.created_at.desc(), Job.id.desc())
                .limit(1)
            )
            return _snapshot(job) if job is not None else None

    @staticmethod
    def _require_ai_summary_video(session, context, series_id, video_id, *, lock=False):
        if lock:
            series = session.scalar(select(Series).where(Series.id == series_id,
                Series.workspace_id == context.workspace_id, Series.deleted_at.is_(None)).with_for_update())
            if series is None:
                raise LookupError("video not found in workspace")
            query = select(Video).where(Video.id == video_id, Video.series_id == series_id,
                Video.deleted_at.is_(None)).with_for_update()
        else:
            query = select(Video).join(Series, Series.id == Video.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(
                Video.id == video_id, Video.series_id == series_id, Video.deleted_at.is_(None),
                Series.workspace_id == context.workspace_id, Series.deleted_at.is_(None), Workspace.deleted_at.is_(None),
            )
        if session.scalar(query) is None:
            raise LookupError("video not found in workspace")

    @staticmethod
    def _find_ai_summary_submission(session, context, scope_id, request_id, fingerprint, video_id, *, lock=False):
        if request_id is None:
            return None
        query = select(IdempotencyKey).where(IdempotencyKey.scope_id == scope_id, IdempotencyKey.key == str(request_id))
        record = session.scalar(query.with_for_update() if lock else query)
        if record is None:
            return None
        if record.request_hash != fingerprint:
            raise AiSummaryRequestConflictError("此请求标识已用于不同的生成参数，请显式创建新请求。")
        job = session.get(Job, record.job_id)
        if (job is None or job.workspace_id != context.workspace_id or job.actor_id != context.actor_id
                or job.resource_type != "video" or job.resource_id != video_id or job.operation != "generate_video_ai_summary"):
            raise RuntimeError("AI summary submission receipt is inconsistent with its owned job.")
        return SubmittedJob(id=job.id, created=False, status=job.status)

    def request_index_refresh(self, workspace_id: str, *, action: str = "refresh_all",
        series_id: str | None = None, video_id: str | None = None) -> None:
        if action not in {"refresh_all", "refresh_series", "upsert_video", "delete_video", "delete_series"}:
            raise ValueError("Unsupported index mutation.")
        with self._session_factory.begin() as session:
            workspace = session.scalar(select(Workspace).where(Workspace.id == workspace_id,
                Workspace.deleted_at.is_(None)).with_for_update())
            if workspace is None:
                raise LookupError("workspace not found")
            if action in {"upsert_video", "delete_video"}:
                owned_series = session.scalar(select(Video.series_id).join(Series, Series.id == Video.series_id)
                    .where(Video.id == video_id, Series.workspace_id == workspace_id))
                if owned_series is None:
                    # A committed deletion event proves ownership after hard deletion.
                    deletion = session.scalar(select(OutboxEvent).where(
                        OutboxEvent.workspace_id == workspace_id,
                        OutboxEvent.aggregate_id == video_id,
                        OutboxEvent.event_type == "video_deleted"))
                    if deletion is not None:
                        owned_series = deletion.payload["series_id"]
                        action = "delete_video"
                if owned_series is None or (series_id is not None and series_id != owned_series):
                    raise LookupError("video not found in workspace")
                series_id = owned_series
            elif action != "refresh_all":
                if session.scalar(select(Series.id).where(Series.id == series_id,
                    Series.workspace_id == workspace_id)) is None:
                    deletion = session.scalar(select(OutboxEvent.id).where(
                        OutboxEvent.workspace_id == workspace_id,
                        OutboxEvent.aggregate_id == series_id,
                        OutboxEvent.event_type == "series_deleted"))
                    if deletion is None:
                        raise LookupError("series not found in workspace")
                    action = "delete_series"
            workspace.index_revision_requested += 1
            changes = dict(workspace.index_pending_changes)
            change = {"action": action, "revision": workspace.index_revision_requested,
                "series_id": series_id, "video_id": video_id}
            if action == "refresh_all":
                changes = {"workspace": change}
            elif action in {"delete_series", "refresh_series"}:
                changes = {key: item for key, item in changes.items() if item.get("series_id") != series_id}
                changes[f"series:{series_id}"] = change
            elif f"series:{series_id}" in changes:
                key = f"series:{series_id}"
                changes[key] = {**changes[key], "revision": workspace.index_revision_requested}
            else:
                changes[f"video:{video_id}"] = change
            workspace.index_pending_changes = changes
            self._ensure_index_job(session, workspace_id)

    @staticmethod
    def _ensure_index_job(session, workspace_id: str) -> None:
        key = f"workspace:{workspace_id}:refresh_rag_index"
        active = session.scalar(select(Job.id).where(Job.active_key == key))
        if active is not None:
            return
        job_id = new_ulid()
        session.add(Job(id=job_id, workspace_id=workspace_id, resource_type="workspace",
            resource_id=workspace_id, operation="refresh_rag_index", status="queued",
            request_payload={"workspace_id": workspace_id}, active_key=key))
        session.flush()
        session.add(JobEvent(id=new_ulid(), job_id=job_id, sequence=1, stage="queued", progress=0.0))

    def index_generation(self, workspace_id: str) -> str | None:
        with self._session_factory() as session:
            return session.scalar(select(Workspace.index_generation).where(Workspace.id == workspace_id))

    def index_refresh_revision(self, workspace_id: str) -> int:
        with self._session_factory() as session:
            value = session.scalar(select(Workspace.index_revision_requested).where(Workspace.id == workspace_id))
            if value is None:
                raise LookupError("workspace not found")
            return value

    def index_refresh_plan(self, workspace_id: str) -> IndexRefreshPlan:
        with self._session_factory() as session:
            workspace = session.get(Workspace, workspace_id)
            if workspace is None:
                raise LookupError("workspace not found")
            return IndexRefreshPlan(workspace.index_revision_requested, workspace.index_generation,
                tuple(dict(change) for change in workspace.index_pending_changes.values()),
                workspace.index_revision_completed)

    def complete_index_refresh(self, claim: ClaimedJob, revision: int, generation: str) -> None:
        with self._session_factory.begin() as session:
            self._owned_job(session, claim, _database_now(session))
            workspace = session.scalar(select(Workspace).where(Workspace.id == claim.workspace_id).with_for_update())
            workspace.index_generation = generation
            workspace.index_revision_completed = max(workspace.index_revision_completed, revision)
            workspace.index_pending_changes = {
                key: change for key, change in workspace.index_pending_changes.items()
                if change["revision"] > revision
            }

    def children(self, job_id: str, *, workspace_id: str) -> list[JobSnapshot]:
        with self._session_factory() as session:
            jobs = session.scalars(select(Job).where(Job.parent_job_id == job_id,
                Job.workspace_id == workspace_id).order_by(Job.created_at, Job.id)).all()
            return [_snapshot(job) for job in jobs]

    def series_batch_dispatch_complete(self, job_id: str, *, workspace_id: str) -> bool:
        with self._session_factory() as session:
            dispatched = select(JobEvent.id).join(Job, Job.id == JobEvent.job_id).where(
                Job.id == job_id, Job.workspace_id == workspace_id,
                Job.operation == "generate_series_batch", JobEvent.stage == "waiting_children",
            ).exists()
            return bool(session.scalar(select(dispatched)))

    def claim(
        self,
        *,
        worker_id: str,
        lease_seconds: int,
        operations: frozenset[str] | None = None,
    ) -> ClaimedJob | None:
        if not worker_id.strip() or lease_seconds < 1:
            raise ValueError("worker_id and a positive lease_seconds are required.")
        if operations is not None and not operations:
            raise ValueError("operations must be non-empty when supplied.")
        with (self._queue_policy.lock() if self._queue_policy is not None else nullcontext()), self._session_factory.begin() as session:
            now = _database_now(session)
            self._recover_expired_leases(session, now)
            statement = select(Job).where(
                Job.status.in_(("queued", "retrying")),
                Job.available_at <= now,
                Job.cancel_requested_at.is_(None),
            )
            if operations is not None:
                statement = statement.where(Job.operation.in_(operations))
            job = session.scalar(
                statement
                .order_by(*(self._queue_policy.scheduling_order() if self._queue_policy is not None else (Job.available_at, Job.created_at)))
                .with_for_update(skip_locked=True)
                .limit(1)
            )
            if job is None:
                return None
            token = secrets.token_urlsafe(32)
            lease_expires_at = now + timedelta(seconds=lease_seconds)
            retrying_previous_attempt = job.status == "retrying"
            job.status = "running"
            job.attempt_count += 1
            job.claimed_by = worker_id
            job.lease_token = token
            job.lease_expires_at = lease_expires_at
            job.started_at = job.started_at or now
            if retrying_previous_attempt:
                # Job-level fields describe the current attempt. Historical
                # provider failures remain available on JobAttempt.
                job.failure_code = None
                job.failure_detail = None
            session.add(
                JobAttempt(
                    id=new_ulid(),
                    job_id=job.id,
                    attempt_no=job.attempt_count,
                    worker_id=worker_id,
                    lease_token=token,
                    started_at=now,
                    heartbeat_at=now,
                )
            )
            self._append_event(session, job.id, "running", "claimed", 0.0, "正在准备任务")
            return ClaimedJob(
                id=job.id,
                workspace_id=job.workspace_id,
                resource_type=job.resource_type,
                resource_id=job.resource_id,
                operation=job.operation,
                request_payload=dict(job.request_payload),
                attempt_no=job.attempt_count,
                worker_id=worker_id,
                lease_token=token,
                lease_expires_at=lease_expires_at,
                actor_id=job.actor_id,
            )

    def latest_ai_summary_state(
        self,
        *,
        workspace_id: str,
        actor_id: str,
        video_id: str,
    ) -> tuple[JobSnapshot | None, JobSnapshot | None]:
        """Return (active_job, latest_unpublished_interrupted_job) for one video's AI summary."""
        with self._session_factory() as session:
            active = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.actor_id == actor_id,
                    Job.resource_type == "video",
                    Job.resource_id == video_id,
                    Job.operation == "generate_video_ai_summary",
                    Job.status.in_(("queued", "retrying", "running", "cancelling", "waiting_children")),
                )
                .order_by(Job.created_at.desc(), Job.id.desc())
                .limit(1)
            )
            interrupted = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.actor_id == actor_id,
                    Job.resource_type == "video",
                    Job.resource_id == video_id,
                    Job.operation == "generate_video_ai_summary",
                    Job.status.in_(("failed", "cancelled")),
                    Job.result_content_version.is_(None),
                )
                .order_by(Job.created_at.desc(), Job.id.desc())
                .limit(1)
            )
            def _pack(row):
                if row is None:
                    return None
                payload = dict(row.request_payload or {})
                return {
                    "snapshot": _snapshot(row),
                    "checkpoint_job_id": str(payload.get("_checkpoint_job_id") or row.id),
                    "template": payload.get("template"),
                    "include_artifacts": payload.get("include_artifacts", True) is not False,
                }
            return (_pack(active), _pack(interrupted))

    def job_request_meta(self, job_id: str, *, workspace_id: str) -> dict[str, object]:
        with self._session_factory() as session:
            row = session.scalar(select(Job).where(Job.id == job_id, Job.workspace_id == workspace_id))
            if row is None:
                return {}
            payload = dict(row.request_payload or {})
            return {
                "checkpoint_job_id": str(payload.get("_checkpoint_job_id") or row.id),
                "series_id": payload.get("series_id"),
                "video_id": payload.get("video_id"),
                "template": payload.get("template"),
                "include_artifacts": payload.get("include_artifacts", True) is not False,
            }

    def checkpoint_job_id_for(self, claim: ClaimedJob) -> str:
        """Choose the job whose successful generation steps may be resumed.

        Checkpoints remain directory-isolated by job. A fresh generation may
        continue the latest terminal, unpublished job for the same video and
        actor. That selected parent is pinned on the current job so every
        automatic attempt reads and writes the same checkpoint directory.
        Without pinning, attempt one can resume an older job while attempt two
        switches to the current job and repeats every completed model step.
        """
        if (
            claim.resource_type != "video"
            or claim.operation
            not in {
                "generate_summary",
                "generate_transcript",
                "generate_video_ai_summary",
                "generate_video_ai_summary_pipeline",
                "process_agent_video",
            }
        ):
            return claim.id
        with self._session_factory.begin() as session:
            current = session.scalar(
                select(Job)
                .where(
                    Job.id == claim.id,
                    Job.workspace_id == claim.workspace_id,
                    Job.actor_id == claim.actor_id,
                )
                .with_for_update()
            )
            if current is None:
                raise JobLeaseLostError("Job is missing while resolving checkpoints.")
            payload = dict(current.request_payload or {})
            pinned = payload.get("_checkpoint_job_id")
            if isinstance(pinned, str) and pinned:
                return pinned
            eligible = (
                select(Job)
                .where(
                    Job.workspace_id == claim.workspace_id,
                    Job.resource_type == "video",
                    Job.resource_id == claim.resource_id,
                    Job.operation == claim.operation,
                    Job.id != claim.id,
                    Job.actor_id == claim.actor_id,
                    Job.status.in_(("failed", "cancelled")),
                    Job.result_content_version.is_(None),
                )
            )
            previous = session.scalar(eligible.order_by(Job.created_at.desc(), Job.id.desc()).limit(1))
            checkpoint_job_id = previous.id if previous is not None else claim.id
            if previous is not None:
                inherited = (previous.request_payload or {}).get("_checkpoint_job_id")
                if isinstance(inherited, str) and inherited:
                    ancestor = session.scalar(eligible.where(Job.id == inherited))
                    if ancestor is not None:
                        # Continue the directory the previous attempt actually used.
                        # Do not chase older pins: legacy attempts may have written
                        # newer successful steps into this intermediate directory.
                        checkpoint_job_id = ancestor.id
            payload["_checkpoint_job_id"] = checkpoint_job_id
            current.request_payload = payload
            return checkpoint_job_id

    def renew_lease(self, claim: ClaimedJob, *, lease_seconds: int) -> datetime:
        with self._session_factory.begin() as session:
            now = _database_now(session)
            job = self._owned_job(session, claim, now)
            expires_at = now + timedelta(seconds=lease_seconds)
            job.lease_expires_at = expires_at
            attempt = session.scalar(
                select(JobAttempt).where(
                    JobAttempt.job_id == claim.id,
                    JobAttempt.attempt_no == claim.attempt_no,
                    JobAttempt.lease_token == claim.lease_token,
                )
            )
            if attempt is None:
                raise JobLeaseLostError("Job attempt is missing.")
            attempt.heartbeat_at = now
            return expires_at

    def append_progress(
        self,
        claim: ClaimedJob,
        *,
        stage: str,
        progress: float | None,
        detail: str | None,
        allow_cancelling: bool = False,
    ) -> None:
        with self._session_factory.begin() as session:
            now = _database_now(session)
            job = self._owned_job(session, claim, now, allow_cancelling=allow_cancelling)
            self._append_event(session, job.id, job.status, stage, progress, detail)

    def cancel_requested(self, claim: ClaimedJob) -> bool:
        with self._session_factory() as session:
            job = session.get(Job, claim.id)
            if job is None:
                raise JobLeaseLostError("Job no longer exists.")
            if job.claimed_by != claim.worker_id or job.lease_token != claim.lease_token:
                raise JobLeaseLostError("Job lease was replaced.")
            return job.cancel_requested_at is not None or job.status in {"cancelling", "cancelled"}

    def request_cancel(self, job_id: str, *, workspace_id: str | None = None,
        actor_id: str | None = None) -> JobSnapshot | None:
        with self._session_factory.begin() as session:
            now = _database_now(session)
            statement = _visible_job_query(select(Job).where(Job.id == job_id),
                workspace_id=workspace_id, actor_id=actor_id)
            job = session.scalar(statement.with_for_update())
            if job is None:
                return None
            # Cancel-request and child submission lock the same parent row. A
            # child submitted before this transaction is included here; a later
            # submission observes parent.cancel_requested_at and is refused.
            children = session.scalars(select(Job).where(Job.parent_job_id == job.id,
                Job.workspace_id == job.workspace_id).with_for_update()).all()
            for child in children:
                self._request_cancel_locked(session, child, now)
            snapshot = self._request_cancel_locked(session, job, now)
        try:
            self.finalize_accounting(job_id, workspace_id=snapshot.workspace_id)
        except Exception as error:
            logging.getLogger(__name__).warning("Job cancellation committed; accounting will retry",
                extra={"job_id": job_id, "workspace_id": snapshot.workspace_id, "error_type": type(error).__name__})
        return snapshot

    def estimate_usage(self, context, resource_type, resource_id, operation_id, *, processing_mode=None, video_ids=None, operation=None):
        if processing_mode not in {None, "summary", "transcript"}:
            raise ValueError("Unsupported processing mode.")
        with self._session_factory() as session:
            query = select(
                Video.id,
                Video.duration_ms,
                Video.content_version,
                VideoContentState.transcript_version,
            ).join(Series, Video.series_id == Series.id).outerjoin(
                VideoContentState, VideoContentState.video_id == Video.id,
            ).where(Series.workspace_id == context.workspace_id, Video.deleted_at.is_(None))
            if resource_type == "video":
                rows = session.execute(query.where(Video.id == resource_id)).all()
            elif resource_type == "series":
                if video_ids is not None:
                    if not video_ids:raise ValueError('At least one video must be selected.')
                    query=query.where(Video.id.in_(video_ids))
                pending = (
                    (VideoContentState.transcript_version.is_(None))
                    | (VideoContentState.transcript_version < Video.content_version)
                    if processing_mode == "transcript"
                    else Video.content_version == 0
                )
                rows = session.execute(query.where(Series.id == resource_id,
                    True if operation == "generate_series_mindmap" else pending)).all()
            else:
                rows = []
        incoming, outgoing = self._token_estimate() if self._token_estimate is not None else (None, None)
        profile = (current_preferences() or {}).get("model_profile")
        multimodal = processing_mode != 'transcript' and (
            self._multimodal_estimate() if self._multimodal_estimate is not None else
            bool((current_preferences() or {}).get('ai_summary_multimodal_enabled')))
        if operation == "generate_series_mindmap":
            estimate = UsageEstimate(units=1 if rows else 0, operation_id=operation_id, operation=operation,
                model_profile=profile, input_tokens=incoming, output_tokens=outgoing, transcript_available=True)
            return self._usage_estimator(context,resource_type,resource_id,operation,estimate) if self._usage_estimator is not None else estimate
        child_operation = operation if operation not in {None, "generate_series_batch", "process_agent_video"} else (
            "generate_transcript" if processing_mode == "transcript" else "generate_summary")
        estimates = tuple(
            UsageEstimate(
                units=1,
                operation_id=f"{operation_id}:{row.id}",
                operation=child_operation,
                model_profile=profile,
                multimodal_enabled=multimodal,
                duration_seconds=(row.duration_ms / 1000 if row.duration_ms is not None else None),
                input_tokens=incoming,
                output_tokens=outgoing,
                transcript_available=row.transcript_version is not None and row.transcript_version > 0,
            )
            for row in rows
        )
        if resource_type == "series":
            estimate = UsageEstimate(
                units=len(estimates), operation_id=operation_id, operation="generate_series_batch",
                model_profile=profile, children=estimates,
            )
        else:
            estimate = estimates[0] if estimates else UsageEstimate(units=0, operation_id=operation_id, model_profile=profile)
        return self._usage_estimator(context,resource_type,resource_id,operation,estimate) if self._usage_estimator is not None and estimate.units else estimate

    def estimate_auto_artifacts(self, operation_id, profile, duration_seconds=None):
        from backend.core.preferences import AUTO_ARTIFACT_OPERATIONS
        enabled = (current_preferences() or {}).get("auto_generate_artifacts", [])
        if not enabled:
            return ()
        incoming, outgoing = self._token_estimate() if self._token_estimate is not None else (None, None)
        return tuple(UsageEstimate(units=1, operation_id=f"{operation_id}:{artifact}",
            operation=AUTO_ARTIFACT_OPERATIONS[artifact], model_profile=profile,
            input_tokens=counts[0], output_tokens=counts[1], transcript_available=True)
            for artifact in enabled
            for counts in [self._artifact_token_estimate(duration_seconds, artifact, profile)
                if self._artifact_token_estimate is not None else (incoming,outgoing)])

    def admission(self, context, units, duration_seconds=0.0):
        return (self._queue_policy.admit(actor_id=context.actor_id, units=units, duration_seconds=duration_seconds)
            if self._queue_policy is not None else nullcontext())

    def in_transaction(self, sessions):
        """Reuse metering dependencies while the caller owns queue admission and SQL commit."""
        return SqlJobRepository(sessions,quota_guard=self._quota_guard,usage_meter=self._usage_meter,
            token_estimate=self._token_estimate,multimodal_estimate=self._multimodal_estimate,
            # Imported rows are uncommitted; host content readers cannot see them yet.
            artifact_token_estimate=self._artifact_token_estimate)

    def submission_for_key(self, context, key):
        scope=hashlib.sha256((context.workspace_id+':'+context.actor_id).encode()).hexdigest()
        with self._session_factory() as session:
            job=session.scalar(select(Job).join(IdempotencyKey,IdempotencyKey.job_id==Job.id).where(
                IdempotencyKey.scope_id==scope,IdempotencyKey.key==key,
                Job.workspace_id==context.workspace_id,Job.actor_id==context.actor_id))
            if job is None:return None
            from backend.core.jobs import job_snapshot_payload
            return {**job_snapshot_payload(_snapshot(job)), 'video_ids':job.request_payload.get('video_ids',[])}

    def measured_usage(self, session, job):
        children = session.scalars(select(Job).where(Job.parent_job_id == job.id)).all() if job.operation == "generate_series_batch" else []
        completed = [item for item in children if item.status == "succeeded" or item.result_content_version is not None] if job.operation == "generate_series_batch" else ([job] if job.status == "succeeded" or job.result_content_version is not None else [])
        operation_ids = [job.id, *(item.id for item in children)]
        totals = MySqlLlmUsageStore(self._session_factory).summarize(range_key="all", workspace_id=job.workspace_id, actor_id=job.actor_id, operation_ids=operation_ids).total
        video_ids = [item.resource_id for item in completed if item.resource_type == "video"]
        durations = session.scalars(select(Video.duration_ms).where(Video.id.in_(video_ids))).all() if video_ids else []
        seconds = sum(durations) / 1000 if durations and all(value is not None for value in durations) else None
        preferences = job.request_payload.get("_user_preferences", {})
        return UsageRecord(units=len(completed), operation_id=job.id, operation=job.operation,
                           model_profile=preferences.get("model_profile"), duration_seconds=seconds,
                           input_tokens=totals.prompt_tokens, output_tokens=totals.completion_tokens,
                           transcript_available=job.request_payload.get("_usage_estimate", {}).get("transcript_available"),
                           multimodal_enabled=job.request_payload.get("_usage_estimate", {}).get("multimodal_enabled", False),
                           children=tuple(self.measured_usage(session, child) for child in completed) if children else ())

    def mark_series_batch_waiting(self, claim, *, child_count: int) -> None:
        if child_count < 1:
            raise ValueError("A waiting series batch requires at least one child.")
        with self._session_factory.begin() as session:
            now = _database_now(session)
            job = self._owned_job(session, claim, now)
            job.status = "waiting_children"
            job.claimed_by = None
            job.lease_token = None
            job.lease_expires_at = None
            self._finish_attempt(session, claim, now, outcome="dispatched")
            self._append_event(
                session, job.id, "waiting_children", "waiting_children", 0.0,
                f"已创建 {child_count} 个视频子任务，等待全部结束",
            )

    def reconcile_series_batches(self, limit=20) -> list[tuple[str, str]]:
        terminal = {"succeeded", "failed", "cancelled"}
        child = Job.__table__.alias("batch_child")
        finalized: list[tuple[str, str]] = []
        with self._session_factory.begin() as session:
            parents = session.scalars(
                select(Job).where(
                    Job.operation == "generate_series_batch",
                    Job.status.in_(("waiting_children", "cancelling")),
                    Job.lease_token.is_(None),
                    select(child.c.id).where(child.c.parent_job_id == Job.id).exists(),
                    ~select(child.c.id).where(child.c.parent_job_id == Job.id,
                        child.c.status.not_in(terminal)).exists(),
                ).order_by(Job.created_at).limit(limit).with_for_update(skip_locked=True)
            ).all()
            now = _database_now(session)
            for parent in parents:
                children = session.scalars(
                    select(Job).where(Job.parent_job_id == parent.id).with_for_update()
                ).all()
                if not children:
                    continue
                if any(child.status not in terminal for child in children):
                    continue
                if parent.cancel_requested_at is not None or any(child.status == "cancelled" for child in children):
                    status, detail = "cancelled", "系列任务已取消"
                elif any(child.status == "failed" for child in children):
                    status, detail = "failed", "系列任务中存在失败的视频"
                    parent.failure_code = "child_generation_failed"
                    parent.failure_detail = detail
                else:
                    status, detail = "succeeded", "系列全部视频处理完成"
                parent.status = status
                parent.active_key = None
                parent.claimed_by = None
                parent.lease_token = None
                parent.lease_expires_at = None
                parent.finished_at = now
                self._append_event(session, parent.id, status, status, 100.0, detail)
                finalized.append((parent.id, parent.workspace_id))
        return finalized

    def finalize_accounting(self, job_id: str, *, workspace_id: str) -> None:
        """Finalize after host success. Host settlement and metering must be idempotent."""
        if self._quota_guard is None:
            return
        with self._session_factory.begin() as session:
            job = session.scalar(select(Job).where(Job.id == job_id, Job.workspace_id == workspace_id).with_for_update())
            if job is None or job.status not in {"succeeded", "failed", "cancelled"}:
                return
            payload = dict(job.request_payload)
            reservation = dict(payload.get("_quota_reservation", {}))
            if not reservation or reservation.get("finalized") is True:
                return
            context = _context_from_reservation(reservation)
            if not reservation.get("id") or context is None:
                raise ValueError("Invalid accounting ownership metadata.")
            if job.operation == "generate_series_batch":
                children = session.scalars(select(Job).where(Job.parent_job_id == job.id)).all()
                if any(child.status not in {"succeeded", "failed", "cancelled"} for child in children):
                    return
            actual = self.measured_usage(session, job)
            if actual.units:
                self._quota_guard.settle(reservation["id"], actual)
                if self._usage_meter is not None:
                    self._usage_meter.record(context, actual)
            else:
                self._quota_guard.release(reservation["id"], f"job {job.status}")
            reservation["finalized"] = True
            payload["_quota_reservation"] = reservation
            job.request_payload = payload
            job.accounting_status = "settled"

    def retry_accounting(self, limit=20):
        with self._session_factory() as session:
            rows = session.execute(select(Job.id, Job.workspace_id).where(Job.accounting_status == "pending", Job.status.in_(("succeeded", "failed", "cancelled"))).order_by(Job.finished_at).limit(limit)).all()
        for job_id, workspace_id in rows:
            try:
                self.finalize_accounting(job_id, workspace_id=workspace_id)
            except Exception:
                logging.getLogger(__name__).exception("Job accounting remains pending", extra={"job_id": job_id})

    def list_jobs(self, *, workspace_id=None, actor_id=None, status=None, operation=None, offset=0, limit=50, user_tasks=True, view=None):
        if offset < 0 or not 1 <= limit <= 100:
            raise ValueError("Invalid task pagination.")
        query = self._jobs_query(workspace_id, actor_id, status, operation, user_tasks, view)
        with self._session_factory() as session:
            total = session.scalar(select(func.count()).select_from(query.subquery()))
            rows = session.scalars(query.order_by(Job.created_at.desc(), Job.id.desc()).offset(offset).limit(limit)).all()
            return {"total": total, "items": [_snapshot(row) for row in rows]}

    def job_statistics(self, *, workspace_id=None, actor_id=None, user_tasks=True):
        query = self._jobs_query(workspace_id, actor_id, None, None, user_tasks).subquery()
        with self._session_factory() as session:
            return dict(session.execute(select(query.c.status, func.count()).group_by(query.c.status)).all())

    @staticmethod
    def _jobs_query(workspace_id, actor_id, status, operation, user_tasks, view=None):
        query = select(Job)
        if workspace_id is not None:
            query = query.where(Job.workspace_id == workspace_id)
        if actor_id is not None:
            query = query.where(Job.actor_id == actor_id) if user_tasks else _visible_job_query(query, actor_id=actor_id)
        if status is not None:
            if status not in {"queued", "running", "retrying", "cancelling", "waiting_children", "succeeded", "failed", "cancelled"}:
                raise ValueError("Unsupported task status.")
            query = query.where(Job.status == status)
        if operation is not None:
            query = query.where(Job.operation == operation)
        if view is not None:
            views = {"active": ("queued", "running", "retrying", "cancelling", "waiting_children"),
                "attention": ("failed", "cancelled"), "completed": ("succeeded",), "all": ()}
            if view not in views:
                raise ValueError("Unsupported task view.")
            if views[view]:
                query = query.where(Job.status.in_(views[view]))
        if user_tasks:
            query = query.where(Job.actor_id.is_not(None), Job.resource_type.in_(("video", "series")), Job.operation != "generate_series_batch")
        return query

    def latest_events(self, job_ids, *, workspace_id, actor_id):
        if not job_ids:
            return {}
        visible_jobs = _visible_job_query(select(Job.id), workspace_id=workspace_id, actor_id=actor_id).where(Job.id.in_(job_ids))
        latest = select(JobEvent.job_id, func.max(JobEvent.sequence).label("sequence")).where(
            JobEvent.job_id.in_(visible_jobs)).group_by(JobEvent.job_id).subquery()
        with self._session_factory() as session:
            events = session.scalars(select(JobEvent).join(latest,
                (JobEvent.job_id == latest.c.job_id) & (JobEvent.sequence == latest.c.sequence))).all()
            return {event.job_id: {"sequence": event.sequence, "stage": event.stage,
                "stage_progress": event.progress, "detail": event.detail} for event in events}

    def request_cancel_for_resource(self, *, workspace_id: str, resource_id: str, operation: str) -> JobSnapshot | None:
        with self._session_factory() as session:
            job_id = session.scalar(
                select(Job.id)
                .where(Job.workspace_id == workspace_id, Job.resource_id == resource_id, Job.operation == operation, Job.status.in_(("queued", "retrying", "running", "cancelling")))
                .order_by(Job.created_at.desc())
                .limit(1)
            )
        return self.request_cancel(job_id, workspace_id=workspace_id) if job_id is not None else None

    def request_cancel_series_generation(self, *, workspace_id: str, series_id: str, run_id: str | None = None) -> list[JobSnapshot]:
        """Cancel an active series batch and every generation child it owns."""

        active_statuses = ("queued", "retrying", "running", "cancelling", "waiting_children")
        with self._session_factory.begin() as session:
            parent = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.resource_id == series_id,
                    Job.operation == "generate_series_batch",
                )
                .order_by(Job.created_at.desc())
                .with_for_update()
                .limit(1)
            )
            if parent is None:
                return []
            parent_run_id = parent.request_payload.get("run_id")
            if run_id is not None and parent_run_id != run_id:
                return []
            jobs = list(
                session.scalars(
                    select(Job)
                    .where(
                        Job.workspace_id == workspace_id,
                        Job.status.in_(active_statuses),
                        (Job.id == parent.id) | (Job.parent_job_id == parent.id),
                    )
                    .with_for_update()
                )
            )
            now = _database_now(session)
            terminal = {"succeeded", "failed", "cancelled"}
            if parent.status in terminal and any(job.id != parent.id for job in jobs):
                parent.active_key = f"series:{parent.resource_id}:generate_series_batch"
                parent.finished_at = None
                parent.failure_code = None
                parent.failure_detail = None
                parent.cancel_requested_at = now
                parent.status = "cancelling"
                self._append_event(session, parent.id, "cancelling", "cancelling", None, "已请求取消系列任务")
            elif parent.status == "waiting_children":
                parent.cancel_requested_at = now
                parent.status = "cancelling"
                self._append_event(session, parent.id, "cancelling", "cancelling", None, "已请求取消系列任务")
            elif parent.status in active_statuses:
                self._request_cancel_locked(session, parent, now)
            snapshots = [
                self._request_cancel_locked(session, job, now)
                for job in jobs
                if job.id != parent.id
            ]
            return [_snapshot(parent), *snapshots]

    def mark_cancelled(self, claim: ClaimedJob, *, detail: str) -> None:
        with self._session_factory.begin() as session:
            now = _database_now(session)
            job = self._owned_job(session, claim, now, allow_cancelling=True)
            job.status = "cancelled"
            job.active_key = None
            job.claimed_by = None
            job.lease_token = None
            job.finished_at = now
            job.lease_expires_at = None
            job.failure_code = None
            job.failure_detail = None
            self._finish_attempt(session, claim, now, outcome="cancelled")
            self._hide_empty_practice_set(session, job, now)
            self._append_event(session, job.id, "cancelled", "cancelled", None, detail)

    def succeed(self, claim: ClaimedJob, *, detail: str) -> bool:
        """Atomically finish a worker-owned Job, unless its handler already finished it."""

        with self._session_factory.begin() as session:
            now = _database_now(session)
            current = session.scalar(select(Job).where(Job.id == claim.id).with_for_update())
            if current is None:
                raise JobLeaseLostError("Job no longer exists.")
            if current.status in {"succeeded", "cancelled"}:
                return False
            job = self._owned_job(session, claim, now, allow_cancelling=True)
            if job.cancel_requested_at is not None:
                job.status = "cancelled"
                job.active_key = None
                job.claimed_by = None
                job.lease_token = None
                job.lease_expires_at = None
                job.finished_at = now
                job.failure_code = None
                job.failure_detail = None
                self._finish_attempt(session, claim, now, outcome="cancelled")
                self._hide_empty_practice_set(session, job, now)
                self._append_event(session, job.id, "cancelled", "cancelled", None, "任务已取消")
                return True
            job.status = "succeeded"
            job.active_key = None
            job.claimed_by = None
            job.lease_token = None
            job.lease_expires_at = None
            job.finished_at = now
            self._finish_attempt(session, claim, now, outcome="succeeded")
            self._append_event(session, job.id, "succeeded", "succeeded", 100.0, detail)
            if claim.operation == "refresh_rag_index":
                workspace = session.scalar(select(Workspace).where(Workspace.id == claim.workspace_id).with_for_update())
                if workspace.index_revision_requested > workspace.index_revision_completed:
                    session.flush()
                    self._ensure_index_job(session, claim.workspace_id)
            return True

    def fail(self, claim: ClaimedJob, *, failure_code: str, failure_detail: str, retry_delay_seconds: int | None) -> None:
        with self._session_factory.begin() as session:
            now = _database_now(session)
            job = self._owned_job(session, claim, now, allow_cancelling=True)
            if job.cancel_requested_at is not None:
                job.status = "cancelled"
                job.active_key = None
                job.claimed_by = None
                job.lease_token = None
                job.finished_at = now
                job.failure_code = None
                job.failure_detail = None
                self._finish_attempt(session, claim, now, outcome="cancelled")
                self._hide_empty_practice_set(session, job, now)
                self._append_event(session, job.id, "cancelled", "cancelled", None, "任务已取消")
                return
            job.failure_code = failure_code
            job.failure_detail = failure_detail
            job.lease_expires_at = None
            self._finish_attempt(session, claim, now, outcome="failed", failure_code=failure_code, failure_detail=failure_detail)
            if retry_delay_seconds is not None and job.attempt_count < job.max_attempts:
                job.status = "retrying"
                job.claimed_by = None
                job.lease_token = None
                job.available_at = now + timedelta(seconds=retry_delay_seconds)
                self._append_event(session, job.id, "retrying", "retrying", None, "任务将在稍后重试")
            else:
                job.status = "failed"
                job.active_key = None
                job.finished_at = now
                self._hide_empty_practice_set(session, job, now)
                self._append_event(session, job.id, "failed", "failed", None, failure_detail)

    def get(self, job_id: str, *, workspace_id: str | None = None,
        actor_id: str | None = None) -> JobSnapshot | None:
        with self._session_factory() as session:
            statement = _visible_job_query(select(Job).where(Job.id == job_id),
                workspace_id=workspace_id, actor_id=actor_id)
            job = session.scalar(statement)
            return _snapshot(job) if job is not None else None

    def latest_for_resource(self, *, workspace_id: str, resource_id: str, operations: tuple[str, ...]) -> JobSnapshot | None:
        if not workspace_id or not resource_id or not operations:
            raise ValueError("workspace_id, resource_id and operations are required.")
        with self._session_factory() as session:
            job = session.scalar(
                select(Job)
                .where(Job.workspace_id == workspace_id, Job.resource_id == resource_id, Job.operation.in_(operations))
                .order_by(Job.created_at.desc())
                .limit(1)
            )
            return _snapshot(job) if job is not None else None

    def active_for_resource(self, *, workspace_id: str, resource_id: str, operation: str) -> JobSnapshot | None:
        with self._session_factory() as session:
            job = session.scalar(
                select(Job)
                .where(
                    Job.workspace_id == workspace_id,
                    Job.resource_id == resource_id,
                    Job.operation == operation,
                    Job.status.in_(("queued", "retrying", "running", "cancelling", "waiting_children")),
                )
                .order_by(Job.created_at.desc())
                .limit(1)
            )
            return _snapshot(job) if job is not None else None

    def _request_cancel_locked(self, session: Session, job: Job, now: datetime) -> JobSnapshot:
        if job.status in {"succeeded", "failed", "cancelled"}:
            return _snapshot(job)
        job.cancel_requested_at = now
        job.failure_code = None
        job.failure_detail = None
        if job.status in {"queued", "retrying"}:
            job.status = "cancelled"
            job.active_key = None
            job.finished_at = now
            self._hide_empty_practice_set(session, job, now)
            self._append_event(session, job.id, "cancelled", "cancelled", None, "任务在执行前被取消")
        else:
            job.status = "cancelling"
            self._append_event(session, job.id, "cancelling", "cancelling", None, "已请求取消任务")
        return _snapshot(job)

    def _release_reservation(self, reservation: QuotaReservation | None, reason: str) -> None:
        if reservation is not None and self._quota_guard is not None:
            self._quota_guard.release(reservation.id, reason)

    def latest_event(self, job_id: str, *, workspace_id: str) -> JobEventSnapshot | None:
        with self._session_factory() as session:
            job = session.scalar(select(Job).where(Job.id == job_id, Job.workspace_id == workspace_id))
            event = session.scalar(
                select(JobEvent)
                .where(JobEvent.job_id == job_id)
                .order_by(JobEvent.sequence.desc())
                .limit(1)
            )
        if job is None or event is None:
            return None
        return JobEventSnapshot(
            sequence=event.sequence,
            status=job.status,
            stage=event.stage,
            progress=event.progress,
            detail=event.detail,
            occurred_at=event.created_at,
            started_at=job.started_at,
        )

    def events(self, job_id: str, *, after_sequence: int, workspace_id: str | None = None,
        actor_id: str | None = None) -> list[JobEventSnapshot]:
        with self._session_factory() as session:
            job_statement = _visible_job_query(select(Job).where(Job.id == job_id),
                workspace_id=workspace_id, actor_id=actor_id)
            status = session.scalar(job_statement)
            if status is None:
                return []
            rows = session.scalars(
                select(JobEvent)
                .where(JobEvent.job_id == job_id, JobEvent.sequence > after_sequence)
                .order_by(JobEvent.sequence)
            ).all()
        return [
            JobEventSnapshot(
                sequence=row.sequence,
                # 重放历史步骤时不能把它们都标成当前终态，否则客户端会在
                # 第一条旧事件处关闭连接，丢失后面的真实步骤和完成事件。
                status=(row.stage if row.stage in {"queued", "retrying", "cancelling", "succeeded", "failed", "cancelled"} else "running"),
                stage=row.stage,
                progress=row.progress,
                detail=row.detail,
                occurred_at=row.created_at,
                started_at=status.started_at,
            )
            for row in rows
        ]

    def compact_event_histories(
        self,
        job_ids: tuple[str, ...],
        *,
        workspace_id: str,
    ) -> dict[str, list[JobEventSnapshot]]:
        """Load one representative event per child and stage in a single query.

        Batch status polling used to read every event for every child separately.
        Keeping the highest-progress event in each stage (and the latest event as
        a tie-breaker) preserves stage peaks for normalization while bounding the
        response to the number of stages rather than the number of updates.
        """

        ids = tuple(dict.fromkeys(job_ids))
        if not ids:
            return {}
        stage_rank = func.row_number().over(
            partition_by=(JobEvent.job_id, JobEvent.stage),
            order_by=(
                JobEvent.progress.is_(None),
                JobEvent.progress.desc(),
                JobEvent.sequence.desc(),
            ),
        ).label("stage_rank")
        ranked = (
            select(
                JobEvent.job_id.label("job_id"),
                JobEvent.sequence.label("sequence"),
                JobEvent.stage.label("stage"),
                JobEvent.progress.label("progress"),
                JobEvent.detail.label("detail"),
                JobEvent.created_at.label("created_at"),
                Job.started_at.label("started_at"),
                stage_rank,
            )
            .join(Job, Job.id == JobEvent.job_id)
            .where(Job.workspace_id == workspace_id, JobEvent.job_id.in_(ids))
            .subquery()
        )
        with self._session_factory() as session:
            rows = session.execute(
                select(ranked)
                .where(ranked.c.stage_rank == 1)
                .order_by(ranked.c.job_id, ranked.c.sequence)
            ).all()
        histories = {job_id: [] for job_id in ids}
        for row in rows:
            histories[row.job_id].append(
                JobEventSnapshot(
                    sequence=row.sequence,
                    status=(row.stage if row.stage in {"queued", "retrying", "cancelling", "succeeded", "failed", "cancelled"} else "running"),
                    stage=row.stage,
                    progress=row.progress,
                    detail=row.detail,
                    occurred_at=row.created_at,
                    started_at=row.started_at,
                )
            )
        return histories

    def _recover_expired_leases(self, session: Session, now: datetime) -> None:
        expired = session.scalars(
            select(Job)
            .where(Job.status.in_(("running", "cancelling")), Job.lease_expires_at.is_not(None), Job.lease_expires_at < now)
            .with_for_update(skip_locked=True)
        ).all()
        for job in expired:
            attempt = session.scalar(
                select(JobAttempt).where(JobAttempt.job_id == job.id, JobAttempt.attempt_no == job.attempt_count)
            )
            if attempt is not None and attempt.finished_at is None:
                attempt.finished_at = now
                attempt.outcome = "lost_lease"
                attempt.failure_code = "lease_lost"
                attempt.failure_detail = "Worker lease expired."
            job.claimed_by = None
            job.lease_token = None
            job.lease_expires_at = None
            if job.cancel_requested_at is not None:
                job.status = "cancelled"
                job.active_key = None
                job.finished_at = now
                job.failure_code = None
                job.failure_detail = None
                self._hide_empty_practice_set(session, job, now)
                self._append_event(session, job.id, "cancelled", "cancelled", None, "Worker lease 过期后确认取消")
            elif job.attempt_count < job.max_attempts:
                job.status = "retrying"
                job.available_at = now
                self._append_event(session, job.id, "retrying", "lease_recovered", None, "Worker lease 已过期，任务将重试")
            else:
                job.status = "failed"
                job.active_key = None
                job.finished_at = now
                job.failure_code = "lease_lost"
                job.failure_detail = "Worker lease expired and retry budget is exhausted."
                self._hide_empty_practice_set(session, job, now)
                self._append_event(session, job.id, "failed", "lease_lost", None, job.failure_detail)

    @staticmethod
    def _hide_empty_practice_set(session: Session, job: Job, now: datetime) -> None:
        if job.operation != "generate_video_practice" or job.status not in {"failed", "cancelled"}:
            return
        payload = job.request_payload or {}
        set_id = payload.get("set_id")
        if (not isinstance(set_id, str)
                or payload.get("video_id") != job.resource_id
                or not isinstance(payload.get("series_id"), str)):
            return
        from backend.video_summary.infrastructure.persistence.practice_models import PracticeSet

        practice = session.scalar(
            select(PracticeSet)
            .where(
                PracticeSet.id == set_id,
                PracticeSet.workspace_id == job.workspace_id,
                PracticeSet.actor_id == job.actor_id,
                PracticeSet.series_id == payload["series_id"],
                PracticeSet.video_id == job.resource_id,
                PracticeSet.job_id == job.id,
                PracticeSet.deleted_at.is_(None),
            )
            .with_for_update()
        )
        if practice is None or practice.questions:
            return
        practice.deleted_at = now
        practice.source_snapshot = {}

    @staticmethod
    def _append_event(
        session: Session,
        job_id: str,
        status: str,
        stage: str,
        progress: float | None,
        detail: str | None,
    ) -> None:
        del status
        sequence = (session.scalar(select(func.max(JobEvent.sequence)).where(JobEvent.job_id == job_id)) or 0) + 1
        session.add(JobEvent(id=new_ulid(), job_id=job_id, sequence=sequence, stage=stage, progress=progress, detail=detail))

    @staticmethod
    def _owned_job(session: Session, claim: ClaimedJob, now: datetime, *, allow_cancelling: bool = False) -> Job:
        statuses = ("running", "cancelling") if allow_cancelling else ("running",)
        job = session.scalar(
            select(Job)
            .where(
                Job.id == claim.id,
                Job.status.in_(statuses),
                Job.claimed_by == claim.worker_id,
                Job.lease_token == claim.lease_token,
                Job.lease_expires_at.is_not(None),
                Job.lease_expires_at > now,
            )
            .with_for_update()
        )
        if job is None:
            raise JobLeaseLostError("Job lease is no longer valid.")
        return job

    @staticmethod
    def _finish_attempt(
        session: Session,
        claim: ClaimedJob,
        now: datetime,
        *,
        outcome: str,
        failure_code: str | None = None,
        failure_detail: str | None = None,
    ) -> None:
        attempt = session.scalar(
            select(JobAttempt).where(
                JobAttempt.job_id == claim.id,
                JobAttempt.attempt_no == claim.attempt_no,
                JobAttempt.lease_token == claim.lease_token,
            )
        )
        if attempt is None:
            raise JobLeaseLostError("Job attempt is missing.")
        attempt.finished_at = now
        attempt.outcome = outcome
        attempt.failure_code = failure_code
        attempt.failure_detail = failure_detail


def _snapshot(job: Job) -> JobSnapshot:
    result_reference = None
    if job.operation in {"generate_video_practice", "grade_video_practice"}:
        payload = job.request_payload or {}
        if payload.get("video_id") == job.resource_id and isinstance(payload.get("set_id"), str):
            result_reference = {key: payload[key] for key in ("series_id", "video_id", "set_id", "attempt_id")
                if isinstance(payload.get(key), str) and payload[key]}
    return JobSnapshot(
        id=job.id,
        workspace_id=job.workspace_id,
        parent_job_id=job.parent_job_id,
        resource_type=job.resource_type,
        resource_id=job.resource_id,
        operation=job.operation,
        status=job.status,
        attempt_count=job.attempt_count,
        max_attempts=job.max_attempts,
        cancel_requested=job.cancel_requested_at is not None,
        failure_code=job.failure_code,
        failure_detail=job.failure_detail,
        result_content_version=job.result_content_version,
        started_at=job.started_at,
        finished_at=job.finished_at,
        actor_id=job.actor_id, created_at=job.created_at, accounting_status=job.accounting_status,
        result_reference=result_reference,
    )


def _database_now(session: Session) -> datetime:
    """Use the database clock for every value compared with MySQL DATETIME."""

    return session.scalar(select(func.now()))


def _context_from_reservation(payload: dict[str, object]) -> WorkspaceContext | None:
    workspace_id, actor_id, request_id = payload.get("workspace_id"), payload.get("actor_id"), payload.get("request_id")
    if not all(isinstance(value, str) and value.strip() for value in (workspace_id, actor_id, request_id)):
        return None
    return WorkspaceContext(workspace_id=workspace_id, actor_id=actor_id, request_id=request_id)
