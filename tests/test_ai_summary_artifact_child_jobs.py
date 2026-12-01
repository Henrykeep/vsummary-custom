from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core.context import WorkspaceContext
from backend.core.request_context import bind_workspace_context
from backend.core.quota import QuotaReservation
from backend.video_summary.infrastructure.persistence.execution_context import (
    JobLeaseLostError,
    bind_execution_claim,
    current_execution_claim,
)
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.job_worker import SqlJobWorker, WorkerOptions
from backend.video_summary.infrastructure.persistence.models import (
    AiSummary,
    Base,
    Job,
    Series,
    Transcript,
    TranscriptSegment,
    Video,
    Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import GeneratedVideoAiNoteDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from backend.video_summary.library.usecases.auto_generate_artifacts import AutoGenerateVideoArtifacts


class RecordingQuotaGuard:
    def __init__(self):
        self.reservations = []

    def reserve_job(self, context, operation, estimate, idempotency_key):
        reservation = QuotaReservation(f"reservation-{len(self.reservations) + 1}")
        self.reservations.append((context, operation, estimate, idempotency_key, reservation))
        return reservation

    def settle(self, reservation_id, actual):
        del reservation_id, actual

    def release(self, reservation_id, reason):
        del reservation_id, reason


class AiSummaryArtifactChildJobIntegrationTests(unittest.IsolatedAsyncioTestCase):
    """Exercise real SQLite job rows, leases, and published-summary storage.

    Model calls are replaced with one in-memory generator. No business database
    or external service is touched.
    """

    workspace_id = "workspace"
    series_id = "series"
    video_id = "video"
    parent_operation = "generate_video_ai_summary"
    child_operations = {
        "mindmap": "generate_video_mindmap",
        "knowledge_cards": "generate_video_knowledge_cards",
    }
    body = "## 完整讲义\n\n这是已经发布、必须保持可读的正文。"

    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(self.engine.dispose)
        event.listen(
            self.engine,
            "connect",
            lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"),
        )
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id=self.workspace_id, owner_scope_id="test", title="课程"))
            session.flush()
            session.add(
                Series(
                    id=self.series_id,
                    workspace_id=self.workspace_id,
                    title="系列",
                    position=0,
                )
            )
            session.flush()
            session.add(
                Video(
                    id=self.video_id,
                    series_id=self.series_id,
                    title="课程视频",
                    source_kind="video",
                    duration_ms=60_000,
                    content_version=1,
                )
            )
            session.flush()
            session.add(
                Transcript(
                    video_id=self.video_id,
                    content_version=1,
                    language="zh",
                    source_type="manual",
                    duration_ms=60_000,
                )
            )
            session.add(
                TranscriptSegment(
                    id="segment",
                    video_id=self.video_id,
                    content_version=1,
                    ordinal=0,
                    start_ms=0,
                    end_ms=60_000,
                    text="课程原文。",
                )
            )

        self.context = WorkspaceContext(self.workspace_id, "actor", "test-request")
        self.jobs = SqlJobRepository(self.sessions)
        self.workspace = SqlVideoWorkspace(
            session_factory=self.sessions,
            blob_store=Mock(),
            cache_root=Path(__file__).resolve().parents[1]
            / ".cache/deploy/generation-pipeline-repair-20261130-r25/test-temp",
            workspace_id=self.workspace_id,
            media_processor=Mock(),
        )
        self.generator = SimpleNamespace(
            arun_ai_summary=AsyncMock(
                return_value=GeneratedVideoAiNoteDTO(
                    content=f"# 课程讲义\n\n{self.body}",
                    note_visual_mode="off",
                    note_max_images=0,
                    note_image_min_gap_seconds=0,
                )
            )
        )
        self.generate_summary = GenerateVideoAiSummary(
            self.workspace,
            self.generator,
            multimodal_enabled=False,
        )

    def submit_parent(self):
        with bind_workspace_context(self.context):
            submitted = self.jobs.submit(
                workspace_id=self.workspace_id,
                resource_type="video",
                resource_id=self.video_id,
                operation=self.parent_operation,
                request_payload={
                    "series_id": self.series_id,
                    "video_id": self.video_id,
                    "template": "detailed",
                },
                active_key=f"video:{self.video_id}:{self.parent_operation}",
                idempotency_scope_id=None,
                idempotency_key=None,
            )
        self.assertTrue(submitted.created)
        parent = self.jobs.claim(
            worker_id="parent-worker",
            lease_seconds=120,
            operations=frozenset({self.parent_operation}),
        )
        self.assertIsNotNone(parent)
        self.assertEqual(parent.id, submitted.id)
        return parent

    def enqueue_artifact(self, series_id, video_id, artifact):
        operation = self.child_operations[artifact]
        payload = {"series_id": series_id, "video_id": video_id}
        if artifact == "mindmap":
            payload["max_depth"] = None
        claim = current_execution_claim()
        self.assertIsNotNone(claim)
        return self.jobs.submit(
            workspace_id=self.workspace_id,
            resource_type="video",
            resource_id=video_id,
            operation=operation,
            request_payload=payload,
            active_key=f"video:{video_id}:{operation}",
            idempotency_scope_id=None,
            idempotency_key=None,
            parent_job_id=claim.id,
        )

    def artifact_runner(self, enqueue_artifact=None):
        return AutoGenerateVideoArtifacts(
            load_enabled_artifacts=lambda: ("mindmap", "knowledge_cards"),
            generate_mindmap=AsyncMock(),
            generate_knowledge_cards=AsyncMock(),
            enqueue_artifact=enqueue_artifact or self.enqueue_artifact,
        )

    async def publish_and_queue(self, runner):
        parent = self.submit_parent()
        with bind_workspace_context(self.context), bind_execution_claim(parent):
            published = await self.generate_summary.arun(
                self.series_id,
                self.video_id,
                template="detailed",
            )
            self.assertIsNotNone(published)
            self.assertEqual(
                self.workspace.get_video_ai_summary(
                    self.series_id,
                    self.video_id,
                ).content,
                self.body,
            )
            failed = await runner.run(self.series_id, self.video_id)
            self.assertTrue(self.jobs.succeed(parent, detail="核心讲义已发布"))
        return parent, failed

    def assert_parent_and_body_intact(self, parent_id):
        parent = self.jobs.get(parent_id, workspace_id=self.workspace_id)
        self.assertIsNotNone(parent)
        self.assertEqual(parent.status, "succeeded")
        self.assertIsNone(parent.failure_code)
        self.assertEqual(parent.result_content_version, 1)
        published = self.workspace.get_video_ai_summary(self.series_id, self.video_id)
        self.assertIsNotNone(published)
        self.assertEqual(published.content, self.body)
        with self.sessions() as session:
            row = session.get(AiSummary, self.video_id)
            self.assertEqual(row.status, "ready")
            self.assertEqual(row.content, self.body)

    async def test_one_enqueue_failure_keeps_parent_succeeded_and_body_ready(self):
        observed_ready_body = []

        def partially_failing_enqueue(series_id, video_id, artifact):
            published = self.workspace.get_video_ai_summary(series_id, video_id)
            self.assertIsNotNone(published)
            observed_ready_body.append(published.content)
            if artifact == "mindmap":
                raise RuntimeError("simulated durable queue failure")
            return self.enqueue_artifact(series_id, video_id, artifact)

        with patch(
            "backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"
        ):
            parent, failed = await self.publish_and_queue(
                self.artifact_runner(partially_failing_enqueue)
            )

        self.assertEqual(failed, ["mindmap"])
        self.assertEqual(observed_ready_body, [self.body, self.body])
        self.assert_parent_and_body_intact(parent.id)
        children = self.jobs.children(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(len(children), 1)
        self.assertEqual(children[0].operation, "generate_video_knowledge_cards")
        self.assertEqual(children[0].status, "queued")
        self.assertEqual(children[0].parent_job_id, parent.id)

    async def test_child_failure_and_cancellation_do_not_change_parent_or_body(self):
        parent, failed = await self.publish_and_queue(self.artifact_runner())
        self.assertEqual(failed, [])
        children = self.jobs.children(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(len(children), 2)
        by_operation = {child.operation: child for child in children}
        mindmap = by_operation["generate_video_mindmap"]
        cards = by_operation["generate_video_knowledge_cards"]

        cancelled = self.jobs.request_cancel(cards.id, workspace_id=self.workspace_id)
        self.assertEqual(cancelled.status, "cancelled")

        async def fail_mindmap(_claim, _reporter):
            raise RuntimeError("simulated optional mindmap failure")

        child_worker = SqlJobWorker(
            repository=self.jobs,
            get_execution_services=lambda _workspace_id: SimpleNamespace(
                job_operation_handlers={"generate_video_mindmap": fail_mindmap},
                after_summary=None,
            ),
            options=WorkerOptions(
                worker_id="mindmap-worker",
                operation_filter=frozenset({"generate_video_mindmap"}),
                lease_seconds=60,
                heartbeat_seconds=10,
            ),
        )
        mindmap_claim = self.jobs.claim(
            worker_id="mindmap-worker",
            lease_seconds=60,
            operations=frozenset({"generate_video_mindmap"}),
        )
        self.assertIsNotNone(mindmap_claim)
        with self.assertLogs(
            "backend.video_summary.infrastructure.persistence.job_worker",
            level="ERROR",
        ):
            await child_worker._execute(mindmap_claim)

        mindmap_after = self.jobs.get(mindmap.id, workspace_id=self.workspace_id)
        cards_after = self.jobs.get(cards.id, workspace_id=self.workspace_id)
        self.assertEqual(mindmap_after.status, "failed")
        self.assertEqual(cards_after.status, "cancelled")
        self.assert_parent_and_body_intact(parent.id)
        with self.sessions() as session:
            stored_children = session.scalars(
                select(Job)
                .where(Job.parent_job_id == parent.id)
                .order_by(Job.operation)
            ).all()
        self.assertEqual(
            [(child.operation, child.active_key) for child in stored_children],
            [
                ("generate_video_knowledge_cards", None),
                ("generate_video_mindmap", None),
            ],
        )

    async def test_parent_cancel_between_child_submissions_leaves_no_runnable_artifact(self):
        def cancel_after_first_submission(series_id, video_id, artifact):
            submitted = self.enqueue_artifact(series_id, video_id, artifact)
            if artifact == "mindmap":
                claim = current_execution_claim()
                self.assertIsNotNone(claim)
                cancelled = self.jobs.request_cancel(
                    claim.id,
                    workspace_id=self.workspace_id,
                )
                self.assertEqual(cancelled.status, "cancelling")
            return submitted

        parent = self.submit_parent()
        with (
            bind_workspace_context(self.context),
            bind_execution_claim(parent),
            patch("backend.video_summary.library.usecases.auto_generate_artifacts.LOGGER"),
        ):
            published = await self.generate_summary.arun(
                self.series_id,
                self.video_id,
                template="detailed",
            )
            self.assertIsNotNone(published)
            with self.assertRaises(JobLeaseLostError):
                await self.artifact_runner(
                    cancel_after_first_submission
                ).run(self.series_id, self.video_id)
            self.jobs.mark_cancelled(
                parent,
                detail="测试模拟 worker 观察到父任务取消",
            )

        parent_after = self.jobs.get(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(parent_after.status, "cancelled")
        self.assertEqual(parent_after.result_content_version, 1)
        self.assertEqual(
            self.workspace.get_video_ai_summary(
                self.series_id,
                self.video_id,
            ).content,
            self.body,
        )
        children = self.jobs.children(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(len(children), 1)
        self.assertEqual(children[0].operation, "generate_video_mindmap")
        self.assertEqual(children[0].status, "cancelled")
        with self.sessions() as session:
            child_row = session.get(Job, children[0].id)
        self.assertIsNotNone(child_row)
        self.assertIsNone(child_row.active_key)

    async def test_artifact_children_reserve_and_settle_their_own_quota(self):
        quota = RecordingQuotaGuard()
        self.jobs = SqlJobRepository(self.sessions, quota_guard=quota)
        parent, failed = await self.publish_and_queue(self.artifact_runner())

        self.assertEqual(failed, [])
        self.assert_parent_and_body_intact(parent.id)
        children = self.jobs.children(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(
            {entry[1] for entry in quota.reservations},
            {
                self.parent_operation,
                *self.child_operations.values(),
            },
        )
        with self.sessions() as session:
            child_rows = session.scalars(
                select(Job).where(Job.parent_job_id == parent.id)
            ).all()
        self.assertEqual(len(child_rows), 2)
        for child in child_rows:
            reservation = child.request_payload.get("_quota_reservation")
            self.assertIsInstance(reservation, dict)
            self.assertTrue(reservation.get("id"))

    async def test_published_ai_summary_job_enqueues_two_durable_children(self):
        """The published summary is committed before optional children are queued."""

        async def run_ai_summary(claim, _reporter):
            await self.generate_summary.arun(
                str(claim.request_payload["series_id"]),
                claim.resource_id,
                template=str(claim.request_payload["template"]),
            )

        auto_artifacts = self.artifact_runner()
        worker = SqlJobWorker(
            repository=self.jobs,
            get_execution_services=lambda _workspace_id: SimpleNamespace(
                job_operation_handlers={
                    self.parent_operation: run_ai_summary,
                },
                after_summary=auto_artifacts.run,
            ),
            options=WorkerOptions(
                worker_id="ai-summary-worker",
                operation_filter=frozenset({self.parent_operation}),
                lease_seconds=120,
                heartbeat_seconds=20,
            ),
        )
        parent = self.submit_parent()
        await worker._execute(parent)

        self.assert_parent_and_body_intact(parent.id)
        children = self.jobs.children(parent.id, workspace_id=self.workspace_id)
        self.assertEqual(len(children), 2)
        self.assertEqual(
            {child.operation for child in children},
            set(self.child_operations.values()),
        )
        self.assertTrue(all(child.parent_job_id == parent.id for child in children))
        self.assertTrue(all(child.status == "queued" for child in children))


if __name__ == "__main__":
    unittest.main()
