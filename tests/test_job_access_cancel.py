import asyncio
from contextlib import contextmanager
from datetime import datetime, timedelta
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_job_repository, get_workspace_context, get_workspace_services
from backend.api.routes.jobs import router, stream_job_events
from backend.core.context import WorkspaceContext
from backend.core.quota import UsageRecord
from backend.video_summary.infrastructure.persistence.job_repository import (
    ClaimedJob,
    SqlJobRepository,
    _database_now,
)
from backend.video_summary.infrastructure.persistence.models import Base, Job, JobAttempt, JobEvent, Series, Video, Workspace


PRIVATE_DETAIL = "private-practice-diagnostic"


class JobAccessCancellationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        self.repository = SqlJobRepository(self.sessions)
        self.context = WorkspaceContext("workspace", "actor-a", "test-request")
        self.number = 0
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace", owner_scope_id="owner", title="课程"),
                Workspace(id="other-workspace", owner_scope_id="other-owner", title="其他课程")])
            session.flush()
            session.add(Series(id="series", workspace_id="workspace", title="课程", position=0))
            session.flush()
            session.add(Video(id="video", series_id="series", title="课程", source_kind="video", content_version=1))
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_job_repository] = lambda: self.repository
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        # GET /api/jobs/{id} reads optional pipeline context from workspace services.
        app.dependency_overrides[get_workspace_services] = lambda: Mock(linked_series_workspace=None)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def add_job(self, *, operation="generate_video_practice", status="queued", actor_id="actor-a", workspace_id="workspace",
            parent_job_id=None, reservation=False):
        self.number += 1
        job_id = f"job-{self.number}"
        payload = {"series_id": "series", "video_id": "video", "set_id": f"set-{self.number}"}
        if reservation:
            payload["_quota_reservation"] = {"id": f"quota-{job_id}", "workspace_id": workspace_id,
                "actor_id": actor_id, "request_id": "test-request"}
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id,
                resource_type="series" if operation == "generate_series_batch" else "video",
                resource_id="series" if operation == "generate_series_batch" else "video", operation=operation,
                status=status, request_payload=payload, parent_job_id=parent_job_id,
                failure_detail=PRIVATE_DETAIL if status == "failed" else None,
                accounting_status="pending" if reservation else "none",
                active_key=job_id if status not in {"succeeded", "failed", "cancelled"} else None,
                claimed_by="worker" if status == "running" else None,
                lease_token="lease" if status == "running" else None,
                lease_expires_at=datetime.now() + timedelta(minutes=5) if status == "running" else None))
        return job_id

    def add_event(self, job_id, stage, detail=PRIVATE_DETAIL):
        self.number += 1
        with self.sessions.begin() as session:
            session.add(JobEvent(id=f"event-{self.number}", job_id=job_id, sequence=self.number, stage=stage,
                progress=100 if stage in {"succeeded", "failed", "cancelled"} else 0, detail=detail))

    def test_retrying_claim_clears_current_failure_but_preserves_attempt_history(self):
        job_id = self.add_job(status="retrying")
        with self.sessions.begin() as session:
            now = _database_now(session)
            job = session.get(Job, job_id)
            job.attempt_count = 1
            job.failure_code = "provider_unavailable"
            job.failure_detail = PRIVATE_DETAIL
            job.available_at = now - timedelta(seconds=1)
            session.add(JobAttempt(id="attempt-history", job_id=job_id, attempt_no=1,
                worker_id="worker", lease_token="old-lease", started_at=now,
                heartbeat_at=now, finished_at=now, outcome="failed",
                failure_code="provider_unavailable", failure_detail=PRIVATE_DETAIL))

        claimed = self.repository.claim(
            worker_id="worker-next", lease_seconds=60,
            operations=frozenset({"generate_video_practice"}),
        )

        self.assertEqual(claimed.id, job_id)
        snapshot = self.repository.get(job_id, workspace_id="workspace")
        self.assertEqual(snapshot.status, "running")
        self.assertIsNone(snapshot.failure_code)
        self.assertIsNone(snapshot.failure_detail)
        with self.sessions() as session:
            history = session.get(JobAttempt, "attempt-history")
            self.assertEqual(history.failure_code, "provider_unavailable")
            self.assertEqual(history.failure_detail, PRIVATE_DETAIL)

    def test_cancel_terminal_clears_stale_provider_failure_fields(self):
        queued_id = self.add_job(status="retrying")
        running_id = self.add_job(status="running")
        with self.sessions.begin() as session:
            queued = session.get(Job, queued_id)
            queued.failure_code = "provider_unavailable"
            queued.failure_detail = PRIVATE_DETAIL
            running = session.get(Job, running_id)
            running.attempt_count = 1
            running.failure_code = "provider_unavailable"
            running.failure_detail = PRIVATE_DETAIL
            session.add(JobAttempt(id="running-attempt", job_id=running_id, attempt_no=1,
                worker_id="worker", lease_token=running.lease_token,
                started_at=datetime.now(), heartbeat_at=datetime.now()))

        cancelled = self.repository.request_cancel(queued_id, workspace_id="workspace")
        self.assertEqual(cancelled.status, "cancelled")
        self.assertIsNone(cancelled.failure_code)
        self.assertIsNone(cancelled.failure_detail)

        with self.sessions() as session:
            running = session.get(Job, running_id)
            claim = ClaimedJob(
                id=running.id, workspace_id=running.workspace_id,
                resource_type=running.resource_type, resource_id=running.resource_id,
                operation=running.operation, request_payload=dict(running.request_payload),
                attempt_no=1, worker_id=running.claimed_by, lease_token=running.lease_token,
                lease_expires_at=running.lease_expires_at,
            )
        self.repository.request_cancel(running_id, workspace_id="workspace")
        self.repository.mark_cancelled(claim, detail="任务已取消")

        terminal = self.repository.get(running_id, workspace_id="workspace")
        self.assertEqual(terminal.status, "cancelled")
        self.assertIsNone(terminal.failure_code)
        self.assertIsNone(terminal.failure_detail)

    def test_other_actor_private_jobs_are_hidden_from_get_cancel_and_events(self):
        for operation in ("generate_video_practice", "grade_video_practice"):
            with self.subTest(operation=operation):
                job_id = self.add_job(operation=operation, status="failed", actor_id="actor-b")
                self.add_event(job_id, "failed")
                self.assertEqual(self.client.get("/api/jobs").json()["total"], 0)
                for suffix in ("", "/events"):
                    response = self.client.get(f"/api/jobs/{job_id}{suffix}")
                    self.assertEqual(response.status_code, 404)
                    self.assertNotIn(PRIVATE_DETAIL, response.text)
                response = self.client.post(f"/api/jobs/{job_id}/cancel")
                self.assertEqual(response.status_code, 404)
                self.assertNotIn(PRIVATE_DETAIL, response.text)

    def test_other_actor_cannot_cancel_a_queued_private_job(self):
        job_id = self.add_job(actor_id="actor-b")
        response = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(response.status_code, 404)
        with self.sessions() as session:
            job = session.get(Job, job_id)
            self.assertEqual(job.status, "queued")
            self.assertIsNone(job.cancel_requested_at)
            self.assertEqual(job.active_key, job_id)

    def test_owner_can_get_private_events_and_cancel_the_same_job(self):
        job_id = self.add_job()
        self.assertEqual(self.client.get(f"/api/jobs/{job_id}").status_code, 200)
        response = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["job_id"], job_id)
        self.assertEqual(response.json()["status"], "cancelled")
        self.assertTrue(response.json()["cancel_requested"])
        stream = self.client.get(f"/api/jobs/{job_id}/events")
        self.assertEqual(stream.status_code, 200)
        self.assertIn('"stage": "cancelled"', stream.text)

    def test_shared_nonpractice_jobs_keep_workspace_access_and_cancellation(self):
        for actor_id in ("actor-b", "system-worker", None):
            with self.subTest(actor_id=actor_id):
                job_id = self.add_job(operation="generate_summary", actor_id=actor_id)
                self.assertEqual(self.client.get(f"/api/jobs/{job_id}").status_code, 200)
                response = self.client.post(f"/api/jobs/{job_id}/cancel")
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["status"], "cancelled")
                self.assertEqual(self.client.get(f"/api/jobs/{job_id}/events").status_code, 200)

    def test_wrong_workspace_and_missing_job_are_indistinguishable(self):
        job_id = self.add_job(workspace_id="other-workspace")
        for target in (job_id, "does-not-exist"):
            with self.subTest(target=target):
                self.assertEqual(self.client.get(f"/api/jobs/{target}").status_code, 404)
                self.assertEqual(self.client.get(f"/api/jobs/{target}/events").status_code, 404)
                self.assertEqual(self.client.post(f"/api/jobs/{target}/cancel").status_code, 404)

    def test_internal_worker_calls_without_actor_keep_existing_behavior(self):
        job_id = self.add_job(actor_id="actor-b", status="failed")
        self.add_event(job_id, "failed")
        self.assertIsNotNone(self.repository.get(job_id, workspace_id="workspace"))
        self.assertTrue(self.repository.events(job_id, after_sequence=0, workspace_id="workspace"))
        self.assertEqual(self.repository.request_cancel(job_id, workspace_id="workspace").status, "failed")

    def test_workspace_task_center_includes_shared_models_and_batches_but_not_private_foreign_jobs(self):
        own = self.add_job()
        shared = self.add_job(operation="generate_summary", actor_id="actor-b")
        model = self.add_job(operation="prepare_rag_model", actor_id=None)
        batch = self.add_job(operation="generate_series_batch", status="waiting_children")
        hidden = self.add_job(operation="grade_video_practice", actor_id="actor-b")
        foreign = self.add_job(workspace_id="other-workspace", operation="generate_summary")
        with self.sessions.begin() as session:
            session.get(Job, model).resource_type = "model"
        self.add_event(model, "download", "模型第一个阶段")
        self.add_event(model, "validate", "模型当前阶段")
        payload = self.client.get("/api/jobs?scope=workspace&view=active").json()
        ids = {item["job_id"] for item in payload["items"]}
        self.assertEqual(ids, {own, shared, model, batch})
        self.assertNotIn(hidden, ids)
        self.assertNotIn(foreign, ids)
        model_item = next(item for item in payload["items"] if item["job_id"] == model)
        self.assertEqual(model_item["latest_event"]["stage"], "validate")
        self.assertEqual(model_item["latest_event"]["detail"], "模型当前阶段")
        self.assertEqual(self.client.get("/api/jobs/stats?scope=workspace").json()["by_status"], {"queued": 3, "waiting_children": 1})
        self.assertEqual({item["job_id"] for item in self.client.get("/api/jobs").json()["items"]}, {own})

    def test_task_center_filters_and_pagination_do_not_mix_outcomes(self):
        failed = self.add_job(operation="generate_summary", status="failed")
        cancelled = self.add_job(operation="generate_summary", status="cancelled")
        completed = self.add_job(operation="generate_summary", status="succeeded")
        self.assertEqual(self.client.get("/api/jobs?scope=workspace&view=attention&limit=1").json()["total"], 2)
        first = self.client.get("/api/jobs?scope=workspace&view=attention&limit=1").json()["items"][0]["job_id"]
        second = self.client.get("/api/jobs?scope=workspace&view=attention&limit=1&offset=1").json()["items"][0]["job_id"]
        self.assertEqual({first, second}, {failed, cancelled})
        self.assertEqual(self.client.get("/api/jobs?scope=workspace&view=completed").json()["items"][0]["job_id"], completed)
        self.assertEqual(self.client.get("/api/jobs?scope=invalid").status_code, 422)
        self.assertEqual(self.client.get("/api/jobs?view=invalid").status_code, 422)

    def test_repository_private_access_filter_is_enforced_inside_cancel_lock_query(self):
        job_id = self.add_job(actor_id="actor-b")
        statements = []

        def observe(state):
            if state.is_select:
                statements.append(str(state.statement.compile(dialect=mysql.dialect(), compile_kwargs={"literal_binds": True})))

        event.listen(self.sessions.class_, "do_orm_execute", observe)
        try:
            self.assertIsNone(self.repository.request_cancel(job_id, workspace_id="workspace", actor_id="actor-a"))
        finally:
            event.remove(self.sessions.class_, "do_orm_execute", observe)
        locked = [statement for statement in statements if "FOR UPDATE" in statement]
        self.assertEqual(len(locked), 1)
        predicate = locked[0].split("WHERE", 1)[1]
        self.assertIn("jobs.actor_id", predicate)
        self.assertIn("'actor-a'", predicate)
        self.assertIn("generate_video_practice", predicate)
        self.assertIn("grade_video_practice", predicate)
        self.assertIsNone(self.repository.get(job_id, workspace_id="workspace", actor_id="actor-a"))
        self.assertEqual(self.repository.events(job_id, after_sequence=0, workspace_id="workspace", actor_id="actor-a"), [])

    def test_actor_change_before_cancel_transaction_does_not_cancel_private_job(self):
        job_id = self.add_job()
        original_begin = self.sessions.begin

        @contextmanager
        def change_owner_then_begin():
            with original_begin() as session:
                session.get(Job, job_id).actor_id = "actor-b"
            with original_begin() as session:
                yield session

        with patch.object(self.sessions, "begin", side_effect=change_owner_then_begin):
            response = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(response.status_code, 404)
        with self.sessions() as session:
            self.assertEqual(session.get(Job, job_id).status, "queued")

    def test_sse_rechecks_private_ownership_after_the_initial_response(self):
        job_id = self.add_job(status="failed")
        self.add_event(job_id, "failed")

        async def read_after_owner_changed():
            response = await stream_job_events(job_id, self.repository, self.context, 0)
            with self.sessions.begin() as session:
                session.get(Job, job_id).actor_id = "actor-b"
            return "".join([chunk async for chunk in response.body_iterator])

        self.assertEqual(asyncio.run(read_after_owner_changed()), "")

    def test_cancel_reports_committed_state_when_accounting_fails_then_retries_settlement(self):
        quota = Mock()
        quota.release.side_effect = RuntimeError("secret-api-key-must-not-be-logged")
        self.repository._quota_guard = quota
        job_id = self.add_job(reservation=True)
        with patch.object(self.repository, "measured_usage", return_value=UsageRecord()), self.assertLogs(level="WARNING") as captured:
            response = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "cancelled")
        self.assertNotIn("secret-api-key", response.text)
        self.assertNotIn("secret-api-key", "\n".join(captured.output))
        with self.sessions() as session:
            job = session.get(Job, job_id)
            self.assertEqual(job.status, "cancelled")
            self.assertEqual(job.accounting_status, "pending")
            self.assertIsNot(job.request_payload["_quota_reservation"].get("finalized"), True)
        quota.release.side_effect = None
        with patch.object(self.repository, "measured_usage", return_value=UsageRecord()):
            self.repository.retry_accounting()
        with self.sessions() as session:
            job = session.get(Job, job_id)
            self.assertEqual(job.accounting_status, "settled")
            self.assertTrue(job.request_payload["_quota_reservation"]["finalized"])
        self.assertEqual(quota.release.call_count, 2)
        quota.settle.assert_not_called()

    def test_running_cancel_is_not_prematurely_reported_as_terminal(self):
        job_id = self.add_job(status="running")
        response = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "cancelling")
        self.assertTrue(response.json()["cancel_requested"])
        with self.sessions() as session:
            self.assertEqual(session.get(Job, job_id).lease_token, "lease")

    def test_repeated_cancel_does_not_add_work_or_change_existing_terminal_status(self):
        for status in ("queued", "retrying", "succeeded", "failed", "cancelled"):
            with self.subTest(status=status):
                job_id = self.add_job(status=status)
                first = self.client.post(f"/api/jobs/{job_id}/cancel")
                second = self.client.post(f"/api/jobs/{job_id}/cancel")
                self.assertEqual(first.json(), second.json())
                self.assertEqual(first.json()["status"], "cancelled" if status in {"queued", "retrying"} else status)

    def test_waiting_batch_has_finished_dispatch_but_not_processing(self):
        parent = self.add_job(operation="generate_series_batch", status="waiting_children")
        self.add_event(parent, "waiting_children")
        self.add_job(operation="generate_summary", status="queued", parent_job_id=parent)
        result = self.client.get(f"/api/jobs/{parent}").json()
        self.assertTrue(result["dispatch_complete"])
        self.assertFalse(result["batch_complete"])

    def test_terminal_batch_dispatch_is_proven_by_waiting_event_not_child_existence(self):
        for status in ("failed", "cancelled"):
            for dispatched in (False, True):
                with self.subTest(status=status, dispatched=dispatched):
                    parent = self.add_job(operation="generate_series_batch", status=status)
                    self.add_job(operation="generate_summary", status="failed", parent_job_id=parent)
                    if dispatched:
                        self.add_event(parent, "waiting_children")
                    self.add_event(parent, status)
                    result = self.client.get(f"/api/jobs/{parent}").json()
                    self.assertIs(result["dispatch_complete"], dispatched)
                    self.assertTrue(result["batch_complete"])

    def test_cancelling_batch_reports_dispatch_only_if_children_were_fully_dispatched(self):
        for dispatched in (False, True):
            with self.subTest(dispatched=dispatched):
                parent = self.add_job(operation="generate_series_batch", status="cancelling")
                self.add_job(operation="generate_summary", status="running", parent_job_id=parent)
                if dispatched:
                    self.add_event(parent, "waiting_children")
                result = self.client.get(f"/api/jobs/{parent}").json()
                self.assertIs(result["dispatch_complete"], dispatched)
                self.assertFalse(result["batch_complete"])

    def test_queued_running_or_early_cancelled_parent_is_not_assumed_dispatched(self):
        for status in ("queued", "running", "cancelled", "failed"):
            with self.subTest(status=status):
                parent = self.add_job(operation="generate_series_batch", status=status)
                result = self.client.get(f"/api/jobs/{parent}").json()
                self.assertFalse(result["dispatch_complete"])

    def test_succeeded_empty_or_legacy_parent_retains_complete_dispatch_contract(self):
        parent = self.add_job(operation="generate_series_batch", status="succeeded")
        result = self.client.get(f"/api/jobs/{parent}").json()
        self.assertTrue(result["dispatch_complete"])
        self.assertTrue(result["batch_complete"])

    def test_practice_result_links_expose_only_navigation_ids_and_respect_actor_visibility(self):
        job_id = self.add_job(operation="grade_video_practice", status="succeeded")
        with self.sessions.begin() as session:
            job = session.get(Job, job_id)
            job.request_payload = {**job.request_payload, "attempt_id": "attempt-one", "api_key": "private-secret",
                "answers": [{"answer": "private-answer"}]}
        response = self.client.get(f"/api/jobs/{job_id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["result_reference"], {"series_id": "series", "video_id": "video",
            "set_id": "set-1", "attempt_id": "attempt-one"})
        self.assertNotIn("private-secret", response.text)
        self.assertNotIn("private-answer", response.text)
        self.context = WorkspaceContext("workspace", "actor-b", "test-request")
        self.assertEqual(self.client.get(f"/api/jobs/{job_id}").status_code, 404)


if __name__ == "__main__":
    unittest.main()
