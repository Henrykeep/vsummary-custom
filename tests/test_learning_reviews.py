import asyncio
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, Mock, patch
from uuid import uuid4

from pydantic import ValidationError
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, event, func, inspect, select, text
from sqlalchemy.dialects import mysql
from sqlalchemy.exc import OperationalError
from sqlalchemy.engine import URL

from backend.api.dependencies import get_workspace_services
from backend.api.routes.reviews import router as reviews_router
from backend.core.context import WorkspaceContext
from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm import practice_generator as generator_module
from backend.video_summary.infrastructure.llm.practice_generator import ConfiguredPracticeGenerator, validate_variant_review
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.review_models import LearningReviewItem
from backend.video_summary.infrastructure.persistence.review_repository import SqlReviewRepository
from backend.video_summary.practice.contracts import GeneratedPractice, PracticeVariantRequest
from backend.video_summary.practice.review_service import ReviewService
from backend.video_summary.practice.service import PracticeService, validate_questions
from tests import test_practice as practice_fixtures


def _variant_payload(data):
    payload = practice_fixtures._generation_payload(data)
    scenarios = ["某温控装置测量了实际温度，却没有设置目标值。", "甲方案忽略实际输出，乙方案测量后再比较目标。", "操作者完成一次调节后没有再检查实际输出。"]
    tasks = ["说明缺少的比较条件以及它影响哪一步。", "比较两种方案如何利用实际输出进行调节。", "解释怎样安排后续测量、比较与调节。"]
    focus_ids = [point["focus_id"] for point in data["options"]["variant_origin"]["points"]]
    for index, question in enumerate(payload["questions"]):
        scenario, task = scenarios[index % len(scenarios)], tasks[index % len(tasks)]
        question["prompt"] = f"给定情景：{scenario}{task}"
        question["variant"] = {"focus_ids": [focus_ids[index % len(focus_ids)]], "scenario": scenario,
            "reasoning_task": task, "scenario_changes": ["从解释概念改为诊断给定控制情景中的缺失环节。"]}
    return payload


def _grounding(data):
    segment = data["source"]["segments"][0]
    return {"assessment": "supported", "reason": "完整教学来源包含测量、比较与调节规则。",
        "sources": [{"segment_id": segment["id"], "quote": segment["text"]}], "given_assumptions": []}


def _short_review(payload, data):
    return {"questions": [{"question_id": question["id"], "prompt_conditions": _grounding(data),
        "reference_answer": _grounding(data), "given_assumptions": [],
        "rubric_reviews": [{"rubric_id": point["id"], "grounding": _grounding(data)} for point in question["rubric"]]}
        for question in payload["questions"]]}


def _variant_review(payload, data):
    return {"questions": [{"question_id": question["id"], "focus_ids": question["variant"]["focus_ids"],
        "targets_selected_weakness": True, "substantive_scenario_change": True, "not_paraphrase": True,
        "grounding": _grounding(data)} for question in payload["questions"]]}


class ReviewApiTests(unittest.TestCase):
    _submit = practice_fixtures.PracticeApiIntegrationTests._submit
    _ready = practice_fixtures.PracticeApiIntegrationTests._ready
    _ready_with_types = practice_fixtures.PracticeApiIntegrationTests._ready_with_types
    _run_job = practice_fixtures.PracticeApiIntegrationTests._run_job

    def setUp(self):
        practice_fixtures.PracticeApiIntegrationTests.setUp(self)
        self.reviews = SqlReviewRepository(self.sessions, workspace_id="workspace-1", practice_repository=self.repository)
        self.client.app.include_router(reviews_router)
        self.client.app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(
            practice_service=self.service, review_service=ReviewService(self.reviews))

    def _weak(self):
        submitted, practice = self._ready()

        def grade(data, *, before_grade=None):
            payload = practice_fixtures._grade_payload(data)
            answer = next(answer for answer in payload["answers"] if answer["question_id"] == data["questions"][0]["id"])
            answer["rubric_scores"][0]["earned_points"] = 5
            answer["missing_points"] = ["补充比较与调节的关系。"]
            return practice_fixtures._independently_graded(data, payload)

        self.generator.grade.side_effect = grade
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "比较实际输出和目标值，通过反馈调节。"} for question in practice["questions"]]})
        self.assertEqual(response.status_code, 202, response.text)
        self._run_job(response.json()["job_id"])
        return practice, response.json()["attempt_id"]

    def _candidate(self):
        response = self.client.get("/api/reviews?view=weak")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["items"][0]

    def _add(self, item):
        response = self.client.post("/api/reviews", json={"set_id": item["set_id"], "question_id": item["question_id"], "attempt_id": item["attempt_id"]})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def _variant_request(self, item):
        point = item["weak_points"][0]
        return {"request_id": str(uuid4()), "origin_set_id": item["set_id"], "origin_attempt_id": item["attempt_id"],
            "question_count": 3, "question_types": ["short_answer"],
            "focus_points": [{"question_id": point["question_id"], "point_id": point["point_id"]}]}

    def test_cross_course_query_is_read_only_and_never_calls_generator(self):
        self._weak()
        with self.sessions.begin() as session:
            session.add(Series(id="series-2", workspace_id="workspace-1", title="第二门课", position=1))
            session.flush()
            session.add(Video(id="video-2", series_id="series-2", title="另一节控制课", source_kind="video", content_version=1, duration_ms=60000))
            session.flush()
            session.add(Transcript(video_id="video-2", content_version=1, source_type="manual", language="zh", duration_ms=60000))
            session.add(TranscriptSegment(id="segment-2", video_id="video-2", content_version=1, ordinal=0,
                start_ms=0, end_ms=60000, text=practice_fixtures.SOURCE_TEXT))
        self.base = "/api/videos/series-2/video-2/practice"
        self._weak()
        before = (self.generator.generate.await_count, self.generator.grade.await_count)
        statements = []
        listener = lambda connection, cursor, statement, parameters, context, many: statements.append(statement)
        event.listen(self.engine, "before_cursor_execute", listener)
        try:
            response = self.client.get("/api/reviews?view=weak&limit=1")
            second = self.client.get("/api/reviews?view=weak&offset=1&limit=1")
            filtered = self.client.get("/api/reviews?view=weak&series_id=series-1")
        finally:
            event.remove(self.engine, "before_cursor_execute", listener)
        self.assertEqual(response.json()["total"], 2)
        self.assertTrue(response.json()["has_more"])
        self.assertNotEqual(response.json()["items"][0]["key"], second.json()["items"][0]["key"])
        self.assertEqual({item["series_id"] for item in filtered.json()["items"]}, {"series-1"})
        self.assertEqual(len(filtered.json()["courses"]), 2)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        self.assertEqual(before, (self.generator.generate.await_count, self.generator.grade.await_count))
        self.assertNotIn("reference_answer", response.text)
        self.assertNotIn("correct_option_ids", response.text)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(LearningReviewItem)), 0)

    def test_add_and_arrange_are_persistent_idempotent_and_versioned(self):
        self._weak()
        item = self._candidate()
        saved = self._add(item)
        repeated = self._add(item)
        self.assertEqual(saved, repeated)
        tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
        response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": tomorrow.isoformat(), "expected_version": 1})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["version"], 2)
        self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)
        self.assertEqual(self.client.get("/api/reviews?due=upcoming").json()["total"], 1)
        restored = SqlReviewRepository(self.sessions, workspace_id="workspace-1", practice_repository=self.repository)
        self.assertEqual(restored.list_items(self.context)["items"][0]["due_at"], tomorrow.isoformat())
        conflict = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": datetime.now(timezone.utc).isoformat(), "expected_version": 1})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1").status_code, 409)
        self.assertEqual(self.client.get("/api/reviews").json()["items"][0]["version"], 2)

    def test_scoped_review_mutations_echo_owner_and_return_only_same_owner_conflicts(self):
        self._weak()
        candidate = self._candidate()
        expected = {"expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"}
        response = self.client.post("/api/reviews", json={"set_id": candidate["set_id"], "question_id": candidate["question_id"],
            "attempt_id": candidate["attempt_id"], **expected})
        self.assertEqual(response.status_code, 201, response.text)
        saved = response.json()
        self.assertEqual(saved["scope"], {"workspace_id": "workspace-1", "actor_id": "student-1"})
        self.assertEqual(self.client.get("/api/reviews").json()["scope"], saved["scope"])
        next_time = "2026-12-01T01:00:00+00:00"
        response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": next_time, "expected_version": 1, **expected})
        self.assertEqual(response.status_code, 200, response.text)
        current = response.json()
        self.assertEqual(current["scope"], saved["scope"])
        self.assertEqual(current["version"], 2)
        conflict = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-12-02T01:00:00+00:00", "expected_version": 1, **expected})
        self.assertEqual(conflict.status_code, 409, conflict.text)
        self.assertEqual(conflict.json()["detail"]["code"], "review_version_conflict")
        self.assertEqual(conflict.json()["detail"]["current"], current)
        remove_conflict = self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1&expected_workspace_id=workspace-1&expected_actor_id=student-1")
        self.assertEqual(remove_conflict.status_code, 409, remove_conflict.text)
        self.assertEqual(remove_conflict.json()["detail"]["current"], current)
        self.context = WorkspaceContext("workspace-1", "other-student", "test")
        other = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": next_time, "expected_version": 2,
            "expected_workspace_id": "workspace-1", "expected_actor_id": "other-student"})
        self.assertEqual(other.status_code, 404, other.text)
        self.assertNotIn("current", other.text)
        self.assertNotIn(next_time, other.text)

    def test_acknowledgments_use_database_second_precision_for_replay_conflict_and_undo(self):
        self._weak()
        candidate = self._candidate()
        expected = {"expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"}

        def coerce_database_time(connection, cursor, statement, parameters, context, many):
            if context.execution_options.get("test_second_precision"):
                return
            normalized = statement.lstrip().upper()
            if normalized.startswith(("INSERT INTO LEARNING_REVIEW_ITEMS", "UPDATE LEARNING_REVIEW_ITEMS SET")):
                connection.exec_driver_sql("UPDATE learning_review_items SET due_at = strftime('%Y-%m-%d %H:%M:%S', due_at)",
                    execution_options={"test_second_precision": True})

        event.listen(self.engine, "after_cursor_execute", coerce_database_time)
        try:
            body = {"set_id": candidate["set_id"], "question_id": candidate["question_id"],
                "attempt_id": candidate["attempt_id"], "due_at": "2026-12-01T01:00:00.123456+00:00", **expected}
            response = self.client.post("/api/reviews", json=body)
            self.assertEqual(response.status_code, 201, response.text)
            saved = response.json()
            self.assertEqual(saved["due_at"], "2026-12-01T01:00:00+00:00")
            self.assertEqual(self.client.post("/api/reviews", json=body).json(), saved)
            self.assertEqual(self.client.get("/api/reviews").json()["items"][0]["due_at"], saved["due_at"])

            scheduled = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-12-02T01:00:00.987654+00:00",
                "expected_version": saved["version"], **expected})
            self.assertEqual(scheduled.status_code, 200, scheduled.text)
            current = scheduled.json()
            self.assertEqual(current["due_at"], "2026-12-02T01:00:00+00:00")
            loaded = self.client.get("/api/reviews").json()["items"][0]
            self.assertEqual((loaded["due_at"], loaded["version"]), (current["due_at"], current["version"]))

            conflict = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": body["due_at"],
                "expected_version": saved["version"], **expected})
            self.assertEqual(conflict.status_code, 409, conflict.text)
            self.assertEqual(conflict.json()["detail"]["current"], current)
            undone = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
                "expected_version": current["version"], **expected})
            self.assertEqual(undone.status_code, 200, undone.text)
            self.assertEqual(undone.json()["due_at"], saved["due_at"])
            loaded = self.client.get("/api/reviews").json()["items"][0]
            self.assertEqual((loaded["due_at"], loaded["version"]), (undone.json()["due_at"], undone.json()["version"]))
        finally:
            event.remove(self.engine, "after_cursor_execute", coerce_database_time)

    def test_scope_change_and_incomplete_scope_are_rejected_before_writing(self):
        self._weak()
        candidate = self._candidate()
        saved = self._add(candidate)
        body = {"set_id": candidate["set_id"], "question_id": candidate["question_id"], "attempt_id": candidate["attempt_id"]}
        response = self.client.post("/api/reviews", json={**body, "expected_workspace_id": "workspace-1"})
        self.assertEqual(response.status_code, 422, response.text)
        for scope in ({"expected_workspace_id": "other-workspace", "expected_actor_id": "student-1"},
                {"expected_workspace_id": "workspace-1", "expected_actor_id": "other-student"}):
            with self.subTest(scope=scope):
                added = self.client.post("/api/reviews", json={**body, **scope})
                changed = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-12-01T01:00:00+00:00", "expected_version": 1, **scope})
                removed = self.client.delete(f"/api/reviews/{saved['id']}", params={"expected_version": 1, **scope})
                for response in (added, changed, removed):
                    self.assertEqual(response.status_code, 403, response.text)
                    self.assertEqual(response.json()["detail"]["code"], "review_scope_changed")
                    self.assertNotIn("current", response.text)
        self.assertEqual(self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1&expected_workspace_id=workspace-1").status_code, 422)
        current = self.client.get("/api/reviews").json()["items"][0]
        self.assertEqual(current["version"], 1)
        self.assertEqual(current["due_at"], saved["due_at"])

    def test_scoped_remove_returns_confirmation_but_does_not_claim_reversible_deletion(self):
        practice, attempt_id = self._weak()
        saved = self._add(self._candidate())
        response = self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1&expected_workspace_id=workspace-1&expected_actor_id=student-1")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"scope": {"workspace_id": "workspace-1", "actor_id": "student-1"},
            "id": saved["id"], "removed": True, "version": 1})
        self.assertEqual(self.client.get("/api/reviews").json()["total"], 0)
        self.assertEqual(self.client.get(f"{self.base}/{practice['id']}/attempts/{attempt_id}").status_code, 200)
        missing = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-12-01T01:00:00+00:00", "expected_version": 1,
            "expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"})
        self.assertEqual(missing.status_code, 404, missing.text)
        self.assertNotIn("current", missing.text)

    def test_top_level_independent_grading_cannot_bypass_trust_by_dropping_answer_trace(self):
        _practice, attempt_id = self._weak()
        saved = self._add(self._candidate())
        with self.sessions.begin() as session:
            attempt = session.get(PracticeAttempt, attempt_id)
            result = deepcopy(attempt.result)
            result["grading_version"] = "practice-grounded-v5-independent"
            for answer in result["answers"]:
                answer.pop("grading_version", None)
                answer.pop("grading_review", None)
            attempt.result = result
        self.assertEqual(self.client.get("/api/reviews?view=weak").json()["items"], [])
        queued = self.client.get("/api/reviews").json()["items"][0]
        self.assertEqual(queued["id"], saved["id"])
        self.assertEqual(queued["assessment_status"], "needs_review")
        self.assertFalse(queued["is_due"])

    def test_removing_review_preserves_attempt_and_candidate(self):
        practice, attempt_id = self._weak()
        item = self._candidate()
        saved = self._add(item)
        before = self.client.get(f"{self.base}/{practice['id']}/attempts/{attempt_id}").json()
        self.assertEqual(self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1").status_code, 204)
        self.assertEqual(self.client.get("/api/reviews").json()["total"], 0)
        self.assertEqual(self.client.get("/api/reviews?view=weak").json()["total"], 1)
        self.assertEqual(before, self.client.get(f"{self.base}/{practice['id']}/attempts/{attempt_id}").json())

    def test_actor_and_workspace_boundaries_apply_to_reads_and_mutations(self):
        self._weak()
        item = self._candidate()
        saved = self._add(item)
        for context in (WorkspaceContext("workspace-1", "other-student", "test"), WorkspaceContext("other-workspace", "student-1", "test")):
            self.context = context
            response = self.client.get("/api/reviews?view=weak")
            self.assertTrue(response.status_code == 404 or response.json()["items"] == [])
            self.assertEqual(self.client.post("/api/reviews", json={"set_id": item["set_id"], "question_id": item["question_id"], "attempt_id": item["attempt_id"]}).status_code, 404)
            self.assertEqual(self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1").status_code, 404)

    def test_uncertain_empty_and_stale_answers_are_never_trusted_wrong_answers(self):
        practice, attempt_id = self._weak()
        original = None
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeAttempt, attempt_id).result)
        for kind in ("needs_review", "empty", "confidence", "grounding", "stale"):
            with self.sessions.begin() as session:
                result = deepcopy(original)
                session.get(Video, "video-1").content_version = 1
                if kind == "needs_review":
                    result["answers"][0]["needs_review"] = True
                elif kind == "empty":
                    result["answers"][0]["answer"] = ""
                elif kind == "confidence":
                    result["answers"][0]["confidence"] = 0.5
                elif kind == "grounding":
                    result["answers"][0]["rubric_scores"][0]["grounding"]["assessment"] = "insufficient"
                else:
                    session.get(Video, "video-1").content_version = 2
                session.get(PracticeAttempt, attempt_id).result = result
            with self.subTest(kind=kind):
                self.assertEqual(self.client.get("/api/reviews?view=weak").json()["items"], [])
                self.assertEqual(self.client.post("/api/reviews", json={"set_id": practice["id"], "question_id": practice["questions"][0]["id"], "attempt_id": attempt_id}).status_code, 409)

    def test_latest_success_and_pending_attempt_change_classification_without_overwriting_history(self):
        practice, first_attempt = self._weak()
        saved = self._add(self._candidate())
        with self.sessions.begin() as session:
            session.get(PracticeAttempt, first_attempt).created_at = datetime.now(timezone.utc) + timedelta(hours=8)
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "比较实际输出和目标值，再进行反馈调节。"} for question in practice["questions"]]})
        self.assertEqual(response.status_code, 202)
        self.assertEqual(self.client.get("/api/reviews?view=weak").json()["items"], [])
        self.assertEqual(self.client.get("/api/reviews").json()["items"][0]["assessment_status"], "pending")
        self.generator.grade.side_effect = practice_fixtures._independently_graded
        self._run_job(response.json()["job_id"])
        item = self.client.get("/api/reviews").json()["items"][0]
        self.assertEqual(item["assessment_status"], "consolidated")
        self.assertFalse(item["is_due"])
        self.assertEqual(item["id"], saved["id"])
        self.assertNotEqual(first_attempt, response.json()["attempt_id"])
        self.assertEqual(len(self.client.get(f"{self.base}/{practice['id']}").json()["attempts"]), 2)
        self.assertEqual(self.client.get(f"{self.base}/{practice['id']}/attempts/{first_attempt}").json()["answers"][0]["score"], 5)

    def test_deleting_practice_removes_related_schedule(self):
        practice, _attempt = self._weak()
        self._add(self._candidate())
        response = self.client.delete(f"{self.base}/{practice['id']}")
        self.assertEqual(response.status_code, 204)
        self.assertEqual(self.client.get("/api/reviews").json()["items"], [])
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(LearningReviewItem)), 0)

    def test_choice_wrong_answers_use_rule_verified_learning_objective(self):
        _submitted, practice = self._ready_with_types(["single_choice"])
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "B"} for question in practice["questions"]]})
        self._run_job(response.json()["job_id"])
        items = self.client.get("/api/reviews?view=weak").json()["items"]
        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["weak_points"][0]["point_id"], "objective")
        self.generator.grade.assert_not_awaited()

    def test_variant_submission_preserves_full_source_origin_and_idempotency(self):
        self._weak()
        item = self._candidate()
        request = self._variant_request(item)
        response = self.client.post(self.base + "/variants", json=request)
        self.assertEqual(response.status_code, 202, response.text)
        self.assertEqual(response.json(), self.client.post(self.base + "/variants", json=request).json())
        with self.sessions() as session:
            origin = session.get(PracticeSet, item["set_id"])
            variant = session.get(PracticeSet, response.json()["set_id"])
            self.assertEqual(origin.source_snapshot, variant.source_snapshot)
            self.assertGreater(len(variant.source_snapshot["segments"][0]["text"]), 30)
            self.assertEqual(variant.options["variant_origin"]["attempt_id"], item["attempt_id"])
            self.assertEqual(variant.options["variant_origin"]["points"][0]["focus_id"], item["weak_points"][0]["focus_id"])
        changed = deepcopy(request)
        changed["focus_points"][0]["point_id"] = "point-2"
        self.assertEqual(self.client.post(self.base + "/variants", json=changed).status_code, 409)
        self.generator.generate.side_effect = lambda data, *, before_review=None: _variant_payload(data)
        self._run_job(response.json()["job_id"])
        variant = self.client.get(f"{self.base}/{response.json()['set_id']}").json()
        self.assertEqual(variant["variant_origin"]["set_id"], item["set_id"])
        self.assertEqual(len(variant["questions"]), 3)
        self.assertEqual(variant["scope"], {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
        for question in variant["questions"]:
            self.assertEqual(set(question["variant"]), {"focus_ids", "scenario"})
            self.assertEqual(question["variant"]["focus_ids"], [item["weak_points"][0]["focus_id"]])
            self.assertIn(question["variant"]["scenario"], question["prompt"])
            self.assertFalse(set(question) & {"rubric", "reference_answer", "correct_option_ids", "sources"})
        self.generator.grade.side_effect = practice_fixtures._independently_graded
        answered = self.client.post(f"{self.base}/{variant['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "比较实际输出与目标值，再依据偏差调节控制量。"} for question in variant["questions"]]})
        self.assertEqual(answered.status_code, 202, answered.text)
        self._run_job(answered.json()["job_id"])
        attempt = self.client.get(f"{self.base}/{variant['id']}/attempts/{answered.json()['attempt_id']}").json()
        self.assertEqual(attempt["scope"], variant["scope"])
        self.assertEqual(len(self.client.get(f"{self.base}/{item['set_id']}").json()["attempts"]), 1)
        self.assertEqual(len(self.client.get(f"{self.base}/{variant['id']}").json()["attempts"]), 1)

    def test_variant_rejects_other_actor_stale_source_and_unsupported_focus_before_job(self):
        self._weak()
        item = self._candidate()
        request = self._variant_request(item)
        invalid = deepcopy(request)
        invalid["focus_points"][0]["point_id"] = "point-2"
        self.assertEqual(self.client.post(self.base + "/variants", json=invalid).status_code, 409)
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2
        self.assertEqual(self.client.post(self.base + "/variants", json=request).status_code, 409)
        self.context = WorkspaceContext("workspace-1", "other-student", "test")
        self.assertEqual(self.client.post(self.base + "/variants", json=request).status_code, 404)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(Job)), 2)

    def test_focus_get_and_timezone_validation_do_not_mutate(self):
        practice, attempt = self._weak()
        response = self.client.get(f"{self.base}/{practice['id']}/review-focus?attempt_id={attempt}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["points"]), 1)
        saved = self._add(self._candidate())
        response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-11-23T09:00:00", "expected_version": 1})
        self.assertEqual(response.status_code, 422)


class RetentionReviewApiTests(unittest.TestCase):
    setUp = ReviewApiTests.setUp
    _submit = ReviewApiTests._submit
    _ready = ReviewApiTests._ready
    _ready_with_types = ReviewApiTests._ready_with_types
    _run_job = ReviewApiTests._run_job
    _weak = ReviewApiTests._weak
    _candidate = ReviewApiTests._candidate
    _add = ReviewApiTests._add

    def _scope(self):
        return {"expected_workspace_id": "workspace-1", "expected_actor_id": "student-1"}

    def _retention_candidates(self, set_id=None):
        response = self.client.get("/api/reviews", params={"view": "retention", "limit": 100,
            **({"set_id": set_id} if set_id else {})})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["items"]

    def _retention_body(self, item, *, due_at="2026-01-02T09:30:00+08:00"):
        return {"set_id": item["set_id"], "question_id": item["question_id"], "attempt_id": item["attempt_id"],
            "purpose": "retention", "due_at": due_at, **self._scope()}

    def _retain(self, item):
        response = self.client.post("/api/reviews", json=self._retention_body(item))
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def _another_attempt(self, practice, *, finish=True, grade=None):
        self.generator.grade.side_effect = grade or practice_fixtures._independently_graded
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "比较实际输出和目标值，再进行反馈调节。"}
                for question in practice["questions"]]})
        self.assertEqual(response.status_code, 202, response.text)
        if finish:
            self._run_job(response.json()["job_id"])
        return response.json()

    def _saved_row(self, saved):
        with self.sessions() as session:
            item = session.get(LearningReviewItem, saved["id"])
            return (item.purpose, item.origin_attempt_id, item.source_version, item.due_at, item.row_version)

    def test_retention_candidates_are_explicit_read_only_and_never_publish_answers(self):
        practice, attempt_id = self._weak()
        before = (self.generator.generate.await_count, self.generator.grade.await_count)
        statements = []
        listener = lambda connection, cursor, statement, parameters, context, many: statements.append(statement)
        event.listen(self.engine, "before_cursor_execute", listener)
        try:
            items = self._retention_candidates(practice["id"])
            self.assertEqual(self.client.get("/api/reviews?view=retention&due=due").json()["total"], 0)
        finally:
            event.remove(self.engine, "before_cursor_execute", listener)
        self.assertEqual(len(items), 2)
        for item in items:
            self.assertEqual(item["purpose"], "retention")
            self.assertEqual(item["assessment_status"], "consolidated")
            self.assertTrue(item["retention_eligible"])
            self.assertFalse(item["schedule_active"])
            self.assertFalse(item["queued"])
            self.assertIsNone(item["origin_attempt_id"])
            self.assertIsNone(item["schedule_source_version"])
            self.assertEqual(item["attempt_id"], attempt_id)
            self.assertFalse(set(item["question"]) & {"reference_answer", "correct_option_ids", "rubric", "sources"})
            self.assertNotIn("answer", item)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        self.assertEqual(before, (self.generator.generate.await_count, self.generator.grade.await_count))
        request = self._retention_body(items[0])
        request.pop("purpose")
        self.assertEqual(self.client.post("/api/reviews", json=request).status_code, 409)
        with self.sessions() as session:
            self.assertEqual(session.scalar(select(func.count()).select_from(LearningReviewItem)), 0)

    def test_retention_requires_explicit_time_owner_and_supported_purpose(self):
        self._weak()
        body = self._retention_body(self._retention_candidates()[0])
        invalid = [dict(body, due_at=None), dict(body, due_at="2026-12-01T09:30:00"),
            dict(body, purpose="automatic"), {key: value for key, value in body.items() if key != "due_at"},
            {key: value for key, value in body.items() if not key.startswith("expected_")},
            {key: value for key, value in body.items() if key != "expected_actor_id"}]
        for request in invalid:
            with self.subTest(request=request):
                response = self.client.post("/api/reviews", json=request)
                self.assertEqual(response.status_code, 422, response.text)
        response = self.client.post("/api/reviews", json=dict(body, expected_actor_id="other-student"))
        self.assertEqual(response.status_code, 403, response.text)
        self.assertNotIn("current", response.text)
        self.assertEqual(self.client.post("/api/reviews", json=body).status_code, 201)

    def test_retention_replay_keeps_database_time_and_version_and_due_filters(self):
        self._weak()
        item = self._retention_candidates()[0]
        saved = self._retain(item)
        self.assertEqual(saved["due_at"], "2026-01-02T01:30:00+00:00")
        self.assertEqual(saved["origin_attempt_id"], item["attempt_id"])
        self.assertEqual(saved["purpose"], "retention")
        self.assertTrue(saved["schedule_active"])
        repeated = self.client.post("/api/reviews", json=self._retention_body(item, due_at="2028-01-01T00:00:00Z"))
        self.assertEqual(repeated.status_code, 201, repeated.text)
        self.assertEqual(repeated.json(), saved)
        due = self.client.get("/api/reviews?due=due").json()["items"]
        self.assertEqual([row["id"] for row in due], [saved["id"]])
        self.assertEqual(due[0]["schedule_source_version"], saved["source_version"])
        future = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
        changed = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": future, "expected_version": 1, **self._scope()})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()["version"], 2)
        self.assertTrue(changed.json()["schedule_active"])
        self.assertEqual(changed.json()["origin_attempt_id"], saved["origin_attempt_id"])
        self.assertEqual(self.client.get("/api/reviews?due=upcoming").json()["total"], 1)
        self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)
        conflict = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1, **self._scope()})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["detail"]["current"], changed.json())

    def test_pending_attempt_pauses_schedule_and_old_post_replay_does_not_restore_it(self):
        practice, original_attempt = self._weak()
        item = self._retention_candidates()[0]
        saved = self._retain(item)
        history = self.client.get(f"{self.base}/{practice['id']}/attempts/{original_attempt}").json()
        newer = self._another_attempt(practice, finish=False)
        row = self._retention_candidates()[0]
        self.assertEqual(row["id"], saved["id"])
        self.assertEqual(row["attempt_id"], newer["attempt_id"])
        self.assertEqual(row["assessment_status"], "pending")
        self.assertFalse(row["schedule_active"])
        self.assertFalse(row["retention_eligible"])
        changed = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2026-01-03T00:00:00Z", "expected_version": 1, **self._scope()})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertFalse(changed.json()["schedule_active"])
        self.assertEqual(changed.json()["origin_attempt_id"], original_attempt)
        replay = self.client.post("/api/reviews", json=self._retention_body(item))
        self.assertEqual(replay.status_code, 201, replay.text)
        self.assertEqual(replay.json(), changed.json())
        rebound = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
            "expected_version": 2, "purpose": "retention", "attempt_id": newer["attempt_id"], **self._scope()})
        self.assertEqual(rebound.status_code, 409, rebound.text)
        self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)
        self.assertEqual(history, self.client.get(f"{self.base}/{practice['id']}/attempts/{original_attempt}").json())

    def test_new_complete_attempt_needs_explicit_baseline_and_fresh_version(self):
        practice, original_attempt = self._weak()
        saved = self._retain(self._retention_candidates()[0])
        history = self.client.get(f"{self.base}/{practice['id']}/attempts/{original_attempt}").json()
        newer = self._another_attempt(practice)
        item = next(row for row in self._retention_candidates() if row["id"] == saved["id"])
        self.assertTrue(item["retention_eligible"])
        self.assertFalse(item["schedule_active"])
        self.assertEqual(item["origin_attempt_id"], original_attempt)
        self.assertEqual(item["attempt_id"], newer["attempt_id"])
        conflict = self.client.post("/api/reviews", json=self._retention_body(item))
        self.assertEqual(conflict.status_code, 409, conflict.text)
        self.assertEqual(conflict.json()["detail"]["code"], "review_version_conflict")
        self.assertEqual(conflict.json()["detail"]["current"]["origin_attempt_id"], original_attempt)
        date_only = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1, **self._scope()})
        self.assertFalse(date_only.json()["schedule_active"])
        request = {"due_at": saved["due_at"], "expected_version": 2, "purpose": "retention",
            "attempt_id": newer["attempt_id"], **self._scope()}
        updated = self.client.patch(f"/api/reviews/{saved['id']}", json=request)
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertTrue(updated.json()["schedule_active"])
        self.assertEqual(updated.json()["origin_attempt_id"], newer["attempt_id"])
        self.assertEqual(updated.json()["version"], 3)
        stale = self.client.patch(f"/api/reviews/{saved['id']}", json=request)
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["detail"]["current"], updated.json())
        self.assertEqual(history, self.client.get(f"{self.base}/{practice['id']}/attempts/{original_attempt}").json())

    def test_converting_remediation_requires_paired_intent_and_does_not_overwrite_history(self):
        practice, original_attempt = self._weak()
        weak = self._candidate()
        saved = self._add(weak)
        self.assertEqual(saved["purpose"], "remediation")
        immediate = self.client.post("/api/reviews", json=self._retention_body(weak))
        self.assertEqual(immediate.status_code, 409, immediate.text)
        self.assertEqual(immediate.json()["detail"]["current"], saved)
        newer = self._another_attempt(practice)
        item = next(row for row in self._retention_candidates() if row["id"] == saved["id"])
        self.assertEqual(item["purpose"], "remediation")
        self.assertTrue(item["retention_eligible"])
        self.assertFalse(item["schedule_active"])
        base = {"due_at": "2026-01-02T00:00:00Z", "expected_version": 1, **self._scope()}
        for request in (dict(base, purpose="retention"), dict(base, attempt_id=newer["attempt_id"]),
                {"due_at": base["due_at"], "expected_version": 1, "purpose": "retention", "attempt_id": newer["attempt_id"]}):
            response = self.client.patch(f"/api/reviews/{saved['id']}", json=request)
            self.assertEqual(response.status_code, 422, response.text)
        changed = self.client.patch(f"/api/reviews/{saved['id']}", json=dict(base, purpose="retention", attempt_id=newer["attempt_id"]))
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()["purpose"], "retention")
        self.assertTrue(changed.json()["schedule_active"])
        self.assertEqual(changed.json()["origin_attempt_id"], newer["attempt_id"])
        self.assertEqual(self.client.get(f"{self.base}/{practice['id']}/attempts/{original_attempt}").json()["answers"][0]["score"], 5)

    def test_retention_to_remediation_is_explicit_and_remediation_keeps_latest_weak_behavior(self):
        practice, _original_attempt = self._weak()
        saved = self._retain(self._retention_candidates()[0])

        def weak_grade(data, *, before_grade=None):
            payload = practice_fixtures._grade_payload(data)
            for answer in payload["answers"]:
                answer["rubric_scores"][0]["earned_points"] = 5
            return practice_fixtures._independently_graded(data, payload)

        newer = self._another_attempt(practice, grade=weak_grade)
        row = next(item for item in self._retention_candidates() if item["id"] == saved["id"])
        self.assertEqual(row["assessment_status"], "weak")
        self.assertFalse(row["schedule_active"])
        request = {"due_at": saved["due_at"], "expected_version": 1, "purpose": "remediation",
            "attempt_id": newer["attempt_id"], **self._scope()}
        converted = self.client.patch(f"/api/reviews/{saved['id']}", json=request)
        self.assertEqual(converted.status_code, 200, converted.text)
        self.assertTrue(converted.json()["schedule_active"])
        self.assertEqual(converted.json()["purpose"], "remediation")
        third = self._another_attempt(practice, grade=weak_grade)
        queued = self.client.get("/api/reviews").json()["items"][0]
        self.assertEqual(queued["attempt_id"], third["attempt_id"])
        self.assertEqual(queued["origin_attempt_id"], newer["attempt_id"])
        self.assertTrue(queued["schedule_active"])
        self.assertTrue(queued["is_due"])

    def test_failed_cancelled_pending_and_stale_sources_are_suspended_not_wrong_answers(self):
        practice, attempt_id = self._weak()
        candidates = self._retention_candidates()
        saved = self._retain(candidates[0])
        with self.sessions() as session:
            job_id = session.get(PracticeAttempt, attempt_id).job_id
        for kind in ("failed", "cancelled", "queued", "running", "retrying", "stale"):
            with self.sessions.begin() as session:
                session.get(Job, job_id).status = "succeeded" if kind == "stale" else kind
                session.get(Video, "video-1").content_version = 2 if kind == "stale" else 1
            with self.subTest(kind=kind):
                row = self._retention_candidates()[0]
                self.assertEqual(row["id"], saved["id"])
                self.assertFalse(row["schedule_active"])
                self.assertFalse(row["retention_eligible"])
                self.assertNotEqual(row["assessment_status"], "weak")
                self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)
                self.assertEqual(self.client.post("/api/reviews", json=self._retention_body(candidates[1])).status_code, 409)

    def test_source_mismatch_unknown_purpose_and_date_only_do_not_silently_restore(self):
        self._weak()
        saved = self._retain(self._retention_candidates()[0])
        for source_version, purpose in ((0, "retention"), (1, "legacy_unknown")):
            with self.sessions.begin() as session:
                item = session.get(LearningReviewItem, saved["id"])
                item.source_version, item.purpose = source_version, purpose
            row = self.client.get("/api/reviews").json()["items"][0]
            self.assertEqual(row["purpose"], purpose)
            self.assertEqual(row["schedule_source_version"], source_version)
            self.assertFalse(row["schedule_active"])
            response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
                "expected_version": row["version"], **self._scope()})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertFalse(response.json()["schedule_active"])
            self.assertEqual(response.json()["purpose"], purpose)
            self.assertEqual(response.json()["source_version"], source_version)

    def test_legacy_and_removed_independent_markers_cannot_grant_retention(self):
        practice, attempt_id = self._weak()
        candidates = self._retention_candidates()
        saved = self._retain(candidates[0])
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeAttempt, attempt_id).result)
        for kind in ("all_legacy", "top_marker", "answer_marker", "missing_trace", "wrong_source"):
            result = deepcopy(original)
            if kind in {"all_legacy", "top_marker"}:
                result["grading_version"] = "practice-grounded-v4"
            for answer in result["answers"]:
                if kind in {"all_legacy", "answer_marker"}:
                    answer.pop("grading_version", None)
                if kind in {"all_legacy", "missing_trace"}:
                    answer.pop("grading_review", None)
                if kind == "wrong_source":
                    answer["grading_review"]["source_version"] = 2
            with self.sessions.begin() as session:
                session.get(PracticeAttempt, attempt_id).result = result
            with self.subTest(kind=kind):
                rows = self._retention_candidates(practice["id"])
                self.assertEqual([row["id"] for row in rows], [saved["id"]])
                self.assertFalse(rows[0]["retention_eligible"])
                self.assertFalse(rows[0]["schedule_active"])
                self.assertEqual(self.client.post("/api/reviews", json=self._retention_body(candidates[1])).status_code, 409)
                if kind == "all_legacy":
                    self.assertEqual(self._candidate()["assessment_status"], "weak")

    def test_complete_result_must_match_exact_unique_saved_submission(self):
        practice, attempt_id = self._weak()
        saved = self._retain(self._retention_candidates()[0])
        with self.sessions() as session:
            original_result = deepcopy(session.get(PracticeAttempt, attempt_id).result)
            original_answers = deepcopy(session.get(PracticeAttempt, attempt_id).answers)
        for kind in ("different_answer", "duplicate_result", "unknown_result", "missing_result", "result_container",
                "unhashable_result_id", "duplicate_submission", "unknown_submission", "missing_submission",
                "different_maximum", "different_type"):
            result, answers = deepcopy(original_result), deepcopy(original_answers)
            if kind == "different_answer":
                result["answers"][0]["answer"] += "这是没有实际提交的内容。"
            elif kind == "duplicate_result":
                result["answers"][1]["question_id"] = result["answers"][0]["question_id"]
            elif kind == "unknown_result":
                result["answers"][0]["question_id"] = str(uuid4())
            elif kind == "missing_result":
                result["answers"].pop()
            elif kind == "result_container":
                result["answers"] = {"invalid": []}
            elif kind == "unhashable_result_id":
                result["answers"][0]["question_id"] = []
            elif kind == "duplicate_submission":
                answers.append(deepcopy(answers[0]))
            elif kind == "unknown_submission":
                answers[0]["question_id"] = str(uuid4())
            elif kind == "missing_submission":
                answers.pop()
            elif kind == "different_maximum":
                result["answers"][0]["max_score"] = 11
            else:
                result["answers"][0]["question_type"] = "single_choice"
            with self.sessions.begin() as session:
                attempt = session.get(PracticeAttempt, attempt_id)
                attempt.result, attempt.answers = result, answers
            with self.subTest(kind=kind):
                row = self.client.get("/api/reviews").json()["items"][0]
                self.assertEqual(row["id"], saved["id"])
                self.assertEqual(row["assessment_status"], "needs_review")
                self.assertFalse(row["retention_eligible"])
                self.assertFalse(row["schedule_active"])
                self.assertEqual(self.client.get("/api/reviews?view=weak").json()["items"], [])
                self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)
                response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1,
                    "purpose": "retention", "attempt_id": attempt_id, **self._scope()})
                self.assertEqual(response.status_code, 409, response.text)

    def test_malformed_rubric_evidence_and_independent_trace_are_fail_closed(self):
        practice, attempt_id = self._weak()
        candidate = self._retention_candidates()[0]
        saved = self._retain(candidate)
        with self.sessions() as session:
            original_questions = deepcopy(session.get(PracticeSet, practice["id"]).questions)
            original_result = deepcopy(session.get(PracticeAttempt, attempt_id).result)
        question_index = next(index for index, question in enumerate(original_questions) if question["id"] == candidate["question_id"])
        for kind in ("duplicate_rubric", "rubric_id_type", "rubric_description", "negative_points", "duplicate_details",
                "quote_type", "unsupported_sources", "invalid_citations", "independent_details", "validated_quote", "source_boolean"):
            questions, result = deepcopy(original_questions), deepcopy(original_result)
            question = questions[question_index]
            answer = next(answer for answer in result["answers"] if answer["question_id"] == candidate["question_id"])
            if kind == "duplicate_rubric":
                question["rubric"].append(deepcopy(question["rubric"][0]))
            elif kind == "rubric_id_type":
                question["rubric"][0]["id"] = []
            elif kind == "rubric_description":
                question["rubric"][0]["description"] = {}
            elif kind == "negative_points":
                question["rubric"][0]["points"] = -10
            elif kind == "duplicate_details":
                answer["rubric_scores"].append(deepcopy(answer["rubric_scores"][0]))
            elif kind == "quote_type":
                answer["rubric_scores"][0]["evidence_quote"] = []
            elif kind == "unsupported_sources":
                answer["rubric_scores"][0]["grounding"]["sources"] = ["invented"]
            elif kind == "invalid_citations":
                answer["citations"] = [{"slots": "not-a-list"}]
            elif kind == "independent_details":
                answer["grading_review"]["independent_judgments"][0]["rubric_scores"] = [{"rubric_id": []}]
            elif kind == "validated_quote":
                answer["grading_review"]["independent_validated_judgment"]["rubric_scores"][0]["evidence_quote"] = "没有提交过的原话"
            else:
                answer["grading_review"]["source_version"] = True
            with self.sessions.begin() as session:
                session.get(PracticeSet, practice["id"]).questions = questions
                session.get(PracticeAttempt, attempt_id).result = result
            with self.subTest(kind=kind):
                response = self.client.get("/api/reviews")
                self.assertEqual(response.status_code, 200, response.text)
                row = response.json()["items"][0]
                self.assertEqual(row["assessment_status"], "needs_review")
                self.assertFalse(row["schedule_active"])
                self.assertFalse(row["retention_eligible"])
                response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1,
                    "purpose": "retention", "attempt_id": attempt_id, **self._scope()})
                self.assertEqual(response.status_code, 409, response.text)

    def test_mutation_uses_current_parent_practice_review_latest_reads_and_nowait_jobs(self):
        self._weak()
        saved = self._retain(self._retention_candidates()[0])
        statements = []

        def observe(state):
            statement = state.statement
            lock = getattr(statement, "_for_update_arg", None)
            if lock is not None:
                statements.append((str(statement.compile(dialect=mysql.dialect())),
                    state.execution_options.get("populate_existing", False), lock.nowait))

        event.listen(self.sessions.class_, "do_orm_execute", observe)
        try:
            response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1,
                "purpose": "retention", "attempt_id": saved["origin_attempt_id"], **self._scope()})
        finally:
            event.remove(self.sessions.class_, "do_orm_execute", observe)
        self.assertEqual(response.status_code, 200, response.text)
        positions = {table: next(index for index, (statement, _fresh, _nowait) in enumerate(statements)
            if f"FROM {table} " in statement.replace("\n", " "))
            for table in ("workspaces", "series", "videos", "practice_sets", "learning_review_items", "practice_attempts")}
        self.assertEqual(list(positions.values()), sorted(positions.values()))
        for statement, fresh, nowait in statements:
            if "FROM jobs " in statement.replace("\n", " "):
                self.assertTrue(nowait, statement)
                self.assertIn("FOR UPDATE NOWAIT", statement)
                self.assertIn("jobs.status =", statement)
            if "FROM practice_attempts " in statement.replace("\n", " "):
                self.assertTrue(fresh, statement)

    def test_lock_conflicts_rollback_instead_of_rebinding_or_overwriting_history(self):
        practice, attempt_id = self._weak()
        saved = self._retain(self._retention_candidates()[0])
        original_row = self._saved_row(saved)
        original_history = self.client.get(f"{self.base}/{practice['id']}/attempts/{attempt_id}").json()
        for code in (3572, 1205, 1213):
            error = OperationalError("SELECT terminal job", {}, Exception(code, "lock conflict"))
            with self.subTest(code=code), patch.object(self.reviews, "_current_job", side_effect=error):
                response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": "2028-01-01T00:00:00Z",
                    "expected_version": 1, **self._scope()})
                self.assertEqual(response.status_code, 409, response.text)
            self.assertEqual(self._saved_row(saved), original_row)
        self.assertEqual(original_history, self.client.get(f"{self.base}/{practice['id']}/attempts/{attempt_id}").json())

    def test_job_payload_and_ownership_guards_prevent_retention_enrollment(self):
        practice, attempt_id = self._weak()
        candidates = self._retention_candidates()
        saved = self._retain(candidates[0])
        with self.sessions() as session:
            attempt_job_id = session.get(PracticeAttempt, attempt_id).job_id
            generation_job_id = session.get(PracticeSet, practice["id"]).job_id
            attempt_payload = deepcopy(session.get(Job, attempt_job_id).request_payload)
            generation_payload = deepcopy(session.get(Job, generation_job_id).request_payload)
        for kind in ("attempt_payload", "attempt_actor", "attempt_operation", "attempt_resource", "generation_payload", "generation_actor"):
            with self.sessions.begin() as session:
                attempt_job, generation_job = session.get(Job, attempt_job_id), session.get(Job, generation_job_id)
                attempt_job.request_payload, generation_job.request_payload = deepcopy(attempt_payload), deepcopy(generation_payload)
                attempt_job.actor_id = generation_job.actor_id = "student-1"
                attempt_job.operation, attempt_job.resource_id = "grade_video_practice", "video-1"
                if kind == "attempt_payload":
                    attempt_job.request_payload = dict(attempt_payload, attempt_id=str(uuid4()))
                elif kind == "attempt_actor":
                    attempt_job.actor_id = "other-student"
                elif kind == "attempt_operation":
                    attempt_job.operation = "generate_video_practice"
                elif kind == "attempt_resource":
                    attempt_job.resource_id = "other-video"
                elif kind == "generation_payload":
                    generation_job.request_payload = dict(generation_payload, set_id=str(uuid4()))
                else:
                    generation_job.actor_id = "other-student"
            with self.subTest(kind=kind):
                response = self.client.post("/api/reviews", json=self._retention_body(candidates[1]))
                self.assertEqual(response.status_code, 409, response.text)
                response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
                    "expected_version": 1, "purpose": "retention", "attempt_id": attempt_id, **self._scope()})
                self.assertEqual(response.status_code, 409, response.text)
                self.assertEqual(self.client.get("/api/reviews?due=due").json()["total"], 0)

    def test_unpublished_and_deleted_parents_hide_and_block_all_retention_operations(self):
        self._weak()
        candidate = self._retention_candidates()[0]
        saved = self._retain(candidate)
        before = self._saved_row(saved)
        for kind in ("unpublished", "series_deleted", "video_deleted", "workspace_deleted"):
            with self.sessions.begin() as session:
                series, video, workspace = session.get(Series, "series-1"), session.get(Video, "video-1"), session.get(Workspace, "workspace-1")
                series.import_published, series.deleted_at, video.deleted_at, workspace.deleted_at = True, None, None, None
                if kind == "unpublished":
                    series.import_published = False
                elif kind == "series_deleted":
                    series.deleted_at = datetime.now(timezone.utc)
                elif kind == "video_deleted":
                    video.deleted_at = datetime.now(timezone.utc)
                else:
                    workspace.deleted_at = datetime.now(timezone.utc)
            with self.subTest(kind=kind):
                self.assertEqual(self.client.get("/api/reviews").json()["items"], [])
                self.assertEqual(self._retention_candidates(), [])
                self.assertEqual(self.client.post("/api/reviews", json=self._retention_body(candidate)).status_code, 404)
                self.assertEqual(self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
                    "expected_version": 1, **self._scope()}).status_code, 404)
                self.assertEqual(self.client.delete(f"/api/reviews/{saved['id']}?expected_version=1").status_code, 404)
                self.assertEqual(self._saved_row(saved), before)

    def test_choice_retention_uses_verified_answer_key_without_model_grading(self):
        _submitted, practice = self._ready_with_types(["single_choice", "multiple_choice"])
        answers = [{"question_id": question["id"], "answer": "A" if question["type"] == "single_choice" else "C,A"}
            for question in practice["questions"]]
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()), "answers": answers})
        self.assertEqual(response.status_code, 202, response.text)
        self._run_job(response.json()["job_id"])
        candidates = self._retention_candidates()
        self.assertEqual(len(candidates), 3)
        self.assertTrue(all(item["retention_eligible"] for item in candidates))
        self.assertTrue(self._retain(candidates[0])["schedule_active"])
        self.generator.grade.assert_not_awaited()
        for item in candidates:
            self.assertNotIn("correct_option_ids", item["question"])
            self.assertTrue(all(set(option) == {"id", "text"} for option in item["question"]["options"]))

    def test_malformed_question_arrays_are_safe_and_never_authorize_enrollment(self):
        practice, attempt_id = self._weak()
        candidate = self._retention_candidates()[0]
        saved = self._retain(candidate)
        with self.sessions() as session:
            original = deepcopy(session.get(PracticeSet, practice["id"]).questions)
        bad_identifier = deepcopy(original[0])
        bad_identifier["id"] = []
        for questions in (None, {}, [None], [bad_identifier], [original[0], deepcopy(original[0])]):
            with self.sessions.begin() as session:
                session.get(PracticeSet, practice["id"]).questions = questions
            with self.subTest(questions=questions):
                self.assertEqual(self.client.get("/api/reviews").json()["items"], [])
                self.assertEqual(self._retention_candidates(), [])
                self.assertEqual(self.client.post("/api/reviews", json=self._retention_body(candidate)).status_code, 404)
                response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"],
                    "expected_version": 1, "purpose": "retention", "attempt_id": attempt_id, **self._scope()})
                self.assertEqual(response.status_code, 409, response.text)

    def test_citations_are_public_whitelisted_and_bound_to_the_owned_video(self):
        _practice, attempt_id = self._weak()
        candidate = self._retention_candidates()[0]
        saved = self._retain(candidate)
        with self.sessions.begin() as session:
            attempt = session.get(PracticeAttempt, attempt_id)
            result = deepcopy(attempt.result)
            answer = next(answer for answer in result["answers"] if answer["question_id"] == candidate["question_id"])
            answer["citations"][0]["reference_answer"] = "SECRET_REFERENCE"
            answer["citations"][0]["slots"][0]["correct_option_ids"] = ["SECRET_KEY"]
            attempt.result = result
        response = self.client.get("/api/reviews?view=retention")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertNotIn("SECRET_REFERENCE", response.text)
        self.assertNotIn("SECRET_KEY", response.text)
        self.assertTrue(next(row for row in response.json()["items"] if row["id"] == saved["id"])["schedule_active"])
        with self.sessions.begin() as session:
            attempt = session.get(PracticeAttempt, attempt_id)
            result = deepcopy(attempt.result)
            answer = next(answer for answer in result["answers"] if answer["question_id"] == candidate["question_id"])
            answer["citations"][0]["slots"][0]["video_id"] = "other-video"
            attempt.result = result
        row = self.client.get("/api/reviews").json()["items"][0]
        self.assertFalse(row["schedule_active"])
        self.assertFalse(row["retention_eligible"])
        self.assertEqual(row["assessment_status"], "needs_review")
        self.assertEqual(row["citations"], [])

    def test_set_filters_and_account_boundaries_never_expose_foreign_conflicts(self):
        first_practice, _attempt_id = self._weak()
        first = self._retention_candidates(first_practice["id"])[0]
        saved = self._retain(first)
        second_practice, _second_attempt = self._weak()
        filtered = self._retention_candidates(second_practice["id"])
        self.assertEqual(len(filtered), 2)
        self.assertEqual({item["set_id"] for item in filtered}, {second_practice["id"]})
        self.assertEqual(self._retention_candidates(str(uuid4())), [])
        self.assertEqual(self.client.get("/api/reviews?view=retention&set_id=invalid").status_code, 422)
        self.context = WorkspaceContext("workspace-1", "other-student", "test")
        self.assertEqual(self._retention_candidates(first_practice["id"]), [])
        body = dict(self._retention_body(first), expected_actor_id="other-student")
        response = self.client.post("/api/reviews", json=body)
        self.assertEqual(response.status_code, 404, response.text)
        response = self.client.patch(f"/api/reviews/{saved['id']}", json={"due_at": saved["due_at"], "expected_version": 1,
            "purpose": "retention", "attempt_id": first["attempt_id"], "expected_workspace_id": "workspace-1", "expected_actor_id": "other-student"})
        self.assertEqual(response.status_code, 404, response.text)
        self.assertNotIn("current", response.text)
        self.assertNotIn(saved["origin_attempt_id"], response.text)


@unittest.skipUnless((Path(__file__).parents[1] / ".cache/quality-tests/cookie-retention-20261122/backend/retention-mysql-contract.py").is_file(),
    "The local clone-rehearsal artifact is not shipped with the repository.")
class RetentionCloneGuardTests(unittest.TestCase):
    def _module(self):
        path = Path(__file__).parents[1] / ".cache/quality-tests/cookie-retention-20261122/backend/retention-mysql-contract.py"
        specification = importlib.util.spec_from_file_location("retention_mysql_contract_fixture", path)
        module = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(module)
        return module

    def _engine(self, **changes):
        fields = {"drivername": "mysql+pymysql", "username": "vsummary_app", "password": "synthetic-not-a-real-credential",
            "host": "127.0.0.1", "port": 49221, "database": "vsummary", **changes}
        return SimpleNamespace(url=URL.create(**fields), connect=Mock(side_effect=AssertionError("No database connection is authorized by this fixture.")))

    def test_import_has_no_engine_credential_runtime_or_model_side_effects(self):
        with patch("sqlalchemy.create_engine", side_effect=AssertionError("No engine creation on import.")), \
                patch("backend.local.persistence.local_credentials.load_local_mysql_password", side_effect=AssertionError("No DPAPI read on import.")):
            module = self._module()
        self.assertTrue(callable(module.run_mysql_retention_contract))

    def test_wrong_url_or_source_port_stops_before_any_connection(self):
        module = self._module()
        target = Path(__file__).parents[1] / ".cache/quality-tests/cookie-retention-20261122/backend/unused/data/mysql/data"
        engines = [(self._engine(), 49221), (self._engine(host="localhost"), 39656),
            (self._engine(username="root"), 39656), (self._engine(database="another"), 39656),
            (self._engine(port=49222), 39656), (self._engine(drivername="mysql+mysqlconnector"), 39656)]
        for engine, source_port in engines:
            with self.subTest(url=engine.url.render_as_string(hide_password=True), source_port=source_port):
                result = module.run_mysql_retention_contract(engine, target, 49221, source_port)
                self.assertEqual(result["state"], "failed")
                self.assertEqual(result["source_business_sql_writes"], 0)
                self.assertNotIn("synthetic-not-a-real-credential", json.dumps(result))
                engine.connect.assert_not_called()

    def test_c_drive_and_actual_source_data_are_forbidden_before_any_connection(self):
        module = self._module()
        for target in (Path("C:/cookie-clone/mysql/data"), module.SOURCE_DATA_DIRECTORY,
                module.SOURCE_DATA_DIRECTORY / "nested/mysql/data"):
            engine = self._engine()
            result = module.run_mysql_retention_contract(engine, target, 49221, 39656)
            self.assertEqual(result["state"], "failed")
            self.assertEqual(result["failure"]["type"], "CloneContractError")
            engine.connect.assert_not_called()

    def test_explicit_d_directory_does_not_depend_on_an_inferred_quality_root(self):
        module = self._module()
        root = Path(__file__).parents[1] / ".cache/quality-tests/cookie-retention-20261122/backend"
        with tempfile.TemporaryDirectory(prefix="retention-owned-target-", dir=root) as directory:
            target = Path(directory) / "data/mysql/data"
            target.mkdir(parents=True)
            engine = self._engine()
            self.assertEqual(module._validate_target(engine, target, 49221, 39656), target.resolve())
            engine.connect.assert_not_called()

    def test_server_identity_and_revision_checks_use_only_selects(self):
        module = self._module()
        root = Path(__file__).parents[1] / ".cache/quality-tests/cookie-retention-20261122/backend"
        with tempfile.TemporaryDirectory(prefix="retention-identity-", dir=root) as directory:
            target = Path(directory) / "data/mysql/data"
            target.mkdir(parents=True)
            for kind in ("port", "schema", "isolation", "scheduler"):
                identity = {"data_directory": str(target), "port": 49221, "isolation": "REPEATABLE-READ", "scheduler": "OFF"}
                revisions = [module.SCHEMA]
                if kind == "port":
                    identity["port"] = 39656
                elif kind == "schema":
                    revisions = ["0028_reader_preferences"]
                elif kind == "isolation":
                    identity["isolation"] = "READ-COMMITTED"
                else:
                    identity["scheduler"] = "ON"
                connection = MagicMock()
                connection.__enter__.return_value = connection
                first = SimpleNamespace(mappings=lambda: SimpleNamespace(one=lambda: identity))
                second = SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: revisions))
                connection.execute.side_effect = [first, second]
                engine = SimpleNamespace(connect=Mock(return_value=connection))
                with self.subTest(kind=kind), self.assertRaises(module.CloneContractError):
                    module._verify_identity(engine, target, 49221, module.time.monotonic() + 5)
                self.assertTrue(all(str(call.args[0]).lstrip().upper().startswith("SELECT") for call in connection.execute.call_args_list))

    def test_synthetic_fixture_keeps_full_source_and_exact_v5_submission_binding(self):
        module = self._module()
        first, second = module._make_fixture(), module._make_fixture()
        self.assertTrue(first["actor_id"].startswith("cookie-retention-fixture:"))
        self.assertNotEqual(first["workspace_id"], second["workspace_id"])
        self.assertNotEqual(first["set_id"], second["set_id"])
        self.assertEqual(first["source"]["segments"][0]["text"], practice_fixtures.SOURCE_TEXT)
        answers, result = module._grade_data(first, "比较实际输出与目标值，通过反馈调节。")
        self.assertEqual(result["grading_version"], "practice-grounded-v5-independent")
        self.assertFalse(result["needs_review"])
        self.assertTrue(all(answer["grading_review"]["source_version"] == 1 for answer in result["answers"]))
        self.assertIsNotNone(module.transport_fixtures)
        self.assertEqual(first["job_ids"], [])
        self.assertEqual(first["attempt_ids"], [])


class VariantQualityTests(unittest.TestCase):
    def setUp(self):
        self.data = {"options": {"question_count": 3, "difficulty": "intermediate", "question_types": ["short_answer"],
            "variant_origin": {"set_id": str(uuid4()), "attempt_id": str(uuid4()), "points": [{"focus_id": f"{uuid4()}:point-1",
                "original_prompt": "请解释负反馈如何帮助系统保持稳定。"}]}},
            "source": {"title": "控制课", "series_id": "series", "video_id": "video", "source_version": 1,
                "segments": [{"id": "source-1", "start_seconds": 0, "end_seconds": 60, "text": practice_fixtures.SOURCE_TEXT}]}}
        self.payload = _variant_payload(self.data)

    def test_focus_contract_rejects_empty_duplicate_and_new_time_range(self):
        origin = {"request_id": uuid4(), "origin_set_id": uuid4(), "origin_attempt_id": uuid4(),
            "focus_points": [{"question_id": uuid4(), "point_id": "point-1"}]}
        for change in ({"focus_points": []}, {"focus_points": origin["focus_points"] * 2}, {"start_seconds": 1}, {"focus_points": origin["focus_points"] * 4}):
            with self.subTest(change=change), self.assertRaises(ValidationError):
                PracticeVariantRequest(**{**origin, **change})

    def test_variant_validation_rejects_paraphrase_missing_focus_and_unstated_scenario(self):
        validate_questions(self.payload, self.data)
        for kind in ("paraphrase", "missing", "unknown", "scenario"):
            payload = deepcopy(self.payload)
            if kind == "paraphrase":
                payload["questions"][0]["prompt"] = "请解释负反馈如何帮助系统保持平稳。"
                payload["questions"][0]["variant"]["scenario"] = "负反馈如何帮助系统"
            elif kind == "missing":
                payload["questions"][0].pop("variant")
            elif kind == "unknown":
                payload["questions"][0]["variant"]["focus_ids"] = ["another-focus"]
            else:
                payload["questions"][0]["variant"]["scenario"] = "题面未给定的另外一种情景。"
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                validate_questions(payload, self.data)

    def test_independent_variant_review_rejects_superficial_or_off_target_changes(self):
        questions = GeneratedPractice.model_validate(self.payload).questions
        review = _variant_review(self.payload, self.data)
        validate_variant_review(review, questions, self.data["source"], self.data["options"]["variant_origin"])
        for flag in ("not_paraphrase", "targets_selected_weakness", "substantive_scenario_change"):
            invalid = deepcopy(review)
            invalid["questions"][0][flag] = False
            with self.subTest(flag=flag), self.assertRaises(ValueError):
                validate_variant_review(invalid, questions, self.data["source"], self.data["options"]["variant_origin"])

    def test_generator_keeps_normal_quality_review_and_adds_independent_transfer_review(self):
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        generator._complete = AsyncMock(side_effect=[self.payload, _short_review(self.payload, self.data), _variant_review(self.payload, self.data)])
        with patch.object(generator, "_settings", return_value=SimpleNamespace(agent_context=SimpleNamespace(window_tokens=200000, reserved_output_tokens=20000))):
            generated = asyncio.run(generator.generate(self.data))
        self.assertEqual(generated, self.payload)
        self.assertEqual(generator._complete.await_count, 3)
        for call in generator._complete.await_args_list:
            self.assertEqual(call.args[1]["source"], self.data["source"])

    def test_rejected_transfer_review_never_publishes_questions(self):
        review = _variant_review(self.payload, self.data)
        review["questions"][0]["substantive_scenario_change"] = False
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        generation_calls = 0

        async def complete(instructions, payload, response_model, **options):
            nonlocal generation_calls
            if instructions.startswith(generator_module.GENERATION_INSTRUCTIONS):
                generation_calls += 1
                return deepcopy(self.payload)
            if instructions == generator_module.SHORT_ANSWER_REVIEW_INSTRUCTIONS:
                return _short_review(self.payload, self.data)
            if instructions == generator_module.VARIANT_REVIEW_INSTRUCTIONS:
                return deepcopy(review)
            self.fail(f"Unexpected generation instruction: {instructions}")

        generator._complete = AsyncMock(side_effect=complete)
        repository = Mock()
        repository.execution_data.return_value = {
            **self.data, "questions": [], "stale": False, "source_version": 1}
        service = PracticeService(repository, generator)
        with patch.object(generator, "_settings", return_value=SimpleNamespace(agent_context=SimpleNamespace(window_tokens=200000, reserved_output_tokens=20000))):
            with self.assertRaises(UserVisibleError) as raised:
                asyncio.run(service.generate("synthetic-owned-claim", Mock()))
        self.assertEqual(raised.exception.code, "practice_variant_review_rejected")
        self.assertEqual(generation_calls, 2)
        self.assertTrue(any(generator_module.REPAIR_GENERATION_INSTRUCTIONS in call.args[0]
            for call in generator._complete.await_args_list))
        repository.save_questions.assert_not_called()


class ReviewMigrationTests(unittest.TestCase):
    def test_review_migration_matches_metadata_without_touching_a_business_database(self):
        path = Path(__file__).parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0026_learning_review.py"
        specification = importlib.util.spec_from_file_location("review_migration", path)
        migration = importlib.util.module_from_spec(specification)
        specification.loader.exec_module(migration)
        self.assertEqual(migration.down_revision, "0025_learning_progress")
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with engine.begin() as connection:
            LearningReviewItem.__table__.drop(connection)
            with Operations.context(MigrationContext.configure(connection)):
                migration.upgrade()
            schema = inspect(connection)
            self.assertEqual({column["name"] for column in schema.get_columns("learning_review_items")},
                {column.name for column in LearningReviewItem.__table__.columns} - {"purpose"})
            self.assertIn("ix_learning_review_due", {index["name"] for index in schema.get_indexes("learning_review_items")})
            with Operations.context(MigrationContext.configure(connection)):
                migration.downgrade()
            self.assertFalse(inspect(connection).has_table("learning_review_items"))
            self.assertTrue(inspect(connection).has_table("practice_attempts"))

    def test_retention_migration_preserves_old_projection_keys_dates_baselines_and_versions(self):
        directory = Path(__file__).parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions"
        migrations = []
        for filename in ("0026_learning_review.py", "0029_review_retention.py"):
            specification = importlib.util.spec_from_file_location(filename.replace(".py", ""), directory / filename)
            migration = importlib.util.module_from_spec(specification)
            specification.loader.exec_module(migration)
            migrations.append(migration)
        original_migration, retention_migration = migrations
        self.assertEqual(retention_migration.revision, "0029_review_retention")
        self.assertEqual(retention_migration.down_revision, "0028_reader_preferences")
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        with engine.begin() as connection:
            LearningReviewItem.__table__.drop(connection)
            with Operations.context(MigrationContext.configure(connection)):
                original_migration.upgrade()
            columns = [column["name"] for column in inspect(connection).get_columns("learning_review_items")]
            insert = text("INSERT INTO learning_review_items (id, workspace_id, actor_id, set_id, question_id, origin_attempt_id, "
                "source_version, due_at, row_version, created_at, updated_at) VALUES (:id, :workspace_id, :actor_id, :set_id, "
                ":question_id, :origin_attempt_id, :source_version, :due_at, :row_version, :created_at, :updated_at)")
            for index in range(2):
                connection.execute(insert, {"id": str(uuid4()), "workspace_id": "workspace-1", "actor_id": "student-1",
                    "set_id": str(uuid4()), "question_id": str(uuid4()), "origin_attempt_id": str(uuid4()), "source_version": index + 1,
                    "due_at": "2026-11-01 01:02:03", "row_version": index + 7,
                    "created_at": "2026-10-01 11:12:13", "updated_at": "2026-10-02 14:15:16"})
            projection = text(f"SELECT {', '.join(columns)} FROM learning_review_items ORDER BY id")
            before = [tuple(row) for row in connection.execute(projection)]
            before_hash = hashlib.sha256(json.dumps(before, ensure_ascii=False).encode("utf-8")).hexdigest()
            primary_keys = hashlib.sha256(json.dumps([row[0] for row in before]).encode("utf-8")).hexdigest()
            old_indexes = inspect(connection).get_indexes("learning_review_items")
            old_uniques = inspect(connection).get_unique_constraints("learning_review_items")
            with Operations.context(MigrationContext.configure(connection)):
                retention_migration.upgrade()
            after = [tuple(row) for row in connection.execute(projection)]
            self.assertEqual(hashlib.sha256(json.dumps(after, ensure_ascii=False).encode("utf-8")).hexdigest(), before_hash)
            self.assertEqual(hashlib.sha256(json.dumps([row[0] for row in after]).encode("utf-8")).hexdigest(), primary_keys)
            self.assertEqual(after, before)
            self.assertEqual(inspect(connection).get_indexes("learning_review_items"), old_indexes)
            self.assertEqual(inspect(connection).get_unique_constraints("learning_review_items"), old_uniques)
            self.assertEqual(connection.execute(text("SELECT DISTINCT purpose FROM learning_review_items")).scalars().all(), ["remediation"])
            schema = inspect(connection)
            self.assertEqual({column["name"] for column in schema.get_columns("learning_review_items")},
                {column.name for column in LearningReviewItem.__table__.columns})
            purpose = next(column for column in schema.get_columns("learning_review_items") if column["name"] == "purpose")
            self.assertFalse(purpose["nullable"])
            self.assertEqual(purpose["type"].length, 16)
            self.assertIn("remediation", purpose["default"])
            with Operations.context(MigrationContext.configure(connection)), self.assertRaises(RuntimeError):
                retention_migration.downgrade()
            self.assertEqual([tuple(row) for row in connection.execute(projection)], before)
            self.assertTrue(inspect(connection).has_table("practice_attempts"))
