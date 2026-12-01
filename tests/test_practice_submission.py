import asyncio
from contextlib import contextmanager, nullcontext
from datetime import datetime
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from sqlalchemy import create_engine, event, func, select
from sqlalchemy.dialects import mysql
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core.context import WorkspaceContext
from backend.core.job_queue import JobQueueFull
from backend.core.quota import QuotaReservation
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError, SubmittedJob
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError, bind_execution_claim
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import Base, Job, JobEvent, Series, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from backend.video_summary.practice.contracts import PracticeAttemptRequest, PracticeGenerationRequest


class PracticeSubmissionTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", owner_scope_id="test", title="测试"))
            session.flush()
            for number in (1, 2):
                series_id, video_id = f"series-{number}", f"video-{number}"
                session.add(Series(id=series_id, workspace_id="workspace", title="课程", position=number))
                session.flush()
                session.add(Video(id=video_id, series_id=series_id, title="课程", source_kind="video", content_version=1, duration_ms=60000))
                session.flush()
                session.add(Transcript(video_id=video_id, content_version=1, language="zh", source_type="manual", duration_ms=60000))
                session.add(TranscriptSegment(id=f"segment-{number}", video_id=video_id, content_version=1, ordinal=0,
                    start_ms=0, end_ms=60000, text="闭环控制需要测量输出，将实际输出和目标值比较，然后根据偏差调节控制量。"))
        self.quota = Mock()
        self.quota.reserve_job.return_value = QuotaReservation(id="reservation")
        self.queue = SimpleNamespace(admit=Mock(side_effect=lambda **_kwargs: nullcontext()))
        self.jobs = SqlJobRepository(self.sessions, quota_guard=self.quota, queue_policy=self.queue)
        self.repository = SqlPracticeRepository(self.sessions, workspace_id="workspace", job_repository=self.jobs)
        self.context = WorkspaceContext("workspace", "student", "request")
        self.request = PracticeGenerationRequest(request_id=uuid4(), question_count=3)

    def submit(self, *, video=1):
        return self.repository.submit_generation(self.context, f"series-{video}", f"video-{video}", self.request)

    def ready_practice(self, *, video=1):
        generated = self.repository.submit_generation(self.context, f"series-{video}", f"video-{video}",
            PracticeGenerationRequest(request_id=uuid4(), question_count=3))
        self.finish(generated)
        questions = [{"id": str(uuid4()), "type": "short_answer"} for _ in range(3)]
        with self.sessions.begin() as session:
            session.get(PracticeSet, generated["set_id"]).questions = questions
        request = PracticeAttemptRequest(request_id=uuid4(),
            answers=[{"question_id": question["id"], "answer": "比较目标和输出"} for question in questions])
        return generated, request

    def submit_attempt(self, generated, request, *, video=1):
        return self.repository.submit_attempt(self.context, f"series-{video}", f"video-{video}", generated["set_id"], request)

    def finish(self, envelope):
        with self.sessions.begin() as session:
            job = session.get(Job, envelope["job_id"])
            job.status = "succeeded"
            job.active_key = None

    def assert_counts(self, *, jobs, sets, attempts=0):
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Job)), jobs)
            self.assertEqual(session.scalar(select(func.count()).select_from(PracticeSet)), sets)
            self.assertEqual(session.scalar(select(func.count()).select_from(PracticeAttempt)), attempts)

    @contextmanager
    def miss_receipts_until_recovery(self, *, kind="generate", misses=2):
        method = "_generation_receipt" if kind == "generate" else "_attempt_receipt"
        original = getattr(self.repository, method)
        observed_sessions = []

        def find(*args, **kwargs):
            observed_sessions.append(args[0])
            return None if len(observed_sessions) <= misses else original(*args, **kwargs)

        with patch.object(self.repository, method, side_effect=find):
            yield observed_sessions

    def test_existing_receipt_replay_does_not_enter_queue_or_reserve_again(self):
        first = self.submit()
        self.queue.admit.side_effect = JobQueueFull("full")
        self.assertEqual(self.submit(), first)
        self.quota.reserve_job.assert_called_once()
        self.assertEqual(self.queue.admit.call_count, 1)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_changed_payload_conflicts_before_queue_admission(self):
        self.submit()
        self.request = self.request.model_copy(update={"question_count": 4})
        self.queue.admit.side_effect = JobQueueFull("full")
        with self.assertRaises(ControlPlaneConflictError):
            self.submit()
        self.assertEqual(self.queue.admit.call_count, 1)
        self.quota.reserve_job.assert_called_once()

    def test_queue_full_after_stale_pre_read_recovers_generation_in_a_fresh_session(self):
        winner = self.submit()
        self.queue.admit.side_effect = JobQueueFull("full after pre-read")
        with self.miss_receipts_until_recovery(misses=1) as observed:
            recovered = self.submit()
        self.assertEqual(recovered, winner)
        self.assertEqual(len(observed), 2)
        self.assertIsNot(observed[0], observed[1])
        self.assertTrue(all(not session.in_transaction() for session in observed))
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_queue_full_after_stale_pre_read_reports_payload_conflict_not_other_request(self):
        self.submit()
        self.request = self.request.model_copy(update={"question_count": 4})
        self.queue.admit.side_effect = JobQueueFull("full after pre-read")
        with self.miss_receipts_until_recovery(misses=1), self.assertRaises(ControlPlaneConflictError):
            self.submit()
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_queue_full_without_a_receipt_never_reserves_or_creates_work(self):
        failure = JobQueueFull("full")
        self.queue.admit.side_effect = failure
        with self.assertRaises(JobQueueFull) as caught:
            self.submit()
        self.assertIs(caught.exception, failure)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=0, sets=0)

    def test_soft_deleted_workspace_blocks_read_lookup_and_replay_without_admission(self):
        self.submit()
        with self.sessions.begin() as session:
            session.get(Workspace, "workspace").deleted_at = datetime(2026, 11, 20)
        with self.assertRaises(LookupError):
            self.repository.lookup_request(self.context, "series-1", "video-1", self.request.request_id, kind="generate")
        with self.assertRaises(LookupError):
            self.submit()
        self.assertEqual(self.queue.admit.call_count, 1)

    def test_generation_receipt_failure_rolls_back_job_and_releases_after_transaction(self):
        transactions = []
        begin = self.sessions.begin

        @contextmanager
        def recording_begin():
            with begin() as session:
                transactions.append(session)
                yield session

        def fail_receipt(session, *_args):
            if any(isinstance(item, PracticeSet) for item in session.new):
                raise RuntimeError("receipt write failed")

        def check_release(*_args):
            self.assertFalse(any(session.in_transaction() for session in transactions))
            self.assert_counts(jobs=0, sets=0)

        self.quota.release.side_effect = check_release
        event.listen(self.sessions.class_, "before_flush", fail_receipt)
        self.addCleanup(event.remove, self.sessions.class_, "before_flush", fail_receipt)
        with patch.object(self.sessions, "begin", side_effect=recording_begin), self.assertRaisesRegex(RuntimeError, "receipt write"):
            self.submit()
        self.quota.release.assert_called_once_with("reservation", "practice submission transaction failed")
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(JobEvent)), 0)

    def test_attempt_receipt_failure_rolls_back_and_releases_only_attempt_reservation(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        self.quota.reserve_job.return_value = QuotaReservation(id="attempt-reservation")

        def fail_receipt(session, *_args):
            if any(isinstance(item, PracticeAttempt) for item in session.new):
                raise RuntimeError("attempt receipt write failed")

        event.listen(self.sessions.class_, "before_flush", fail_receipt)
        self.addCleanup(event.remove, self.sessions.class_, "before_flush", fail_receipt)
        with self.assertRaisesRegex(RuntimeError, "attempt receipt"):
            self.submit_attempt(generated, request)
        self.quota.release.assert_called_once_with("attempt-reservation", "practice submission transaction failed")
        self.assert_counts(jobs=1, sets=1)

    def test_attempt_receipt_replay_survives_stale_source_and_full_queue_without_reserving(self):
        generated, request = self.ready_practice()
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2
        self.quota.reset_mock()
        self.queue.admit.reset_mock(side_effect=True)
        self.queue.admit.side_effect = JobQueueFull("full")
        reordered = request.model_copy(update={"answers": list(reversed(request.answers))})
        recovered = self.submit_attempt(generated, reordered)
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.assertEqual(recovered["attempt_id"], winner["attempt_id"])
        self.assertEqual(recovered["status"], "succeeded")
        self.queue.admit.assert_not_called()
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_queue_full_after_stale_pre_read_recovers_attempt_without_reserving(self):
        generated, request = self.ready_practice()
        winner = self.submit_attempt(generated, request)
        self.quota.reset_mock()
        self.queue.admit.side_effect = JobQueueFull("full after pre-read")
        with self.miss_receipts_until_recovery(kind="grade", misses=1) as observed:
            recovered = self.submit_attempt(generated, request)
        self.assertEqual(recovered, winner)
        self.assertEqual(len(observed), 2)
        self.assertIsNot(observed[0], observed[1])
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_queue_full_without_attempt_receipt_does_not_create_or_reserve_grading(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        failure = JobQueueFull("full")
        self.queue.admit.side_effect = failure
        with self.assertRaises(JobQueueFull) as caught:
            self.submit_attempt(generated, request)
        self.assertIs(caught.exception, failure)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_attempt_unique_race_recovers_winner_and_releases_only_independent_reservation(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        self.quota.reserve_job.side_effect = [QuotaReservation(id="winner"), QuotaReservation(id="loser")]
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        with self.miss_receipts_until_recovery(kind="grade") as observed:
            recovered = self.submit_attempt(generated, request)
        self.assertEqual(recovered["attempt_id"], winner["attempt_id"])
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.assertEqual(recovered["status"], "succeeded")
        self.assertEqual(len({id(session) for session in observed}), 3)
        reservation_keys = [call.args[3] for call in self.quota.reserve_job.call_args_list]
        self.assertEqual(len(set(reservation_keys)), 2)
        self.assertNotIn(str(request.request_id), reservation_keys)
        self.quota.release.assert_called_once_with("loser", "practice submission transaction failed")
        self.assert_counts(jobs=2, sets=1, attempts=1)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(JobEvent)), 2)
            self.assertEqual(session.get(Job, winner["job_id"]).request_payload["_quota_reservation"]["id"], "winner")

    def test_attempt_unique_race_never_releases_a_shared_winner_reservation(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        with self.miss_receipts_until_recovery(kind="grade"):
            recovered = self.submit_attempt(generated, request)
        self.assertEqual(recovered["attempt_id"], winner["attempt_id"])
        self.assertEqual(self.quota.reserve_job.call_count, 2)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)

    def assert_cross_set_attempt_collision(self, *, shared_reservation):
        first_set, first_request = self.ready_practice()
        second_set, second_request = self.ready_practice(video=2)
        second_request = second_request.model_copy(update={"request_id": first_request.request_id})
        self.quota.reset_mock()
        loser_reservation = "winner" if shared_reservation else "loser"
        self.quota.reserve_job.side_effect = [QuotaReservation(id="winner"), QuotaReservation(id=loser_reservation)]
        winner = self.submit_attempt(first_set, first_request)
        with self.miss_receipts_until_recovery(kind="grade"), self.assertRaises(ControlPlaneConflictError):
            self.submit_attempt(second_set, second_request, video=2)
        if shared_reservation:
            self.quota.release.assert_not_called()
        else:
            self.quota.release.assert_called_once_with("loser", "practice submission transaction failed")
        self.assert_counts(jobs=3, sets=2, attempts=1)
        with self.sessions() as session:
            saved = session.get(PracticeAttempt, winner["attempt_id"])
            self.assertEqual(saved.set_id, first_set["set_id"])
            self.assertEqual(session.get(Job, saved.job_id).resource_id, "video-1")

    def test_attempt_cross_set_uuid_collision_releases_only_loser_and_never_replays_other_set(self):
        self.assert_cross_set_attempt_collision(shared_reservation=False)

    def test_attempt_cross_set_uuid_collision_never_releases_shared_winner_reservation(self):
        self.assert_cross_set_attempt_collision(shared_reservation=True)

    def test_attempt_lock_conflicts_recover_winning_receipt_without_duplicate_jobs(self):
        generated, request = self.ready_practice()
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        for number in (1205, 1213):
            with self.subTest(number=number):
                self.quota.reset_mock()
                self.quota.reserve_job.return_value = QuotaReservation(id=f"loser-{number}")
                failure = OperationalError("INSERT practice_attempts", {}, Exception(number, "injected lock conflict"))

                def fail_attempt(session, *_args):
                    if any(isinstance(item, PracticeAttempt) for item in session.new):
                        raise failure

                event.listen(self.sessions.class_, "before_flush", fail_attempt)
                try:
                    with self.miss_receipts_until_recovery(kind="grade"):
                        recovered = self.submit_attempt(generated, request)
                finally:
                    event.remove(self.sessions.class_, "before_flush", fail_attempt)
                self.assertEqual(recovered["attempt_id"], winner["attempt_id"])
                self.quota.release.assert_called_once_with(f"loser-{number}", "practice submission transaction failed")
                self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_invalidated_or_unrelated_database_error_does_not_alias_a_winning_attempt(self):
        generated, request = self.ready_practice()
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        failures = [OperationalError("INSERT practice_attempts", {}, Exception(1040, "too many connections")),
            OperationalError("INSERT practice_attempts", {}, Exception(1213, "unknown connection outcome"), connection_invalidated=True)]
        for failure in failures:
            with self.subTest(error=failure.orig.args, invalidated=failure.connection_invalidated):
                self.quota.reset_mock()
                self.quota.reserve_job.return_value = QuotaReservation(id="independent-loser")

                def fail_attempt(session, *_args):
                    if any(isinstance(item, PracticeAttempt) for item in session.new):
                        raise failure

                event.listen(self.sessions.class_, "before_flush", fail_attempt)
                try:
                    with self.miss_receipts_until_recovery(kind="grade") as observed, self.assertRaises(OperationalError) as caught:
                        self.submit_attempt(generated, request)
                finally:
                    event.remove(self.sessions.class_, "before_flush", fail_attempt)
                self.assertIs(caught.exception, failure)
                self.assertEqual(len(observed), 2)
                self.quota.release.assert_called_once_with("independent-loser", "practice submission transaction failed")
                self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_inner_job_failure_releases_reservation_once_after_outer_rollback(self):
        failure = OperationalError("INSERT jobs", {}, Exception(1213, "injected deadlock"))

        def fail_job(session, *_args):
            if any(isinstance(item, Job) for item in session.new):
                raise failure

        event.listen(self.sessions.class_, "before_flush", fail_job)
        self.addCleanup(event.remove, self.sessions.class_, "before_flush", fail_job)
        with self.assertRaises(OperationalError) as caught:
            self.submit()
        self.assertIs(caught.exception, failure)
        self.quota.release.assert_called_once_with("reservation", "practice submission transaction failed")
        self.assert_counts(jobs=0, sets=0)

    def test_receipt_unique_race_recovers_same_request_and_releases_only_loser(self):
        self.quota.reserve_job.side_effect = [QuotaReservation(id="winner"), QuotaReservation(id="loser")]
        winner = self.submit()
        self.finish(winner)
        with self.miss_receipts_until_recovery():
            recovered = self.submit()
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.assertEqual(recovered["status"], "succeeded")
        self.quota.release.assert_called_once_with("loser", "practice submission transaction failed")
        self.assert_counts(jobs=1, sets=1)

    def test_unique_race_does_not_release_shared_winner_reservation(self):
        winner = self.submit()
        self.finish(winner)
        with self.miss_receipts_until_recovery():
            recovered = self.submit()
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.quota.release.assert_not_called()
        self.assertEqual(self.quota.reserve_job.call_count, 2)
        self.assert_counts(jobs=1, sets=1)

    def test_cross_video_uuid_collision_never_returns_other_video_job(self):
        self.quota.reserve_job.side_effect = [QuotaReservation(id="winner"), QuotaReservation(id="loser")]
        winner = self.submit()
        with self.miss_receipts_until_recovery(), self.assertRaises(ControlPlaneConflictError):
            self.submit(video=2)
        self.quota.release.assert_called_once_with("loser", "practice submission transaction failed")
        self.assert_counts(jobs=1, sets=1)
        with self.sessions() as session:
            self.assertEqual(session.get(Job, winner["job_id"]).resource_id, "video-1")

    def test_cross_video_collision_keeps_a_shared_winner_reservation(self):
        self.submit()
        with self.miss_receipts_until_recovery(), self.assertRaises(ControlPlaneConflictError):
            self.submit(video=2)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_generation_unique_race_without_quota_guard_recovers_winner(self):
        self.jobs._quota_guard = None
        winner = self.submit()
        self.finish(winner)
        with self.miss_receipts_until_recovery():
            recovered = self.submit()
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.assertEqual(recovered["status"], "succeeded")
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)
        with self.sessions() as session:
            self.assertNotIn("_quota_reservation", session.get(Job, winner["job_id"]).request_payload)

    def test_attempt_unique_race_without_quota_guard_recovers_winner(self):
        self.jobs._quota_guard = None
        generated, request = self.ready_practice()
        winner = self.submit_attempt(generated, request)
        self.finish(winner)
        with self.miss_receipts_until_recovery(kind="grade"):
            recovered = self.submit_attempt(generated, request)
        self.assertEqual(recovered["job_id"], winner["job_id"])
        self.assertEqual(recovered["attempt_id"], winner["attempt_id"])
        self.assertEqual(recovered["status"], "succeeded")
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_attempt_receipt_failure_without_quota_guard_still_rolls_back_job_and_events(self):
        self.jobs._quota_guard = None
        generated, request = self.ready_practice()

        def fail_attempt(session, *_args):
            if any(isinstance(item, PracticeAttempt) for item in session.new):
                raise RuntimeError("attempt write failed")

        event.listen(self.sessions.class_, "before_flush", fail_attempt)
        self.addCleanup(event.remove, self.sessions.class_, "before_flush", fail_attempt)
        with self.assertRaisesRegex(RuntimeError, "attempt write failed"):
            self.submit_attempt(generated, request)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(JobEvent)), 1)

    def test_resource_deleted_after_pre_read_is_rechecked_before_generation_reservation(self):
        for model, identifier in ((Workspace, "workspace"), (Series, "series-1"), (Video, "video-1")):
            with self.subTest(model=model.__name__):
                self.quota.reset_mock()

                def delete_during_admission(**_kwargs):
                    with self.sessions.begin() as session:
                        session.get(model, identifier).deleted_at = datetime(2026, 11, 20)
                    return nullcontext()

                self.queue.admit.side_effect = delete_during_admission
                with self.assertRaises(LookupError):
                    self.submit()
                self.quota.reserve_job.assert_not_called()
                self.quota.release.assert_not_called()
                self.assert_counts(jobs=0, sets=0)
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None

    def test_practice_deleted_after_pre_read_is_rechecked_before_attempt_reservation(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()

        def delete_during_admission(**_kwargs):
            with self.sessions.begin() as session:
                practice = session.get(PracticeSet, generated["set_id"])
                practice.deleted_at = datetime(2026, 11, 20)
                practice.questions = []
            return nullcontext()

        self.queue.admit.side_effect = delete_during_admission
        with self.assertRaises(LookupError):
            self.submit_attempt(generated, request)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_source_changed_after_pre_read_is_rechecked_before_attempt_reservation(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()

        def edit_during_admission(**_kwargs):
            with self.sessions.begin() as session:
                session.get(Video, "video-1").content_version = 2
            return nullcontext()

        self.queue.admit.side_effect = edit_during_admission
        with self.assertRaisesRegex(ControlPlaneConflictError, "原字幕内容已更新"):
            self.submit_attempt(generated, request)
        self.quota.reserve_job.assert_not_called()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_deleted_winning_receipt_is_not_replayed_or_released_during_unique_race(self):
        winner = self.submit()
        self.finish(winner)
        with self.sessions.begin() as session:
            session.get(PracticeSet, winner["set_id"]).deleted_at = datetime(2026, 11, 20)
        self.quota.reset_mock()
        self.quota.reserve_job.return_value = QuotaReservation(id="independent-loser")
        with self.miss_receipts_until_recovery(), self.assertRaises(ControlPlaneConflictError):
            self.submit()
        self.quota.release.assert_called_once_with("independent-loser", "practice submission transaction failed")
        self.assert_counts(jobs=1, sets=1)
        with self.sessions() as session:
            self.assertEqual(session.get(Job, winner["job_id"]).request_payload["_quota_reservation"]["id"], "reservation")

    def test_lost_commit_ack_recovers_existing_job_and_receipt_without_release(self):
        sessions = self.sessions

        class LostCommitAcknowledgement:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                raise ConnectionError("acknowledgement lost")

        self.repository.sessions = LostCommitAcknowledgement()
        result = self.submit()
        self.assertEqual(result["status"], "queued")
        self.assert_counts(jobs=1, sets=1)
        self.quota.release.assert_not_called()

    def test_attempt_lost_commit_ack_recovers_matching_receipt_and_original_answers(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        self.quota.reserve_job.return_value = QuotaReservation(id="attempt-reservation")
        sessions = self.sessions

        class LostCommitAcknowledgement:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                raise ConnectionError("attempt acknowledgement lost")

        self.repository.sessions = LostCommitAcknowledgement()
        recovered = self.submit_attempt(generated, request)
        self.assertEqual(recovered["status"], "queued")
        self.assertEqual(recovered["set_id"], generated["set_id"])
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)
        with self.sessions() as session:
            saved = session.get(PracticeAttempt, recovered["attempt_id"])
            self.assertEqual(saved.request_id, str(request.request_id))
            self.assertEqual(saved.job_id, recovered["job_id"])
            self.assertEqual(saved.answers, sorted([answer.model_dump(mode="json") for answer in request.answers], key=lambda answer: answer["question_id"]))

    def test_attempt_commit_ack_loss_with_deleted_practice_does_not_replay_or_release(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        sessions = self.sessions
        original_error = ConnectionError("attempt acknowledgement lost")

        class DeletedAfterCommit:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                with sessions.begin() as deletion:
                    practice = deletion.get(PracticeSet, generated["set_id"])
                    practice.deleted_at = datetime(2026, 11, 20)
                    practice.questions = []
                    attempt = deletion.scalar(select(PracticeAttempt).where(PracticeAttempt.set_id == practice.id))
                    job = deletion.get(Job, attempt.job_id)
                    job.status = "succeeded"
                    job.active_key = None
                raise original_error

        self.repository.sessions = DeletedAfterCommit()
        with self.assertRaises(ConnectionError) as caught:
            self.submit_attempt(generated, request)
        self.assertIs(caught.exception, original_error)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1, attempts=1)

    def test_attempt_commit_ack_loss_with_missing_receipt_does_not_replay_or_release(self):
        generated, request = self.ready_practice()
        self.quota.reset_mock()
        sessions = self.sessions
        original_error = ConnectionError("attempt acknowledgement lost")

        class MissingReceiptAfterCommit:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                with sessions.begin() as corruption:
                    attempt = corruption.scalar(select(PracticeAttempt).where(PracticeAttempt.set_id == generated["set_id"]))
                    corruption.delete(attempt)
                raise original_error

        self.repository.sessions = MissingReceiptAfterCommit()
        with self.assertRaises(ConnectionError) as caught:
            self.submit_attempt(generated, request)
        self.assertIs(caught.exception, original_error)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=2, sets=1)

    def test_commit_ack_loss_with_wrong_job_owner_never_returns_receipt_or_releases_reservation(self):
        sessions = self.sessions
        original_error = ConnectionError("acknowledgement lost")

        class WrongOwnerAfterCommit:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                with sessions.begin() as corruption:
                    corruption.scalar(select(Job)).actor_id = "other-student"
                raise original_error

        self.repository.sessions = WrongOwnerAfterCommit()
        with self.assertRaises(ConnectionError) as caught:
            self.submit()
        self.assertIs(caught.exception, original_error)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_failed_commit_releases_only_after_confirmed_rollback(self):
        sessions = self.sessions

        class FailedCommit:
            def __call__(self):
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                    raise ConnectionError("commit failed")

        self.repository.sessions = FailedCommit()
        with self.assertRaisesRegex(ConnectionError, "commit failed"):
            self.submit()
        self.quota.release.assert_called_once_with("reservation", "practice submission transaction failed")
        self.assert_counts(jobs=0, sets=0)

    def test_unknown_commit_and_failed_recovery_does_not_release_blindly(self):
        sessions = self.sessions
        original_error = ConnectionError("unknown commit outcome")

        class UnknownCommit:
            def __init__(self):
                self.reads = 0

            def __call__(self):
                self.reads += 1
                if self.reads > 1:
                    raise ConnectionError("recovery unavailable")
                return sessions()

            @contextmanager
            def begin(self):
                with sessions.begin() as session:
                    yield session
                raise original_error

        self.repository.sessions = UnknownCommit()
        with self.assertRaises(ConnectionError) as caught:
            self.submit()
        self.assertIs(caught.exception, original_error)
        self.quota.release.assert_not_called()
        self.assert_counts(jobs=1, sets=1)

    def test_reused_active_job_cannot_create_a_new_practice_receipt(self):
        transactional = SimpleNamespace(submit=Mock(return_value=SubmittedJob(id="different-job", created=False, status="running")))
        with patch.object(self.jobs, "in_transaction", return_value=transactional), self.assertRaises(ControlPlaneConflictError):
            self.submit()
        self.assert_counts(jobs=0, sets=0)

    def test_lock_order_uses_shared_workspace_then_series_and_video_without_join(self):
        statements = []

        def observe(state):
            statements.append(str(state.statement.compile(dialect=mysql.dialect())))

        event.listen(self.sessions.class_, "do_orm_execute", observe)
        self.addCleanup(event.remove, self.sessions.class_, "do_orm_execute", observe)
        self.submit()
        locks = [statement for statement in statements if "FOR UPDATE" in statement or "LOCK IN SHARE MODE" in statement]
        self.assertIn("FROM workspaces", locks[0])
        self.assertIn("LOCK IN SHARE MODE", locks[0])
        self.assertIn("FROM series", locks[1])
        self.assertIn("FROM videos", locks[2])
        self.assertTrue(all("JOIN" not in statement for statement in locks))

    def assert_publish_lock_order(self, *, kind):
        if kind == "generate":
            submitted = self.submit()
        else:
            generated, request = self.ready_practice()
            submitted = self.submit_attempt(generated, request)
        self.jobs._queue_policy = None
        claim = self.jobs.claim(worker_id="publication-lock-test", lease_seconds=120)
        self.assertEqual(claim.id, submitted["job_id"])
        statements = []

        def observe(state):
            statements.append(str(state.statement.compile(dialect=mysql.dialect())))

        async def publish():
            await asyncio.to_thread(self.repository.execution_data, claim)
            event.listen(self.sessions.class_, "do_orm_execute", observe)
            try:
                if kind == "generate":
                    await asyncio.to_thread(self.repository.save_questions, claim, title="原子保存", questions=[])
                else:
                    await asyncio.to_thread(self.repository.save_result, claim, {"score": None, "needs_review": True})
            finally:
                event.remove(self.sessions.class_, "do_orm_execute", observe)

        with bind_execution_claim(claim):
            asyncio.run(publish())
        locks = [statement for statement in statements if "FOR UPDATE" in statement or "LOCK IN SHARE MODE" in statement]
        expected_tables = ["jobs", "videos", "practice_sets"]
        if kind == "grade":
            expected_tables.append("practice_attempts")
        self.assertEqual(len(locks), len(expected_tables))
        for statement, table in zip(locks, expected_tables, strict=True):
            self.assertIn(f"FROM {table} \n", statement)
            self.assertIn("FOR UPDATE", statement)
            self.assertNotIn("JOIN", statement)
            self.assertNotIn("FROM series", statement)
            self.assertNotIn("FROM workspaces", statement)

    def test_generation_publish_locks_job_video_then_practice_without_resource_lock_inversion(self):
        self.assert_publish_lock_order(kind="generate")

    def test_attempt_publish_locks_job_video_practice_then_attempt_without_resource_lock_inversion(self):
        self.assert_publish_lock_order(kind="grade")

    def test_video_deleted_after_execution_read_is_rejected_by_publication_fence(self):
        self.submit()
        self.jobs._queue_policy = None
        claim = self.jobs.claim(worker_id="publication-delete-test", lease_seconds=120)

        async def publish_after_delete():
            await asyncio.to_thread(self.repository.execution_data, claim)
            with self.sessions.begin() as session:
                session.delete(session.get(Video, "video-1"))
            with self.assertRaises(ContentVersionConflictError):
                await asyncio.to_thread(self.repository.save_questions, claim, title="不应保存", questions=[])

        with bind_execution_claim(claim):
            asyncio.run(publish_after_delete())
        self.assert_counts(jobs=1, sets=0)


if __name__ == "__main__":
    unittest.main()
