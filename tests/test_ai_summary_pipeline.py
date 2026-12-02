"""Tests for the unified summary -> mindmap -> knowledge-cards pipeline."""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace
import unittest
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.adapters.pipeline_status import build_pipeline_status_payload
from backend.api.dependencies import (
    get_job_repository,
    get_workspace_context,
    get_workspace_services,
)
from backend.api.routes.jobs import router as jobs_router
from backend.api.routes.videos import router as videos_router
from backend.core.context import WorkspaceContext
from backend.video_summary.generation.checkpoints import load_pipeline_state
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import (
    Base,
    Series,
    Video,
    Workspace,
)
from backend.video_summary.library.models import (
    VideoAiSummaryDTO,
    VideoKnowledgeCardsDTO,
    VideoMindmapDTO,
)
from backend.video_summary.library.usecases.ai_summary_pipeline import (
    PIPELINE_STAGE_ORDER,
    GenerateVideoAiSummaryPipeline,
    _mindmap_node_count,
)


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"


class RecordingReporter:
    def __init__(self) -> None:
        self.events: list[tuple[str, float | None, str | None]] = []

    def update(self, stage: str, progress: float | None = None, detail: str | None = None) -> None:
        self.events.append((stage, progress, detail))

    def raise_if_cancelled(self) -> None:
        return None


def _summary_result() -> SimpleNamespace:
    return SimpleNamespace(title="线性代数课堂笔记", updated_at="2026-12-02T10:00:00+00:00")


def _mindmap_result() -> SimpleNamespace:
    return SimpleNamespace(
        title="特征值思维导图",
        mindmap={"root": {"title": "特征值", "children": [{"title": "定义"}, {"title": "性质"}]}},
    )


def _cards_result() -> SimpleNamespace:
    return SimpleNamespace(title="特征值知识卡片", cards=[object(), object()])


class MindmapNodeCountTests(unittest.TestCase):
    def test_counts_root_object_with_direct_children(self):
        payload = {
            "id": "root",
            "title": "ROS 2 应用与进阶",
            "children": [
                {"title": "子节点 A", "children": [{"title": "孙节点 A1"}]},
                {"title": "子节点 B"},
            ],
        }

        self.assertEqual(_mindmap_node_count(payload), 4)

    def test_keeps_wrapped_root_and_nodes_list_shapes(self):
        self.assertEqual(
            _mindmap_node_count({"root": {"title": "根", "children": [{"title": "子"}]}}),
            2,
        )
        self.assertEqual(_mindmap_node_count({"nodes": [{"id": "root"}]}), 1)
        self.assertEqual(_mindmap_node_count({}), 0)


class AiSummaryPipelineTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.cache_root = TEST_ROOT / f"pipeline-{uuid4().hex}"
        self.cache_root.mkdir()
        self.addCleanup(shutil.rmtree, self.cache_root, True)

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
            session.add(Workspace(id="workspace-1", owner_scope_id="test", title="课程"))
            session.flush()
            session.add(Series(id="series-1", workspace_id="workspace-1", title="线性代数", position=0))
            session.flush()
            session.add(
                Video(
                    id="video-1",
                    series_id="series-1",
                    title="第一讲",
                    source_kind="video",
                    content_version=1,
                )
            )
        self.context = WorkspaceContext("workspace-1", "actor-1", "request-1")
        self.jobs = SqlJobRepository(self.sessions)

    def _submit_pipeline(self, **overrides):
        arguments = {
            "series_id": "series-1",
            "video_id": "video-1",
            "template": "class_notes",
        }
        arguments.update(overrides)
        return self.jobs.submit_video_ai_summary_pipeline(self.context, **arguments)

    def _claim_pipeline(self):
        claim = self.jobs.claim(
            worker_id=f"worker-{uuid4().hex[:8]}",
            lease_seconds=60,
            operations=frozenset({"generate_video_ai_summary_pipeline"}),
        )
        self.assertIsNotNone(claim)
        return claim

    def _pipeline(self, *, summary, mindmap, cards):
        return GenerateVideoAiSummaryPipeline(
            summary_runner=summary,
            mindmap_runner=mindmap,
            knowledge_cards_runner=cards,
            workspace=SimpleNamespace(),
            cache_root=self.cache_root,
        )

    async def _run_successful_pipeline(self, claim, *, template="class_notes"):
        calls: list[str] = []

        async def summary(series_id, video_id, template_name, progress):
            calls.append("summary")
            progress.update("generate_ai_summary", 50.0, "已完成 1/2 章节")
            return _summary_result()

        async def mindmap(series_id, video_id, progress):
            calls.append("mindmap")
            return _mindmap_result()

        async def cards(series_id, video_id, progress):
            calls.append("knowledge_cards")
            return _cards_result()

        reporter = RecordingReporter()
        state = await self._pipeline(summary=summary, mindmap=mindmap, cards=cards).run(
            "series-1",
            "video-1",
            template=template,
            checkpoint_job_id=claim.id,
            reporter=reporter,
        )
        return state, calls, reporter

    async def test_runs_stages_in_order_and_persists_results(self):
        submitted = self._submit_pipeline()
        claim = self._claim_pipeline()
        state, calls, reporter = await self._run_successful_pipeline(claim)

        self.assertEqual(calls, list(PIPELINE_STAGE_ORDER))
        self.assertEqual(
            [stage["status"] for stage in state["stages"].values()],
            ["succeeded", "succeeded", "succeeded"],
        )
        self.assertEqual(state["overall_progress"], 100.0)

        loaded = load_pipeline_state(self.cache_root, claim.id)
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded["template"], "class_notes")
        self.assertEqual(loaded["stages"]["summary"]["result"]["title"], "线性代数课堂笔记")
        self.assertEqual(loaded["stages"]["mindmap"]["result"]["node_count"], 3)
        self.assertEqual(loaded["stages"]["knowledge_cards"]["result"]["card_count"], 2)
        self.assertEqual(loaded["overall_progress"], 100.0)

        events = [event[0] for event in reporter.events]
        self.assertIn("pipeline_started", events)
        self.assertIn("pipeline_summary", events)
        self.assertIn("pipeline_mindmap", events)
        self.assertIn("pipeline_knowledge_cards", events)
        self.assertIn("pipeline_completed", events)
        self.assertEqual(submitted.status, "queued")

    async def test_cross_process_resume_skips_every_completed_stage(self):
        self._submit_pipeline()
        claim = self._claim_pipeline()
        await self._run_successful_pipeline(claim)
        resumed_calls: list[str] = []

        async def summary(series_id, video_id, template_name, progress):
            resumed_calls.append("summary")
            raise AssertionError("a completed summary stage must not run again")

        async def mindmap(series_id, video_id, progress):
            resumed_calls.append("mindmap")
            raise AssertionError("a completed mindmap stage must not run again")

        async def cards(series_id, video_id, progress):
            resumed_calls.append("knowledge_cards")
            raise AssertionError("a completed knowledge_cards stage must not run again")

        # A new object simulates a fresh worker/process reading the same durable
        # checkpoint directory.
        state = await self._pipeline(summary=summary, mindmap=mindmap, cards=cards).run(
            "series-1",
            "video-1",
            template="class_notes",
            checkpoint_job_id=claim.id,
            reporter=RecordingReporter(),
        )
        self.assertEqual(resumed_calls, [])
        self.assertEqual(
            {name: stage["status"] for name, stage in state["stages"].items()},
            {name: "succeeded" for name in PIPELINE_STAGE_ORDER},
        )

    async def test_retry_runs_only_the_failed_stage_and_unfinished_tail(self):
        self._submit_pipeline()
        claim = self._claim_pipeline()
        calls: list[str] = []

        async def summary(series_id, video_id, template_name, progress):
            calls.append("summary")
            return _summary_result()

        async def failing_mindmap(series_id, video_id, progress):
            calls.append("mindmap")
            raise RuntimeError("mindmap timeout")

        async def unreachable_cards(series_id, video_id, progress):
            calls.append("knowledge_cards")
            raise AssertionError("cards must not run after the mindmap failure")

        with self.assertRaisesRegex(RuntimeError, "mindmap timeout"):
            await self._pipeline(
                summary=summary,
                mindmap=failing_mindmap,
                cards=unreachable_cards,
            ).run(
                "series-1",
                "video-1",
                template="class_notes",
                checkpoint_job_id=claim.id,
                reporter=RecordingReporter(),
            )
        self.assertEqual(calls, ["summary", "mindmap"])
        failed_state = load_pipeline_state(self.cache_root, claim.id)
        self.assertEqual(failed_state["stages"]["summary"]["status"], "succeeded")
        self.assertEqual(failed_state["stages"]["mindmap"]["status"], "failed")
        self.assertEqual(failed_state["stages"]["knowledge_cards"]["status"], "pending")
        self.jobs.fail(
            claim,
            failure_code="provider_error",
            failure_detail="mindmap timeout",
            retry_delay_seconds=None,
        )

        retry = self._submit_pipeline(retry_stage="mindmap", checkpoint_job_id=claim.id)
        self.assertEqual(
            self.jobs.job_request_meta(retry.id, workspace_id="workspace-1")["checkpoint_job_id"],
            claim.id,
        )
        retry_claim = self._claim_pipeline()
        retry_calls: list[str] = []

        async def summary_again(series_id, video_id, template_name, progress):
            retry_calls.append("summary")
            raise AssertionError("the completed summary stage must not rerun on retry")

        async def mindmap_ok(series_id, video_id, progress):
            retry_calls.append("mindmap")
            return _mindmap_result()

        async def cards_ok(series_id, video_id, progress):
            retry_calls.append("knowledge_cards")
            return _cards_result()

        state = await self._pipeline(
            summary=summary_again,
            mindmap=mindmap_ok,
            cards=cards_ok,
        ).run(
            "series-1",
            "video-1",
            template="class_notes",
            checkpoint_job_id=claim.id,
            reporter=RecordingReporter(),
            retry_stage="mindmap",
        )
        self.assertEqual(retry_calls, ["mindmap", "knowledge_cards"])
        self.assertEqual(state["stages"]["summary"]["result"]["title"], "线性代数课堂笔记")
        self.assertEqual(state["stages"]["mindmap"]["status"], "succeeded")
        self.assertEqual(state["stages"]["knowledge_cards"]["status"], "succeeded")

    async def test_cancelled_stage_resumes_from_the_first_unfinished_stage(self):
        self._submit_pipeline()
        claim = self._claim_pipeline()
        calls: list[str] = []

        async def summary(series_id, video_id, template_name, progress):
            calls.append("summary")
            return _summary_result()

        async def cancelled_mindmap(series_id, video_id, progress):
            calls.append("mindmap")
            raise GenerateCancelledError("用户取消")

        async def unreachable_cards(series_id, video_id, progress):
            calls.append("knowledge_cards")
            raise AssertionError("cards must not run after cancellation")

        with self.assertRaises(GenerateCancelledError):
            await self._pipeline(
                summary=summary,
                mindmap=cancelled_mindmap,
                cards=unreachable_cards,
            ).run(
                "series-1",
                "video-1",
                template="class_notes",
                checkpoint_job_id=claim.id,
                reporter=RecordingReporter(),
            )
        state = load_pipeline_state(self.cache_root, claim.id)
        self.assertEqual(state["stages"]["summary"]["status"], "succeeded")
        self.assertEqual(state["stages"]["mindmap"]["status"], "cancelled")
        self.assertEqual(state["stages"]["knowledge_cards"]["status"], "pending")

        resumed_calls: list[str] = []

        async def summary_again(series_id, video_id, template_name, progress):
            resumed_calls.append("summary")
            raise AssertionError("the completed summary must survive cancellation")

        async def mindmap_ok(series_id, video_id, progress):
            resumed_calls.append("mindmap")
            return _mindmap_result()

        async def cards_ok(series_id, video_id, progress):
            resumed_calls.append("knowledge_cards")
            return _cards_result()

        resumed = await self._pipeline(
            summary=summary_again,
            mindmap=mindmap_ok,
            cards=cards_ok,
        ).run(
            "series-1",
            "video-1",
            template="class_notes",
            checkpoint_job_id=claim.id,
            reporter=RecordingReporter(),
        )
        self.assertEqual(resumed_calls, ["mindmap", "knowledge_cards"])
        self.assertEqual(resumed["stages"]["mindmap"]["status"], "succeeded")
        self.assertEqual(resumed["stages"]["knowledge_cards"]["status"], "succeeded")

    async def test_status_payload_reports_partial_progress_and_stage_results(self):
        self._submit_pipeline()
        claim = self._claim_pipeline()

        async def summary(series_id, video_id, template_name, progress):
            progress.update("generate_ai_summary", 100.0, "AI 概括已完成")
            return _summary_result()

        async def failing_mindmap(series_id, video_id, progress):
            progress.update("generate", 40.0, "正在整理导图")
            raise RuntimeError("导图生成超时")

        async def cards(series_id, video_id, progress):
            raise AssertionError("cards must not run")

        with self.assertRaises(RuntimeError):
            await self._pipeline(summary=summary, mindmap=failing_mindmap, cards=cards).run(
                "series-1",
                "video-1",
                template="class_notes",
                checkpoint_job_id=claim.id,
                reporter=RecordingReporter(),
            )
        self.jobs.fail(
            claim,
            failure_code="provider_error",
            failure_detail="导图生成超时",
            retry_delay_seconds=None,
        )
        snapshot = self.jobs.get(claim.id, workspace_id="workspace-1")
        state = load_pipeline_state(self.cache_root, claim.id)
        payload = build_pipeline_status_payload(
            snapshot=snapshot,
            state=state,
            results={
                "summary": {"title": "线性代数课堂笔记"},
                "mindmap": None,
                "knowledge_cards": None,
            },
        )
        self.assertEqual(payload["status"], "partial")
        self.assertEqual(payload["job_status"], "failed")
        self.assertEqual(payload["template"], "class_notes")
        self.assertEqual(payload["current_stage"], "mindmap")
        self.assertEqual(payload["completed_stages"], 1)
        self.assertEqual(payload["total_stages"], 3)
        self.assertTrue(payload["has_failed_stage"])
        self.assertFalse(payload["complete"])
        self.assertEqual(payload["stages"]["summary"]["status"], "succeeded")
        self.assertEqual(payload["stages"]["summary"]["progress"], 100.0)
        self.assertEqual(payload["stages"]["mindmap"]["status"], "failed")
        self.assertEqual(payload["stages"]["mindmap"]["error"], "导图生成超时")
        self.assertEqual(payload["stages"]["knowledge_cards"]["status"], "pending")
        self.assertEqual(payload["results"]["summary"]["title"], "线性代数课堂笔记")

    async def test_status_endpoint_is_a_single_polling_contract(self):
        container = SimpleNamespace(
            workspace_id="workspace-1",
            linked_series_workspace=SimpleNamespace(cache_root=self.cache_root),
            list_video_library=SimpleNamespace(
                run=lambda: SimpleNamespace(
                    series=[
                        SimpleNamespace(
                            id="series-1",
                            videos=[SimpleNamespace(id="video-1")],
                        )
                    ]
                )
            ),
            get_video_ai_summary=SimpleNamespace(
                run=lambda series_id, video_id: VideoAiSummaryDTO(
                    series_id,
                    video_id,
                    "线性代数课堂笔记",
                    "# 线性代数课堂笔记\n\n## 1. 特征值",
                    "2026-12-02T10:00:00+00:00",
                    "2026-12-02T10:00:00+00:00",
                    [],
                    {
                        "version": 1,
                        "mode": "class_notes",
                        "title": "线性代数课堂笔记",
                        "sections": [],
                        "highlights": [],
                        "images": [],
                        "formulas": [],
                        "code_blocks": [],
                        "references": [],
                        "stats": {},
                    },
                )
            ),
            get_video_mindmap=SimpleNamespace(
                run=lambda series_id, video_id: VideoMindmapDTO(
                    series_id,
                    video_id,
                    "特征值思维导图",
                    {"nodes": [{"id": "root"}]},
                )
            ),
            get_video_cards=SimpleNamespace(
                run=lambda series_id, video_id: VideoKnowledgeCardsDTO(
                    series_id,
                    video_id,
                    "特征值知识卡片",
                    [],
                )
            ),
        )
        app = FastAPI()
        app.include_router(videos_router)
        app.include_router(jobs_router)
        app.dependency_overrides[get_job_repository] = lambda: self.jobs
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        app.dependency_overrides[get_workspace_services] = lambda: container
        client = TestClient(app)

        idle = client.get("/api/videos/series-1/video-1/ai-summary/pipeline/status")
        self.assertEqual(idle.status_code, 200)
        self.assertEqual(idle.json()["status"], "idle")
        self.assertEqual(set(idle.json()["stages"]), set(PIPELINE_STAGE_ORDER))

        submitted = client.post(
            "/api/videos/series-1/video-1/ai-summary/pipeline",
            json={"template": "class_notes"},
        )
        self.assertEqual(submitted.status_code, 202, submitted.text)
        body = submitted.json()
        self.assertTrue(body["pipeline_status_url"].endswith(f"job_id={body['job_id']}"))

        claim = self._claim_pipeline()
        await self._run_successful_pipeline(claim)
        self.jobs.succeed(claim, detail="流水线完成")

        response = client.get(
            f"/api/videos/series-1/video-1/ai-summary/pipeline/status?job_id={body['job_id']}"
        )
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload["status"], "succeeded")
        self.assertEqual(payload["job_status"], "succeeded")
        self.assertEqual(payload["template"], "class_notes")
        self.assertIsNone(payload["current_stage"])
        self.assertEqual(payload["progress"], 100.0)
        self.assertTrue(payload["complete"])
        self.assertEqual(payload["completed_stages"], 3)
        self.assertEqual(set(payload["stages"]), set(PIPELINE_STAGE_ORDER))
        self.assertEqual(payload["stages"]["summary"]["status"], "succeeded")
        self.assertEqual(
            payload["stages"]["mindmap"]["result"]["mindmap"],
            {"nodes": [{"id": "root"}]},
        )
        self.assertEqual(
            payload["results"]["summary"]["structured_content"]["mode"],
            "class_notes",
        )
        self.assertTrue(payload["results"]["mindmap"])
        self.assertTrue(payload["results"]["knowledge_cards"])
        self.assertEqual(payload["checkpoint_job_id"], claim.id)
        self.assertIn("status_url", payload)
        self.assertIn("events_url", payload)
        self.assertIn("pipeline_status_url", payload)

        retry_completed = client.post(
            "/api/videos/series-1/video-1/ai-summary/pipeline/retry",
            json={"stage": "summary", "job_id": body["job_id"]},
        )
        self.assertEqual(retry_completed.status_code, 409, retry_completed.text)
        self.assertEqual(
            retry_completed.json()["detail"]["code"],
            "pipeline_stage_not_retryable",
        )

        job_payload = client.get(f"/api/jobs/{body['job_id']}")
        self.assertEqual(job_payload.status_code, 200, job_payload.text)
        self.assertEqual(
            set(job_payload.json()["pipeline"]["stages"]),
            set(PIPELINE_STAGE_ORDER),
        )
        job_pipeline = job_payload.json()["pipeline"]
        self.assertEqual(job_pipeline["results"], payload["results"])
        for name in PIPELINE_STAGE_ORDER:
            self.assertEqual(job_pipeline["stages"][name]["result"], payload["stages"][name]["result"])
        self.assertEqual(
            job_pipeline["results"]["summary"]["structured_content"]["mode"],
            "class_notes",
        )


if __name__ == "__main__":
    unittest.main()
