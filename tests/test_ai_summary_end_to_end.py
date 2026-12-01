import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_job_repository, get_workspace_context, get_workspace_services
from backend.api.routes.jobs import router as jobs_router
from backend.api.routes.videos import router as videos_router
from backend.core.citations import CitationReference, CitationSlot
from backend.core.context import WorkspaceContext
from backend.core.quota import UnlimitedQuotaGuard
from backend.core.request_context import bind_workspace_context
from backend.video_summary.infrastructure.persistence.execution_context import bind_execution_claim, require_execution_lease
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import (
    AiSummary, AiSummaryVisualEvidence, Base, IdempotencyKey, Job, JobAttempt, JobEvent,
    OutboxEvent, Series, Transcript, TranscriptSegment, Video, Workspace,
)
from backend.video_summary.infrastructure.persistence.outbox_repository import SqlOutboxRepository
from backend.video_summary.infrastructure.persistence.outbox_worker import SqlOutboxWorker
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO, GeneratedVideoAiNoteDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary, UpdateVideoAiSummary
from backend.video_summary.library.usecases.library_queries import GetVideoAiSummary


class AiSummaryEndToEndTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", owner_scope_id="test", title="课程"))
            session.flush()
            session.add(Series(id="series", workspace_id="workspace", title="系列", position=0))
            session.flush()
            session.add(Video(id="video", series_id="series", title="课程视频", source_kind="video",
                duration_ms=60000, content_version=1))
            session.flush()
            session.add(Transcript(video_id="video", content_version=1, language="zh", source_type="manual", duration_ms=60000))
            session.add(TranscriptSegment(id="segment", video_id="video", content_version=1, ordinal=0,
                start_ms=1000, end_ms=4000, text="原始转写中的完整事实。"))
        self.context = WorkspaceContext("workspace", "actor", "http-request")
        self.quota = Mock(spec=UnlimitedQuotaGuard, wraps=UnlimitedQuotaGuard())
        self.jobs = SqlJobRepository(self.sessions, quota_guard=self.quota)
        self.blobs = Mock()
        self.media_processor = Mock()
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs,
            cache_root=Path(__file__).resolve().parents[1] / ".cache/test-temp/ai-summary-end-to-end",
            workspace_id=self.context.workspace_id, media_processor=self.media_processor)
        self.citations = (
            CitationReference(id="1", label="原始转写", source_type="transcript", search_scope="video",
                slots=[CitationSlot(slot=1, target_type="video", series_id="series", video_id="video",
                    start_seconds=1.0, end_seconds=4.0, text="原始转写中的完整事实。")]),
            CitationReference(id="2", label="画面证据", source_type="visual", search_scope="video",
                slots=[CitationSlot(slot=1, target_type="video", series_id="series", video_id="video",
                    start_seconds=12.5, text="画面中清晰标注了边界条件。")]),
        )
        self.evidence = (AiSummaryVisualEvidenceDTO(timestamp_seconds=12.5, text="画面中清晰标注了边界条件。"),)
        self.body = "## 完整笔记\n\n原始转写中的完整事实 [1]。\n\n画面中标注了边界条件 [2]。"
        self.generator = SimpleNamespace(arun_ai_summary=AsyncMock(return_value=GeneratedVideoAiNoteDTO(
            content=f"# 课程学习笔记\n\n{self.body}", note_visual_mode="off", note_max_images=0,
            note_image_min_gap_seconds=0, citations=self.citations, visual_evidence=self.evidence)))
        self.generate = GenerateVideoAiSummary(self.workspace, self.generator, multimodal_enabled=False)
        services = SimpleNamespace(workspace_id=self.context.workspace_id,
            get_video_ai_summary=GetVideoAiSummary(self.workspace),
            update_video_ai_summary=UpdateVideoAiSummary(self.workspace))
        app = FastAPI()
        app.include_router(videos_router)
        app.include_router(jobs_router)
        app.dependency_overrides[get_job_repository] = lambda: self.jobs
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        app.dependency_overrides[get_workspace_services] = lambda: services
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.summary_url = "/api/videos/series/video/ai-summary"
        self.generate_url = f"{self.summary_url}/generate"

    def test_lost_response_recovers_one_leased_generation_and_keeps_published_evidence_through_edit(self):
        """Exercise real routes, job leases and SQL; only provider output and host quota accounting are isolated."""
        request = {"request_id": str(uuid4()), "template": "detailed"}
        self.client.post(self.generate_url, json=request)
        with self.sessions() as session:
            original_job_id = session.scalar(select(Job.id))
            self.assertIsNotNone(original_job_id)
        recovered = self.client.post(self.generate_url, json=request)
        self.assertEqual(recovered.status_code, 202, recovered.text)
        receipt = recovered.json()
        self.assertEqual(receipt["job_id"], original_job_id)
        self.assertEqual(receipt["status"], "queued")
        self.generator.arun_ai_summary.assert_not_awaited()

        claim = self.jobs.claim(worker_id="acceptance-worker", lease_seconds=120,
            operations=frozenset({"generate_video_ai_summary"}))
        self.assertIsNotNone(claim)
        self.assertEqual(claim.id, original_job_id)
        self.assertEqual(claim.attempt_no, 1)
        self.assertTrue(claim.lease_token)
        running = self.client.get(receipt["status_url"])
        self.assertEqual(running.status_code, 200, running.text)
        self.assertEqual(running.json()["status"], "running")
        self.assertEqual(running.json()["attempt_count"], 1)
        self.assertIsNone(self.jobs.claim(worker_id="other-worker", lease_seconds=120))
        active_replay = self.client.post(self.generate_url, json=request)
        self.assertEqual(active_replay.status_code, 202, active_replay.text)
        self.assertEqual((active_replay.json()["job_id"], active_replay.json()["status"]), (claim.id, "running"))

        with bind_workspace_context(self.context), bind_execution_claim(claim):
            generated = asyncio.run(self.generate.arun(
                claim.request_payload["series_id"], claim.request_payload["video_id"],
                template=claim.request_payload["template"]))
            self.assertIsNotNone(generated)
            self.assertTrue(self.jobs.succeed(claim, detail="概括发布完成"))
        self.generator.arun_ai_summary.assert_awaited_once()
        provider_input = self.generator.arun_ai_summary.await_args.kwargs
        self.assertEqual(provider_input["template"], "detailed")
        self.assertEqual(provider_input["transcript"].segments[0].text, "原始转写中的完整事实。")
        self.assertIsNone(provider_input["summary"])
        self.assertEqual(generated.content, self.body)
        self.assertEqual(generated.citations, list(self.citations))

        completed = self.client.get(receipt["status_url"])
        self.assertEqual(completed.status_code, 200, completed.text)
        self.assertEqual(completed.json()["status"], "succeeded")
        terminal_replay = self.client.post(self.generate_url, json=request)
        self.assertEqual(terminal_replay.status_code, 202, terminal_replay.text)
        self.assertEqual((terminal_replay.json()["job_id"], terminal_replay.json()["status"]), (claim.id, "succeeded"))
        self.assertIsNone(self.jobs.claim(worker_id="after-completion-worker", lease_seconds=120))
        loaded = self.client.get(self.summary_url)
        self.assertEqual(loaded.status_code, 200, loaded.text)
        self.assertEqual(loaded.json()["title"], "课程学习笔记")
        self.assertEqual(loaded.json()["content"], self.body)
        self.assertEqual(loaded.json()["citations"], [citation.model_dump(mode="json") for citation in self.citations])
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, list(self.evidence))

        edited_body = "手动保留转写事实 [1]。\n\n画面编号仅作为代码示例：`array[2]`。"
        edited = self.client.put(self.summary_url, json={"title": "我的学习笔记", "content": edited_body})
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["citations"], [self.citations[0].model_dump(mode="json")])
        self.assertEqual(edited.json()["created_at"], loaded.json()["created_at"])
        after_edit_replay = self.client.post(self.generate_url, json=request)
        self.assertEqual(after_edit_replay.status_code, 202, after_edit_replay.text)
        self.assertEqual((after_edit_replay.json()["job_id"], after_edit_replay.json()["status"]), (claim.id, "succeeded"))
        read_after_edit = self.client.get(self.summary_url)
        self.assertEqual(read_after_edit.status_code, 200, read_after_edit.text)
        self.assertEqual(read_after_edit.json()["content"], edited_body)
        self.assertEqual(read_after_edit.json()["citations"], edited.json()["citations"])
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, list(self.evidence))

        with self.sessions() as session:
            for model in (Job, JobAttempt, IdempotencyKey, AiSummary, AiSummaryVisualEvidence):
                with self.subTest(table=model.__tablename__):
                    self.assertEqual(session.scalar(select(func.count()).select_from(model)), 1)
            stored_job = session.get(Job, claim.id)
            self.assertEqual(stored_job.status, "succeeded")
            self.assertEqual(stored_job.actor_id, self.context.actor_id)
            self.assertIsNone(stored_job.active_key)
            self.assertIsNone(stored_job.lease_token)
            self.assertEqual(session.scalar(select(JobAttempt)).outcome, "succeeded")
            stored_receipt = session.scalar(select(IdempotencyKey))
            self.assertEqual(stored_receipt.key, request["request_id"])
            self.assertEqual(stored_receipt.job_id, claim.id)
            self.assertIsNone(stored_receipt.expires_at)
            self.assertEqual(stored_job.request_payload["_quota_reservation"]["id"],
                f"unlimited:{self.quota.reserve_job.call_args.args[3]}")
            self.assertEqual(session.scalars(select(JobEvent.stage).order_by(JobEvent.sequence)).all(),
                ["queued", "claimed", "succeeded"])
            self.assertEqual(session.scalar(select(func.count()).select_from(OutboxEvent)), 2)
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.generator.arun_ai_summary.assert_awaited_once()
        self.assertEqual(self.blobs.mock_calls, [])
        self.assertEqual(self.media_processor.mock_calls, [])

    def test_failed_outbox_delivery_retries_indexing_without_repeating_completed_generation(self):
        request = {"request_id": str(uuid4()), "template": "general"}
        submitted = self.client.post(self.generate_url, json=request)
        self.assertEqual(submitted.status_code, 202, submitted.text)
        claim = self.jobs.claim(worker_id="acceptance-worker", lease_seconds=120)
        self.assertIsNotNone(claim)
        with bind_workspace_context(self.context), bind_execution_claim(claim):
            asyncio.run(self.generate.arun("series", "video", template=claim.request_payload["template"]))
            self.assertTrue(self.jobs.succeed(claim, detail="概括发布完成"))

        outbox = SqlOutboxRepository(self.sessions)
        index_handler = Mock(side_effect=ConnectionError("index service temporarily unavailable"))
        worker = SqlOutboxWorker(repository=outbox, workspace_id=self.context.workspace_id,
            handlers={"content_published": index_handler})
        events = outbox.claim_batch(workspace_id=self.context.workspace_id, worker_id="acceptance-outbox",
            lease_seconds=60, max_attempts=5)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0].payload, {"series_id": "series", "video_id": "video"})
        with self.assertLogs("backend.video_summary.infrastructure.persistence.outbox_worker", level="ERROR"):
            worker._dispatch(events[0])
        index_handler.assert_called_once_with(events[0])
        with self.sessions() as session:
            failed_event = session.get(OutboxEvent, events[0].id)
            self.assertEqual(failed_event.attempt_count, 1)
            self.assertIsNone(failed_event.delivered_at)
            self.assertIsNone(failed_event.dead_lettered_at)
            self.assertIsNone(failed_event.claim_token)
            self.assertIsNone(failed_event.claimed_at)
            self.assertIn("ConnectionError", failed_event.last_error)
            self.assertGreater(failed_event.available_at, session.scalar(select(func.now())))
            self.assertEqual(session.get(AiSummary, "video").status, "ready")
            self.assertEqual(session.get(Job, claim.id).status, "succeeded")
            for model in (Job, JobAttempt, IdempotencyKey, OutboxEvent):
                with self.subTest(table=model.__tablename__):
                    self.assertEqual(session.scalar(select(func.count()).select_from(model)), 1)
        replayed = self.client.post(self.generate_url, json=request)
        self.assertEqual(replayed.status_code, 202, replayed.text)
        self.assertEqual((replayed.json()["job_id"], replayed.json()["status"]), (claim.id, "succeeded"))
        loaded = self.client.get(self.summary_url)
        self.assertEqual(loaded.status_code, 200, loaded.text)
        self.assertEqual(loaded.json()["content"], self.body)
        self.assertEqual(loaded.json()["citations"], [citation.model_dump(mode="json") for citation in self.citations])
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, list(self.evidence))
        self.assertIsNone(self.jobs.claim(worker_id="after-outbox-failure", lease_seconds=120))
        self.generator.arun_ai_summary.assert_awaited_once()
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()

    def test_evidence_deadlock_retries_the_database_transaction_without_repeating_generation(self):
        request = {"request_id": str(uuid4()), "template": "detailed"}
        submitted = self.client.post(self.generate_url, json=request)
        self.assertEqual(submitted.status_code, 202, submitted.text)
        receipt = submitted.json()
        claim = self.jobs.claim(worker_id="acceptance-worker", lease_seconds=120)
        self.assertIsNotNone(claim)
        self.assertEqual(claim.id, receipt["job_id"])
        evidence_insert_attempts = 0

        def conflict_once(connection, _cursor, statement, parameters, _context, _many):
            nonlocal evidence_insert_attempts
            if statement.startswith("INSERT INTO ai_summary_visual_evidence"):
                evidence_insert_attempts += 1
                if evidence_insert_attempts == 1:
                    self.assertEqual(connection.scalar(select(AiSummary.content)), self.body)
                    raise OperationalError(statement, parameters, Exception(1213, "injected evidence deadlock"))

        def verify_complete_rollback(_delay):
            with self.sessions() as session:
                for model in (AiSummary, AiSummaryVisualEvidence, OutboxEvent):
                    with self.subTest(rolled_back_table=model.__tablename__):
                        self.assertEqual(session.scalar(select(func.count()).select_from(model)), 0)
                stored_job = session.get(Job, claim.id)
                self.assertEqual(stored_job.status, "running")
                self.assertEqual(stored_job.lease_token, claim.lease_token)
            self.generator.arun_ai_summary.assert_awaited_once()

        module = "backend.video_summary.infrastructure.persistence.sql_video_workspace"
        event.listen(self.engine, "before_cursor_execute", conflict_once)
        try:
            with (bind_workspace_context(self.context), bind_execution_claim(claim),
                    patch(f"{module}.require_execution_lease", wraps=require_execution_lease) as lease,
                    patch(f"{module}.sleep", side_effect=verify_complete_rollback) as pause,
                    self.assertLogs(module, level="WARNING")):
                generated = asyncio.run(self.generate.arun("series", "video", template=claim.request_payload["template"]))
                self.assertIsNotNone(generated)
                self.assertTrue(self.jobs.succeed(claim, detail="死锁重试后发布完成"))
        finally:
            event.remove(self.engine, "before_cursor_execute", conflict_once)

        self.assertEqual(evidence_insert_attempts, 2)
        pause.assert_called_once_with(0.05)
        self.assertEqual(lease.call_count, 2)
        self.assertIsNot(lease.call_args_list[0].args[0], lease.call_args_list[1].args[0])
        self.assertEqual(generated.content, self.body)
        self.assertEqual(generated.citations, list(self.citations))
        self.generator.arun_ai_summary.assert_awaited_once()
        completed = self.client.get(receipt["status_url"])
        self.assertEqual(completed.status_code, 200, completed.text)
        self.assertEqual(completed.json()["status"], "succeeded")
        self.assertEqual(completed.json()["attempt_count"], 1)
        replayed = self.client.post(self.generate_url, json=request)
        self.assertEqual(replayed.status_code, 202, replayed.text)
        self.assertEqual((replayed.json()["job_id"], replayed.json()["status"]), (claim.id, "succeeded"))
        self.assertIsNone(self.jobs.claim(worker_id="after-deadlock-recovery", lease_seconds=120))
        loaded = self.client.get(self.summary_url)
        self.assertEqual(loaded.status_code, 200, loaded.text)
        self.assertEqual(loaded.json()["content"], self.body)
        self.assertEqual(loaded.json()["citations"], [citation.model_dump(mode="json") for citation in self.citations])
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, list(self.evidence))
        with self.sessions() as session:
            for model in (Job, JobAttempt, IdempotencyKey, AiSummary, AiSummaryVisualEvidence, OutboxEvent):
                with self.subTest(table=model.__tablename__):
                    self.assertEqual(session.scalar(select(func.count()).select_from(model)), 1)
            self.assertEqual(session.get(AiSummary, "video").status, "ready")
            self.assertEqual(session.get(Job, claim.id).status, "succeeded")
            self.assertIsNone(session.get(Job, claim.id).lease_token)
            self.assertEqual(session.scalar(select(JobAttempt)).outcome, "succeeded")
            self.assertEqual(session.scalars(select(JobEvent.stage).order_by(JobEvent.sequence)).all(),
                ["queued", "claimed", "succeeded"])
            stored_event = session.scalar(select(OutboxEvent))
            self.assertEqual(stored_event.event_type, "content_published")
            self.assertEqual(stored_event.payload, {"series_id": "series", "video_id": "video"})
            stored_receipt = session.scalar(select(IdempotencyKey))
            self.assertEqual(stored_receipt.key, request["request_id"])
            self.assertEqual(stored_receipt.job_id, claim.id)
        self.generator.arun_ai_summary.assert_awaited_once()
        self.quota.reserve_job.assert_called_once()
        self.quota.release.assert_not_called()
        self.assertEqual(self.blobs.mock_calls, [])
        self.assertEqual(self.media_processor.mock_calls, [])


if __name__ == "__main__":
    unittest.main()
