"""Offline audit-log contracts; passing does not certify semantic grading quality."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import importlib.util
import io
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import DateTime, create_engine, delete, event, func, inspect, select, text
from sqlalchemy.dialects import mysql, sqlite
from sqlalchemy.schema import CreateTable

from backend.api.dependencies import get_workspace_services
from backend.api.routes.practice_issues import router as issues_router
from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt
from backend.video_summary.infrastructure.persistence.practice_issue_repository import SqlPracticeIssueRepository
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from backend.video_summary.practice.issue_service import PracticeIssueService
from tests import test_practice as practice_fixtures


PRIVATE_MARKER = "PRIVATE_PRACTICE_ISSUE_REFERENCE_AND_SOURCE"
OTHER_ANSWER_MARKER = "OTHER_QUESTION_ANSWER_MUST_NOT_APPEAR"
ISSUE_TABLES = {"practice_issues", "practice_issue_events", "practice_issue_receipts"}


def _issue_migration():
    directory = Path(__file__).resolve().parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions"
    paths = list(directory.glob("0030_*.py"))
    if len(paths) != 1:
        raise AssertionError(f"Expected exactly one 0030 migration, found {len(paths)}")
    specification = importlib.util.spec_from_file_location("isolated_practice_issue_migration", paths[0])
    module = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    return module


class PracticeIssueApiTests(unittest.TestCase):
    _submit = practice_fixtures.PracticeApiIntegrationTests._submit
    _ready = practice_fixtures.PracticeApiIntegrationTests._ready
    _ready_with_types = practice_fixtures.PracticeApiIntegrationTests._ready_with_types
    _run_job = practice_fixtures.PracticeApiIntegrationTests._run_job
    _mixed_answers = practice_fixtures.PracticeApiIntegrationTests._mixed_answers

    def setUp(self):
        practice_fixtures.PracticeApiIntegrationTests.setUp(self)
        self.issues = SqlPracticeIssueRepository(self.sessions, workspace_id="workspace-1", practice_repository=self.repository)
        self.issue_services = {"workspace-1": PracticeIssueService(self.issues)}
        self.client.app.include_router(issues_router)
        self.client.app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(
            practice_service=self.service,
            practice_issue_service=self.issue_services.get(self.context.workspace_id, self.issue_services["workspace-1"]))

    def _binding(self, practice, *, question_id=None, attempt_id=None, source_version=None):
        binding = {"expected_workspace_id": self.context.workspace_id, "expected_actor_id": self.context.actor_id,
            "question_id": question_id or practice["questions"][0]["id"],
            "source_version": practice["source_version"] if source_version is None else source_version}
        if attempt_id is not None:
            binding["attempt_id"] = attempt_id
        return binding

    @staticmethod
    def _issue_url(practice):
        return (f"/api/videos/{practice.get('series_id', 'series-1')}/{practice.get('video_id', 'video-1')}"
            f"/practice/{practice['id']}/issues")

    def _create_body(self, practice, *, target="question", reason="本人希望核对这道题的依据。", request_id=None, **binding):
        return {"attempt_id": None, **self._binding(practice, **binding),
            "request_id": request_id or str(uuid4()), "target": target, "reason": reason}

    def _create(self, practice, **options):
        body = self._create_body(practice, **options)
        response = self.client.post(self._issue_url(practice), json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json(), body

    @staticmethod
    def _event_body(body, *, action="comment", reason="本人补充核对的原字幕依据。", expected_version=1, request_id=None):
        return {key: value for key, value in body.items() if key not in {"target", "reason", "request_id"}} | {
            "request_id": request_id or str(uuid4()), "action": action, "reason": reason, "expected_version": expected_version}

    def _append(self, practice, issue_id, body, **options):
        request = self._event_body(body, **options)
        response = self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json=request)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json(), request

    def _detail(self, practice, issue_id, binding):
        return self.client.get(self._issue_url(practice) + f"/{issue_id}", params={key: value for key, value in binding.items() if value is not None})

    def _lookup(self, practice, body, *, operation="create", issue_id=None, **changes):
        parameters = {key: body[key] for key in ("expected_workspace_id", "expected_actor_id", "question_id", "source_version", "attempt_id")}
        parameters.update(operation=operation, **changes)
        if issue_id is not None:
            parameters["issue_id"] = issue_id
        return self.client.get(self._issue_url(practice) + f"/requests/{body['request_id']}",
            params={key: value for key, value in parameters.items() if value is not None})

    def _attempt(self, practice, *, answers=None, finish=True):
        response = self.client.post(self._issue_url(practice).removesuffix("/issues") + "/attempts",
            json={"request_id": str(uuid4()), "answers": self._mixed_answers(practice) if answers is None else answers})
        self.assertEqual(response.status_code, 202, response.text)
        submitted = response.json()
        if finish:
            self._run_job(submitted["job_id"])
        return submitted

    def _counts(self):
        with self.sessions() as session:
            return tuple(session.scalar(select(func.count()).select_from(model))
                for model in (PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt))

    def _raw_snapshot(self, issue_id):
        with self.sessions() as session:
            return deepcopy(session.get(PracticeIssue, issue_id).snapshot)

    def _assert_hidden(self, issue):
        self.assertFalse(issue["reference_visible"])
        snapshot = issue["snapshot"]
        self.assertFalse(snapshot["reference_visible"])
        self.assertIsNone(snapshot["source_snapshot"])
        question = snapshot["question"]
        for key in ("reference_answer", "correct_option_ids", "rubric", "citations", "private_review"):
            self.assertNotIn(key, question)
        for option in question.get("options", []):
            self.assertEqual(set(option), {"id", "text"})
        serialized = json.dumps(issue, ensure_ascii=False)
        self.assertNotIn(PRIVATE_MARKER, serialized)
        self.assertNotIn(OTHER_ANSWER_MARKER, serialized)

    def _assert_conflict(self, response, code):
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(response.json()["detail"]["code"], code)

    def _add_course(self, *, workspace_id="workspace-1", series_id="series-2", video_id="video-2"):
        with self.sessions.begin() as session:
            if session.get(Workspace, workspace_id) is None:
                session.add(Workspace(id=workspace_id, owner_scope_id=f"owner-{workspace_id}", title="另一学习空间"))
                session.flush()
            session.add(Series(id=series_id, workspace_id=workspace_id, title="另一门课程", position=1))
            session.flush()
            session.add(Video(id=video_id, series_id=series_id, title="另一节课", source_kind="video", content_version=1))
        if workspace_id not in self.issue_services:
            repository = SqlPracticeRepository(self.sessions, workspace_id=workspace_id, job_repository=self.jobs)
            self.issue_services[workspace_id] = PracticeIssueService(SqlPracticeIssueRepository(
                self.sessions, workspace_id=workspace_id, practice_repository=repository))

    def _clone_set(self, practice, *, actor_id="student-1", workspace_id="workspace-1", series_id="series-1", video_id="video-1"):
        set_id, job_id = str(uuid4()), new_ulid()
        with self.sessions.begin() as session:
            source = session.get(PracticeSet, practice["id"])
            source_snapshot = {**deepcopy(source.source_snapshot), "series_id": series_id, "video_id": video_id}
            session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id, resource_type="video", resource_id=video_id,
                operation="generate_video_practice", status="succeeded",
                request_payload={"series_id": series_id, "video_id": video_id, "set_id": set_id}))
            session.flush()
            session.add(PracticeSet(id=set_id, workspace_id=workspace_id, actor_id=actor_id, series_id=series_id, video_id=video_id,
                request_id=str(uuid4()), request_hash="fixture-clone", job_id=job_id, title=source.title,
                source_version=source.source_version, source_snapshot=source_snapshot,
                options=deepcopy(source.options), questions=deepcopy(source.questions)))
        return {**practice, "id": set_id, "job_id": job_id, "series_id": series_id, "video_id": video_id,
            "scope": {"workspace_id": workspace_id, "actor_id": actor_id}}

    @contextmanager
    def _read_statements(self):
        statements = []

        def collect(_connection, _cursor, statement, _parameters, _context, _many):
            statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", collect)
        try:
            yield statements
        finally:
            event.remove(self.engine, "before_cursor_execute", collect)

    def test_question_report_without_attempt_has_only_public_evidence(self):
        _, practice = self._ready_with_types(["single_choice", "multiple_choice", "short_answer"])
        with self.sessions.begin() as session:
            row = session.get(PracticeSet, practice["id"])
            questions = deepcopy(row.questions)
            questions[0]["reference_answer"] = PRIVATE_MARKER
            questions[0]["options"][0]["explanation"] = PRIVATE_MARKER
            questions[0]["private_review"] = PRIVATE_MARKER
            row.questions = questions
            row.source_snapshot = {**row.source_snapshot, "private_source": PRIVATE_MARKER}
        created, body = self._create(practice)
        issue = created["issue"]
        self.assertEqual(created["scope"], {"workspace_id": "workspace-1", "actor_id": "student-1"})
        self.assertEqual(created["receipt"], {"request_id": body["request_id"], "operation": "create", "version": 1})
        expected = {"set_id": practice["id"], "series_id": "series-1", "video_id": "video-1",
            "question_id": body["question_id"], "attempt_id": None, "source_version": 1,
            "target": "question", "state": "pending", "version": 1, "reason": body["reason"], "resolution_authority": "self"}
        for key, value in expected.items():
            self.assertEqual(issue[key], value)
        self.assertEqual([item["action"] for item in issue["events"]], ["report"])
        self.assertEqual(issue["snapshot"]["schema_version"], 1)
        self.assertEqual(issue["snapshot"]["practice"], {"id": practice["id"], "title": practice["title"], "source_version": 1})
        self.assertIsNone(issue["snapshot"]["attempt"])
        datetime.fromisoformat(issue["snapshot"]["captured_at"])
        self._assert_hidden(issue)
        detail = self._detail(practice, issue["id"], self._binding(practice))
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()["issue"], issue)
        self._assert_hidden(detail.json()["issue"])
        self.assertIn(PRIVATE_MARKER, json.dumps(self._raw_snapshot(issue["id"])))
        self.assertEqual(self._counts(), (1, 1, 1))

    def test_question_history_never_unlocks_reference_from_a_different_attempt(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice)
        self._assert_hidden(created["issue"])
        self.assertIsNone(created["issue"]["snapshot"]["attempt"])
        for target in ("reference", "grading"):
            with self.subTest(target=target):
                response = self.client.post(self._issue_url(practice), json=self._create_body(practice, target=target))
                self.assertEqual(response.status_code, 409, response.text)
        attempted = self._detail(practice, created["issue"]["id"], self._binding(practice, attempt_id=completed["attempt_id"]))
        self.assertEqual(attempted.status_code, 404, attempted.text)
        self.assertEqual(self._lookup(practice, body).status_code, 200)
        self.assertEqual(self._counts(), (1, 1, 1))

    def test_pagination_and_receipt_reads_are_read_only_and_question_scoped(self):
        _, practice = self._ready()
        records = [self._create(practice, reason=f"本人记录第{number}条核对理由。") for number in range(3)]
        self._create(practice, question_id=practice["questions"][1]["id"])
        attempted = self._attempt(practice)
        self._create(practice, attempt_id=attempted["attempt_id"])
        before = self._counts(), self.generator.generate.await_count, self.generator.grade.await_count
        with self._read_statements() as statements:
            first = self.client.get(self._issue_url(practice), params={**self._binding(practice), "offset": 0, "limit": 2})
            last = self.client.get(self._issue_url(practice), params={**self._binding(practice), "offset": 2, "limit": 2})
            attempted_page = self.client.get(self._issue_url(practice), params=self._binding(practice, attempt_id=attempted["attempt_id"]))
        found = self._lookup(practice, records[0][1])
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(last.status_code, 200, last.text)
        first_page, last_page = first.json(), last.json()
        self.assertEqual((first_page["total"], first_page["offset"], first_page["limit"], first_page["has_more"]), (3, 0, 2, True))
        self.assertEqual((last_page["total"], last_page["offset"], last_page["limit"], last_page["has_more"]), (3, 2, 2, False))
        self.assertEqual({item["id"] for item in first_page["items"] + last_page["items"]}, {record[0]["issue"]["id"] for record in records})
        self.assertEqual(first_page["scope"], {"workspace_id": "workspace-1", "actor_id": "student-1"})
        self.assertEqual(attempted_page.status_code, 200, attempted_page.text)
        self.assertEqual(attempted_page.json()["total"], 1)
        self.assertEqual(found.status_code, 200, found.text)
        self.assertTrue(statements)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        queries = "\n".join(statements)
        for private_column in ("practice_sets.source_snapshot", "practice_attempts.answers", "practice_attempts.result"):
            self.assertNotIn(private_column, queries)
        self.assertNotRegex(queries, r"\bpractice_issues\.snapshot\b")
        self.assertEqual(before, (self._counts(), self.generator.generate.await_count, self.generator.grade.await_count))

    def test_body_validation_rejects_bad_ids_ownership_fields_and_non_strict_versions(self):
        _, practice = self._ready()
        original = self._create_body(practice)
        invalid = [{key: value for key, value in original.items() if key != missing}
            for missing in ("request_id", "expected_workspace_id", "expected_actor_id", "question_id", "source_version")]
        invalid.extend({**original, key: value} for key, value in (
            ("request_id", "not-a-uuid"), ("question_id", "not-a-uuid"), ("attempt_id", "not-a-uuid"),
            ("source_version", True), ("source_version", "1"), ("source_version", 1.0), ("source_version", 0),
            ("source_version", -1), ("target", "automatic_regrade"), ("reason", "ab"), ("reason", " " * 4),
            ("reason", "x" * 6001), ("actor_id", "student-1"), ("workspace_id", "workspace-1"),
            ("snapshot", {"reference_answer": "client supplied"}), ("state", "confirmed")))
        for body in invalid:
            with self.subTest(body=body):
                response = self.client.post(self._issue_url(practice), json=body)
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_query_validation_requires_owner_question_and_source_binding(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        binding = self._binding(practice)
        for missing in ("expected_workspace_id", "expected_actor_id", "question_id", "source_version"):
            query = {key: value for key, value in binding.items() if key != missing}
            with self.subTest(missing=missing):
                for path in (self._issue_url(practice), self._issue_url(practice) + f"/{created['issue']['id']}"):
                    response = self.client.get(path, params=query)
                    self.assertEqual(response.status_code, 422, response.text)
        for changes in ({"question_id": "invalid"}, {"attempt_id": "invalid"}, {"source_version": 0},
                {"source_version": "wrong"}, {"offset": -1}, {"limit": 0}):
            with self.subTest(changes=changes):
                response = self.client.get(self._issue_url(practice), params={**binding, **changes})
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self._detail(practice, "not-a-uuid", binding).status_code, 422)
        self.assertEqual(self._lookup(practice, body, operation="invalid").status_code, 422)
        empty = self.client.get(self._issue_url(practice), params={**binding, "attempt_id": ""})
        self.assertEqual(empty.status_code, 200, empty.text)
        self.assertEqual(empty.json()["total"], 1)

    def test_expected_owner_changes_fail_all_reads_writes_and_receipts_without_evidence(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        issue_id = created["issue"]["id"]
        _, event_request = self._append(practice, issue_id, body)
        for expected in ({"expected_workspace_id": "workspace-2"}, {"expected_actor_id": "student-2"}):
            query = {**self._binding(practice), **expected}
            responses = [self.client.get(self._issue_url(practice), params=query), self._detail(practice, issue_id, query),
                self._lookup(practice, body, **expected),
                self._lookup(practice, event_request, operation="comment", issue_id=issue_id, **expected),
                self.client.post(self._issue_url(practice), json={**body, **expected}),
                self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json={**self._event_body(body), **expected})]
            for response in responses:
                with self.subTest(expected=expected, path=response.request.url.path):
                    self._assert_conflict(response, "practice_issue_scope_changed")
                    self.assertNotIn("current", response.json()["detail"])
                    self.assertNotIn(body["reason"], response.text)
                    self.assertNotIn(practice["questions"][0]["prompt"], response.text)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_other_actor_and_workspace_cannot_read_write_or_recover_receipts(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        confirmed, event_request = self._append(practice, created["issue"]["id"], body, action="confirm")
        for context in (WorkspaceContext("workspace-1", "student-2", "other-actor"),
                WorkspaceContext("workspace-2", "student-1", "other-workspace")):
            self.context = context
            binding = self._binding(practice)
            other_body = {**body, **binding}
            other_event = {**event_request, **binding}
            responses = [self.client.get(self._issue_url(practice), params=binding), self._detail(practice, created["issue"]["id"], binding),
                self._lookup(practice, other_body),
                self._lookup(practice, other_event, operation="confirm", issue_id=created["issue"]["id"]),
                self.client.post(self._issue_url(practice), json=other_body),
                self.client.post(self._issue_url(practice) + f"/{created['issue']['id']}/events", json=self._event_body(other_body))]
            for response in responses:
                with self.subTest(context=context, path=response.request.url.path):
                    self.assertEqual(response.status_code, 404, response.text)
                    self.assertNotIn("current", response.text)
                    self.assertNotIn(confirmed["issue"]["reason"], response.text)
                    self.assertNotIn(practice["questions"][0]["prompt"], response.text)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_same_request_uuid_is_independent_between_actors(self):
        _, practice = self._ready()
        first, body = self._create(practice)
        other = self._clone_set(practice, actor_id="student-2")
        self.context = WorkspaceContext("workspace-1", "student-2", "other-actor")
        second, other_body = self._create(other, request_id=body["request_id"])
        self.assertNotEqual(first["issue"]["id"], second["issue"]["id"])
        self.assertEqual(second["scope"], {"workspace_id": "workspace-1", "actor_id": "student-2"})
        self.assertEqual(self._lookup(other, other_body).json()["issue"]["id"], second["issue"]["id"])
        self.assertEqual(self._detail(practice, first["issue"]["id"], self._binding(practice)).status_code, 404)
        self.assertEqual(self._counts(), (2, 2, 2))

    def test_same_request_uuid_is_independent_between_workspaces(self):
        _, practice = self._ready()
        first, body = self._create(practice)
        self._add_course(workspace_id="workspace-2", series_id="series-2", video_id="video-2")
        other = self._clone_set(practice, workspace_id="workspace-2", series_id="series-2", video_id="video-2")
        self.context = WorkspaceContext("workspace-2", "student-1", "other-workspace")
        second, other_body = self._create(other, request_id=body["request_id"])
        self.assertNotEqual(first["issue"]["id"], second["issue"]["id"])
        self.assertEqual(second["scope"], {"workspace_id": "workspace-2", "actor_id": "student-1"})
        self.assertEqual(self._lookup(other, other_body).json()["issue"]["id"], second["issue"]["id"])
        self.assertEqual(self._lookup(practice, {**body, **self._binding(practice)}).status_code, 404)
        self.assertEqual(self._counts(), (2, 2, 2))

    def test_issue_detail_and_receipt_require_the_exact_question_attempt_source_and_route(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        issue_id = created["issue"]["id"]
        for changes in ({"question_id": practice["questions"][1]["id"]}, {"question_id": str(uuid4())},
                {"attempt_id": None}, {"attempt_id": str(uuid4())}, {"source_version": 2}):
            with self.subTest(changes=changes):
                query = {**self._binding(practice, attempt_id=completed["attempt_id"]), **changes}
                self.assertEqual(self._detail(practice, issue_id, query).status_code, 404)
                self.assertEqual(self._lookup(practice, body, **changes).status_code, 404)
        for other in ({**practice, "id": str(uuid4())}, {**practice, "series_id": "wrong-series"},
                {**practice, "video_id": "wrong-video"}):
            with self.subTest(other=other["id"], url=self._issue_url(other)):
                self.assertEqual(self._detail(other, issue_id, self._binding(practice, attempt_id=completed["attempt_id"])).status_code, 404)
                self.assertEqual(self._lookup(other, body).status_code, 404)
        self.assertEqual(self._counts(), (1, 1, 1))

    def test_create_rejects_question_source_video_and_cross_set_attempt_splicing(self):
        _, first = self._ready()
        completed = self._attempt(first)
        _, second = self._ready()
        cases = [(first, {"question_id": second["questions"][0]["id"]}), (first, {"source_version": 2}),
            (second, {"attempt_id": completed["attempt_id"], "target": "grading"}),
            ({**first, "video_id": "wrong-video"}, {}), ({**first, "series_id": "wrong-series"}, {})]
        for practice, changes in cases:
            with self.subTest(changes=changes, url=self._issue_url(practice)):
                response = self.client.post(self._issue_url(practice), json=self._create_body(practice, **changes))
                self.assertEqual(response.status_code, 404, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_generation_job_must_match_both_owners_resource_operation_and_payload(self):
        _, practice = self._ready()
        self._add_course(workspace_id="workspace-2")
        with self.sessions() as session:
            original = session.get(Job, practice["job_id"])
            original_payload = deepcopy(original.request_payload)
        changes = [("actor_id", "student-2"), ("workspace_id", "workspace-2"), ("resource_id", "video-2"),
            ("resource_type", "series"), ("operation", "grade_video_practice"),
            ("request_payload", None), ("request_payload", []),
            *[("request_payload", {**original_payload, key: f"wrong-{key}"}) for key in ("series_id", "video_id", "set_id")]]
        for field, value in changes:
            with self.subTest(field=field, value=value):
                with self.sessions.begin() as session:
                    row = session.get(Job, practice["job_id"])
                    previous = deepcopy(getattr(row, field))
                    setattr(row, field, value)
                response = self.client.post(self._issue_url(practice), json=self._create_body(practice))
                self.assertEqual(response.status_code, 404, response.text)
                with self.sessions.begin() as session:
                    setattr(session.get(Job, practice["job_id"]), field, previous)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_pending_running_failed_and_cancelled_attempts_allow_only_public_question_reports(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        for status in ("queued", "running", "failed", "cancelled"):
            with self.subTest(status=status):
                with self.sessions.begin() as session:
                    session.get(Job, completed["job_id"]).status = status
                created, _ = self._create(practice, attempt_id=completed["attempt_id"])
                self._assert_hidden(created["issue"])
                self.assertEqual(created["issue"]["snapshot"]["attempt"]["id"], completed["attempt_id"])
                self.assertEqual(created["issue"]["snapshot"]["attempt"]["status"], status)
                for target in ("reference", "grading"):
                    response = self.client.post(self._issue_url(practice), json=self._create_body(
                        practice, target=target, attempt_id=completed["attempt_id"]))
                    self.assertEqual(response.status_code, 409, response.text)
                    self.assertNotIn("reference_answer", response.text)
        self.assertEqual(self._counts(), (4, 4, 4))

    def test_grading_job_must_match_both_owners_resource_operation_and_exact_attempt(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        self._add_course(workspace_id="workspace-2")
        with self.sessions() as session:
            original_payload = deepcopy(session.get(Job, completed["job_id"]).request_payload)
        changes = [("actor_id", "student-2"), ("workspace_id", "workspace-2"), ("resource_id", "video-2"),
            ("resource_type", "series"), ("operation", "generate_video_practice"), ("request_payload", None),
            *[("request_payload", {**original_payload, key: f"wrong-{key}"}) for key in ("series_id", "video_id", "set_id", "attempt_id")]]
        for field, value in changes:
            with self.subTest(field=field, value=value):
                with self.sessions.begin() as session:
                    row = session.get(Job, completed["job_id"])
                    previous = deepcopy(getattr(row, field))
                    setattr(row, field, value)
                response = self.client.post(self._issue_url(practice), json=self._create_body(
                    practice, target="grading", attempt_id=completed["attempt_id"]))
                self.assertEqual(response.status_code, 404, response.text)
                with self.sessions.begin() as session:
                    setattr(session.get(Job, completed["job_id"]), field, previous)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_detail_receipts_and_replays_revalidate_original_attempt_job_binding(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        issue_id = created["issue"]["id"]
        _, event_request = self._append(practice, issue_id, body)
        with self.sessions() as session:
            original_payload = deepcopy(session.get(Job, completed["job_id"]).request_payload)
        changes = [("actor_id", "other-student"), ("request_payload", {**original_payload, "attempt_id": str(uuid4())})]
        for field, value in changes:
            with self.subTest(field=field):
                with self.sessions.begin() as session:
                    row = session.get(Job, completed["job_id"])
                    previous = deepcopy(getattr(row, field))
                    setattr(row, field, value)
                responses = [self._detail(practice, issue_id, self._binding(practice, attempt_id=completed["attempt_id"])),
                    self._lookup(practice, body), self._lookup(practice, event_request, operation="comment", issue_id=issue_id),
                    self.client.post(self._issue_url(practice), json=body),
                    self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json=event_request)]
                for response in responses:
                    self.assertEqual(response.status_code, 404, response.text)
                    self.assertNotIn(body["reason"], response.text)
                    self.assertNotIn("reference_answer", response.text)
                with self.sessions.begin() as session:
                    setattr(session.get(Job, completed["job_id"]), field, previous)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_receipts_and_replays_revalidate_original_set_source_and_unique_question(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        issue_id = created["issue"]["id"]
        _, event_request = self._append(practice, issue_id, body)
        with self.sessions() as session:
            original_questions = deepcopy(session.get(PracticeSet, practice["id"]).questions)
        selected_question = next(question for question in original_questions if question["id"] == body["question_id"])
        changes = [("source_version", 2), ("questions", [question for question in original_questions if question["id"] != body["question_id"]]),
            ("questions", original_questions + [deepcopy(selected_question)])]
        for field, value in changes:
            with self.subTest(field=field, value=value):
                with self.sessions.begin() as session:
                    row = session.get(PracticeSet, practice["id"])
                    previous = deepcopy(getattr(row, field))
                    setattr(row, field, deepcopy(value))
                binding = self._binding(practice, attempt_id=completed["attempt_id"])
                responses = [self.client.get(self._issue_url(practice), params=binding), self._detail(practice, issue_id, binding),
                    self._lookup(practice, body), self._lookup(practice, event_request, operation="comment", issue_id=issue_id),
                    self.client.post(self._issue_url(practice), json=body),
                    self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json=event_request)]
                for response in responses:
                    self.assertEqual(response.status_code, 404, response.text)
                    self.assertNotIn(body["reason"], response.text)
                    self.assertNotIn("reference_answer", response.text)
                with self.sessions.begin() as session:
                    setattr(session.get(PracticeSet, practice["id"]), field, previous)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_blank_missing_duplicate_and_non_string_original_answers_cannot_unlock_reference(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeAttempt, completed["attempt_id"]).answers)
        question_id = practice["questions"][0]["id"]
        invalid = [([{**answer, "answer": blank} if answer["question_id"] == question_id else answer for answer in original], 409)
            for blank in ("", " \t\n ")]
        invalid.extend((([{**answer, "answer": invalid_answer} if answer["question_id"] == question_id else answer for answer in original], 404)
            for invalid_answer in (None, 42)))
        invalid.extend([([answer for answer in original if answer["question_id"] != question_id], 404),
            (original + [deepcopy(next(answer for answer in original if answer["question_id"] == question_id))], 404)])
        for answers, status in invalid:
            with self.subTest(answers=answers):
                with self.sessions.begin() as session:
                    session.get(PracticeAttempt, completed["attempt_id"]).answers = deepcopy(answers)
                for target in ("reference", "grading"):
                    response = self.client.post(self._issue_url(practice), json=self._create_body(
                        practice, target=target, attempt_id=completed["attempt_id"]))
                    self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_succeeded_job_without_unique_real_question_grading_cannot_unlock_reference(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeAttempt, completed["attempt_id"]).result)
        question_id = practice["questions"][0]["id"]
        selected_result = next(answer for answer in original["answers"] if answer["question_id"] == question_id)
        invalid = [None, {}, {**original, "answers": []}, {**original, "answers": None},
            {**original, "answers": [answer for answer in original["answers"] if answer["question_id"] != question_id]},
            {**original, "answers": original["answers"] + [deepcopy(selected_result)]},
            {**original, "answers": [{**answer, "answer": ""} if answer["question_id"] == question_id else answer
                for answer in original["answers"]]},
            {**original, "answers": [{**answer, "answer": "属于另一份作答的文本。"} if answer["question_id"] == question_id else answer
                for answer in original["answers"]]},
            {**original, "answers": [{"question_id": question_id, "answer": selected_result["answer"]}]}]
        for result in invalid:
            with self.subTest(result=result):
                with self.sessions.begin() as session:
                    session.get(PracticeAttempt, completed["attempt_id"]).result = deepcopy(result)
                for target in ("reference", "grading"):
                    response = self.client.post(self._issue_url(practice), json=self._create_body(
                        practice, target=target, attempt_id=completed["attempt_id"]))
                    self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_grading_from_a_different_or_non_integer_source_version_cannot_unlock_reference(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeAttempt, completed["attempt_id"]).result)
        for source_version in (2, True, "1"):
            with self.subTest(source_version=source_version):
                with self.sessions.begin() as session:
                    session.get(PracticeAttempt, completed["attempt_id"]).result = {**original, "source_version": source_version}
                for target in ("reference", "grading"):
                    response = self.client.post(self._issue_url(practice), json=self._create_body(
                        practice, target=target, attempt_id=completed["attempt_id"]))
                    self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_report_refuses_missing_or_mismatched_original_source_evidence(self):
        _, practice = self._ready()
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeSet, practice["id"]).source_snapshot)
        invalid = [{}, {**original, "video_id": "another-video"}, {**original, "series_id": "another-series"},
            {**original, "source_version": 2}, {**original, "source_version": True}, {**original, "segments": []}]
        for source in invalid:
            with self.subTest(source=source):
                with self.sessions.begin() as session:
                    session.get(PracticeSet, practice["id"]).source_snapshot = source
                response = self.client.post(self._issue_url(practice), json=self._create_body(practice))
                self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (0, 0, 0))

    def test_unanswered_question_snapshot_does_not_publish_other_question_answer_or_reference(self):
        _, practice = self._ready_with_types(["single_choice", "multiple_choice", "short_answer"])
        answers = self._mixed_answers(practice)
        answers[0]["answer"] = ""
        completed = self._attempt(practice, answers=answers)
        other_question_id = practice["questions"][1]["id"]
        with self.sessions.begin() as session:
            row = session.get(PracticeAttempt, completed["attempt_id"])
            original_answers, result = deepcopy(row.answers), deepcopy(row.result)
            next(answer for answer in original_answers if answer["question_id"] == other_question_id)["answer"] = OTHER_ANSWER_MARKER
            next(answer for answer in result["answers"] if answer["question_id"] == other_question_id)["answer"] = OTHER_ANSWER_MARKER
            row.answers, row.result = original_answers, result
            practice_row = session.get(PracticeSet, practice["id"])
            questions = deepcopy(practice_row.questions)
            questions[0]["reference_answer"] = PRIVATE_MARKER
            questions[0]["options"][0]["explanation"] = PRIVATE_MARKER
            practice_row.questions = questions
        created, body = self._create(practice, attempt_id=completed["attempt_id"])
        self._assert_hidden(created["issue"])
        self.assertEqual(created["issue"]["snapshot"]["attempt"]["answer"], "")
        detail = self._detail(practice, created["issue"]["id"], self._binding(practice, attempt_id=completed["attempt_id"]))
        self.assertEqual(detail.status_code, 200, detail.text)
        self._assert_hidden(detail.json()["issue"])
        commented, _ = self._append(practice, created["issue"]["id"], body)
        self._assert_hidden(commented["issue"])
        self.assertIn(OTHER_ANSWER_MARKER, json.dumps(self._raw_snapshot(created["issue"]["id"])))

    def test_historical_attempt_can_be_reported_even_when_a_newer_attempt_exists(self):
        _, practice = self._ready()
        first_answers = [{"question_id": question["id"], "answer": "第一份作答：比较测量输出和目标。"} for question in practice["questions"]]
        first = self._attempt(practice, answers=first_answers)
        second = self._attempt(practice)
        created, _ = self._create(practice, target="reference", attempt_id=first["attempt_id"])
        snapshot = created["issue"]["snapshot"]
        self.assertTrue(created["issue"]["reference_visible"])
        self.assertEqual(snapshot["attempt"]["id"], first["attempt_id"])
        self.assertEqual(snapshot["attempt"]["answer"], first_answers[0]["answer"])
        self.assertNotEqual(snapshot["attempt"]["id"], second["attempt_id"])
        self.assertIn("reference_answer", snapshot["question"])
        self.assertEqual(snapshot["attempt"]["result"]["question_id"], first_answers[0]["question_id"])
        self.assertNotIn(practice["questions"][1]["id"], json.dumps(snapshot["attempt"]))

    def test_needs_review_is_recordable_but_self_confirmation_does_not_adjudicate_grading(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        with self.sessions.begin() as session:
            row = session.get(PracticeAttempt, completed["attempt_id"])
            result = deepcopy(row.result)
            result.update(score=None, needs_review=True)
            selected_result = next(answer for answer in result["answers"] if answer["question_id"] == practice["questions"][0]["id"])
            selected_result.update(score=None, needs_review=True)
            for point in selected_result.get("rubric_scores", []):
                point.update(earned_points=None, needs_review=True)
            row.result = result
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        self.assertTrue(created["issue"]["reference_visible"])
        self.assertIsNone(created["issue"]["snapshot"]["attempt"]["result"]["score"])
        confirmed, _ = self._append(practice, created["issue"]["id"], body, action="confirm", reason="本人确认该疑点仍需另行核对。")
        self.assertEqual(confirmed["issue"]["state"], "confirmed")
        self.assertEqual(confirmed["issue"]["resolution_authority"], "self")
        with self.sessions() as session:
            self.assertEqual(session.get(PracticeAttempt, completed["attempt_id"]).result, result)

    def test_stale_public_scores_are_hidden_but_new_snapshot_preserves_raw_saved_scores(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        with self.sessions.begin() as session:
            raw_result = deepcopy(session.get(PracticeAttempt, completed["attempt_id"]).result)
            raw_source = deepcopy(session.get(PracticeSet, practice["id"]).source_snapshot)
            session.get(Video, "video-1").content_version = 2
        attempt_url = self._issue_url(practice).removesuffix("/issues") + f"/attempts/{completed['attempt_id']}"
        public = self.client.get(attempt_url)
        self.assertEqual(public.status_code, 200, public.text)
        self.assertIsNone(public.json()["answers"][0]["score"])
        self.assertIsNone(public.json()["answers"][0]["rubric_scores"][0]["earned_points"])
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        snapshot = created["issue"]["snapshot"]
        self.assertEqual(created["issue"]["source_version"], 1)
        self.assertEqual(snapshot["source_snapshot"], raw_source)
        selected_result = next(answer for answer in raw_result["answers"] if answer["question_id"] == practice["questions"][0]["id"])
        self.assertEqual(snapshot["attempt"]["result"], selected_result)
        self.assertEqual(snapshot["attempt"]["result"]["score"], 10)
        self.assertEqual(snapshot["attempt"]["result"]["rubric_scores"][0]["earned_points"], 10)
        self._append(practice, created["issue"]["id"], body, action="confirm")
        with self.sessions() as session:
            self.assertEqual(session.get(PracticeAttempt, completed["attempt_id"]).result, raw_result)

    def test_snapshot_survives_content_version_change_and_current_transcript_deletion(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="reference", attempt_id=completed["attempt_id"])
        public_snapshot = deepcopy(created["issue"]["snapshot"])
        private_snapshot = self._raw_snapshot(created["issue"]["id"])
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2
            session.execute(delete(TranscriptSegment).where(TranscriptSegment.video_id == "video-1"))
            session.execute(delete(Transcript).where(Transcript.video_id == "video-1"))
        detail = self._detail(practice, created["issue"]["id"], self._binding(practice, attempt_id=completed["attempt_id"]))
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()["issue"]["snapshot"], public_snapshot)
        updated, _ = self._append(practice, created["issue"]["id"], body, action="comment")
        self.assertEqual(updated["issue"]["snapshot"], public_snapshot)
        self.assertEqual(self._raw_snapshot(created["issue"]["id"]), private_snapshot)

    def test_events_append_reasons_and_state_changes_without_rewriting_original_evidence(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        issue_id = created["issue"]["id"]
        original_snapshot = self._raw_snapshot(issue_id)
        with self.sessions() as session:
            original_result = deepcopy(session.get(PracticeAttempt, completed["attempt_id"]).result)
        actions = [("comment", "pending"), ("confirm", "confirmed"), ("comment", "confirmed"),
            ("reopen", "pending"), ("dismiss", "dismissed"), ("reopen", "pending")]
        expected_actions = ["report"]
        previous_events = created["issue"]["events"]
        for version, (action, state) in enumerate(actions, 1):
            response, _ = self._append(practice, issue_id, body, action=action, expected_version=version,
                reason=f"本人第{version}次补充{action}理由。")
            issue = response["issue"]
            expected_actions.append(action)
            self.assertEqual((issue["version"], issue["state"], issue["reason"]), (version + 1, state, body["reason"]))
            self.assertEqual([item["action"] for item in issue["events"]], expected_actions)
            self.assertEqual([item["version"] for item in issue["events"]], list(range(1, version + 2)))
            self.assertEqual(issue["events"][:-1], previous_events)
            previous_events = issue["events"]
            self.assertEqual(issue["resolution_authority"], "self")
            self.assertEqual(self._raw_snapshot(issue_id), original_snapshot)
        with self.sessions() as session:
            self.assertEqual(session.get(PracticeAttempt, completed["attempt_id"]).result, original_result)
        self.assertEqual(self._counts(), (1, 7, 7))

    def test_illegal_state_transitions_are_rejected_without_appending_events(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        issue_id = created["issue"]["id"]
        response = self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json=self._event_body(body, action="reopen"))
        self.assertEqual(response.status_code, 409, response.text)
        self._append(practice, issue_id, body, action="confirm")
        for action in ("confirm", "dismiss"):
            with self.subTest(action=action):
                response = self.client.post(self._issue_url(practice) + f"/{issue_id}/events",
                    json=self._event_body(body, action=action, expected_version=2))
                self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_event_payload_validation_rejects_client_snapshot_state_target_and_bad_version(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        event_body = self._event_body(body)
        invalid = [{key: value for key, value in event_body.items() if key != missing}
            for missing in ("request_id", "expected_workspace_id", "expected_actor_id", "question_id", "source_version", "expected_version", "action")]
        invalid.extend({**event_body, key: value} for key, value in (("request_id", "invalid"), ("expected_version", 0),
            ("expected_version", True), ("expected_version", "1"), ("expected_version", 1.0), ("action", "regrade"),
            ("reason", "ab"), ("reason", " " * 5), ("reason", "x" * 6001), ("target", "reference"),
            ("snapshot", {}), ("state", "dismissed")))
        for request in invalid:
            with self.subTest(request=request):
                response = self.client.post(self._issue_url(practice) + f"/{created['issue']['id']}/events", json=request)
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self._counts(), (1, 1, 1))

    def test_two_tabs_with_the_same_version_cannot_both_append_a_state_change(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        issue_id = created["issue"]["id"]
        confirmed, _ = self._append(practice, issue_id, body, action="confirm", expected_version=1)
        conflict = self.client.post(self._issue_url(practice) + f"/{issue_id}/events",
            json=self._event_body(body, action="dismiss", expected_version=1))
        self._assert_conflict(conflict, "practice_issue_version_conflict")
        current = conflict.json()["detail"]["current"]
        current_issue = current.get("issue", current)
        self.assertEqual((current_issue["id"], current_issue["version"], current_issue["state"]), (issue_id, 2, "confirmed"))
        self.assertEqual(confirmed["issue"]["snapshot"], current_issue["snapshot"])
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_create_replay_returns_original_receipt_after_later_events_and_repository_restart(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        self._append(practice, created["issue"]["id"], body, action="confirm")
        self.issue_services["workspace-1"] = PracticeIssueService(SqlPracticeIssueRepository(
            self.sessions, workspace_id="workspace-1", practice_repository=self.repository))
        replay = self.client.post(self._issue_url(practice), json=body)
        self.assertEqual(replay.status_code, 201, replay.text)
        self.assertEqual(replay.json(), created)
        found = self._lookup(practice, body)
        self.assertEqual(found.status_code, 200, found.text)
        self.assertEqual(found.json(), created)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_lost_event_response_replay_appends_once_even_after_version_advances(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        issue_id = created["issue"]["id"]
        commented, request = self._append(practice, issue_id, body, action="comment")
        self._append(practice, issue_id, body, action="confirm", expected_version=2)
        self.issue_services["workspace-1"] = PracticeIssueService(SqlPracticeIssueRepository(
            self.sessions, workspace_id="workspace-1", practice_repository=self.repository))
        replay = self.client.post(self._issue_url(practice) + f"/{issue_id}/events", json=request)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json(), commented)
        self.assertEqual(replay.json()["receipt"]["version"], 2)
        found = self._lookup(practice, request, operation="comment", issue_id=issue_id)
        self.assertEqual(found.status_code, 200, found.text)
        self.assertEqual(found.json(), commented)
        detail = self._detail(practice, issue_id, self._binding(practice)).json()["issue"]
        self.assertEqual(detail["version"], 3)
        self.assertEqual([item["action"] for item in detail["events"]], ["report", "comment", "confirm"])
        self.assertEqual(self._counts(), (1, 3, 3))

    def test_create_request_uuid_reuse_with_changed_reason_target_or_question_is_a_conflict(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="reference", attempt_id=completed["attempt_id"])
        self._append(practice, created["issue"]["id"], body, action="confirm")
        for changes in ({"reason": "本人更改了同一请求的说明。"}, {"target": "grading"},
                {"question_id": practice["questions"][1]["id"]}, {"attempt_id": None}, {"source_version": 2}):
            with self.subTest(changes=changes):
                response = self.client.post(self._issue_url(practice), json={**body, **changes})
                self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_event_request_uuid_reuse_with_changed_reason_action_version_or_issue_is_a_conflict(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        second, _ = self._create(practice)
        _, request = self._append(practice, created["issue"]["id"], body)
        for changes in ({"reason": "本人改写了同一请求的补充理由。"}, {"action": "confirm"}, {"expected_version": 2},
                {"question_id": practice["questions"][1]["id"]}, {"source_version": 2}):
            with self.subTest(changes=changes):
                response = self.client.post(self._issue_url(practice) + f"/{created['issue']['id']}/events", json={**request, **changes})
                self.assertEqual(response.status_code, 409, response.text)
        changed_issue = self.client.post(self._issue_url(practice) + f"/{second['issue']['id']}/events", json=request)
        self.assertEqual(changed_issue.status_code, 409, changed_issue.text)
        reused_create = self.client.post(self._issue_url(practice) + f"/{created['issue']['id']}/events",
            json=self._event_body(body, request_id=body["request_id"], expected_version=2))
        self.assertEqual(reused_create.status_code, 409, reused_create.text)
        self.assertEqual(self._counts(), (2, 3, 3))

    def test_event_receipt_lookup_requires_exact_operation_issue_question_attempt_and_source(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, attempt_id=completed["attempt_id"])
        issue_id = created["issue"]["id"]
        _, request = self._append(practice, issue_id, body)
        for changes in ({"operation": "confirm"}, {"issue_id": str(uuid4())},
                {"question_id": practice["questions"][1]["id"]}, {"attempt_id": None}, {"source_version": 2}):
            with self.subTest(changes=changes):
                arguments = {"operation": "comment", "issue_id": issue_id, **changes}
                response = self._lookup(practice, request, **arguments)
                self.assertEqual(response.status_code, 404, response.text)
        self.assertEqual(self._lookup(practice, request, operation="comment", issue_id=issue_id).status_code, 200)
        self.assertEqual(self._lookup(practice, body, operation="comment", issue_id=issue_id).status_code, 404)
        self.assertEqual(self._counts(), (1, 2, 2))

    def test_soft_delete_physically_erases_issues_events_and_receipts_and_preserves_other_set(self):
        _, first = self._ready()
        first_created, first_body = self._create(first)
        _, first_event_request = self._append(first, first_created["issue"]["id"], first_body)
        _, second = self._ready()
        second_created, second_body = self._create(second)
        self._append(second, second_created["issue"]["id"], second_body)
        response = self.client.delete(self._issue_url(first).removesuffix("/issues"))
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(self._counts(), (1, 2, 2))
        with self.sessions() as session:
            deleted_set = session.get(PracticeSet, first["id"])
            self.assertIsNotNone(deleted_set.deleted_at)
            self.assertEqual(deleted_set.source_snapshot, {})
            self.assertIsNone(session.get(PracticeIssue, first_created["issue"]["id"]))
        self.assertEqual(self._lookup(first, first_body).status_code, 404)
        self.assertEqual(self._lookup(first, first_event_request, operation="comment", issue_id=first_created["issue"]["id"]).status_code, 404)
        self.assertEqual(self._detail(first, first_created["issue"]["id"], self._binding(first)).status_code, 404)
        self.assertEqual(self._detail(second, second_created["issue"]["id"], self._binding(second)).status_code, 200)
        self.assertEqual(self._lookup(second, second_body).status_code, 200)

    def test_rejected_delete_with_active_attempt_does_not_erase_issue_history(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        self._attempt(practice, finish=False)
        response = self.client.delete(self._issue_url(practice).removesuffix("/issues"))
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(self._counts(), (1, 1, 1))
        self.assertEqual(self._detail(practice, created["issue"]["id"], self._binding(practice)).status_code, 200)
        self.assertEqual(self._lookup(practice, body).status_code, 200)

    def test_hard_video_delete_cascades_all_issue_data_and_preserves_other_course(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="grading", attempt_id=completed["attempt_id"])
        self._append(practice, created["issue"]["id"], body)
        self._add_course()
        other = self._clone_set(practice, series_id="series-2", video_id="video-2")
        other_created, other_body = self._create(other)
        with self.sessions.begin() as session:
            session.execute(delete(Video).where(Video.id == "video-1"))
        self.assertEqual(self._counts(), (1, 1, 1))
        self.assertEqual(self._lookup(practice, body).status_code, 404)
        self.assertEqual(self._detail(other, other_created["issue"]["id"], self._binding(other)).status_code, 200)
        self.assertEqual(self._lookup(other, other_body).status_code, 200)

    def test_hard_series_delete_erases_its_video_issues_and_preserves_other_series(self):
        _, practice = self._ready()
        completed = self._attempt(practice)
        created, body = self._create(practice, target="reference", attempt_id=completed["attempt_id"])
        self._append(practice, created["issue"]["id"], body)
        self._add_course()
        other = self._clone_set(practice, series_id="series-2", video_id="video-2")
        other_created, other_body = self._create(other)
        with self.sessions.begin() as session:
            session.execute(delete(Video).where(Video.series_id == "series-1"))
            session.execute(delete(Series).where(Series.id == "series-1"))
        self.assertEqual(self._counts(), (1, 1, 1))
        with self.sessions() as session:
            self.assertIsNone(session.get(Series, "series-1"))
            self.assertIsNone(session.get(Video, "video-1"))
            self.assertIsNone(session.get(PracticeIssue, created["issue"]["id"]))
            self.assertIsNotNone(session.get(Series, "series-2"))
        self.assertEqual(self._lookup(practice, body).status_code, 404)
        self.assertEqual(self._detail(other, other_created["issue"]["id"], self._binding(other)).status_code, 200)
        self.assertEqual(self._lookup(other, other_body).status_code, 200)

    def test_downgrade_refuses_to_delete_existing_user_issue_history(self):
        _, practice = self._ready()
        created, body = self._create(practice)
        self._append(practice, created["issue"]["id"], body)
        migration = _issue_migration()
        with self.engine.begin() as connection:
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                with self.assertRaises(RuntimeError):
                    migration.downgrade()
        self.assertEqual(self._counts(), (1, 2, 2))
        self.assertEqual(self._lookup(practice, body).status_code, 200)


class PracticeIssueMigrationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        self.addCleanup(self.engine.dispose)
        tables = [table for table in Base.metadata.sorted_tables if table.name not in ISSUE_TABLES]
        Base.metadata.create_all(self.engine, tables=tables)

    def test_0030_upgrade_adds_only_three_tables_and_preserves_old_schema_and_rows(self):
        migration = _issue_migration()
        self.assertTrue(migration.revision.startswith("0030_"))
        self.assertEqual(migration.down_revision, "0029_review_retention")
        with self.engine.begin() as connection:
            connection.execute(Workspace.__table__.insert().values(id="workspace-before", owner_scope_id="owner-before", title="升级前用户资料"))
            before_tables = set(inspect(connection).get_table_names())
            before_schema = dict(connection.execute(text("SELECT name,sql FROM sqlite_master WHERE type='table'")).all())
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                migration.upgrade()
            after_tables = set(inspect(connection).get_table_names())
            after_schema = dict(connection.execute(text("SELECT name,sql FROM sqlite_master WHERE type='table'")).all())
            self.assertEqual(after_tables - before_tables, ISSUE_TABLES)
            self.assertTrue(before_tables.issubset(after_tables))
            for name, definition in before_schema.items():
                self.assertEqual(after_schema[name], definition)
            self.assertEqual(connection.execute(select(Workspace.title).where(Workspace.id == "workspace-before")).scalar_one(), "升级前用户资料")
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                with self.assertRaises(RuntimeError):
                    migration.downgrade()
            self.assertEqual(set(inspect(connection).get_table_names()), after_tables)

    def test_issue_foreign_keys_cascade_and_receipts_are_unique_per_both_owners(self):
        migration = _issue_migration()
        with self.engine.begin() as connection:
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                migration.upgrade()
            inspector = inspect(connection)
            issue_foreign_keys = {key["referred_table"]: key["options"].get("ondelete")
                for key in inspector.get_foreign_keys("practice_issues")}
            for parent in ("workspaces", "series", "videos", "practice_sets", "practice_attempts"):
                self.assertEqual(issue_foreign_keys.get(parent), "CASCADE")
            for child in ("practice_issue_events", "practice_issue_receipts"):
                foreign_keys = inspector.get_foreign_keys(child)
                self.assertTrue(any(key["referred_table"] == "practice_issues" and key["options"].get("ondelete") == "CASCADE"
                    for key in foreign_keys))
            constraints = inspector.get_unique_constraints("practice_issue_receipts")
            self.assertTrue(any(set(constraint["column_names"]) == {"workspace_id", "actor_id", "request_id"}
                for constraint in constraints))

    def test_only_issue_timestamps_use_mysql_microseconds_and_sqlite_keeps_datetime(self):
        for model in (PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt):
            mysql_ddl = str(CreateTable(model.__table__).compile(dialect=mysql.dialect()))
            sqlite_ddl = str(CreateTable(model.__table__).compile(dialect=sqlite.dialect()))
            for name in ("created_at", "updated_at"):
                with self.subTest(model=model.__name__, column=name):
                    column = model.__table__.c[name]
                    self.assertEqual(column.type.dialect_impl(mysql.dialect()).fsp, 6)
                    self.assertIsInstance(column.type.dialect_impl(sqlite.dialect()), DateTime)
                    self.assertIn(f"{name} DATETIME(6)", mysql_ddl)
                    self.assertNotIn(f"{name} DATETIME(6)", sqlite_ddl)
        for model in (Workspace, Series, Video, Job, PracticeSet, PracticeAttempt):
            for name in ("created_at", "updated_at"):
                with self.subTest(legacy_model=model.__name__, column=name):
                    self.assertIsNone(getattr(model.__table__.c[name].type.dialect_impl(mysql.dialect()), "fsp", None))
        output = io.StringIO()
        migration = _issue_migration()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            migration.upgrade()
        emitted_sql = output.getvalue()
        self.assertEqual(emitted_sql.count("created_at DATETIME(6)"), 3)
        self.assertEqual(emitted_sql.count("updated_at DATETIME(6)"), 3)


if __name__ == "__main__":
    unittest.main()
