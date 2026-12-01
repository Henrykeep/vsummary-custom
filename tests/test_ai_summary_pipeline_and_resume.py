"""Offline tests for unified AI summary pipeline, class_notes mode, and checkpoint resume."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_job_repository, get_workspace_context, get_workspace_services
from backend.api.routes.jobs import router as jobs_router
from backend.api.routes.videos import router as videos_router
from backend.api.schemas.contracts import GenerateVideoAiSummaryRequest
from backend.core.context import WorkspaceContext
from backend.core.request_context import bind_workspace_context
from backend.video_summary.generation.checkpoints import (
    bind_generation_checkpoints,
    clear_generation_checkpoints,
    load_checkpoint_progress,
    store_checkpoint,
    store_checkpoint_progress,
)
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.llm.prompts.notes import NOTE_TEMPLATES, build_ai_note_prompt
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.job_worker import SqlJobWorker, WorkerOptions
from backend.video_summary.infrastructure.persistence.models import Base, Series, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.auto_generate_artifacts import AutoGenerateVideoArtifacts


ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"


def _request_text(messages) -> str:
    return "\n".join(
        message["content"] if isinstance(message["content"], str) else "\n".join(
            part["text"] for part in message["content"] if part.get("type") == "text"
        )
        for message in messages
    )


class ClassNotesTemplateTests(unittest.TestCase):
    def test_class_notes_template_contract_and_prompt_structure(self):
        request = GenerateVideoAiSummaryRequest(template="class_notes")
        self.assertEqual(request.template, "class_notes")
        self.assertTrue(request.include_artifacts)
        self.assertIn("class_notes", NOTE_TEMPLATES)
        self.assertEqual(NOTE_TEMPLATES["class_notes"]["label"], "课堂笔记")

        prompt = build_ai_note_prompt(
            title="线性代数：特征值与特征向量",
            transcript_text="[00:00] 今天讲解特征值定义 Av = lambda v。",
            template="class_notes",
            note_visual_mode="screenshots",
            note_max_images=6,
        )
        self.assertIn("课堂笔记", prompt)
        self.assertIn("==重点内容==", prompt)
        self.assertIn("> **重点**", prompt)
        self.assertIn("[[IMG:mm:ss]]", prompt)
        self.assertIn("LaTeX", prompt)
        self.assertIn("围栏代码块", prompt)


class UnifiedPipelineAndCheckpointResumeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        ROOT.mkdir(parents=True, exist_ok=True)
        temp_dir = tempfile.TemporaryDirectory(dir=ROOT, prefix="ai-summary-pipeline-")
        self.addCleanup(temp_dir.cleanup)
        self.cache_root = Path(temp_dir.name)

        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda conn, _rec: conn.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id="ws-1", owner_scope_id="test", title="课程库"))
            session.flush()
            session.add(Series(id="series-1", workspace_id="ws-1", title="高等数学", position=0))
            session.flush()
            session.add(Video(id="video-1", series_id="series-1", title="第一讲", source_kind="video", duration_ms=180_000, content_version=1))
            session.flush()
            session.add(Transcript(video_id="video-1", content_version=1, language="zh", source_type="manual", duration_ms=180_000))
            session.add(TranscriptSegment(id="seg-1", video_id="video-1", content_version=1, ordinal=0, start_ms=0, end_ms=180_000, text="第一讲原文。"))

        self.context = WorkspaceContext("ws-1", "actor-1", "req-1")
        self.jobs = SqlJobRepository(self.sessions)

    async def test_generate_ai_summary_enqueues_mindmap_and_cards_even_when_default_setting_empty(self):
        with bind_workspace_context(self.context):
            submitted = self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="class_notes")
        claim = self.jobs.claim(worker_id="w1", lease_seconds=60, operations=frozenset({"generate_video_ai_summary"}))
        self.assertIsNotNone(claim)

        enqueued = []

        def enqueue_artifact(series_id, video_id, artifact):
            enqueued.append(artifact)
            operation = "generate_video_mindmap" if artifact == "mindmap" else "generate_video_knowledge_cards"
            return self.jobs.submit(
                workspace_id="ws-1",
                resource_type="video",
                resource_id=video_id,
                operation=operation,
                request_payload={"series_id": series_id, "video_id": video_id},
                active_key=f"video:{video_id}:{operation}",
                idempotency_scope_id=None,
                idempotency_key=None,
                parent_job_id=claim.id,
            )

        auto_artifacts = AutoGenerateVideoArtifacts(
            load_enabled_artifacts=lambda: (),
            generate_mindmap=AsyncMock(),
            generate_knowledge_cards=AsyncMock(),
            enqueue_artifact=enqueue_artifact,
        )

        async def run_summary(_claim, reporter):
            reporter.update("ai_summary_completed", 100.0, "AI 概括完成")

        worker = SqlJobWorker(
            repository=self.jobs,
            get_execution_services=lambda _ws: SimpleNamespace(
                job_operation_handlers={"generate_video_ai_summary": run_summary},
                after_summary=auto_artifacts.run,
            ),
            options=WorkerOptions(worker_id="w1", operation_filter=frozenset({"generate_video_ai_summary"}), lease_seconds=60, heartbeat_seconds=10),
        )
        await worker._execute(claim)

        self.assertEqual(enqueued, ["mindmap", "knowledge_cards"])
        children = self.jobs.children(submitted.id, workspace_id="ws-1")
        self.assertEqual({child.operation for child in children}, {"generate_video_mindmap", "generate_video_knowledge_cards"})

        # Simulate mindmap failing while knowledge_cards succeeds; GET /api/jobs/{id} reports partial failure cleanly
        by_op = {child.operation: child for child in children}
        mm_claim = self.jobs.claim(worker_id="w-mm", lease_seconds=60, operations=frozenset({"generate_video_mindmap"}))
        kc_claim = self.jobs.claim(worker_id="w-kc", lease_seconds=60, operations=frozenset({"generate_video_knowledge_cards"}))
        self.jobs.fail(mm_claim, failure_code="provider_error", failure_detail="导图生成超时", retry_delay_seconds=None)
        self.jobs.succeed(kc_claim, detail="知识卡片已保存")

        app = FastAPI()
        app.include_router(jobs_router)
        app.include_router(videos_router)
        fake_services = SimpleNamespace(
            workspace_id="ws-1",
            linked_series_workspace=SimpleNamespace(cache_root=self.cache_root),
            list_video_library=SimpleNamespace(
                run=lambda: SimpleNamespace(
                    series=[SimpleNamespace(id="series-1", videos=[SimpleNamespace(id="video-1")])]
                )
            ),
            get_video_source=SimpleNamespace(run=lambda _s, _v: SimpleNamespace(id="video-1")),
            get_video_transcript=SimpleNamespace(run=lambda _s, _v: SimpleNamespace(video_id="video-1")),
        )
        app.dependency_overrides[get_job_repository] = lambda: self.jobs
        app.dependency_overrides[get_workspace_services] = lambda: fake_services
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        client = TestClient(app)

        response = client.get(f"/api/jobs/{submitted.id}")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        pipeline = body["pipeline"]
        self.assertTrue(pipeline["complete"])
        self.assertTrue(pipeline["has_failed_stage"])
        self.assertEqual(pipeline["current_stage"], "failed")
        stages = {stage["id"]: stage for stage in pipeline["stages"]}
        self.assertEqual(stages["ai_summary"]["status"], "succeeded")
        self.assertEqual(stages["ai_summary"]["progress"], 100)
        self.assertEqual(stages["mindmap"]["status"], "failed")
        self.assertEqual(stages["mindmap"]["error"], "导图生成超时")
        self.assertEqual(stages["knowledge_cards"]["status"], "succeeded")
        self.assertEqual(stages["knowledge_cards"]["progress"], 100)
        self.assertEqual(stages["mindmap"]["job_id"], by_op["generate_video_mindmap"].id)

    async def test_multipart_checkpoint_progress_persists_resumes_without_rerunning_and_exposes_api(self):
        requests = []
        fail_at = {"value": 2}

        async def fake_complete(messages, **options):
            requests.append(deepcopy(messages))
            options["request_validator"](messages, options["response_model"])
            if len(requests) == fail_at["value"]:
                raise TimeoutError("simulated network interruption mid-chapter")
            text = _request_text(messages)
            sources = re.findall(r"<source source_id=(\S+) source_type=(\S+) start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", text)
            markdown = ["# 课堂笔记分节", ""]
            citations = []
            for idx, (source_id, source_type, start, _end, content) in enumerate(sources, 1):
                markdown.extend([f"{content} [{idx}]", ""])
                if source_type in {"transcript", "visual"}:
                    citations.append({"citation_id": idx, "source_id": source_id, "source_type": source_type, "timestamp_seconds": float(start)})
            return AiSummaryPayload.model_validate({"markdown": markdown, "visual_evidence": [], "citations": citations})

        gateway = Mock(cache_identity="offline|resume-test|model|high")
        gateway.acomplete_structured = fake_complete
        generator = LiteLLMNoteGenerator(gateway, context_window_tokens=7500, reserved_output_tokens=600)
        transcript = VideoTranscriptDTO(
            "series-1",
            "video-1",
            "多章节课堂笔记测试",
            240,
            [
                TranscriptSegmentDTO(
                    i * 15,
                    (i + 1) * 15,
                    f"第{i + 1}节关键概念与例题讲解。" + "保留完整推导过程、公式与边界条件说明。" * 18,
                )
                for i in range(16)
            ],
        )
        arguments = dict(
            transcript=transcript,
            summary=None,
            visual_context=VideoAiNoteVisualContextDTO(frames=[]),
            template="class_notes",
            multimodal_enabled=False,
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=5,
        )

        # Job 1 fails on chapter 2 -> chapter 1 is persisted in both ai-summary.json and progress.json
        with bind_workspace_context(self.context):
            job1 = self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="class_notes")
        claim1 = self.jobs.claim(worker_id="w1", lease_seconds=60, operations=frozenset({"generate_video_ai_summary"}))
        ckpt_id_1 = self.jobs.checkpoint_job_id_for(claim1)
        with patch(NOTE_MODULE + ".log_llm_event"), bind_generation_checkpoints(self.cache_root, ckpt_id_1):
            with self.assertRaises(TimeoutError):
                await generator.arun_ai_summary(**arguments)
        self.jobs.fail(claim1, failure_code="provider_timeout", failure_detail="连接中断", retry_delay_seconds=None)

        progress = load_checkpoint_progress(self.cache_root, ckpt_id_1)
        self.assertIsNotNone(progress)
        self.assertEqual(progress["completed_parts"], 1)
        self.assertGreaterEqual(progress["total_parts"], 2)
        self.assertEqual(progress["template"], "class_notes")

        # Frontend calls GET /api/videos/{series}/{video}/ai-summary/checkpoint after reload/restart
        app = FastAPI()
        app.include_router(videos_router)
        fake_services = SimpleNamespace(
            workspace_id="ws-1",
            linked_series_workspace=SimpleNamespace(cache_root=self.cache_root),
            list_video_library=SimpleNamespace(
                run=lambda: SimpleNamespace(
                    series=[SimpleNamespace(id="series-1", videos=[SimpleNamespace(id="video-1")])]
                )
            ),
            get_video_source=SimpleNamespace(run=lambda _s, _v: SimpleNamespace(id="video-1")),
            get_video_transcript=SimpleNamespace(run=lambda _s, _v: SimpleNamespace(video_id="video-1")),
        )
        app.dependency_overrides[get_job_repository] = lambda: self.jobs
        app.dependency_overrides[get_workspace_services] = lambda: fake_services
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        client = TestClient(app)

        ckpt_resp = client.get("/api/videos/series-1/video-1/ai-summary/checkpoint")
        self.assertEqual(ckpt_resp.status_code, 200)
        ckpt_data = ckpt_resp.json()
        self.assertFalse(ckpt_data["has_active_job"])
        self.assertTrue(ckpt_data["resumable"])
        self.assertEqual(ckpt_data["completed_parts"], 1)
        self.assertEqual(ckpt_data["total_parts"], progress["total_parts"])
        self.assertEqual(ckpt_data["template"], "class_notes")

        # User clicks generate again -> Job 2 pins Job 1's checkpoint directory and skips chapter 1!
        with bind_workspace_context(self.context):
            job2 = self.jobs.submit_video_ai_summary(self.context, series_id="series-1", video_id="video-1", template="class_notes")
        self.assertNotEqual(job2.id, job1.id)
        claim2 = self.jobs.claim(worker_id="w2", lease_seconds=60, operations=frozenset({"generate_video_ai_summary"}))
        ckpt_id_2 = self.jobs.checkpoint_job_id_for(claim2)
        self.assertEqual(ckpt_id_2, job1.id)

        first_part_messages = requests[0]
        calls_before_resume = len(requests)
        fail_at["value"] = None
        with patch(NOTE_MODULE + ".log_llm_event"), bind_generation_checkpoints(self.cache_root, ckpt_id_2):
            result = await generator.arun_ai_summary(**arguments)
        resumed_calls = requests[calls_before_resume:]
        self.assertEqual(len(resumed_calls), progress["total_parts"] - 1)
        self.assertNotIn(first_part_messages, resumed_calls)
        self.assertIn("第16节关键概念与例题讲解", result.content)

        # Clearing checkpoints removes progress.json cleanly
        clear_generation_checkpoints(self.cache_root, ckpt_id_2)
        self.assertIsNone(load_checkpoint_progress(self.cache_root, ckpt_id_2))

    def test_checkpoint_progress_requires_stage_checkpoint_file(self):
        with bind_generation_checkpoints(self.cache_root, "orphan-progress-job"):
            store_checkpoint_progress(stage="generate_ai_summary", template="detailed", completed_parts=2, total_parts=4)
        self.assertIsNone(load_checkpoint_progress(self.cache_root, "orphan-progress-job"))
        with bind_generation_checkpoints(self.cache_root, "valid-progress-job"):
            store_checkpoint("ai-summary", "id-1", {"checkpoint_kind": "ai-summary-steps", "version": 1, "steps": []})
            store_checkpoint_progress(stage="generate_ai_summary", template="class_notes", completed_parts=2, total_parts=4)
        loaded = load_checkpoint_progress(self.cache_root, "valid-progress-job")
        self.assertEqual(loaded["completed_parts"], 2)
        self.assertEqual(loaded["total_parts"], 4)


if __name__ == "__main__":
    unittest.main()
