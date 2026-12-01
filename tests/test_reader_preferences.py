from datetime import datetime, timedelta, timezone
from io import StringIO
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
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
from backend.api.routes.reader_preferences import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import Base, Workspace
from backend.video_summary.infrastructure.persistence.reader_preference_models import ReaderPreference, ReaderPreferenceMutation
from backend.video_summary.infrastructure.persistence.reader_preference_repository import SqlReaderPreferenceRepository
from backend.video_summary.learning.reader_preferences import (
    DEFAULT_READER_PREFERENCES, ReaderPreferenceConflict, ReaderPreferenceDataError,
    ReaderPreferenceScopeChanged, ReaderPreferenceService, ReaderPreferences, ReaderPreferenceUpdate,
)


class ReaderPreferenceFixture:
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.addCleanup(self.engine.dispose)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.context = WorkspaceContext("workspace-1", "student", "test-request")
        self.instant = datetime(2026, 11, 22, 1, tzinfo=timezone.utc)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace-1", owner_scope_id="owner", title="课程空间"),
                Workspace(id="workspace-2", owner_scope_id="other", title="另一个空间")])
        self.repository = SqlReaderPreferenceRepository(self.sessions, workspace_id="workspace-1", clock=lambda: self.instant)

    def request(self, *, context=None, version=0, mutation_id=None, **preferences):
        owner = context or self.context
        return ReaderPreferenceUpdate(mutation_id=mutation_id or uuid4(), expected_workspace_id=owner.workspace_id,
            expected_actor_id=owner.actor_id, expected_version=version,
            preferences={**DEFAULT_READER_PREFERENCES.model_dump(), **preferences})

    def counts(self):
        with self.sessions() as session:
            return (session.scalar(select(func.count()).select_from(ReaderPreference)),
                session.scalar(select(func.count()).select_from(ReaderPreferenceMutation)))

class ReaderPreferenceTests(ReaderPreferenceFixture, unittest.TestCase):
    def test_defaults_keep_current_reading_style_and_get_never_writes(self):
        for _read in range(3):
            result = self.repository.get(self.context)
            self.assertEqual(result["preferences"], {"font_size": 16, "line_height": 1.88, "line_width_px": 768})
            self.assertEqual(result["version"], 0)
            self.assertIsNone(result["updated_at"])
        self.assertEqual(self.counts(), (0, 0))

    def test_save_survives_new_repository_and_request_and_keeps_actor_scope(self):
        result = self.repository.update(self.context, self.request(font_size=20, line_width_px=896))
        self.assertEqual(result["version"], 1)
        self.assertFalse(result["replayed"])
        other = SqlReaderPreferenceRepository(self.sessions, workspace_id="workspace-1")
        restored = ReaderPreferenceService(other).get(WorkspaceContext("workspace-1", "student", "second-browser"))
        self.assertEqual(restored["preferences"]["font_size"], 20)
        self.assertEqual(restored["scope"], {"workspace_id": "workspace-1", "actor_id": "student"})
        self.assertEqual(restored["updated_at"], self.instant.isoformat())

    def test_save_acknowledges_database_timestamp_precision_not_in_memory_time(self):
        self.instant = self.instant.replace(microsecond=654321)

        def coerce_stored_timestamp(session, _flush_context):
            if session.get_bind() is self.engine:
                session.connection().execute(update(ReaderPreference).where(ReaderPreference.workspace_id == self.context.workspace_id,
                    ReaderPreference.actor_id == self.context.actor_id).values(updated_at=self.instant.replace(microsecond=0)))

        event.listen(self.sessions.class_, "after_flush_postexec", coerce_stored_timestamp)
        try:
            first = self.repository.update(self.context, self.request(font_size=20))
            self.assertEqual(first["updated_at"], self.instant.replace(microsecond=0).isoformat())
            self.assertEqual({key: value for key, value in first.items() if key != "replayed"}, self.repository.get(self.context))
            self.instant += timedelta(seconds=2)
            changed = self.repository.update(self.context, self.request(version=1, font_size=18))
            self.assertEqual({key: value for key, value in changed.items() if key != "replayed"}, self.repository.get(self.context))
        finally:
            event.remove(self.sessions.class_, "after_flush_postexec", coerce_stored_timestamp)

    def test_accounts_and_workspaces_do_not_share_preferences_or_replay_ids(self):
        original = self.request(font_size=22)
        self.repository.update(self.context, original)
        other_actor = WorkspaceContext("workspace-1", "other", "other-user")
        other_workspace = WorkspaceContext("workspace-2", "student", "other-workspace")
        other_repo = SqlReaderPreferenceRepository(self.sessions, workspace_id="workspace-2")
        self.assertEqual(self.repository.get(other_actor)["version"], 0)
        self.assertEqual(other_repo.get(other_workspace)["version"], 0)
        self.repository.update(other_actor, self.request(context=other_actor, mutation_id=original.mutation_id, font_size=14))
        other_repo.update(other_workspace, self.request(context=other_workspace, mutation_id=original.mutation_id, font_size=18))
        self.assertEqual(self.repository.get(self.context)["preferences"]["font_size"], 22)
        self.assertEqual(self.repository.get(other_actor)["preferences"]["font_size"], 14)
        self.assertEqual(other_repo.get(other_workspace)["preferences"]["font_size"], 18)

    def test_changed_identity_does_not_write_pending_values_to_new_account(self):
        with self.assertRaises(ReaderPreferenceScopeChanged):
            self.repository.update(WorkspaceContext("workspace-1", "other", "changed"), self.request(font_size=22))
        self.assertEqual(self.counts(), (0, 0))

    def test_bound_repository_cannot_read_or_write_another_workspace(self):
        context = WorkspaceContext("workspace-2", "student", "test")
        with self.assertRaises(LookupError):
            self.repository.get(context)
        with self.assertRaises(LookupError):
            self.repository.update(context, self.request(context=context))
        self.assertEqual(self.counts(), (0, 0))

    def test_deleted_or_missing_workspace_is_not_visible(self):
        self.repository.update(self.context, self.request(font_size=20))
        with self.sessions.begin() as session:
            session.execute(update(Workspace).where(Workspace.id == self.context.workspace_id).values(deleted_at=self.instant))
        with self.assertRaises(LookupError):
            self.repository.get(self.context)
        with self.assertRaises(LookupError):
            self.repository.update(self.context, self.request(version=1, font_size=18))
        missing = SqlReaderPreferenceRepository(self.sessions, workspace_id="missing")
        with self.assertRaises(LookupError):
            missing.get(WorkspaceContext("missing", "student", "missing"))

    def test_same_mutation_is_replay_safe_even_after_a_newer_save(self):
        first = self.request(font_size=20)
        self.repository.update(self.context, first)
        self.instant += timedelta(minutes=2)
        later = self.repository.update(self.context, self.request(version=1, font_size=18))
        replay = self.repository.update(self.context, first)
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["preferences"], later["preferences"])
        self.assertEqual(replay["version"], 2)
        self.assertEqual(replay["updated_at"], later["updated_at"])
        self.assertEqual(self.counts(), (1, 2))

    def test_mutation_reuse_with_different_content_is_explicit_conflict(self):
        first = self.request(font_size=20)
        self.repository.update(self.context, first)
        with self.assertRaises(ReaderPreferenceConflict) as raised:
            self.repository.update(self.context, self.request(mutation_id=first.mutation_id, font_size=22))
        self.assertEqual(raised.exception.code, "reader_preferences_mutation_reused")
        self.assertEqual(raised.exception.current["preferences"]["font_size"], 20)
        self.assertEqual(self.counts(), (1, 1))

    def test_stale_or_future_version_cannot_overwrite_newer_preferences(self):
        self.repository.update(self.context, self.request(font_size=20))
        for version in (0, 3):
            with self.subTest(version=version), self.assertRaises(ReaderPreferenceConflict) as raised:
                self.repository.update(self.context, self.request(version=version, line_height=2.05))
            self.assertEqual(raised.exception.current["version"], 1)
        self.assertEqual(self.repository.get(self.context)["preferences"]["font_size"], 20)
        self.assertEqual(self.counts(), (1, 1))

    def test_accepted_no_op_reserves_identity_without_updating_timestamp_or_version(self):
        self.repository.update(self.context, self.request())
        self.instant += timedelta(days=1)
        no_op = self.request(version=1)
        result = self.repository.update(self.context, no_op)
        self.assertEqual(result["version"], 1)
        self.assertNotEqual(result["updated_at"], self.instant.isoformat())
        self.assertEqual(self.counts(), (1, 2))
        self.assertTrue(self.repository.update(self.context, no_op)["replayed"])

    def test_reset_is_an_ordinary_versioned_save_not_a_machine_setting_reset(self):
        self.repository.update(self.context, self.request(font_size=22, line_height=2.05, line_width_px=896))
        reset = self.repository.update(self.context, self.request(version=1))
        self.assertEqual(reset["preferences"], DEFAULT_READER_PREFERENCES.model_dump())
        self.assertEqual(reset["version"], 2)

    def test_stored_corruption_is_reported_not_silently_overwritten_with_defaults(self):
        self.repository.update(self.context, self.request())
        with self.sessions.begin() as session:
            session.execute(update(ReaderPreference).values(font_size=100))
        with self.assertRaises(ReaderPreferenceDataError):
            self.repository.get(self.context)
        with self.assertRaises(ReaderPreferenceDataError):
            self.repository.update(self.context, self.request(version=1))
        self.assertEqual(self.counts(), (1, 1))

    def test_deleting_workspace_cascades_preferences_and_mutation_receipts(self):
        self.repository.update(self.context, self.request())
        with self.sessions.begin() as session:
            session.delete(session.get(Workspace, "workspace-1"))
        self.assertEqual(self.counts(), (0, 0))


class ReaderPreferenceContractTests(unittest.TestCase):
    def test_complete_values_are_required(self):
        for values in ({}, {"font_size": 16}, {"font_size": 16, "line_height": 1.88}):
            with self.subTest(values=values), self.assertRaises(ValidationError):
                ReaderPreferences.model_validate(values)

    def test_bounds_types_booleans_strings_and_nonfinite_values_are_strict(self):
        invalid = {"font_size": (True, "16", 16.0, 13, 23),
            "line_height": (True, "1.88", float("nan"), float("inf"), 1.44, 2.21),
            "line_width_px": (True, "768", 768.0, 559, 1001)}
        for field, values in invalid.items():
            for value in values:
                with self.subTest(field=field, value=value), self.assertRaises(ValidationError):
                    ReaderPreferences.model_validate({**DEFAULT_READER_PREFERENCES.model_dump(), field: value})
        for values in ({"font_size": 14, "line_height": 1.45, "line_width_px": 560},
                       {"font_size": 22, "line_height": 2.2, "line_width_px": 1000}):
            self.assertEqual(ReaderPreferences.model_validate(values).model_dump(), values)

    def test_machine_model_and_filesystem_fields_are_not_accepted(self):
        for field in ("theme", "model_profile", "api_key", "path", "download_directory"):
            with self.subTest(field=field), self.assertRaises(ValidationError):
                ReaderPreferences.model_validate({**DEFAULT_READER_PREFERENCES.model_dump(), field: "ignored"})

    def test_scope_version_and_mutation_are_required_and_strict(self):
        payload = {"mutation_id": str(uuid4()), "expected_workspace_id": "workspace-1", "expected_actor_id": "student",
            "expected_version": 0, "preferences": DEFAULT_READER_PREFERENCES.model_dump()}
        for field, value in (("mutation_id", "not-a-uuid"), ("expected_workspace_id", ""),
                             ("expected_actor_id", ""), ("expected_actor_id", "x" * 129),
                             ("expected_version", True), ("expected_version", "0"), ("expected_version", -1)):
            with self.subTest(field=field, value=value), self.assertRaises(ValidationError):
                ReaderPreferenceUpdate.model_validate({**payload, field: value})
        with self.assertRaises(ValidationError):
            ReaderPreferenceUpdate.model_validate({**payload, "reset_all_settings": True})


class ReaderPreferenceRouteTests(ReaderPreferenceFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        app = FastAPI()
        app.include_router(router)
        self.services = SimpleNamespace(reader_preference_service=ReaderPreferenceService(self.repository))
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        app.dependency_overrides[get_workspace_services] = lambda: self.services
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_route_returns_private_scope_and_validates_payload_before_write(self):
        self.assertEqual(self.client.get("/api/learning/reader-preferences").status_code, 200)
        self.assertEqual(self.counts(), (0, 0))
        response = self.client.put("/api/learning/reader-preferences", json=self.request(font_size=18).model_dump(mode="json"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["scope"]["actor_id"], "student")
        invalid = self.request(version=1).model_dump(mode="json")
        invalid["preferences"]["font_size"] = "16"
        self.assertEqual(self.client.put("/api/learning/reader-preferences", json=invalid).status_code, 422)
        self.assertEqual(self.counts(), (1, 1))

    def test_route_conflict_returns_comparable_current_values(self):
        self.client.put("/api/learning/reader-preferences", json=self.request(font_size=18).model_dump(mode="json"))
        response = self.client.put("/api/learning/reader-preferences", json=self.request(font_size=22).model_dump(mode="json"))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["current"]["preferences"]["font_size"], 18)

    def test_route_changed_scope_is_403_and_unavailable_is_503(self):
        payload = self.request().model_dump(mode="json")
        payload["expected_actor_id"] = "old-user"
        self.assertEqual(self.client.put("/api/learning/reader-preferences", json=payload).status_code, 403)
        self.services.reader_preference_service = None
        self.assertEqual(self.client.get("/api/learning/reader-preferences").status_code, 503)
        self.assertEqual(self.counts(), (0, 0))

    def test_route_deleted_workspace_is_404_and_bad_saved_data_is_503(self):
        self.repository.update(self.context, self.request())
        with self.sessions.begin() as session:
            session.execute(update(ReaderPreference).values(font_size=100))
        self.assertEqual(self.client.get("/api/learning/reader-preferences").status_code, 503)
        with self.sessions.begin() as session:
            session.execute(update(Workspace).where(Workspace.id == self.context.workspace_id).values(deleted_at=self.instant))
        self.assertEqual(self.client.get("/api/learning/reader-preferences").status_code, 404)


class ReaderPreferenceMigrationTests(unittest.TestCase):
    def migration(self):
        path = Path(__file__).resolve().parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0028_reader_preferences.py"
        spec = importlib.util.spec_from_file_location("reader_preference_migration", path)
        migration = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(migration)
        return migration

    def test_migration_is_additive_from_27_and_uses_double_precision_on_mysql(self):
        migration = self.migration()
        self.assertEqual(migration.down_revision, "0027_reading_marks")
        output = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        statements = output.getvalue()
        self.assertIn("CREATE TABLE reader_preferences", statements)
        self.assertIn("CREATE TABLE reader_preference_mutations", statements)
        self.assertIn("FLOAT(53)", statements)
        self.assertNotIn("DROP", statements)
        self.assertNotIn("ALTER TABLE", statements)

    def test_downgrade_refuses_to_delete_private_data(self):
        with self.assertRaisesRegex(RuntimeError, "用户资料"):
            self.migration().downgrade()
