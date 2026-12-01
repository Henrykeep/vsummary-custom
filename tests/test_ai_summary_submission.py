from contextlib import contextmanager, nullcontext
from datetime import datetime, timedelta, timezone
import importlib.util
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.dialects import mysql
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_job_repository, get_workspace_context, get_workspace_services
from backend.api.routes.videos import router
from backend.core.context import WorkspaceContext
from backend.core.job_queue import JobQueueFull
from backend.core.quota import QuotaReservation
from backend.video_summary.infrastructure.persistence.control_plane_repository import (
    AiSummaryActiveConflictError, AiSummaryRequestConflictError, SqlControlPlaneRepository,
)
from backend.video_summary.infrastructure.persistence.job_repository import ClaimedJob, SqlJobRepository
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError, bind_execution_claim
from backend.video_summary.infrastructure.persistence.models import Base, IdempotencyKey, Job, JobEvent, Series, Video, Workspace


class _AiSummarySubmissionFixture:
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace-1", owner_scope_id="test", title="课程"),
                Workspace(id="workspace-2", owner_scope_id="test-other", title="其他课程")])
            session.flush()
            session.add_all([Series(id="series-1", workspace_id="workspace-1", title="课程", position=0),
                Series(id="series-2", workspace_id="workspace-2", title="其他课程", position=0)])
            session.flush()
            session.add_all([Video(id="video-1", series_id="series-1", title="课程", source_kind="video", content_version=1),
                Video(id="video-2", series_id="series-1", title="另一节", source_kind="video", content_version=1),
                Video(id="video-3", series_id="series-2", title="其他工作区", source_kind="video", content_version=1)])
        self.quota = Mock()
        self.quota.reserve_job.return_value = QuotaReservation(id="test-reservation")
        self.queue = Mock()
        self.queue.admit.side_effect = lambda **_kwargs: nullcontext()
        self.jobs = SqlJobRepository(self.sessions, quota_guard=self.quota, queue_policy=self.queue)
        self.context = WorkspaceContext("workspace-1", "actor-1", "http-request-1")
        self.request_id = str(uuid4())

    def submit(self, *, context=None, request_id=None, template="general", series_id="series-1", video_id="video-1"):
        return self.jobs.submit_video_ai_summary(context or self.context, series_id=series_id, video_id=video_id,
            template=template, request_id=request_id or self.request_id)

    def finish(self, job_id, status="succeeded"):
        with self.sessions.begin() as session:
            job = session.get(Job, job_id)
            job.status = status
            job.active_key = None
            job.finished_at = datetime.now(timezone.utc)

    def assert_counts(self, *, jobs, keys, events=None):
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Job)), jobs)
            self.assertEqual(session.scalar(select(func.count()).select_from(IdempotencyKey)), keys)
            self.assertEqual(session.scalar(select(func.count()).select_from(JobEvent)), jobs if events is None else events)


class AiSummarySubmissionTests(_AiSummarySubmissionFixture, unittest.TestCase):
    def test_checkpoint_resume_selects_only_latest_unpublished_terminal_job_for_same_actor_and_video(self):
        now = datetime.now(timezone.utc)
        with self.sessions.begin() as session:
            session.add_all([
                Job(id="old-failed", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="failed", attempt_count=3, max_attempts=3,
                    created_at=now - timedelta(minutes=4)),
                Job(id="newer-cancelled", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="cancelled", attempt_count=1, max_attempts=3,
                    created_at=now - timedelta(minutes=2)),
                Job(id="other-actor", workspace_id="workspace-1", actor_id="actor-2",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="failed", attempt_count=3, max_attempts=3,
                    created_at=now - timedelta(minutes=1)),
                Job(id="published-failed", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="failed", attempt_count=3, max_attempts=3,
                    result_content_version=4, created_at=now - timedelta(seconds=50)),
                Job(id="other-video", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-2", operation="generate_summary",
                    request_payload={}, status="failed", attempt_count=3, max_attempts=3,
                    created_at=now - timedelta(seconds=40)),
                Job(id="other-operation", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-1", operation="generate_transcript",
                    request_payload={}, status="failed", attempt_count=3, max_attempts=3,
                    created_at=now - timedelta(seconds=30)),
                Job(id="current-job", workspace_id="workspace-1", actor_id="actor-1",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="running", attempt_count=1, max_attempts=3,
                    created_at=now, started_at=now),
                Job(id="current-other", workspace_id="workspace-1", actor_id="actor-3",
                    resource_type="video", resource_id="video-1", operation="generate_summary",
                    request_payload={}, status="running", attempt_count=1, max_attempts=3,
                    created_at=now, started_at=now),
            ])
        claim = ClaimedJob(
            "current-job", "workspace-1", "video", "video-1", "generate_summary",
            {}, 1, "worker", "lease", now + timedelta(minutes=5), actor_id="actor-1",
        )
        self.assertEqual(self.jobs.checkpoint_job_id_for(claim), "newer-cancelled")
        retry = ClaimedJob(
            "current-job", "workspace-1", "video", "video-1", "generate_summary",
            {}, 2, "worker", "lease-2", now + timedelta(minutes=5), actor_id="actor-1",
        )
        self.assertEqual(self.jobs.checkpoint_job_id_for(retry), "newer-cancelled")
        with self.sessions() as session:
            pinned = session.get(Job, "current-job").request_payload
        self.assertEqual(pinned["_checkpoint_job_id"], "newer-cancelled")
        no_predecessor = ClaimedJob(
            "current-other", "workspace-1", "video", "video-1", "generate_summary",
            {}, 1, "worker", "lease", now + timedelta(minutes=5), actor_id="actor-3",
        )
        self.assertEqual(self.jobs.checkpoint_job_id_for(no_predecessor), "current-other")

    @contextmanager
    def miss_receipts_until_recovery(self):
        lookup = self.jobs._find_ai_summary_submission
        observed_sessions = []

        def stale_reads(session, *args, **kwargs):
            observed_sessions.append(session)
            if len(observed_sessions) <= 2:
                return None
            self.assertIsNot(session, observed_sessions[1])
            self.assertFalse(observed_sessions[1].in_transaction())
            return lookup(session, *args, **kwargs)

        with patch.object(self.jobs, "_find_ai_summary_submission", side_effect=stale_reads):
            yield observed_sessions

    def test_response_loss_replay_keeps_same_job_after_every_terminal_status(self):
        submitted = self.submit()
        self.assertTrue(submitted.created)
        repeated = self.submit(context=WorkspaceContext("workspace-1", "actor-1", "different-http-request"))
        self.assertEqual(repeated.id, submitted.id)
        self.assertFalse(repeated.created)
        for status in ("succeeded", "failed", "cancelled"):
            self.finish(submitted.id, status)
            with self.subTest(status=status):
                replayed = self.submit()
                self.assertEqual((replayed.id, replayed.status, replayed.created), (submitted.id, status, False))
        self.quota.reserve_job.assert_called_once()
        self.queue.admit.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=1)
        with self.sessions() as session:
            self.assertIsNone(session.scalar(select(IdempotencyKey)).expires_at)

    def test_replay_receipt_is_checked_before_current_active_job(self):
        first = self.submit()
        self.finish(first.id)
        second = self.submit(request_id=str(uuid4()))
        replayed = self.submit()
        self.assertEqual(replayed.id, first.id)
        self.assertNotEqual(replayed.id, second.id)
        self.assertEqual(replayed.status, "succeeded")
        self.assertEqual(self.quota.reserve_job.call_count, 2)

    def test_same_request_with_changed_template_or_video_is_a_conflict(self):
        first = self.submit()
        for changes in ({"template": "detailed"}, {"video_id": "video-2"}):
            with self.subTest(changes=changes), self.assertRaises(AiSummaryRequestConflictError):
                self.submit(**changes)
        self.finish(first.id)
        with self.assertRaises(AiSummaryRequestConflictError):
            self.submit(template="tutorial")
        self.quota.reserve_job.assert_called_once()
        self.assert_counts(jobs=1, keys=1)

    def test_new_request_never_aliases_an_active_job_or_another_actor(self):
        self.submit()
        for context in (self.context, WorkspaceContext("workspace-1", "actor-2", "request-2")):
            with self.subTest(actor=context.actor_id), self.assertRaises(AiSummaryActiveConflictError):
                self.submit(context=context, request_id=str(uuid4()), template="detailed")
        self.quota.reserve_job.assert_called_once()
        self.assert_counts(jobs=1, keys=1)

    def test_same_uuid_is_separate_for_other_actor_and_workspace(self):
        first = self.submit()
        self.finish(first.id)
        other_actor = self.submit(context=WorkspaceContext("workspace-1", "actor-2", "request-2"))
        other_workspace = self.submit(context=WorkspaceContext("workspace-2", "actor-1", "request-3"),
            series_id="series-2", video_id="video-3")
        self.assertEqual(len({first.id, other_actor.id, other_workspace.id}), 3)
        self.assert_counts(jobs=3, keys=3)
        with self.sessions() as session:
            self.assertEqual(len(set(session.scalars(select(IdempotencyKey.scope_id)).all())), 3)

    def test_wrong_series_deleted_resources_or_wrong_workspace_fail_before_quota(self):
        for changes in ({"series_id": "series-2"}, {"video_id": "missing"},
                {"context": WorkspaceContext("workspace-2", "actor-1", "request-2")}):
            with self.subTest(changes=changes), self.assertRaises(LookupError):
                self.submit(**changes)
        for model, identity in ((Video, "video-1"), (Series, "series-1"), (Workspace, "workspace-1")):
            with self.sessions.begin() as session:
                session.get(model, identity).deleted_at = datetime.now(timezone.utc)
            with self.subTest(deleted=model.__name__), self.assertRaises(LookupError):
                self.submit()
            with self.sessions.begin() as session:
                session.get(model, identity).deleted_at = None
        self.quota.reserve_job.assert_not_called()
        self.assert_counts(jobs=0, keys=0)

    def test_transaction_rechecks_receipt_after_pre_read_race(self):
        first = self.submit()
        lookup = self.jobs._find_ai_summary_submission
        calls = 0
        def missing_first(*args, **kwargs):
            nonlocal calls
            calls += 1
            return None if calls == 1 else lookup(*args, **kwargs)
        with patch.object(self.jobs, "_find_ai_summary_submission", side_effect=missing_first):
            replayed = self.submit()
        self.assertEqual(replayed.id, first.id)
        self.assertEqual(calls, 2)
        self.quota.reserve_job.assert_called_once()
        self.assert_counts(jobs=1, keys=1)

    def test_queue_full_race_recovers_the_same_receipt_without_new_submission(self):
        first = self.submit()
        lookup = self.jobs._find_ai_summary_submission
        calls = 0
        def missing_first(*args, **kwargs):
            nonlocal calls
            calls += 1
            return None if calls == 1 else lookup(*args, **kwargs)
        self.queue.admit.side_effect = JobQueueFull("simulated full queue")
        with patch.object(self.jobs, "_find_ai_summary_submission", side_effect=missing_first):
            replayed = self.submit()
        self.assertEqual(replayed.id, first.id)
        self.quota.reserve_job.assert_called_once()
        self.assert_counts(jobs=1, keys=1)

    def test_queue_refusal_without_receipt_never_reserves_or_creates_work(self):
        self.queue.admit.side_effect = JobQueueFull("simulated full queue")
        with self.assertRaises(JobQueueFull):
            self.submit()
        self.quota.reserve_job.assert_not_called()
        self.assert_counts(jobs=0, keys=0)

    def test_workspace_and_resource_locks_precede_quota_reservation(self):
        statements = []
        def observe_execute(state):
            statements.append(str(state.statement.compile(dialect=mysql.dialect())))
        event.listen(self.sessions.class_, "do_orm_execute", observe_execute)
        self.addCleanup(event.remove, self.sessions.class_, "do_orm_execute", observe_execute)
        def reserve(*_args):
            locks = [statement for statement in statements if "FOR UPDATE" in statement or "LOCK IN SHARE MODE" in statement]
            self.assertIn("FROM workspaces", locks[0])
            self.assertIn("LOCK IN SHARE MODE", locks[0])
            self.assertIn("FROM series", locks[1])
            self.assertIn("FOR UPDATE", locks[1])
            self.assertIn("FROM videos", locks[2])
            self.assertIn("FOR UPDATE", locks[2])
            for statement in locks:
                self.assertNotIn("JOIN", statement)
                self.assertFalse("FROM workspaces" in statement and "FOR UPDATE" in statement)
                self.assertNotIn("FROM idempotency_keys", statement)
            return QuotaReservation(id="test-reservation")
        self.quota.reserve_job.side_effect = reserve
        self.submit()
        self.quota.reserve_job.assert_called_once()

    def test_receipt_write_failure_rolls_back_job_event_and_releases_reservation(self):
        def fail_receipt(session, _flush_context, _instances):
            if any(isinstance(item, IdempotencyKey) for item in session.new):
                raise RuntimeError("simulated receipt write failure")
        event.listen(self.sessions.class_, "before_flush", fail_receipt)
        self.addCleanup(event.remove, self.sessions.class_, "before_flush", fail_receipt)
        with self.assertRaisesRegex(RuntimeError, "receipt write"):
            self.submit()
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_called_once_with("test-reservation", "AI summary submission transaction failed")
        self.assert_counts(jobs=0, keys=0)

    def test_receipt_unique_race_recovers_winner_and_releases_only_independent_loser_reservation(self):
        self.quota.reserve_job.side_effect = lambda _context, _operation, _estimate, key: QuotaReservation(id=f"reserved:{key}")
        winner = self.submit()
        self.finish(winner.id)
        with self.miss_receipts_until_recovery() as observed_sessions:
            recovered = self.submit()
        self.assertEqual((recovered.id, recovered.status, recovered.created), (winner.id, "succeeded", False))
        self.assertEqual(len(observed_sessions), 3)
        self.assert_counts(jobs=1, keys=1)
        keys = [call.args[3] for call in self.quota.reserve_job.call_args_list]
        self.assertEqual(len(set(keys)), 2)
        self.assertNotIn(self.request_id, keys)
        self.quota.release.assert_called_once_with(f"reserved:{keys[1]}", "AI summary submission transaction failed")
        with self.sessions() as session:
            self.assertEqual(session.get(Job, winner.id).request_payload["_quota_reservation"]["id"], f"reserved:{keys[0]}")

    def test_cross_series_receipt_unique_race_returns_fingerprint_conflict_after_rollback(self):
        with self.sessions.begin() as session:
            session.add(Series(id="series-other", workspace_id="workspace-1", title="其他系列", position=1))
            session.flush()
            session.add(Video(id="video-other", series_id="series-other", title="不同视频", source_kind="video", content_version=1))
        self.quota.reserve_job.side_effect = [QuotaReservation(id="winner-reservation"), QuotaReservation(id="loser-reservation")]
        winner = self.submit()
        with self.miss_receipts_until_recovery(), self.assertRaises(AiSummaryRequestConflictError):
            self.submit(series_id="series-other", video_id="video-other")
        self.assert_counts(jobs=1, keys=1)
        self.quota.release.assert_called_once_with("loser-reservation", "AI summary submission transaction failed")
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(IdempotencyKey)).job_id, winner.id)
            self.assertEqual(session.get(Job, winner.id).request_payload["_quota_reservation"]["id"], "winner-reservation")

    def test_receipt_race_never_releases_a_reservation_id_shared_with_the_winner(self):
        winner = self.submit()
        self.finish(winner.id)
        with self.miss_receipts_until_recovery():
            recovered = self.submit()
        self.assertEqual(recovered.id, winner.id)
        self.assertEqual(self.quota.reserve_job.call_count, 2)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=1)

    def test_cross_resource_receipt_conflict_does_not_release_a_shared_winner_reservation(self):
        self.submit()
        with self.miss_receipts_until_recovery(), self.assertRaises(AiSummaryRequestConflictError):
            self.submit(video_id="video-2")
        self.assertEqual(self.quota.reserve_job.call_count, 2)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=1)

    def test_submission_without_quota_guard_still_recovers_a_receipt_unique_race(self):
        self.jobs._quota_guard = None
        winner = self.submit()
        self.finish(winner.id)
        with self.miss_receipts_until_recovery():
            recovered = self.submit()
        self.assertEqual(recovered.id, winner.id)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=1)

    def test_explicit_mysql_lock_conflicts_recover_matching_receipts_after_rollback(self):
        winner = self.submit()
        self.finish(winner.id)
        for number in (1205, 1213):
            with self.subTest(number=number):
                self.quota.reserve_job.return_value = QuotaReservation(id=f"loser-{number}")
                self.quota.release.reset_mock()
                failure = OperationalError("INSERT INTO idempotency_keys", {}, Exception(number, "injected lock conflict"))

                def fail_receipt(session, _flush_context, _instances):
                    if any(isinstance(item, IdempotencyKey) for item in session.new):
                        raise failure

                event.listen(self.sessions.class_, "before_flush", fail_receipt)
                try:
                    with self.miss_receipts_until_recovery():
                        recovered = self.submit()
                finally:
                    event.remove(self.sessions.class_, "before_flush", fail_receipt)
                self.assertEqual(recovered.id, winner.id)
                self.quota.release.assert_called_once_with(f"loser-{number}", "AI summary submission transaction failed")
                self.assert_counts(jobs=1, keys=1)

    def test_receipt_errors_without_a_committed_receipt_keep_original_error_and_release_once(self):
        failures = [IntegrityError("INSERT INTO idempotency_keys", {}, Exception("injected constraint conflict")),
            *(OperationalError("INSERT INTO idempotency_keys", {}, Exception(number, "injected lock conflict")) for number in (1205, 1213))]
        for failure in failures:
            with self.subTest(error=failure.orig.args):
                self.quota.reserve_job.reset_mock()
                self.quota.release.reset_mock()

                def fail_receipt(session, _flush_context, _instances):
                    if any(isinstance(item, IdempotencyKey) for item in session.new):
                        raise failure

                event.listen(self.sessions.class_, "before_flush", fail_receipt)
                try:
                    with self.assertRaises(type(failure)) as caught:
                        self.submit()
                finally:
                    event.remove(self.sessions.class_, "before_flush", fail_receipt)
                self.assertIs(caught.exception, failure)
                self.quota.reserve_job.assert_called_once()
                self.quota.release.assert_called_once_with("test-reservation", "AI summary submission transaction failed")
                self.assert_counts(jobs=0, keys=0)

    def test_unrelated_or_invalidated_database_errors_do_not_alias_a_winning_receipt(self):
        winner = self.submit()
        self.finish(winner.id)
        failures = [OperationalError("INSERT INTO idempotency_keys", {}, Exception(1040, "too many connections")),
            OperationalError("INSERT INTO idempotency_keys", {}, Exception(1213, "connection outcome unknown"), connection_invalidated=True)]
        for failure in failures:
            with self.subTest(error=failure.orig.args, invalidated=failure.connection_invalidated):
                self.quota.reserve_job.return_value = QuotaReservation(id="independent-loser")
                self.quota.release.reset_mock()

                def fail_receipt(session, _flush_context, _instances):
                    if any(isinstance(item, IdempotencyKey) for item in session.new):
                        raise failure

                event.listen(self.sessions.class_, "before_flush", fail_receipt)
                try:
                    with self.miss_receipts_until_recovery(), self.assertRaises(OperationalError) as caught:
                        self.submit()
                finally:
                    event.remove(self.sessions.class_, "before_flush", fail_receipt)
                self.assertIs(caught.exception, failure)
                self.quota.release.assert_called_once_with("independent-loser", "AI summary submission transaction failed")
                self.assert_counts(jobs=1, keys=1)

    def test_inner_job_insert_failure_releases_quota_only_after_outer_transaction_rollback(self):
        failure = OperationalError("INSERT INTO jobs", {}, Exception(1213, "injected deadlock"))

        def fail_job(session, _flush_context, _instances):
            if any(isinstance(item, Job) for item in session.new):
                raise failure

        def released_after_rollback(*_args):
            self.assert_counts(jobs=0, keys=0)
            self.assertFalse(any(session.in_transaction() for session in submission_sessions))

        submission_sessions = []
        original_begin = self.sessions.begin

        @contextmanager
        def record_transaction():
            with original_begin() as session:
                submission_sessions.append(session)
                yield session

        self.quota.release.side_effect = released_after_rollback
        event.listen(self.sessions.class_, "before_flush", fail_job)
        try:
            with patch.object(self.sessions, "begin", side_effect=record_transaction), self.assertRaises(OperationalError) as caught:
                self.submit()
        finally:
            event.remove(self.sessions.class_, "before_flush", fail_job)
        self.assertIs(caught.exception, failure)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_called_once_with("test-reservation", "AI summary submission transaction failed")
        self.assert_counts(jobs=0, keys=0)

    def test_quota_failure_cannot_leave_a_job_or_receipt(self):
        self.quota.reserve_job.side_effect = RuntimeError("simulated quota refusal")
        with self.assertRaisesRegex(RuntimeError, "quota refusal"):
            self.submit()
        self.assert_counts(jobs=0, keys=0)
        self.quota.release.assert_not_called()

    def test_lost_execution_lease_rolls_back_submission_and_releases_once(self):
        claim = SimpleNamespace(id="missing-lease", workspace_id="workspace-1", worker_id="worker", lease_token="old")
        with bind_execution_claim(claim), self.assertRaises(JobLeaseLostError):
            self.submit()
        self.assert_counts(jobs=0, keys=0)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_called_once_with("test-reservation", "AI summary submission transaction failed")

    def test_admission_keeps_video_duration_limit_and_happens_before_sql_lock(self):
        with self.sessions.begin() as session:
            session.get(Video, "video-1").duration_ms = 90000
        self.submit()
        self.queue.admit.assert_called_once_with(actor_id="actor-1", units=1, duration_seconds=90.0)

    def test_lost_commit_ack_recovers_without_releasing_a_committed_reservation(self):
        original_sessions = self.sessions
        class LostCommitAckSessions:
            def __call__(self):
                return original_sessions()

            @contextmanager
            def begin(self):
                with original_sessions.begin() as session:
                    yield session
                raise ConnectionError("commit response lost after commit")

        self.jobs._session_factory = LostCommitAckSessions()
        submitted = self.submit()
        self.assertFalse(submitted.created)
        self.assert_counts(jobs=1, keys=1)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.jobs._session_factory = original_sessions
        self.assertEqual(self.submit().id, submitted.id)
        self.quota.reserve_job.assert_called_once()

    def test_failed_commit_releases_reservation_when_rollback_is_confirmed(self):
        original_sessions = self.sessions
        class FailedCommitSessions:
            def __call__(self):
                return original_sessions()

            @contextmanager
            def begin(self):
                with original_sessions.begin() as session:
                    yield session
                    raise ConnectionError("simulated commit failed and rolled back")

        self.jobs._session_factory = FailedCommitSessions()
        with self.assertRaisesRegex(ConnectionError, "rolled back"):
            self.submit()
        self.assert_counts(jobs=0, keys=0)
        self.quota.release.assert_called_once_with("test-reservation", "AI summary submission transaction failed")

    def test_unknown_commit_outcome_preserves_original_error_without_blind_release(self):
        original_sessions = self.sessions
        original_error = ConnectionError("unknown commit outcome")
        class UnknownCommitSessions:
            recovery = False

            def __call__(self):
                if self.recovery:
                    raise ConnectionError("database still unavailable")
                return original_sessions()

            @contextmanager
            def begin(self):
                with original_sessions.begin() as session:
                    yield session
                self.recovery = True
                raise original_error

        self.jobs._session_factory = UnknownCommitSessions()
        with self.assertRaises(ConnectionError) as caught:
            self.submit()
        self.assertIs(caught.exception, original_error)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=1)
        self.jobs._session_factory = original_sessions
        self.assertTrue(self.submit().id)
        self.quota.reserve_job.assert_called_once()

    def test_commit_recovery_requires_the_same_job_and_permanent_receipt(self):
        original_sessions = self.sessions
        original_error = ConnectionError("commit acknowledgement lost")
        class InconsistentCommitSessions:
            def __call__(self):
                return original_sessions()

            @contextmanager
            def begin(self):
                with original_sessions.begin() as session:
                    yield session
                with original_sessions.begin() as session:
                    session.delete(session.scalar(select(IdempotencyKey)))
                raise original_error

        self.jobs._session_factory = InconsistentCommitSessions()
        with self.assertRaises(ConnectionError) as caught:
            self.submit()
        self.assertIs(caught.exception, original_error)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, keys=0)

    def test_legacy_submission_without_request_id_still_works_but_cannot_alias_active(self):
        first = self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="general")
        with self.assertRaises(AiSummaryActiveConflictError):
            self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="general")
        self.finish(first.id)
        second = self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="general")
        self.assertNotEqual(first.id, second.id)
        self.assert_counts(jobs=2, keys=0)

    def test_existing_generic_key_lookups_accept_null_and_keep_legacy_expiry(self):
        first = self.submit()
        with self.sessions() as session:
            record = session.scalar(select(IdempotencyKey))
            scope_id, key, fingerprint = record.scope_id, record.key, record.request_hash
        with self.sessions.begin() as session:
            found = SqlControlPlaneRepository._find_idempotent_job(session, scope_id=scope_id, key=key, request_hash=fingerprint)
            self.assertEqual(found.id, first.id)
        control = SqlControlPlaneRepository(self.sessions)
        self.assertEqual(control._existing_idempotency_result(scope_id=scope_id, key=key, request_hash=fingerprint).id, first.id)
        with self.sessions.begin() as session:
            record = session.scalar(select(IdempotencyKey))
            record.expires_at = datetime.now(timezone.utc) - timedelta(days=1)
        self.assertIsNone(control._existing_idempotency_result(scope_id=scope_id, key=key, request_hash=fingerprint))
        with self.sessions.begin() as session:
            self.assertIsNone(control._find_idempotent_job(session, scope_id=scope_id, key=key, request_hash=fingerprint))
        self.assert_counts(jobs=1, keys=0)


class AiSummarySubmissionApiTests(_AiSummarySubmissionFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_job_repository] = lambda: self.jobs
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(workspace_id=self.context.workspace_id)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.url = "/api/videos/series-1/video-1/ai-summary/generate"

    def test_api_uuid_replay_terminal_and_typed_conflicts(self):
        request = {"request_id": self.request_id, "template": "general"}
        first = self.client.post(self.url, json=request)
        self.assertEqual(first.status_code, 202, first.text)
        job_id = first.json()["job_id"]
        conflict = self.client.post(self.url, json={**request, "template": "detailed"})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["detail"]["code"], "ai_summary_request_conflict")
        active = self.client.post(self.url, json={**request, "request_id": str(uuid4())})
        self.assertEqual(active.status_code, 409)
        self.assertEqual(active.json()["detail"]["code"], "ai_summary_active_conflict")
        self.assertNotIn(job_id, active.text)
        self.finish(job_id)
        replayed = self.client.post(self.url, json=request)
        self.assertEqual(replayed.status_code, 202)
        self.assertEqual(replayed.json()["job_id"], job_id)
        self.assertEqual(replayed.json()["status"], "succeeded")
        self.quota.reserve_job.assert_called_once()

    def test_api_invalid_uuid_ownership_fields_and_unknown_resource_do_not_submit(self):
        for request in ({"request_id": "not-a-uuid"}, {"request_id": self.request_id, "actor_id": "victim"}):
            response = self.client.post(self.url, json=request)
            self.assertEqual(response.status_code, 422)
        missing = self.client.post("/api/videos/series-2/video-1/ai-summary/generate", json={"request_id": self.request_id})
        self.assertEqual(missing.status_code, 404)
        self.quota.reserve_job.assert_not_called()

    def test_api_legacy_empty_body_remains_valid(self):
        response = self.client.post(self.url)
        self.assertEqual(response.status_code, 202, response.text)
        self.assert_counts(jobs=1, keys=0)


class DurableSubmissionMigrationTests(unittest.TestCase):
    def module(self):
        path = Path(__file__).resolve().parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0024_durable_submission_keys.py"
        spec = importlib.util.spec_from_file_location("durable_submission_migration", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_upgrade_compiles_nullable_expiry_without_mutating_receipts(self):
        module = self.module()
        output = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": output})
        with patch.object(module, "op", Operations(context)):
            module.upgrade()
        self.assertEqual(output.getvalue().strip(), "ALTER TABLE idempotency_keys CHANGE expires_at expires_at DATETIME NULL;")
        self.assertTrue(IdempotencyKey.__table__.c.expires_at.nullable)
        self.assertEqual(module.down_revision, "0023_long_learning_content")

    def test_downgrade_refuses_to_expire_permanent_receipts(self):
        module = self.module()
        for dialect in ("mysql", "mariadb"):
            operations = Mock()
            operations.get_bind.return_value = SimpleNamespace(dialect=SimpleNamespace(name=dialect))
            with self.subTest(dialect=dialect), patch.object(module, "op", operations), self.assertRaisesRegex(RuntimeError, "permanent submission receipts"):
                module.downgrade()
            operations.alter_column.assert_not_called()
            operations.execute.assert_not_called()


if __name__ == "__main__":
    unittest.main()
