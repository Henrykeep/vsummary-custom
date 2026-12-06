import ast
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_job_repository, get_workspace_services
from backend.api.routes.linked import router as linked_router
from backend.api.routes.videos import router as videos_router
from backend.api.schemas.contracts import (
    AgentSeriesProcessRequest, GenerateSeriesSummariesRequest,
    GenerateVideoAiSummaryRequest, GenerateVideoSummaryRequest,
)
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError, _request_hash
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Video, Workspace


ROOT = Path(__file__).resolve().parents[1]
SRT = "1\n00:00:00,000 --> 00:00:02,000\n课程的原始字幕。\n"


def _services():
    video = SimpleNamespace(id="video", title="课程", processed=False, has_transcript=False, is_linked=False, status="ready")
    source = SimpleNamespace(source_path=Mock(is_file=Mock(return_value=True)))
    return SimpleNamespace(workspace_id="workspace", list_video_library=SimpleNamespace(run=Mock(
        return_value=SimpleNamespace(series=[SimpleNamespace(id="series", videos=[video])]))),
        get_video_source=SimpleNamespace(run=Mock(return_value=source)))


def _client(jobs):
    app = FastAPI()
    app.include_router(videos_router)
    app.include_router(linked_router)
    app.dependency_overrides[get_workspace_services] = _services
    app.dependency_overrides[get_job_repository] = lambda: jobs
    return TestClient(app)


class ExplicitTemplateAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.jobs = Mock()
        self.jobs.active_for_resource.return_value = None
        self.jobs.submit.return_value = SimpleNamespace(id="job", status="queued", created=True)
        self.client = _client(self.jobs)
        self.addCleanup(self.client.close)

    def test_existing_single_video_and_ai_summary_defaults_stay_general(self):
        self.assertEqual(GenerateVideoSummaryRequest().ai_summary_template, "general")
        self.assertEqual(GenerateVideoAiSummaryRequest().template, "general")
        self.assertIsNone(GenerateSeriesSummariesRequest().ai_summary_template)
        self.assertIsNone(AgentSeriesProcessRequest().ai_summary_template)

    def test_batch_requests_freeze_explicit_choice_but_omit_legacy_none(self):
        for path, expected_operation in (("/api/series/series/generate", "generate_series_batch"),
                                         ("/api/agent/series/series/process", "process_agent_video")):
            for body in (None, {}, {"ai_summary_template": None}, {"ai_summary_template": "detailed"},
                         {"ai_summary_template": "minimal"}, {"ai_summary_template": "tutorial"}):
                with self.subTest(path=path, body=body):
                    self.jobs.submit.reset_mock()
                    response = self.client.post(path, **({"json": body} if body is not None else {}))
                    self.assertIn(response.status_code, (200, 202), response.text)
                    arguments = self.jobs.submit.call_args.kwargs
                    self.assertEqual(arguments["operation"], expected_operation)
                    payload = arguments["request_payload"]
                    template = (body or {}).get("ai_summary_template")
                    if template is None:
                        self.assertNotIn("ai_summary_template", payload)
                    else:
                        self.assertEqual(payload["ai_summary_template"], template)

    def test_unknown_batch_template_rejected_before_admission(self):
        for path in ("/api/series/series/generate", "/api/agent/series/series/process"):
            with self.subTest(path=path):
                response = self.client.post(path, json={"ai_summary_template": "unknown"})
                self.assertEqual(response.status_code, 422, response.text)
        self.jobs.submit.assert_not_called()

    def test_srt_and_restore_query_selection_keep_legacy_payload_and_protection(self):
        for action in ("srt-and-generate", "restore-auto-and-generate"):
            for template in (None, "general", "detailed", "minimal", "tutorial"):
                with self.subTest(action=action, template=template):
                    query = "" if template is None else f"?ai_summary_template={template}"
                    options = {"files": {"file": ("lesson.srt", SRT.encode("utf-8"), "application/x-subrip")}} if action.startswith("srt") else {}
                    response = self.client.post(f"/api/videos/series/video/transcript/{action}{query}",
                        headers={"Idempotency-Key": "same-intent"}, **options)
                    self.assertEqual(response.status_code, 202, response.text)
                    arguments = self.jobs.submit.call_args.kwargs
                    payload = arguments["request_payload"]
                    self.assertEqual(payload["ai_summary_template"], template or "general")
                    self.assertEqual(arguments["idempotency_key"], "same-intent")
                    self.assertEqual(payload["use_saved_manual_transcript"], action.startswith("srt"))
                    if action.startswith("srt"):
                        self.assertEqual(payload["manual_transcript"], {"raw_srt": SRT, "filename": "lesson.srt"})
                    else:
                        self.assertNotIn("manual_transcript", payload)

    def test_unknown_subtitle_query_and_invalid_srt_never_submit(self):
        for action in ("srt-and-generate", "restore-auto-and-generate"):
            options = {"files": {"file": ("lesson.srt", SRT.encode("utf-8"))}} if action.startswith("srt") else {}
            response = self.client.post(f"/api/videos/series/video/transcript/{action}?ai_summary_template=unknown", **options)
            self.assertEqual(response.status_code, 422, response.text)
        invalid = self.client.post("/api/videos/series/video/transcript/srt-and-generate?ai_summary_template=detailed",
            files={"file": ("lesson.srt", b"not a valid subtitle")})
        self.assertEqual(invalid.status_code, 400, invalid.text)
        self.assertTrue(invalid.json()["detail"].startswith("SRT 解析失败："))
        self.jobs.submit.assert_not_called()


class ExplicitTemplateHandlerTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def handler(name, namespace):
        # Execute the production closure without constructing network/model services.
        module = ast.parse((ROOT / "src/backend/api/di/bootstrap.py").read_text(encoding="utf-8"))
        node = next(node for node in ast.walk(module) if isinstance(node, ast.AsyncFunctionDef) and node.name == name)
        exec(compile(ast.Module(body=[node], type_ignores=[]), f"production-{name}", "exec"), namespace)
        return namespace[name]

    async def test_agent_handler_passes_only_the_frozen_template(self):
        for template in (None, "general", "detailed", "minimal", "tutorial"):
            with self.subTest(template=template):
                generator = SimpleNamespace(run=AsyncMock())
                workspace = Mock()
                workspace.get_linked_video_for_download.return_value = None
                payload = {"series_id": "series", "processing_mode": "summary"}
                if template is not None:
                    payload["ai_summary_template"] = template
                claim = SimpleNamespace(request_payload=payload, resource_id="video", id="old-job", worker_id="worker", lease_token="lease")
                jobs = Mock(checkpoint_job_id_for=Mock(return_value="checkpoint-job"))
                handler = self.handler("run_agent_video_job", {"workspace": workspace, "resolved_generator": generator,
                    "job_repository": jobs})
                await handler(claim, Mock())
                arguments = generator.run.call_args.kwargs
                jobs.checkpoint_job_id_for.assert_called_once_with(claim)
                self.assertEqual(arguments["checkpoint_job_id"], "checkpoint-job")
                if template is None:
                    self.assertNotIn("ai_summary_template", arguments)
                else:
                    self.assertEqual(arguments["ai_summary_template"], template)

    async def test_series_children_keep_old_payload_hash_and_inherit_explicit_template(self):
        for template in (None, "general", "detailed", "minimal", "tutorial"):
            with self.subTest(template=template):
                local = SimpleNamespace(id="local", processed=False, has_transcript=False, is_linked=False, status="ready")
                linked = SimpleNamespace(id="linked", processed=False, has_transcript=False, is_linked=True, status="linked")
                workspace = Mock()
                workspace.list_series.return_value = [SimpleNamespace(id="series", videos=[local, linked])]
                workspace.get_video_source.side_effect = lambda _series, video: object() if video == "local" else None
                jobs = Mock()
                jobs.submit.return_value = SimpleNamespace(created=True)
                jobs.children.return_value = ["local-child", "linked-child"]
                payload = {"series_id": "series", "processing_mode": "summary", "transcript_enhancement_enabled": False}
                if template is not None:
                    payload["ai_summary_template"] = template
                claim = SimpleNamespace(request_payload=payload, resource_id="series", id="frozen-parent", workspace_id="workspace")
                handler = self.handler("run_series_batch_job", {"workspace": workspace, "job_repository": jobs,
                    "ControlPlaneConflictError": ControlPlaneConflictError})
                self.assertIs(await handler(claim, Mock()), False)
                self.assertEqual(jobs.submit.call_count, 2)
                for call, operation, video in zip(jobs.submit.call_args_list,
                        ("generate_summary", "process_agent_video"), ("local", "linked")):
                    arguments = call.kwargs
                    expected = {"series_id": "series", "video_id": video, "processing_mode": "summary",
                        "transcript_enhancement_enabled": False, "use_saved_manual_transcript": True}
                    if template is not None:
                        expected["ai_summary_template"] = template
                    self.assertEqual(arguments["request_payload"], expected)
                    self.assertEqual(_request_hash(arguments["request_payload"]), _request_hash(expected))
                    self.assertEqual(arguments["operation"], operation)
                    self.assertEqual(arguments["idempotency_scope_id"], "frozen-parent")
                    self.assertEqual(arguments["idempotency_key"], f"{video}:{operation}")
                self.assertEqual(claim.request_payload, payload)


class LegacySubtitleReceiptTests(unittest.TestCase):
    def test_old_implicit_general_receipt_replays_after_terminal_state_without_new_job(self):
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        sessions = sessionmaker(engine, expire_on_commit=False)
        with sessions.begin() as session:
            session.add(Workspace(id="workspace", owner_scope_id="test", title="课程")); session.flush()
            session.add(Series(id="series", workspace_id="workspace", title="课程", position=0)); session.flush()
            session.add(Video(id="video", series_id="series", title="课程", source_kind="video", content_version=1))
        jobs = SqlJobRepository(sessions)
        client = _client(jobs)
        self.addCleanup(client.close)
        for action in ("srt-and-generate", "restore-auto-and-generate"):
            payload = {"series_id": "series", "video_id": "video", "processing_mode": "summary",
                "transcript_enhancement_enabled": None, "ai_summary_template": "general",
                "use_saved_manual_transcript": action.startswith("srt")}
            if action.startswith("srt"):
                payload["manual_transcript"] = {"raw_srt": SRT, "filename": "lesson.srt"}
            old = jobs.submit(workspace_id="workspace", resource_type="video", resource_id="video", operation="generate_summary",
                request_payload=payload, active_key="video:video:generate_summary", idempotency_scope_id="workspace", idempotency_key=action)
            with sessions.begin() as session:
                job = session.get(Job, old.id); job.status = "succeeded"; job.active_key = None
            options = {"files": {"file": ("lesson.srt", SRT.encode("utf-8"))}} if action.startswith("srt") else {}
            with self.subTest(action=action):
                response = client.post(f"/api/videos/series/video/transcript/{action}", headers={"Idempotency-Key": action}, **options)
                self.assertEqual(response.status_code, 202, response.text)
                self.assertEqual((response.json()["job_id"], response.json()["status"]), (old.id, "succeeded"))
                with sessions() as session:
                    self.assertEqual(session.get(Job, old.id).request_payload, payload)
                conflict = client.post(f"/api/videos/series/video/transcript/{action}?ai_summary_template=detailed",
                    headers={"Idempotency-Key": action}, **options)
                self.assertEqual(conflict.status_code, 409, conflict.text)
        with sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Job)), 2)


if __name__ == "__main__":
    unittest.main()
