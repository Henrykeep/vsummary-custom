from copy import deepcopy
from datetime import datetime, timedelta, timezone
from io import StringIO
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event, func, select, update
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.learning_progress import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.learning_progress_models import LearningProgress, LearningProgressMutation
from backend.video_summary.infrastructure.persistence.learning_progress_repository import SqlLearningProgressRepository
from backend.video_summary.infrastructure.persistence.models import Base, Series, Video, Workspace
from backend.video_summary.learning.contracts import LearningProgressConflict, LearningProgressScopeChanged, LearningProgressUpdate
from backend.video_summary.learning.service import LearningProgressService


def reading_position(label="DDS", version="sha256:body-1"):
    return {"anchor_id": "heading-8", "anchor_label": label, "ordinal": 2, "offset_ratio": 0.25, "content_version": version}


class LearningProgressTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        self.context = WorkspaceContext("workspace-1", "student", "test-request")
        self.instant = datetime(2026, 11, 22, 1, 0, 0, tzinfo=timezone.utc)
        self.repository = SqlLearningProgressRepository(self.sessions, workspace_id="workspace-1", clock=lambda: self.instant)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace-1", owner_scope_id="owner", title="课程空间"),
                Workspace(id="workspace-2", owner_scope_id="other", title="另一个空间")])
            session.flush()
            session.add_all([Series(id="series-1", workspace_id="workspace-1", title="机器人", position=0),
                Series(id="series-2", workspace_id="workspace-1", title="网络", position=1),
                Series(id="series-3", workspace_id="workspace-2", title="其他资料", position=0)])
            session.flush()
            session.add_all([Video(id="video-1", series_id="series-1", title="DDS", source_kind="video", content_version=3, duration_ms=600000),
                Video(id="video-2", series_id="series-2", title="网络层", source_kind="video", content_version=1),
                Video(id="video-3", series_id="series-3", title="其他课程", source_kind="video", content_version=2)])

    def request(self, *, version=0, source_version=3, context=None, mutation_id=None, **changes):
        owner = context or self.context
        return LearningProgressUpdate(mutation_id=mutation_id or uuid4(), expected_workspace_id=owner.workspace_id,
            expected_actor_id=owner.actor_id, expected_version=version, source_version=source_version, **changes)

    def save(self, *, request=None, context=None, series_id="series-1", video_id="video-1", **changes):
        return self.repository.update(context or self.context, series_id, video_id, request or self.request(**changes))["progress"]

    def get(self):
        return self.repository.get(self.context, "series-1", "video-1")["progress"]

    def count(self):
        with self.sessions() as session:
            return session.scalar(select(func.count()).select_from(LearningProgress))

    def mutation_count(self):
        with self.sessions() as session:
            return session.scalar(select(func.count()).select_from(LearningProgressMutation))

    def test_get_and_resume_do_not_create_records_or_update_learning_time(self):
        self.assertEqual(self.get()["version"], 0)
        self.assertIsNone(self.repository.resume(self.context)["progress"])
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.mutation_count(), 0)
        saved = self.save(position_seconds=390, last_tool="preview")
        self.instant += timedelta(days=1)
        for _read in range(3):
            self.assertEqual(self.get()["last_studied_at"], saved["last_studied_at"])
            self.assertEqual(self.repository.resume(self.context)["progress"]["last_studied_at"], saved["last_studied_at"])
        self.assertEqual(self.get()["version"], 1)

    def test_another_repository_and_authenticated_client_restore_the_same_sql_record(self):
        self.save(position_seconds=390, reading={"ai-summary": reading_position()}, last_tool="ai-summary")
        another = SqlLearningProgressRepository(self.sessions, workspace_id="workspace-1")
        restored = LearningProgressService(another).resume(WorkspaceContext("workspace-1", "student", "other-browser"))
        self.assertEqual(restored["scope"], {"workspace_id": "workspace-1", "actor_id": "student"})
        self.assertEqual(restored["progress"]["position_seconds"], 390)
        self.assertEqual(restored["progress"]["reading"]["ai-summary"]["anchor_label"], "DDS")

    def test_actor_workspace_course_and_video_are_all_isolated(self):
        self.save(position_seconds=390)
        other_actor = WorkspaceContext("workspace-1", "another-student", "other-user")
        self.assertIsNone(self.repository.resume(other_actor)["progress"])
        self.assertEqual(self.repository.get(other_actor, "series-1", "video-1")["progress"]["version"], 0)
        self.save(context=other_actor, request=self.request(context=other_actor, position_seconds=42))
        self.assertEqual(self.get()["position_seconds"], 390)
        self.assertEqual(self.repository.get(other_actor, "series-1", "video-1")["progress"]["position_seconds"], 42)
        for context, series_id, video_id in [(WorkspaceContext("workspace-2", "student", "cross-workspace"), "series-1", "video-1"),
            (self.context, "series-2", "video-1"), (self.context, "series-3", "video-3")]:
            with self.subTest(series=series_id, video=video_id), self.assertRaises(LookupError):
                self.save(context=context, series_id=series_id, video_id=video_id, position_seconds=1)
        self.assertEqual(self.count(), 2)

    def test_old_account_pending_updates_are_rejected_before_any_write(self):
        other_actor = WorkspaceContext("workspace-1", "different-user", "new-auth")
        with self.assertRaises(LearningProgressScopeChanged):
            self.save(context=other_actor, request=self.request(position_seconds=390))
        self.assertEqual(self.count(), 0)

    def test_independent_fields_and_reading_tools_merge_from_an_older_base(self):
        self.save(position_seconds=390)
        saved = self.save(reading={"ai-summary": reading_position()})
        self.assertEqual(saved["position_seconds"], 390)
        self.assertEqual(saved["version"], 2)
        saved = self.save(reading={"overview": reading_position("逐字稿", "sha256:transcript")})
        self.assertEqual(set(saved["reading"]), {"ai-summary", "overview"})
        self.assertEqual(saved["version"], 3)
        saved = self.save(completed=True)
        self.assertTrue(saved["completed"])
        self.assertEqual(saved["position_seconds"], 390)

    def test_same_field_conflict_preserves_both_server_value_and_incoming_request(self):
        self.save(position_seconds=390, last_tool="preview")
        stale = self.request(position_seconds=20, last_tool="preview")
        with self.assertRaises(LearningProgressConflict) as result:
            self.save(request=stale)
        self.assertEqual(result.exception.fields, ["position_seconds"])
        self.assertEqual(result.exception.current["progress"]["position_seconds"], 390)
        self.assertEqual(stale.position_seconds, 20)
        self.assertEqual(self.get()["position_seconds"], 390)
        adopted = self.save(version=1, position_seconds=20)
        self.assertEqual(adopted["position_seconds"], 20)

    def test_response_loss_replay_is_idempotent_and_an_old_replay_cannot_rewind(self):
        request = self.request(position_seconds=390, last_tool="preview")
        saved = self.save(request=request)
        self.instant += timedelta(minutes=1)
        replayed = self.save(request=request)
        self.assertEqual(replayed, saved)
        self.assertEqual(self.count(), 1)
        latest = self.save(version=1, position_seconds=420)
        self.instant += timedelta(minutes=1)
        other_repository = SqlLearningProgressRepository(self.sessions, workspace_id="workspace-1", clock=lambda: self.instant)
        old_replay = other_repository.update(self.context, "series-1", "video-1", request)["progress"]
        self.assertEqual(old_replay, latest)
        self.assertEqual(self.get()["position_seconds"], 420)
        self.assertEqual(self.mutation_count(), 2)

    def test_a_mutation_id_cannot_be_reused_with_different_content(self):
        mutation_id = uuid4()
        self.save(request=self.request(mutation_id=mutation_id, position_seconds=390))
        with self.assertRaises(LearningProgressConflict):
            self.save(request=self.request(mutation_id=mutation_id, position_seconds=420))

    def test_mutation_payload_is_permanent_after_an_independent_intervening_update(self):
        mutation_id = uuid4()
        original = self.request(mutation_id=mutation_id, position_seconds=390)
        self.save(request=original)
        latest = self.save(version=1, completed=True)
        self.instant += timedelta(days=30)
        with self.assertRaises(LearningProgressConflict) as failure:
            self.save(request=self.request(mutation_id=mutation_id, last_tool="overview"))
        self.assertEqual(failure.exception.fields, ["mutation_id"])
        self.assertEqual(failure.exception.current["progress"], latest)
        self.assertEqual(self.save(request=original), latest)
        self.assertEqual(self.get(), latest)
        self.assertEqual(self.mutation_count(), 2)

    def test_accepted_noop_reserves_its_mutation_without_changing_learning_time(self):
        saved = self.save(position_seconds=10000)
        self.instant += timedelta(hours=1)
        noop_request = self.request(version=1, position_seconds=10000)
        self.assertEqual(self.save(request=noop_request), saved)
        self.assertEqual(self.mutation_count(), 2)
        with self.assertRaises(LearningProgressConflict) as failure:
            self.save(request=self.request(version=1, mutation_id=noop_request.mutation_id, completed=True))
        self.assertEqual(failure.exception.fields, ["mutation_id"])
        latest = self.save(version=1, position_seconds=390)
        self.instant += timedelta(hours=1)
        self.assertEqual(self.save(request=noop_request), latest)
        self.assertEqual(self.mutation_count(), 3)

    def test_same_mutation_id_is_isolated_by_actor_workspace_and_resource(self):
        mutation_id = uuid4()
        original = self.request(mutation_id=mutation_id, position_seconds=390)
        saved = self.save(request=original)
        another_actor = WorkspaceContext("workspace-1", "another-student", "other-actor")
        other_actor = self.save(context=another_actor,
            request=self.request(context=another_actor, mutation_id=mutation_id, position_seconds=12))
        other_video = self.save(series_id="series-2", video_id="video-2",
            request=self.request(source_version=1, mutation_id=mutation_id, position_seconds=42))
        another_workspace = WorkspaceContext("workspace-2", "student", "other-workspace")
        other_repository = SqlLearningProgressRepository(self.sessions, workspace_id="workspace-2", clock=lambda: self.instant)
        other_workspace = other_repository.update(another_workspace, "series-3", "video-3",
            self.request(context=another_workspace, source_version=2, mutation_id=mutation_id, position_seconds=7))["progress"]
        self.assertEqual([saved["position_seconds"], other_actor["position_seconds"], other_video["position_seconds"],
            other_workspace["position_seconds"]], [390, 12, 42, 7])
        self.assertEqual(self.save(request=original), saved)
        self.assertEqual((self.count(), self.mutation_count()), (4, 4))

    def test_progress_and_mutation_publish_in_the_same_transaction(self):
        request = self.request(position_seconds=390)
        with patch.object(self.repository, "_remember_mutation", side_effect=RuntimeError("receipt write failed")), \
                self.assertRaises(RuntimeError):
            self.save(request=request)
        self.assertEqual((self.count(), self.mutation_count()), (0, 0))
        saved = self.save(request=request)
        self.assertEqual(saved["version"], 1)
        self.assertEqual((self.count(), self.mutation_count()), (1, 1))

    def test_rejected_conflicts_do_not_reserve_a_mutation_id(self):
        self.save(position_seconds=390)
        request = self.request(position_seconds=20)
        with self.assertRaises(LearningProgressConflict):
            self.save(request=request)
        self.assertEqual(self.mutation_count(), 1)
        corrected = self.request(version=1, mutation_id=request.mutation_id, position_seconds=20)
        self.assertEqual(self.save(request=corrected)["position_seconds"], 20)
        self.assertEqual(self.mutation_count(), 2)

    def test_source_revision_change_marks_reading_stale_without_changing_completion(self):
        self.save(reading={"ai-summary": reading_position()}, completed=True)
        with self.sessions.begin() as session:
            session.execute(update(Video).where(Video.id == "video-1").values(content_version=4))
        current = self.get()
        self.assertEqual(current["stale_reading"], ["ai-summary"])
        self.assertTrue(current["completed"])
        with self.assertRaises(LearningProgressConflict) as result:
            self.save(version=1, reading={"ai-summary": reading_position("新的位置")})
        self.assertEqual(result.exception.code, "learning_content_changed")
        self.assertEqual(self.get()["reading"]["ai-summary"]["anchor_label"], "DDS")
        saved = self.save(version=1, source_version=4, reading={"ai-summary": reading_position("新正文", "sha256:body-2")})
        self.assertEqual(saved["stale_reading"], [])

    def test_playback_completion_and_generation_never_infer_manual_learning_completion(self):
        saved = self.save(position_seconds=600, last_tool="preview")
        self.assertFalse(saved["completed"])
        with self.sessions.begin() as session:
            session.execute(update(Video).where(Video.id == "video-1").values(content_version=4))
        self.assertFalse(self.get()["completed"])
        self.assertIsNotNone(self.repository.resume(self.context)["progress"])
        self.save(version=1, source_version=4, completed=True)
        self.assertIsNone(self.repository.resume(self.context)["progress"])
        self.save(version=2, source_version=4, completed=False)
        self.assertEqual(self.repository.resume(self.context)["progress"]["video_id"], "video-1")

    def test_resume_excludes_completed_deleted_and_unpublished_resources(self):
        first = self.save(position_seconds=390)
        self.instant += timedelta(hours=1)
        self.save(series_id="series-2", video_id="video-2", source_version=1, position_seconds=42)
        self.assertEqual(self.repository.resume(self.context)["progress"]["video_id"], "video-2")
        self.save(series_id="series-2", video_id="video-2", version=1, source_version=1, completed=True)
        self.assertEqual(self.repository.resume(self.context)["progress"]["video_id"], "video-1")
        self.assertEqual(self.repository.resume(self.context)["progress"]["last_studied_at"], first["last_studied_at"])
        for model, conditions, values in [(Video, Video.id == "video-1", {"deleted_at": self.instant}),
            (Series, Series.id == "series-1", {"import_published": False}),
            (Workspace, Workspace.id == "workspace-1", {"deleted_at": self.instant})]:
            with self.subTest(model=model.__name__), self.sessions.begin() as session:
                session.execute(update(model).where(conditions).values(**values))
            self.assertIsNone(self.repository.resume(self.context)["progress"])

    def test_duration_is_clamped_and_noop_updates_do_not_fake_recent_learning(self):
        saved = self.save(position_seconds=10000)
        self.assertEqual(saved["position_seconds"], 600)
        self.instant += timedelta(hours=1)
        noop = self.save(version=1, position_seconds=10000)
        self.assertEqual((noop["version"], noop["last_studied_at"]), (saved["version"], saved["last_studied_at"]))

    def test_future_version_and_empty_or_invalid_updates_are_rejected(self):
        with self.assertRaises(LearningProgressConflict):
            self.save(version=100, position_seconds=1)
        for changes in [{}, {"position_seconds": -1}, {"position_seconds": True}, {"position_seconds": float("nan")},
            {"completed": "yes"}, {"reading": {}}, {"reading": {"unsupported": reading_position()}},
            {"reading": {"overview": {**reading_position(), "ordinal": -1}}}, {"position_seconds": None}]:
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                self.request(**changes)
        self.assertEqual(self.count(), 0)

    def test_http_clients_share_server_restore_and_return_structured_conflicts(self):
        app = FastAPI()
        app.include_router(router)
        services = SimpleNamespace(learning_progress_service=LearningProgressService(self.repository))
        app.dependency_overrides[get_workspace_services] = lambda: services
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        with TestClient(app) as first_browser, TestClient(app) as other_browser:
            path = "/api/videos/series-1/video-1/learning-progress"
            self.assertEqual(first_browser.get(path).json()["progress"]["version"], 0)
            request = self.request(position_seconds=390).model_dump(mode="json", exclude_unset=True)
            self.assertEqual(first_browser.put(path, json=request).status_code, 200)
            restored = other_browser.get("/api/learning/resume")
            self.assertEqual(restored.json()["progress"]["position_seconds"], 390)
            conflict = other_browser.put(path, json=self.request(position_seconds=20).model_dump(mode="json", exclude_unset=True))
            self.assertEqual(conflict.status_code, 409)
            self.assertEqual(conflict.json()["detail"]["conflict_fields"], ["position_seconds"])
            self.assertEqual(conflict.json()["detail"]["current"]["progress"]["position_seconds"], 390)
            invalid = first_browser.put(path, json={**request, "unexpected": "forged"})
            self.assertEqual(invalid.status_code, 422)
            app.dependency_overrides[get_workspace_context] = lambda: WorkspaceContext("workspace-1", "different", "other-account")
            self.assertEqual(other_browser.get("/api/learning/resume").json()["progress"], None)
            self.assertEqual(other_browser.put(path, json=request).status_code, 403)
            self.assertEqual(self.get()["position_seconds"], 390)

    def test_http_old_replay_returns_current_and_changed_payload_remains_a_conflict(self):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(learning_progress_service=LearningProgressService(self.repository))
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        original = self.request(position_seconds=390).model_dump(mode="json", exclude_unset=True)
        path = "/api/videos/series-1/video-1/learning-progress"
        with TestClient(app) as first_browser, TestClient(app) as other_browser:
            self.assertEqual(first_browser.put(path, json=original).status_code, 200)
            newer = self.request(version=1, position_seconds=420).model_dump(mode="json", exclude_unset=True)
            latest = other_browser.put(path, json=newer)
            self.assertEqual(latest.status_code, 200)
            self.instant += timedelta(hours=1)
            replay = first_browser.put(path, json=original)
            self.assertEqual(replay.status_code, 200)
            self.assertEqual(replay.json(), latest.json())
            changed = {**original, "position_seconds": 42}
            conflict = first_browser.put(path, json=changed)
            self.assertEqual(conflict.status_code, 409)
            self.assertEqual(conflict.json()["detail"]["conflict_fields"], ["mutation_id"])
            self.assertEqual(conflict.json()["detail"]["current"], latest.json())
        self.assertEqual(self.mutation_count(), 2)


class LearningProgressMigrationTests(unittest.TestCase):
    def migration(self):
        source = Path(__file__).parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0025_learning_progress.py"
        spec = importlib.util.spec_from_file_location("learning_progress_migration", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_mysql_schema_has_exact_chain_scope_and_resume_index_without_real_database(self):
        migration = self.migration()
        self.assertEqual(migration.down_revision, "0024_durable_submission_keys")
        output = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        sql = output.getvalue()
        self.assertIn("PRIMARY KEY (workspace_id, actor_id, series_id, video_id)", sql)
        self.assertIn("CREATE INDEX ix_learning_progress_resume", sql)
        self.assertIn("field_versions JSON NOT NULL", sql)
        self.assertIn("CREATE TABLE learning_progress_mutations", sql)
        self.assertIn("PRIMARY KEY (workspace_id, actor_id, series_id, video_id, mutation_id)", sql)
        self.assertIn("mutation_hash VARCHAR(64) NOT NULL", sql)
        self.assertIn("CONSTRAINT fk_learning_progress_mutations_progress FOREIGN KEY(workspace_id, actor_id, series_id, video_id) "
            "REFERENCES learning_progress (workspace_id, actor_id, series_id, video_id) ON DELETE CASCADE", sql)
        self.assertNotIn("expires_at", sql)
        with self.assertRaises(RuntimeError):
            migration.downgrade()


if __name__ == "__main__":
    unittest.main()
