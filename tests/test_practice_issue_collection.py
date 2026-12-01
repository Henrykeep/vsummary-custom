"""Synthetic offline contracts; live state membership is not a frozen snapshot."""

import base64
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import UUID

from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy import delete, func, insert, select, update

from backend.api.dependencies import get_workspace_services
from backend.api.routes.practice_issues import collection_router
from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt
from backend.video_summary.infrastructure.persistence.practice_issue_repository import SqlPracticeIssueRepository
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.practice.issue_collection_cursor import PracticeIssueCollectionCursorCodec, PracticeIssueCursorPosition, get_process_issue_cursor_codec
from backend.video_summary.practice.issue_contracts import PracticeIssueCollectionQuery, PracticeIssueCursorInvalid
from tests import test_practice_issues as issue_fixtures


COLLECTION_URL = "/api/practice/issues"
RECORD_TIME = datetime(2026, 11, 20, 8, 0, 0, 123456, tzinfo=timezone.utc)
NOW = datetime(2026, 11, 22, 8, 0, 0, 987654, tzinfo=timezone.utc)
PRIVATE_MARKER = "COLLECTION_PRIVATE_REFERENCE_RUBRIC_SOURCE_ANSWER_RESULT"
SUMMARY_FIELDS = {"id", "set_id", "series_id", "video_id", "question_id", "attempt_id", "source_version",
    "target", "state", "version", "reason", "created_at", "updated_at", "resolution_authority", "reference_visible"}
NAVIGATION_FIELDS = {"series_title", "video_title", "practice_title", "question_excerpt", "question_type", "question_number",
    "navigation_status", "answer_status"}


def _query(context=None, **changes):
    context = context or WorkspaceContext("workspace-1", "student-1", "collection-test")
    return PracticeIssueCollectionQuery(expected_workspace_id=context.workspace_id,
        expected_actor_id=context.actor_id, **changes)


class PracticeIssueCollectionCursorTests(unittest.TestCase):
    def setUp(self):
        self.now = NOW
        self.context = WorkspaceContext("workspace-1", "student-1", "cursor-test")
        self.codec = PracticeIssueCollectionCursorCodec(key=bytes(range(32)), key_id="collection-test-key", clock=lambda: self.now)
        self.fence = PracticeIssueCursorPosition(RECORD_TIME, str(UUID(int=9)))
        self.last = PracticeIssueCursorPosition(RECORD_TIME - timedelta(microseconds=1), str(UUID(int=8)))
        self.filters = _query(self.context).cursor_filters()

    def token(self):
        return self.codec.encode(context=self.context, filters=self.filters, fence=self.fence, last=self.last)

    @staticmethod
    def payload(token):
        body = token.split(".")[0]
        return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))

    def signed_raw(self, raw):
        encoded = raw.encode("utf-8") if isinstance(raw, str) else raw
        body = base64.urlsafe_b64encode(encoded).decode("ascii").rstrip("=")
        return body + "." + hmac.new(self.codec.key, encoded, hashlib.sha256).hexdigest()

    def signed_payload(self, payload):
        return self.signed_raw(json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False))

    def assert_invalid(self, token, *, context=None, filters=None, codec=None):
        with self.assertRaises(PracticeIssueCursorInvalid) as raised:
            (codec or self.codec).decode(token, context=context or self.context, filters=self.filters if filters is None else filters)
        self.assertEqual(str(raised.exception), "核对列表游标已失效或与当前筛选不匹配，请重新加载。")

    def test_roundtrip_has_exact_utc_microseconds_and_opaque_owner_filters(self):
        token = self.token()
        decoded = self.codec.decode(token, context=self.context, filters=self.filters)
        self.assertEqual(decoded.fence, self.fence)
        self.assertEqual(decoded.last, self.last)
        payload = self.payload(token)
        self.assertEqual(payload["fence"]["at"], "2026-11-20T08:00:00.123456+00:00")
        self.assertEqual(payload["last"]["at"], "2026-11-20T08:00:00.123455+00:00")
        self.assertEqual(payload["expires_at"], (NOW + timedelta(minutes=30)).isoformat(timespec="microseconds"))
        self.assertEqual(len(payload["owner"]), 64)
        self.assertEqual(len(payload["filters"]), 64)
        serialized = json.dumps(payload)
        for private in (self.context.workspace_id, self.context.actor_id, "pending", "expected_workspace_id", "expected_actor_id"):
            self.assertNotIn(private, serialized)

    def test_default_provider_is_process_stable_and_limit_is_not_filter_binding(self):
        self.assertIs(get_process_issue_cursor_codec(), get_process_issue_cursor_codec())
        self.assertEqual(_query(limit=1).cursor_filters(), _query(limit=50).cursor_filters())
        self.codec.decode(self.token(), context=self.context, filters=_query(limit=50).cursor_filters())

    def test_rejects_empty_oversized_noncanonical_and_malformed_encodings(self):
        token = self.token()
        cases = ("", " ", "x", token + ".", " " + token, token + " ", "=" + token,
            "a" * 2049, "é." + "a" * 64, "a=." + "a" * 64, "_+." + "a" * 64,
            token.split(".")[0] + "." + "A" * 64, token.split(".")[0] + "." + "a" * 63)
        for value in cases:
            with self.subTest(value=value[:30]):
                self.assert_invalid(value)

    def test_body_and_signature_tampering_never_fall_back(self):
        body, signature = self.token().split(".")
        replacement = "b" if signature[-1] != "b" else "c"
        self.assert_invalid(body + "." + signature[:-1] + replacement)
        payload = self.payload(self.token())
        payload["last"]["id"] = str(UUID(int=7))
        encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        changed_body = base64.urlsafe_b64encode(encoded).decode("ascii").rstrip("=")
        self.assert_invalid(changed_body + "." + signature)

    def test_owner_workspace_actor_and_each_filter_are_bound(self):
        token = self.token()
        for context in (WorkspaceContext("workspace-2", "student-1", "other"), WorkspaceContext("workspace-1", "student-2", "other")):
            with self.subTest(context=context):
                self.assert_invalid(token, context=context)
        for name, value in (("state", "all"), ("series_id", "series-1"), ("target", "question"),
                ("created_from", "2026-11-20T00:00:00Z"), ("created_to", "2026-11-21T00:00:00Z")):
            with self.subTest(filter=name):
                self.assert_invalid(token, filters=_query(**{name: value}).cursor_filters())

    def test_signed_schema_types_unknown_keys_order_and_key_id_are_rejected(self):
        baseline = self.payload(self.token())
        changes = ({"schema": True}, {"schema": 2}, {"schema": "1"}, {"order": "id_desc"},
            {"key_id": "rotated-key"}, {"owner": False}, {"owner": ""}, {"filters": []},
            {"filters": "0" * 64}, {"unexpected": "ignored"})
        for change in changes:
            with self.subTest(change=change):
                self.assert_invalid(self.signed_payload({**baseline, **change}))
        for name in baseline:
            payload = {key: value for key, value in baseline.items() if key != name}
            with self.subTest(missing=name):
                self.assert_invalid(self.signed_payload(payload))
        self.assert_invalid(self.signed_raw("[]"))
        self.assert_invalid(self.signed_raw("null"))
        self.assert_invalid(self.signed_raw("{\"schema\":NaN}"))

    def test_duplicate_keys_invalid_json_and_noncanonical_signed_json_are_rejected(self):
        raw = json.dumps(self.payload(self.token()), sort_keys=True, separators=(",", ":"))
        self.assert_invalid(self.signed_raw(raw.replace('"schema":1', '"schema":1,"schema":1')))
        self.assert_invalid(self.signed_raw(raw.replace('"at":"2026-11-20T08:00:00.123456+00:00"',
            '"at":"2026-11-20T08:00:00.123456+00:00","at":"2026-11-20T08:00:00.123456+00:00"')))
        self.assert_invalid(self.signed_raw(raw[:-1]))
        self.assert_invalid(self.signed_raw(" " + raw))
        self.assert_invalid(self.signed_raw(b"\xff"))

    def test_cursor_positions_require_canonical_uuid_and_exact_utc_six_digit_timestamps(self):
        baseline = self.payload(self.token())
        timestamps = ("2026-11-20T08:00:00+00:00", "2026-11-20T08:00:00.12345+00:00",
            "2026-11-20T08:00:00.1234567+00:00", "2026-11-20T08:00:00.123456Z",
            "2026-11-20T08:00:00.123456", "2026-11-20T08:00:00.123456+08:00",
            "2026-11-31T08:00:00.123456+00:00", "2026-11-20 08:00:00.123456+00:00", None, 1)
        for timestamp in timestamps:
            payload = deepcopy(baseline)
            payload["fence"]["at"] = timestamp
            with self.subTest(timestamp=timestamp):
                self.assert_invalid(self.signed_payload(payload))
        for identifier in ("not-a-uuid", str(UUID(int=15)).upper(), UUID(int=9).hex, None, 9):
            payload = deepcopy(baseline)
            payload["last"]["id"] = identifier
            with self.subTest(identifier=identifier):
                self.assert_invalid(self.signed_payload(payload))
        for position in ({"at": baseline["last"]["at"]}, {**baseline["last"], "extra": True}, [], None):
            payload = deepcopy(baseline)
            payload["last"] = position
            self.assert_invalid(self.signed_payload(payload))

    def test_expiry_future_issuance_wrong_lifetime_and_restart_are_explicit_errors(self):
        token = self.token()
        self.now = NOW + timedelta(minutes=30)
        self.assert_invalid(token)
        self.now = NOW
        baseline = self.payload(token)
        for change in ({"issued_at": (NOW + timedelta(seconds=1)).isoformat(timespec="microseconds"),
                "expires_at": (NOW + timedelta(minutes=30, seconds=1)).isoformat(timespec="microseconds")},
                {"expires_at": (NOW + timedelta(minutes=31)).isoformat(timespec="microseconds")},
                {"expires_at": NOW.isoformat(timespec="microseconds")}):
            self.assert_invalid(self.signed_payload({**baseline, **change}))
        self.assert_invalid(token, codec=PracticeIssueCollectionCursorCodec(key=b"z" * 32, key_id=self.codec.key_id, clock=lambda: NOW))
        self.assert_invalid(token, codec=PracticeIssueCollectionCursorCodec(key=self.codec.key, key_id="new-process", clock=lambda: NOW))

    def test_signed_anchor_cannot_exceed_fence(self):
        payload = self.payload(self.token())
        payload["last"] = {"at": payload["fence"]["at"], "id": str(UUID(int=10))}
        self.assert_invalid(self.signed_payload(payload))
        with self.assertRaises(ValueError):
            self.codec.encode(context=self.context, filters=self.filters, fence=self.last, last=self.fence)

    def test_query_is_separate_strict_and_utc_aliases_canonicalize_without_precision_loss(self):
        first = _query(created_from="2026-11-20T08:00:00.000001Z", created_to="2026-11-21T00:00:00Z")
        second = _query(created_from="2026-11-20T08:00:00.000001+00:00", created_to="2026-11-21T00:00:00.000000+00:00")
        self.assertEqual(first.cursor_filters(), second.cursor_filters())
        self.assertEqual(first.created_from.microsecond, 1)
        for changes in ({"unknown": 1}, {"limit": True}, {"limit": 1.0}, {"limit": 0}, {"limit": 51},
                {"state": "queued"}, {"target": "answer"}, {"series_id": ""},
                {"created_from": "2026-11-20T08:00:00"}, {"created_from": "2026-11-20T08:00:00.1234567Z"},
                {"created_from": "2026-11-20T08:00:00+08:00"},
                {"created_from": "2026-11-21T00:00:00Z", "created_to": "2026-11-20T00:00:00Z"}):
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                _query(**changes)


class PracticeIssueCollectionApiTests(unittest.TestCase):
    _submit = issue_fixtures.PracticeIssueApiTests._submit
    _ready = issue_fixtures.PracticeIssueApiTests._ready
    _ready_with_types = issue_fixtures.PracticeIssueApiTests._ready_with_types
    _run_job = issue_fixtures.PracticeIssueApiTests._run_job
    _mixed_answers = issue_fixtures.PracticeIssueApiTests._mixed_answers
    _binding = issue_fixtures.PracticeIssueApiTests._binding
    _issue_url = staticmethod(issue_fixtures.PracticeIssueApiTests._issue_url)
    _create_body = issue_fixtures.PracticeIssueApiTests._create_body
    _create = issue_fixtures.PracticeIssueApiTests._create
    _event_body = staticmethod(issue_fixtures.PracticeIssueApiTests._event_body)
    _append = issue_fixtures.PracticeIssueApiTests._append
    _detail = issue_fixtures.PracticeIssueApiTests._detail
    _lookup = issue_fixtures.PracticeIssueApiTests._lookup
    _attempt = issue_fixtures.PracticeIssueApiTests._attempt
    _add_course = issue_fixtures.PracticeIssueApiTests._add_course
    _clone_set = issue_fixtures.PracticeIssueApiTests._clone_set
    _counts = issue_fixtures.PracticeIssueApiTests._counts
    _read_statements = issue_fixtures.PracticeIssueApiTests._read_statements

    def setUp(self):
        issue_fixtures.PracticeIssueApiTests.setUp(self)
        self.client.app.include_router(collection_router)
        self.now = NOW
        self.codec = PracticeIssueCollectionCursorCodec(key=bytes(range(32)), key_id="api-collection-key", clock=lambda: self.now)
        self.issues.collection_cursor = self.codec
        self.sequence = 0

    def identifier(self):
        self.sequence += 1
        return str(UUID(int=self.sequence))

    def _seed_practice(self, *, actor_id="student-1", workspace_id="workspace-1", series_id="series-1", video_id="video-1",
                       source_version=1, questions=None, title=" 原始练习标题 ", status="succeeded"):
        set_id, job_id = self.identifier(), new_ulid()
        if questions is None:
            questions = [{"id": self.identifier(), "type": "short_answer", "prompt": "说明课程中闭环控制的关键步骤。",
                "learning_objective": "识别课程事实", "max_score": 10, "reference_answer": PRIVATE_MARKER,
                "rubric": [{"id": "point-1", "points": 10, "description": PRIVATE_MARKER}],
                "options": [], "correct_option_ids": [], "citations": [{"quote": PRIVATE_MARKER}]}]
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id, resource_type="video", resource_id=video_id,
                operation="generate_video_practice", status=status,
                request_payload={"series_id": series_id, "video_id": video_id, "set_id": set_id}, failure_detail=PRIVATE_MARKER))
            session.flush()
            session.add(PracticeSet(id=set_id, workspace_id=workspace_id, actor_id=actor_id, series_id=series_id, video_id=video_id,
                request_id=self.identifier(), request_hash="fixture-generation", job_id=job_id, title=title,
                source_version=source_version, source_snapshot={"series_id": series_id, "video_id": video_id,
                    "source_version": source_version, "segments": [{"id": "original", "text": PRIVATE_MARKER}]},
                options={"question_count": 3, "private_options": PRIVATE_MARKER}, questions=deepcopy(questions)))
        return {"id": set_id, "job_id": job_id, "title": title, "source_version": source_version,
            "series_id": series_id, "video_id": video_id, "questions": deepcopy(questions),
            "scope": {"workspace_id": workspace_id, "actor_id": actor_id}}

    def _seed_attempt(self, practice, *, status="succeeded", actor_id=None, workspace_id=None):
        actor_id = practice["scope"]["actor_id"] if actor_id is None else actor_id
        workspace_id = practice["scope"]["workspace_id"] if workspace_id is None else workspace_id
        attempt_id, job_id = self.identifier(), new_ulid()
        answers = [{"question_id": question["id"], "answer": PRIVATE_MARKER} for question in practice["questions"]]
        result = {"source_version": practice["source_version"], "grading_version": "fixture-original",
            "answers": [{**answer, "reference_answer": PRIVATE_MARKER, "feedback": PRIVATE_MARKER, "score": 1} for answer in answers]}
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id, resource_type="video", resource_id=practice["video_id"],
                operation="grade_video_practice", status=status, request_payload={"series_id": practice["series_id"],
                    "video_id": practice["video_id"], "set_id": practice["id"], "attempt_id": attempt_id}, failure_detail=PRIVATE_MARKER))
            session.flush()
            session.add(PracticeAttempt(id=attempt_id, set_id=practice["id"], workspace_id=workspace_id, actor_id=actor_id,
                request_id=self.identifier(), request_hash="fixture-attempt", job_id=job_id, answers=answers, result=result))
        return {"id": attempt_id, "job_id": job_id}

    def _seed_issue(self, practice, *, question_index=0, attempt_id=None, target="question", state="pending", actions=None,
                    created_at=RECORD_TIME, reference_visible=None):
        issue_id = self.identifier()
        owner = practice["scope"]
        actions = list(actions) if actions is not None else ([] if state == "pending" else ["confirm" if state == "confirmed" else "dismiss"])
        visible = attempt_id is not None if reference_visible is None else reference_visible
        current = "pending"
        events = [PracticeIssueEvent(id=self.identifier(), issue_id=issue_id, **owner, version=1, action="report", state=current,
            reason="原始报告理由。", created_at=created_at, updated_at=created_at)]
        for version, action in enumerate(actions, start=2):
            current = {"confirm": "confirmed", "dismiss": "dismissed", "reopen": "pending"}.get(action, current)
            timestamp = created_at + timedelta(microseconds=version - 1)
            events.append(PracticeIssueEvent(id=self.identifier(), issue_id=issue_id, **owner, version=version,
                action=action, state=current, reason=f"处理记录 {version}。", created_at=timestamp, updated_at=timestamp))
        with self.sessions.begin() as session:
            session.add(PracticeIssue(id=issue_id, **owner, series_id=practice["series_id"], video_id=practice["video_id"], set_id=practice["id"],
                question_id=practice["questions"][question_index]["id"], source_version=practice["source_version"], attempt_id=attempt_id,
                target=target, state=current, row_version=len(events), reference_visible=visible,
                snapshot={"private_original_snapshot": PRIVATE_MARKER}, snapshot_hash="fixture-private-snapshot",
                created_at=created_at, updated_at=created_at))
            session.flush()
            session.add_all(events)
        return {"id": issue_id, "set_id": practice["id"], "question_id": practice["questions"][question_index]["id"],
            "attempt_id": attempt_id, "created_at": created_at, "state": current, "version": len(events)}

    def _list(self, **changes):
        params = {"expected_workspace_id": self.context.workspace_id, "expected_actor_id": self.context.actor_id, **changes}
        return self.client.get(COLLECTION_URL, params={key: value for key, value in params.items() if value is not None})

    def _items(self, **changes):
        response = self._list(**changes)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _assert_cursor_invalid(self, response):
        self.assertEqual(response.status_code, 409, response.text)
        self.assertEqual(response.json()["detail"], {"code": "practice_issue_cursor_invalid",
            "message": "核对列表游标已失效或与当前筛选不匹配，请重新加载。"})

    def _assert_safe(self, result):
        self.assertEqual(set(result), {"scope", "items", "limit", "has_more", "next_cursor"})
        self.assertEqual(result["scope"], {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
        for item in result["items"]:
            if item["navigation_status"] == "available":
                self.assertEqual(set(item), SUMMARY_FIELDS | NAVIGATION_FIELDS)
                self.assertIn(item["answer_status"], {"submitted", "unsubmitted"})
            else:
                self.assertEqual(set(item), SUMMARY_FIELDS | {"navigation_status", "answer_status"})
                self.assertEqual(item["navigation_status"], "unavailable")
                self.assertIn(item["answer_status"], {"unsubmitted", "unavailable"})
            self.assertEqual(item["resolution_authority"], "self")
        serialized = json.dumps(result, ensure_ascii=False)
        for private in (PRIVATE_MARKER, "snapshot", "events", "answers", "result", "source_snapshot", "reference_answer", "rubric", "receipt"):
            self.assertNotIn(private, serialized)

    def _all_counts(self):
        with self.sessions() as session:
            return tuple(session.scalar(select(func.count()).select_from(model)) for model in
                (Workspace, Series, Video, Job, PracticeSet, PracticeAttempt, PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt))

    @contextmanager
    def _tamper(self, model, identifier, **changes):
        with self.sessions.begin() as session:
            row = session.get(model, identifier)
            saved = {name: deepcopy(getattr(row, name)) for name in changes}
            for name, value in changes.items():
                setattr(row, name, deepcopy(value))
        try:
            yield
        finally:
            with self.sessions.begin() as session:
                row = session.get(model, identifier)
                for name, value in saved.items():
                    setattr(row, name, value)

    def _set_state(self, issue, action):
        with self.sessions.begin() as session:
            row = session.get(PracticeIssue, issue["id"])
            row.state = {"confirm": "confirmed", "dismiss": "dismissed", "reopen": "pending"}[action]
            row.row_version += 1
            session.add(PracticeIssueEvent(id=self.identifier(), issue_id=row.id, workspace_id=row.workspace_id, actor_id=row.actor_id,
                version=row.row_version, action=action, state=row.state, reason="分页之间的本人处理。", created_at=NOW, updated_at=NOW))

    def test_default_empty_and_safe_original_navigation_response(self):
        empty = self._items()
        self.assertEqual(empty, {"scope": {"workspace_id": "workspace-1", "actor_id": "student-1"},
            "items": [], "limit": 20, "has_more": False, "next_cursor": None})
        practice = self._seed_practice()
        issue = self._seed_issue(practice)
        before, model_calls = self._all_counts(), (self.generator.generate.await_count, self.generator.grade.await_count)
        with self._read_statements() as statements:
            result = self._items()
        self._assert_safe(result)
        self.assertEqual(len(statements), 3)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        self.assertEqual(result["items"][0]["id"], issue["id"])
        self.assertEqual(result["items"][0]["practice_title"], practice["title"])
        self.assertEqual(result["items"][0]["question_number"], 1)
        self.assertEqual(result["items"][0]["navigation_status"], "available")
        self.assertEqual(result["items"][0]["answer_status"], "unsubmitted")
        self.assertIsNone(result["items"][0]["attempt_id"])
        self.assertFalse(result["items"][0]["reference_visible"])
        self.assertEqual(self._all_counts(), before)
        self.assertEqual((self.generator.generate.await_count, self.generator.grade.await_count), model_calls)

    def test_original_titles_use_real_schema_bounds_and_question_index_above_twenty(self):
        questions = [{"id": self.identifier(), "type": "short_answer", "prompt": f"原始题目 {number}。"} for number in range(25)]
        practice = self._seed_practice(questions=questions, title="练" * 512)
        issue = self._seed_issue(practice, question_index=24)
        with self._tamper(Series, "series-1", title="系" * 512), self._tamper(Video, "video-1", title="视" * 1024):
            item = self._items()["items"][0]
        self.assertEqual(item["id"], issue["id"])
        self.assertEqual(item["series_title"], "系" * 512)
        self.assertEqual(item["video_title"], "视" * 1024)
        self.assertEqual(item["practice_title"], "练" * 512)
        self.assertEqual(item["question_number"], 25)

    def test_excerpt_collapses_whitespace_and_counts_unicode_codepoints_including_ellipsis(self):
        practice = self._seed_practice()
        self._seed_issue(practice)
        cases = (("  课程\n\t题面   核对。  ", "课程 题面 核对。"), ("题" * 240, "题" * 240),
            ("题" * 241, "题" * 239 + "…"), ("😀" * 240, "😀" * 240), ("😀" * 241, "😀" * 239 + "…"))
        for prompt, expected in cases:
            questions = deepcopy(practice["questions"])
            questions[0]["prompt"] = prompt
            with self.subTest(codepoints=len(prompt)), self._tamper(PracticeSet, practice["id"], questions=questions):
                item = self._items()["items"][0]
                self.assertEqual(item["question_excerpt"], expected)
                self.assertLessEqual(len(item["question_excerpt"]), 240)
                with self.sessions() as session:
                    self.assertEqual(session.get(PracticeSet, practice["id"]).questions[0]["prompt"], prompt)

    def test_missing_unknown_duplicate_and_invalid_query_parameters_fail_without_sql(self):
        required = {"expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"}
        cases = ({}, {"expected_workspace_id": "workspace-1"}, {**required, "offset": "0"}, {**required, "question_id": str(UUID(int=1))},
            {**required, "state": "queued"}, {**required, "target": "answer"}, {**required, "limit": "0"},
            {**required, "limit": "51"}, {**required, "limit": "true"}, {**required, "series_id": ""},
            {**required, "series_id": "s" * 27}, {**required, "expected_actor_id": "a" * 129},
            {**required, "created_from": "2026-11-20"}, {**required, "created_from": "2026-11-20T08:00:00"},
            {**required, "created_from": "2026-11-20T08:00:00+08:00"}, {**required, "created_from": "2026-11-20T08:00:00.1234567Z"},
            {**required, "created_from": "2026-11-31T08:00:00Z"},
            {**required, "created_from": "2026-11-21T00:00:00Z", "created_to": "2026-11-20T00:00:00Z"},
            {**required, "created_from": "2026-11-20T00:00:00Z", "created_to": "2026-11-20T00:00:00Z"},
            list(required.items()) + [("state", "pending"), ("state", "all")],
            list(required.items()) + [("cursor", "first"), ("cursor", "second")],
            list(required.items()) + [("expected_actor_id", "student-1")])
        for parameters in cases:
            with self.subTest(parameters=parameters), self._read_statements() as statements:
                response = self.client.get(COLLECTION_URL, params=parameters)
            self.assertEqual(response.status_code, 422, response.text)
            self.assertEqual(statements, [])

    def test_scope_fence_and_repository_workspace_mismatch_fail_before_select(self):
        for change in ({"expected_workspace_id": "workspace-2"}, {"expected_actor_id": "student-2"}):
            with self.subTest(change=change), self._read_statements() as statements:
                response = self._list(**change)
            self.assertEqual(response.status_code, 409, response.text)
            self.assertEqual(response.json()["detail"]["code"], "practice_issue_scope_changed")
            self.assertEqual(statements, [])
        with patch.object(self.issues, "workspace_id", "wrong-workspace"), self._read_statements() as statements:
            response = self._list()
        self.assertEqual(response.status_code, 404, response.text)
        self.assertEqual(statements, [])

    def test_date_range_is_half_open_and_preserves_exact_microseconds(self):
        practice = self._seed_practice()
        origin = RECORD_TIME.replace(microsecond=0)
        records = [self._seed_issue(practice, created_at=origin + timedelta(microseconds=number)) for number in range(3)]
        result = self._items(created_from="2026-11-20T08:00:00.000001Z", created_to="2026-11-20T08:00:00.000002+00:00")
        self.assertEqual([item["id"] for item in result["items"]], [records[1]["id"]])
        self.assertEqual(result["items"][0]["created_at"], "2026-11-20T08:00:00.000001+00:00")
        for fraction in ("", ".1", ".12", ".123", ".1234", ".12345", ".123456"):
            response = self._list(created_to="2026-11-21T00:00:00" + fraction + "Z")
            self.assertEqual(response.status_code, 200, response.text)

    def test_state_series_target_filters_are_isolated_across_both_owners(self):
        self._add_course()
        self._add_course(workspace_id="workspace-2", series_id="series-3", video_id="video-3")
        first = self._seed_practice()
        attempt = self._seed_attempt(first)
        pending = self._seed_issue(first)
        confirmed = self._seed_issue(first, attempt_id=attempt["id"], target="reference", state="confirmed")
        dismissed = self._seed_issue(first, attempt_id=attempt["id"], target="grading", state="dismissed")
        second = self._seed_practice(series_id="series-2", video_id="video-2")
        second_issue = self._seed_issue(second)
        self._seed_issue(self._seed_practice(actor_id="other-student"))
        self._seed_issue(self._seed_practice(workspace_id="workspace-2", series_id="series-3", video_id="video-3"))
        self.assertEqual({item["id"] for item in self._items()["items"]}, {pending["id"], second_issue["id"]})
        self.assertEqual({item["id"] for item in self._items(state="all")["items"]},
            {pending["id"], confirmed["id"], dismissed["id"], second_issue["id"]})
        self.assertEqual([item["id"] for item in self._items(state="confirmed")["items"]], [confirmed["id"]])
        self.assertEqual([item["id"] for item in self._items(state="dismissed")["items"]], [dismissed["id"]])
        self.assertEqual([item["id"] for item in self._items(state="all", target="reference")["items"]], [confirmed["id"]])
        self.assertEqual({item["id"] for item in self._items(state="all", series_id="series-1")["items"]},
            {pending["id"], confirmed["id"], dismissed["id"]})

    def test_historical_original_set_attempt_and_source_do_not_rebind_to_latest(self):
        original = self._seed_practice(source_version=1)
        attempt = self._seed_attempt(original)
        issue = self._seed_issue(original, attempt_id=attempt["id"])
        self._seed_attempt(original)
        newest = self._seed_practice(source_version=4, title="最新练习")
        newest_issue = self._seed_issue(newest)
        with self._tamper(Video, "video-1", content_version=4):
            result = self._items(state="all")
        selected = {item["id"]: item for item in result["items"]}
        self.assertEqual(selected[issue["id"]]["set_id"], original["id"])
        self.assertEqual(selected[issue["id"]]["attempt_id"], attempt["id"])
        self.assertEqual(selected[issue["id"]]["source_version"], 1)
        self.assertEqual(selected[issue["id"]]["practice_title"], original["title"])
        self.assertEqual(selected[newest_issue["id"]]["source_version"], 4)
        self._assert_safe(result)

    def test_question_reports_allow_each_original_unfinished_grading_status_without_unlocking(self):
        for status in ("queued", "running", "retrying", "failed", "cancelled"):
            practice = self._seed_practice()
            attempt = self._seed_attempt(practice, status=status)
            issue = self._seed_issue(practice, attempt_id=attempt["id"], reference_visible=False)
            with self.subTest(status=status):
                result = self._items(limit=50)
                selected = next(item for item in result["items"] if item["id"] == issue["id"])
                self.assertEqual(selected["attempt_id"], attempt["id"])
                self.assertEqual(selected["answer_status"], "submitted")
                self.assertFalse(selected["reference_visible"])
                self._assert_safe(result)

    def test_frozen_reference_visibility_never_follows_current_grading_status_or_result(self):
        practice = self._seed_practice()
        original = self._seed_attempt(practice)
        visible = self._seed_issue(practice, attempt_id=original["id"], target="grading", reference_visible=True)
        hidden = self._seed_issue(practice, attempt_id=original["id"], reference_visible=False)
        with self._tamper(Job, original["job_id"], status="failed"), self._tamper(PracticeAttempt, original["id"], answers=[], result=None):
            result = self._items()
        selected = {item["id"]: item for item in result["items"]}
        self.assertTrue(selected[visible["id"]]["reference_visible"])
        self.assertFalse(selected[hidden["id"]]["reference_visible"])
        self._assert_safe(result)

    def test_service_unavailable_returns_503_without_rebinding_or_sql(self):
        self.client.app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace()
        with self._read_statements() as statements:
            response = self._list()
        self.assertEqual(response.status_code, 503, response.text)
        self.assertEqual(statements, [])

    def test_collection_is_get_only_and_common_app_registers_it_once(self):
        from backend.api.common.app import include_common_routers

        app = FastAPI()
        with patch.object(app, "include_router", wraps=app.include_router) as registration:
            include_common_routers(app)
        self.assertEqual(sum(call.args[0] is collection_router for call in registration.call_args_list), 1)
        self.assertEqual(set(app.openapi()["paths"][COLLECTION_URL]), {"get"})
        self.assertEqual(self.client.post(COLLECTION_URL, json={}).status_code, 405)

    def test_old_single_binding_detail_and_receipt_replay_are_not_loosened(self):
        practice = self._seed_practice()
        created, body = self._create(practice)
        self.assertEqual(self._list().status_code, 200)
        single = self.client.get(self._issue_url(practice), params={"expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"})
        self.assertEqual(single.status_code, 422, single.text)
        bad = self._detail(practice, created["issue"]["id"], {**self._binding(practice), "source_version": 2})
        self.assertEqual(bad.status_code, 404, bad.text)
        self._append(practice, created["issue"]["id"], body, action="confirm")
        replay = self._lookup(practice, body)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json()["issue"]["version"], 1)
        self.assertEqual(replay.json()["issue"]["state"], "pending")
        current = self._items(state="all")["items"][0]
        self.assertEqual(current["version"], 2)
        self.assertEqual(current["state"], "confirmed")

    def test_summary_never_reads_unlocks_or_repairs_a_corrupt_private_snapshot(self):
        practice = self._seed_practice()
        issue = self._seed_issue(practice)
        before = self._all_counts()
        with self._read_statements() as statements:
            result = self._items()
        self._assert_safe(result)
        self.assertNotIn("snapshot", "\n".join(statements))
        detail = self._detail(practice, issue["id"], self._binding(practice))
        self.assertEqual(detail.status_code, 409, detail.text)
        self.assertNotIn(PRIVATE_MARKER, detail.text)
        self.assertEqual(self._all_counts(), before)
        with self.sessions() as session:
            self.assertEqual(session.get(PracticeIssue, issue["id"]).snapshot, {"private_original_snapshot": PRIVATE_MARKER})

    def test_parent_generation_source_and_question_integrity_matrix_fails_closed(self):
        self._add_course()
        self._add_course(workspace_id="workspace-2", series_id="series-3", video_id="video-3")
        practice = self._seed_practice()
        self._seed_issue(practice)
        questions = practice["questions"]
        payload = {"series_id": "series-1", "video_id": "video-1", "set_id": practice["id"]}
        cases = [(Workspace, "workspace-1", {"deleted_at": NOW}), (Series, "series-1", {"deleted_at": NOW}),
            (Series, "series-1", {"workspace_id": "workspace-2"}), (Series, "series-1", {"import_published": False}),
            (Video, "video-1", {"deleted_at": NOW}), (Video, "video-1", {"series_id": "series-2"}),
            (PracticeSet, practice["id"], {"workspace_id": "workspace-2"}), (PracticeSet, practice["id"], {"actor_id": "other-student"}),
            (PracticeSet, practice["id"], {"series_id": "series-2"}), (PracticeSet, practice["id"], {"video_id": "video-2"}),
            (PracticeSet, practice["id"], {"deleted_at": NOW}), (PracticeSet, practice["id"], {"source_version": 2}),
            (PracticeSet, practice["id"], {"questions": []}), (PracticeSet, practice["id"], {"questions": None}),
            (PracticeSet, practice["id"], {"questions": questions + deepcopy(questions)}),
            (Job, practice["job_id"], {"workspace_id": "workspace-2"}), (Job, practice["job_id"], {"actor_id": "other-student"}),
            (Job, practice["job_id"], {"resource_type": "series"}), (Job, practice["job_id"], {"resource_id": "video-2"}),
            (Job, practice["job_id"], {"operation": "grade_video_practice"}), (Job, practice["job_id"], {"request_payload": None}),
            (Job, practice["job_id"], {"request_payload": []}), (Job, practice["job_id"], {"status": "queued"}),
            (Job, practice["job_id"], {"status": "failed"})]
        cases.extend((Job, practice["job_id"], {"request_payload": {**payload, name: "wrong-original"}})
            for name in ("series_id", "video_id", "set_id"))
        for model, identifier, changes in cases:
            with self.subTest(model=model.__name__, changes=changes), self._tamper(model, identifier, **changes), self._read_statements() as statements:
                response = self._list()
            if response.status_code == 200:
                item = response.json()["items"][0]
                self.assertEqual(item["navigation_status"], "unavailable")
                self.assertNotIn("question_excerpt", item)
            else:
                self.assertIn(response.status_code, {404, 409}, response.text)
            self.assertNotIn(PRIVATE_MARKER, response.text)
            self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        self.assertEqual(self._list().status_code, 200)

    def test_original_attempt_and_grade_job_full_tuple_integrity_matrix_fails_closed(self):
        self._add_course()
        self._add_course(workspace_id="workspace-2", series_id="series-3", video_id="video-3")
        practice = self._seed_practice()
        other = self._seed_practice()
        attempt = self._seed_attempt(practice)
        self._seed_issue(practice, attempt_id=attempt["id"])
        payload = {"series_id": "series-1", "video_id": "video-1", "set_id": practice["id"], "attempt_id": attempt["id"]}
        cases = [(PracticeAttempt, attempt["id"], {"set_id": other["id"]}),
            (PracticeAttempt, attempt["id"], {"workspace_id": "workspace-2"}), (PracticeAttempt, attempt["id"], {"actor_id": "other-student"}),
            (PracticeAttempt, attempt["id"], {"job_id": practice["job_id"]}),
            (Job, attempt["job_id"], {"workspace_id": "workspace-2"}), (Job, attempt["job_id"], {"actor_id": "other-student"}),
            (Job, attempt["job_id"], {"resource_type": "series"}), (Job, attempt["job_id"], {"resource_id": "video-2"}),
            (Job, attempt["job_id"], {"operation": "generate_video_practice"}), (Job, attempt["job_id"], {"request_payload": None}),
            (Job, attempt["job_id"], {"request_payload": [PRIVATE_MARKER]})]
        cases.extend((Job, attempt["job_id"], {"request_payload": {**payload, name: "wrong-original"}})
            for name in ("series_id", "video_id", "set_id", "attempt_id"))
        for model, identifier, changes in cases:
            with self.subTest(model=model.__name__, changes=changes), self._tamper(model, identifier, **changes), self._read_statements() as statements:
                response = self._list()
            self.assertEqual(response.status_code, 200, response.text)
            item = response.json()["items"][0]
            self.assertEqual(item["navigation_status"], "unavailable")
            self.assertEqual(item["answer_status"], "unavailable")
            self.assertNotIn(PRIVATE_MARKER, response.text)
            self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))

    def test_missing_original_set_generation_attempt_and_grade_references_are_unavailable_without_fallback(self):
        practice = self._seed_practice()
        attempt = self._seed_attempt(practice)
        issue = self._seed_issue(practice, attempt_id=attempt["id"])
        cases = ((PracticeIssue, issue["id"], "set_id", str(UUID(int=9000)), practice["id"]),
            (PracticeSet, practice["id"], "job_id", "missing-generation-job", practice["job_id"]),
            (PracticeIssue, issue["id"], "attempt_id", str(UUID(int=9001)), attempt["id"]),
            (PracticeAttempt, attempt["id"], "job_id", "missing-grade-job", attempt["job_id"]))
        for model, identifier, name, replacement, original in cases:
            with self.subTest(model=model.__name__, name=name):
                with self.engine.connect() as connection:
                    connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
                    connection.execute(update(model).where(model.id == identifier).values({name: replacement}))
                    connection.commit()
                    connection.exec_driver_sql("PRAGMA foreign_keys=ON")
                try:
                    response = self._list()
                    self.assertEqual(response.status_code, 200, response.text)
                    item = response.json()["items"][0]
                    self.assertEqual(item["id"], issue["id"])
                    self.assertEqual(item["set_id"], replacement if name == "set_id" else issue["set_id"])
                    self.assertEqual(item["question_id"], issue["question_id"])
                    self.assertEqual(item["attempt_id"], replacement if name == "attempt_id" else attempt["id"])
                    self.assertEqual(item["source_version"], practice["source_version"])
                    self.assertEqual(item["navigation_status"], "unavailable")
                    self.assertEqual(item["answer_status"], "unavailable")
                    self.assertNotIn("question_excerpt", item)
                    self._assert_safe(response.json())
                finally:
                    with self.sessions.begin() as session:
                        session.execute(update(model).where(model.id == identifier).values({name: original}))

    def test_issue_binding_preview_and_visibility_integrity_matrix_fails_closed(self):
        self._add_course()
        practice = self._seed_practice()
        other = self._seed_practice()
        issue = self._seed_issue(practice)
        cases = [(PracticeIssue, issue["id"], {"series_id": "series-2"}), (PracticeIssue, issue["id"], {"video_id": "video-2"}),
            (PracticeIssue, issue["id"], {"set_id": other["id"]}), (PracticeIssue, issue["id"], {"source_version": 0}),
            (PracticeIssue, issue["id"], {"source_version": 2}), (PracticeIssue, issue["id"], {"question_id": str(UUID(int=9999))}),
            (PracticeIssue, issue["id"], {"question_id": "not-a-uuid"}), (PracticeIssue, issue["id"], {"target": "answer"}),
            (PracticeIssue, issue["id"], {"reference_visible": True}), (PracticeIssue, issue["id"], {"target": "grading"})]
        for name, value in (("prompt", ""), ("prompt", []), ("type", "unsupported"), ("type", None), ("type", []), ("type", {})):
            questions = deepcopy(practice["questions"])
            questions[0][name] = value
            cases.append((PracticeSet, practice["id"], {"questions": questions}))
        for model, identifier, changes in cases:
            with self.subTest(model=model.__name__, changes=changes), self._tamper(model, identifier, **changes):
                response = self._list(state="all")
            self.assertEqual(response.status_code, 200, response.text)
            item = response.json()["items"][0]
            self.assertEqual(item["navigation_status"], "unavailable")
            self.assertNotIn("question_excerpt", item)
            self.assertNotIn(PRIVATE_MARKER, response.text)

    def test_full_event_chain_rejects_gaps_owner_splices_illegal_actions_and_wrong_tail(self):
        practice = self._seed_practice()
        issue = self._seed_issue(practice, actions=["comment", "confirm", "reopen"])
        with self.sessions() as session:
            records = session.scalars(select(PracticeIssueEvent).where(PracticeIssueEvent.issue_id == issue["id"]).order_by(PracticeIssueEvent.version)).all()
            identifiers = [record.id for record in records]
        cases = [(PracticeIssueEvent, identifiers[0], {"action": "comment"}), (PracticeIssueEvent, identifiers[0], {"state": "confirmed"}),
            (PracticeIssueEvent, identifiers[1], {"version": 99}), (PracticeIssueEvent, identifiers[1], {"action": "reopen"}),
            (PracticeIssueEvent, identifiers[1], {"state": "confirmed"}), (PracticeIssueEvent, identifiers[-1], {"state": "confirmed"}),
            (PracticeIssueEvent, identifiers[1], {"actor_id": "other-student"}),
            (PracticeIssue, issue["id"], {"state": "confirmed"}), (PracticeIssue, issue["id"], {"row_version": 0}),
            (PracticeIssue, issue["id"], {"row_version": 5})]
        self._add_course(workspace_id="workspace-2", series_id="series-3", video_id="video-3")
        cases.append((PracticeIssueEvent, identifiers[1], {"workspace_id": "workspace-2"}))
        for model, identifier, changes in cases:
            with self.subTest(model=model.__name__, changes=changes), self._tamper(model, identifier, **changes):
                response = self._list(state="all")
            self.assertEqual(response.status_code, 409, response.text)
        first = SimpleNamespace(version=1, action="report", state="pending")
        second = SimpleNamespace(version=2, action="comment", state="pending")
        with self.assertRaises(ControlPlaneConflictError):
            self.issues._validated_events(SimpleNamespace(row_version=2, state="pending"), [first, second, second])

    def test_history_query_caps_each_captured_version_during_a_future_append(self):
        practice = self._seed_practice()
        first = self._seed_issue(practice)
        second = self._seed_issue(practice, actions=["comment", "comment"])
        original = self.issues._collection_events

        def append_future(session, context, rows):
            connection = session.connection()
            connection.execute(update(PracticeIssue).where(PracticeIssue.id == first["id"]).values(row_version=2, state="confirmed"))
            connection.execute(insert(PracticeIssueEvent).values(id=self.identifier(), issue_id=first["id"],
                workspace_id=context.workspace_id, actor_id=context.actor_id, version=2, action="confirm", state="confirmed",
                reason="读取元数据之后的新处理。", created_at=NOW, updated_at=NOW))
            return original(session, context, rows)

        with patch.object(self.issues, "_collection_events", side_effect=append_future):
            result = self._items(state="all")
        selected = {item["id"]: item for item in result["items"]}
        self.assertEqual(selected[first["id"]]["version"], 1)
        self.assertEqual(selected[first["id"]]["state"], "pending")
        self.assertEqual(selected[second["id"]]["version"], 3)

    def test_first_reason_and_event_tail_timestamp_preserve_original_microseconds(self):
        practice = self._seed_practice()
        issue = self._seed_issue(practice, actions=["comment", "confirm"], created_at=RECORD_TIME.replace(microsecond=987652))
        item = self._items(state="all")["items"][0]
        self.assertEqual(item["id"], issue["id"])
        self.assertEqual(item["reason"], "原始报告理由。")
        self.assertEqual(item["version"], 3)
        self.assertEqual(item["updated_at"], "2026-11-20T08:00:00.987654+00:00")
        self.assertEqual(item["created_at"], "2026-11-20T08:00:00.987652+00:00")

    def test_same_timestamp_uuid_keyset_limit_changes_and_deleted_anchor(self):
        practice = self._seed_practice()
        issues = [self._seed_issue(practice) for _ in range(5)]
        first = self._items(limit=2)
        self.assertTrue(first["has_more"])
        cursor = self.codec.decode(first["next_cursor"], context=self.context, filters=_query().cursor_filters())
        self.assertEqual(cursor.last.issue_id, first["items"][-1]["id"])
        self.assertEqual(cursor.fence.issue_id, first["items"][0]["id"])
        with self.sessions.begin() as session:
            session.execute(delete(PracticeIssue).where(PracticeIssue.id == cursor.last.issue_id))
        second = self._items(limit=3, cursor=first["next_cursor"])
        self.assertFalse(second["has_more"])
        self.assertIsNone(second["next_cursor"])
        combined = [item["id"] for item in first["items"] + second["items"]]
        self.assertEqual(combined, sorted((issue["id"] for issue in issues), reverse=True))
        self.assertEqual(len(combined), len(set(combined)))

    def test_microsecond_order_does_not_round_through_milliseconds(self):
        practice = self._seed_practice()
        issues = [self._seed_issue(practice, created_at=RECORD_TIME + timedelta(microseconds=number)) for number in range(5)]
        collected, cursor = [], None
        for _ in range(5):
            page = self._items(limit=1, cursor=cursor)
            collected.extend(item["id"] for item in page["items"])
            cursor = page["next_cursor"]
        self.assertIsNone(cursor)
        self.assertEqual(collected, [issue["id"] for issue in reversed(issues)])

    def test_created_order_fence_excludes_newer_insertions_but_is_not_a_snapshot(self):
        practice = self._seed_practice()
        original = [self._seed_issue(practice) for _ in range(4)]
        first = self._items(limit=2)
        newer_time = self._seed_issue(practice, created_at=RECORD_TIME + timedelta(microseconds=1))
        newer_tie = self._seed_issue(practice)
        backdated = self._seed_issue(practice, created_at=RECORD_TIME - timedelta(microseconds=1))
        second = self._items(limit=50, cursor=first["next_cursor"])
        selected = {item["id"] for item in first["items"] + second["items"]}
        self.assertEqual(selected, {issue["id"] for issue in original} | {backdated["id"]})
        self.assertNotIn(newer_time["id"], selected)
        self.assertNotIn(newer_tie["id"], selected)

    def test_state_filter_membership_is_live_between_pages_not_frozen(self):
        practice = self._seed_practice()
        pending = [self._seed_issue(practice, created_at=RECORD_TIME + timedelta(seconds=number)) for number in range(4)]
        closed = self._seed_issue(practice, state="confirmed", created_at=RECORD_TIME - timedelta(seconds=1))
        first = self._items(limit=1)
        self._set_state(pending[2], "confirm")
        self._set_state(closed, "reopen")
        second = self._items(limit=50, cursor=first["next_cursor"])
        selected = {item["id"] for item in second["items"]}
        self.assertNotIn(pending[2]["id"], selected)
        self.assertIn(closed["id"], selected)
        self.assertEqual(selected, {pending[0]["id"], pending[1]["id"], closed["id"]})

    def test_every_invalid_cursor_is_explicit_without_sql_or_silent_first_page(self):
        practice = self._seed_practice()
        for _ in range(3):
            self._seed_issue(practice)
        token = self._items(limit=1)["next_cursor"]
        cases = ({"cursor": ""}, {"cursor": "not-a-cursor"}, {"cursor": token + " "}, {"cursor": token + "."},
            {"cursor": "a" * 2049}, {"cursor": token, "state": "all"}, {"cursor": token, "series_id": "series-1"},
            {"cursor": token, "target": "question"}, {"cursor": token, "created_from": "2026-11-20T00:00:00Z"})
        for changes in cases:
            with self.subTest(changes={key: value[:40] if isinstance(value, str) else value for key, value in changes.items()}), self._read_statements() as statements:
                response = self._list(**changes)
            self._assert_cursor_invalid(response)
            self.assertEqual(statements, [])
        self.now = NOW + timedelta(minutes=30)
        with self._read_statements() as statements:
            response = self._list(cursor=token)
        self._assert_cursor_invalid(response)
        self.assertEqual(statements, [])
        self.now = NOW
        with patch.object(self.issues, "collection_cursor", PracticeIssueCollectionCursorCodec(key=b"x" * 32, key_id="restart", clock=lambda: NOW)):
            self._assert_cursor_invalid(self._list(cursor=token))
        self.context = WorkspaceContext("workspace-1", "other-student", "other")
        with self._read_statements() as statements:
            response = self._list(cursor=token)
        self._assert_cursor_invalid(response)
        self.assertEqual(statements, [])

    def test_cursor_workspace_change_and_utc_aliases_use_the_actual_owner_and_canonical_filters(self):
        practice = self._seed_practice()
        for _ in range(3):
            self._seed_issue(practice)
        first = self._items(limit=1, created_from="2026-11-20T00:00:00Z", created_to="2026-11-21T00:00:00Z")
        second = self._items(limit=2, cursor=first["next_cursor"], created_from="2026-11-20T00:00:00.000000+00:00",
            created_to="2026-11-21T00:00:00.000000+00:00")
        self.assertEqual(len(second["items"]), 2)
        self._add_course(workspace_id="workspace-2", series_id="series-3", video_id="video-3")
        self.issue_services["workspace-2"].repository.collection_cursor = self.codec
        self.context = WorkspaceContext("workspace-2", "student-1", "other-workspace")
        self._assert_cursor_invalid(self._list(cursor=first["next_cursor"], created_from="2026-11-20T00:00:00Z", created_to="2026-11-21T00:00:00Z"))

    def test_process_codec_is_shared_across_repository_reconstruction(self):
        first = SqlPracticeIssueRepository(self.sessions, workspace_id="workspace-1", practice_repository=self.repository)
        second = SqlPracticeIssueRepository(self.sessions, workspace_id="workspace-1", practice_repository=self.repository)
        self.assertIs(first.collection_cursor, second.collection_cursor)
        self.assertIs(first.collection_cursor, get_process_issue_cursor_codec())
        token = first.collection_cursor.encode(context=self.context, filters=_query().cursor_filters(),
            fence=PracticeIssueCursorPosition(RECORD_TIME, str(UUID(int=9))), last=PracticeIssueCursorPosition(RECORD_TIME, str(UUID(int=8))))
        second.collection_cursor.decode(token, context=self.context, filters=_query().cursor_filters())

    def test_constant_three_selects_without_attempts_for_one_eight_and_thirty_two_original_sets(self):
        practices = []
        for count in (1, 8, 32):
            while len(practices) < count:
                practice = self._seed_practice()
                practices.append(practice)
                self._seed_issue(practice, actions=["comment"] * (len(practices) % 8))
            before = self._all_counts()
            with self.subTest(count=count), self._read_statements() as statements:
                result = self._items(limit=50)
            self.assertEqual(len(statements), 3)
            self.assertEqual(len(result["items"]), count)
            self.assertEqual(len({item["set_id"] for item in result["items"]}), count)
            self.assertEqual(self._all_counts(), before)
            self._assert_safe(result)

    def test_constant_four_selects_with_distinct_attempts_and_long_history_exclude_all_private_columns(self):
        practices = []
        original_tables = set(Base.metadata.tables)
        for count in (1, 8, 32):
            while len(practices) < count:
                practice = self._seed_practice()
                practices.append(practice)
                attempt = self._seed_attempt(practice, status="queued")
                self._seed_issue(practice, attempt_id=attempt["id"], reference_visible=False, actions=["comment"] * len(practices))
            before = self._all_counts()
            model_calls = (self.generator.generate.await_count, self.generator.grade.await_count)
            with self.subTest(count=count), self._read_statements() as statements:
                result = self._items(limit=50)
            self.assertEqual(len(statements), 4)
            self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
            self.assertEqual(len(result["items"]), count)
            self.assertEqual(len({item["attempt_id"] for item in result["items"]}), count)
            sql = "\n".join(statements)
            for private in ("practice_issues.snapshot", "snapshot_hash", "practice_sets.source_snapshot", "practice_sets.options",
                    "practice_attempts.answers", "practice_attempts.result", "request_hash", "jobs.failure_detail", "count("):
                self.assertNotIn(private, sql.lower())
            self.assertEqual(self._all_counts(), before)
            self.assertEqual((self.generator.generate.await_count, self.generator.grade.await_count), model_calls)
            self.assertEqual(set(Base.metadata.tables), original_tables)
            self._assert_safe(result)

    def test_limit_plus_one_sentinel_integrity_failure_never_returns_partial_items(self):
        first = self._seed_practice()
        second = self._seed_practice()
        self._seed_issue(first, created_at=RECORD_TIME + timedelta(seconds=1))
        self._seed_issue(second)
        with self._tamper(Job, second["job_id"], request_payload={"series_id": "wrong", "video_id": "video-1", "set_id": second["id"]}):
            response = self._list(limit=1)
        self.assertEqual(response.status_code, 404, response.text)
        self.assertNotIn("items", response.json())


if __name__ == "__main__":
    unittest.main()
