from contextlib import contextmanager
import json
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.practice import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import Base, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from tests import test_practice_read_queries as read_fixtures


class PracticeIndexScopeApiTests(unittest.TestCase):
    def setUp(self):
        self.fixture = read_fixtures.PracticeReadQueryTests("test_list_projection_never_loads_private_source_snapshots")
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.context = self.fixture.context
        self.generator = SimpleNamespace(generate=AsyncMock(), grade=AsyncMock())
        self.container = SimpleNamespace(practice_service=SimpleNamespace(
            repository=self.fixture.repository, generator=self.generator))
        self.write_guards = []
        for method in ("submit_generation", "submit_variant_generation", "submit_attempt", "delete_set"):
            guard = patch.object(self.fixture.repository, method,
                side_effect=AssertionError("Index reads cannot submit, generate, grade, or delete."))
            self.write_guards.append(guard.start())
            self.addCleanup(guard.stop)
        self.network_guards = []
        for method in ("httpx.HTTPTransport.handle_request", "httpx.AsyncHTTPTransport.handle_async_request"):
            guard = patch(method, side_effect=AssertionError("Index tests cannot use network HTTP transports."))
            self.network_guards.append(guard.start())
            self.addCleanup(guard.stop)
        self.app = FastAPI()
        self.app.include_router(router)
        self.app.dependency_overrides[get_workspace_context] = lambda: self.context
        self.app.dependency_overrides[get_workspace_services] = lambda: self.container
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)
        self.base = "/api/videos/series-1/video-1/practice"

    def tearDown(self):
        self.generator.generate.assert_not_called()
        self.generator.grade.assert_not_called()
        for guard in self.write_guards + self.network_guards:
            guard.assert_not_called()

    def expected(self):
        return {"expected_workspace_id": self.context.workspace_id, "expected_actor_id": self.context.actor_id}

    def counts(self):
        with self.fixture.sessions() as session:
            return {table.name: session.scalar(select(func.count()).select_from(table))
                for table in Base.metadata.sorted_tables}

    @contextmanager
    def statements(self):
        captured = []

        def collect(_connection, _cursor, statement, _parameters, _context, _executemany):
            captured.append(statement)

        event.listen(self.fixture.engine, "before_cursor_execute", collect)
        try:
            yield captured
        finally:
            event.remove(self.fixture.engine, "before_cursor_execute", collect)

    def get(self, parameters=None):
        before = self.counts()
        with self.statements() as statements:
            response = self.client.get(self.base, params=parameters)
        self.assertEqual(self.counts(), before)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        return response, statements

    def assert_rejected(self, parameters, status, code=None):
        with patch("backend.api.routes.practice._repository",
                side_effect=AssertionError("Invalid owner queries must not access the repository.")) as access:
            response, statements = self.get(parameters)
        access.assert_not_called()
        self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(statements, [])
        if code is not None:
            self.assertEqual(response.json()["detail"]["code"], code)
            self.assertEqual(set(response.json()["detail"]), {"code", "message"})
        return response

    def assert_success(self, response, statements):
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(statements), 2)
        payload = response.json()
        self.assertEqual(payload["scope"], {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
        self.assertEqual(set(payload), {"scope", "sets", "active_job_id", "supported_question_types", "supports_request_lookup"})
        self.assertEqual(set(payload["scope"]), {"workspace_id", "actor_id"})
        self.assertTrue(payload["supports_request_lookup"])
        self.assertEqual(payload["supported_question_types"], ["single_choice", "short_answer", "multiple_choice"])
        serialized = json.dumps(payload, ensure_ascii=False)
        for hidden in (read_fixtures.PRIVATE_MARKER, "source_snapshot", "reference_answer", "correct_option_ids", "rubric_scores", "private_metadata"):
            self.assertNotIn(hidden, serialized)
        return payload

    def test_legacy_empty_get_still_echoes_authenticated_owner_with_two_selects(self):
        payload = self.assert_success(*self.get())
        self.assertEqual(payload["sets"], [])
        self.assertIsNone(payload["active_job_id"])

    def test_confirmed_empty_get_has_the_same_authenticated_envelope(self):
        payload = self.assert_success(*self.get(self.expected()))
        self.assertEqual(payload["sets"], [])
        self.assertIsNone(payload["active_job_id"])

    def test_index_keeps_owned_order_and_active_job_without_private_records_or_writes(self):
        succeeded = self.fixture.add_set()
        active = self.fixture.add_set(status="running")
        foreign = self.fixture.add_set(status="running", actor_id="other-student")
        response, statements = self.get(self.expected())
        payload = self.assert_success(response, statements)
        self.assertEqual([entry["id"] for entry in payload["sets"]], [active.set_id, succeeded.set_id])
        self.assertEqual(payload["active_job_id"], active.job_id)
        self.assertNotIn(foreign.job_id, json.dumps(payload))
        self.assertNotIn("practice_sets.source_snapshot", "\n".join(statements))

    def test_foreign_actor_gets_an_empty_index_under_its_own_authenticated_scope(self):
        self.fixture.add_set(status="running")
        self.context = WorkspaceContext("workspace-1", "different-student", "other-authenticated-context")
        payload = self.assert_success(*self.get(self.expected()))
        self.assertEqual(payload["sets"], [])
        self.assertIsNone(payload["active_job_id"])

    def test_forged_saved_owner_fields_never_override_authenticated_scope(self):
        practice = self.fixture.add_set()
        forged = {"workspace_id": "forged-workspace", "actor_id": "forged-actor"}
        with self.fixture.sessions.begin() as session:
            row = session.get(PracticeSet, practice.set_id)
            row.options = {**row.options, "scope": forged, "actor_id": forged["actor_id"]}
            row.questions = [{**question, "scope": forged} for question in row.questions]
        payload = self.assert_success(*self.get(self.expected()))
        self.assertEqual([entry["id"] for entry in payload["sets"]], [practice.set_id])
        self.assertNotIn("forged-workspace", json.dumps(payload))
        self.assertNotIn("forged-actor", json.dumps(payload))

    def test_mismatching_actor_is_409_before_repository_or_sql(self):
        self.fixture.add_set(status="running")
        self.assert_rejected({**self.expected(), "expected_actor_id": "other-student"}, 409, "practice_scope_changed")

    def test_mismatching_workspace_is_409_before_repository_or_sql(self):
        self.fixture.add_set(status="running")
        self.assert_rejected({**self.expected(), "expected_workspace_id": "workspace-2"}, 409, "practice_scope_changed")

    def test_expected_owner_never_replaces_authenticated_context_or_selects_foreign_records(self):
        owned = self.fixture.add_set()
        self.fixture.add_set(status="running", actor_id="other-student")
        self.assert_rejected({**self.expected(), "expected_actor_id": "other-student"}, 409, "practice_scope_changed")
        payload = self.assert_success(*self.get(self.expected()))
        self.assertEqual([entry["id"] for entry in payload["sets"]], [owned.set_id])
        self.assertIsNone(payload["active_job_id"])

    def test_partial_or_duplicate_owner_queries_reject_before_repository(self):
        workspace = self.context.workspace_id
        actor = self.context.actor_id
        alternatives = [
            [("expected_workspace_id", workspace)], [("expected_actor_id", actor)],
            [("expected_workspace_id", workspace), ("expected_workspace_id", workspace), ("expected_actor_id", actor)],
            [("expected_workspace_id", workspace), ("expected_actor_id", actor), ("expected_actor_id", actor)],
            [("expected_workspace_id", "other-workspace"), ("expected_workspace_id", workspace), ("expected_actor_id", actor)],
            [("expected_workspace_id", workspace), ("expected_actor_id", "other-student"), ("expected_actor_id", actor)],
        ]
        for parameters in alternatives:
            with self.subTest(parameters=parameters):
                self.assert_rejected(parameters, 422)

    def test_blank_boundary_whitespace_and_control_owner_queries_are_not_trimmed_or_rebound(self):
        for field, current in self.expected().items():
            alternatives = ["", " ", f" {current}", f"{current} ", f"\u00a0{current}",
                current[:2] + "\x00" + current[2:], current[:2] + "\n" + current[2:],
                current[:2] + "\t" + current[2:], current[:2] + "\x7f" + current[2:]]
            for changed in alternatives:
                with self.subTest(field=field, changed=changed):
                    self.assert_rejected({**self.expected(), field: changed}, 422)

    def test_owner_query_length_limits_use_unicode_codepoints(self):
        alternatives = [("expected_workspace_id", "w" * 27), ("expected_workspace_id", "😀" * 27),
            ("expected_actor_id", "a" * 129), ("expected_actor_id", "😀" * 129)]
        for field, changed in alternatives:
            with self.subTest(field=field, changed=changed):
                self.assert_rejected({**self.expected(), field: changed}, 422)

    def test_maximum_unicode_authenticated_owner_is_accepted_without_truncation(self):
        workspace, actor = "😀" * 26, "😀" * 128
        with self.fixture.sessions.begin() as session:
            session.add(Workspace(id=workspace, owner_scope_id="unicode-owner", title="Unicode 工作区"))
            session.flush()
            session.add(Series(id="unicode-series", workspace_id=workspace, title="Unicode 课程", position=0))
            session.flush()
            session.add(Video(id="unicode-video", series_id="unicode-series", title="Unicode 课节", source_kind="video", content_version=1))
        self.context = WorkspaceContext(workspace, actor, "unicode-authenticated-context")
        self.container.practice_service.repository = SqlPracticeRepository(self.fixture.sessions,
            workspace_id=workspace, job_repository=None)
        self.base = "/api/videos/unicode-series/unicode-video/practice"
        payload = self.assert_success(*self.get(self.expected()))
        self.assertEqual(len(payload["scope"]["workspace_id"]), 26)
        self.assertEqual(len(payload["scope"]["actor_id"]), 128)
        self.assertEqual(payload["sets"], [])

    def test_wrong_repository_workspace_is_still_unavailable_without_sql(self):
        self.context = WorkspaceContext("workspace-2", "student", "wrong-service-context")
        response, statements = self.get(self.expected())
        self.assertEqual(response.status_code, 404, response.text)
        self.assertEqual(statements, [])
        self.assertNotIn("scope", response.json())

    def test_authentication_remains_required_with_or_without_expected_owner(self):
        def unavailable_context():
            raise HTTPException(status_code=401, detail="authenticated workspace context required")

        self.app.dependency_overrides[get_workspace_context] = unavailable_context
        for parameters in (None, self.expected()):
            with self.subTest(parameters=parameters):
                self.assert_rejected(parameters, 401)

    def test_matching_owner_with_unavailable_service_preserves_503_without_sql(self):
        self.container.practice_service = None
        response, statements = self.get(self.expected())
        self.assertEqual(response.status_code, 503, response.text)
        self.assertEqual(statements, [])
        self.assert_rejected({**self.expected(), "expected_actor_id": "other-student"}, 409, "practice_scope_changed")

    def test_openapi_documents_optional_bounded_owner_queries(self):
        operation = self.app.openapi()["paths"]["/api/videos/{series_id}/{video_id}/practice"]["get"]
        parameters = {parameter["name"]: parameter for parameter in operation["parameters"]}
        for name, maximum in (("expected_workspace_id", 26), ("expected_actor_id", 128)):
            parameter = parameters[name]
            self.assertFalse(parameter["required"])
            schema = parameter["schema"]
            string_schema = next(candidate for candidate in schema.get("anyOf", [schema]) if candidate.get("type") == "string")
            self.assertEqual(string_schema["minLength"], 1)
            self.assertEqual(string_schema["maxLength"], maximum)
