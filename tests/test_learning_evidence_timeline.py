"""Learning evidence is aggregated from saved records, never inferred or scored."""

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import unittest
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, update
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.learning_evidence import router
from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.learning_evidence_repository import SqlLearningEvidenceRepository
from backend.video_summary.infrastructure.persistence.learning_progress_models import LearningProgress
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.learning_evidence.contracts import LearningEvidenceCursorInvalid, LearningEvidenceQuery, LearningEvidenceScopeChanged
from backend.video_summary.learning_evidence.cursor import EvidenceCursorPosition, LearningEvidenceCursorCodec
from backend.video_summary.learning_evidence.service import LearningEvidenceService


BASE = datetime(2026, 12, 1, 8, 0, 0, tzinfo=timezone.utc)
NOW = datetime(2026, 12, 2, 8, 0, 0, tzinfo=timezone.utc)
QUOTE = "比较实际输出与目标值"
ANSWER = f"PRIVATE_STUDENT_ANSWER {QUOTE}，再根据偏差调节。"
PRIVATE_REFERENCE = "PRIVATE_REFERENCE_ANSWER_SHOULD_NOT_LEAK"


def citation(start, end, quote=QUOTE):
    return {"id": "1", "label": f"原字幕 {start:.1f} 秒", "source_type": "transcript", "search_scope": "video",
        "slots": [{"slot": 1, "target_type": "video", "series_id": "series-1", "video_id": "video-1",
            "video_title": "控制课程", "start_seconds": start, "end_seconds": end, "text": quote}]}


def question(identifier, start, end, objective, *, quote=QUOTE, variant_focus=None, kind="short_answer"):
    options = [] if kind == "short_answer" else [
        {"id": "A", "text": "比较实际输出与目标值", "explanation": "负反馈的基本比较步骤。"},
        {"id": "B", "text": "只记录输出，不设置目标", "explanation": "缺少比较对象。"},
        {"id": "C", "text": "忽略测量值直接调节", "explanation": "没有可比较的实际状态。"}]
    item = {"id": identifier, "type": kind, "prompt": f"请说明 {identifier} 对应的闭环控制步骤。",
        "learning_objective": objective, "max_score": 10, "reference_answer": PRIVATE_REFERENCE,
        "rubric": [{"id": "point-1", "points": 10, "description": "说明比较与调节的关系", "citation_ids": ["1"]}],
        "options": options, "correct_option_ids": ["A"] if kind != "short_answer" else [],
        "citations": [citation(start, end, quote)]}
    if variant_focus is not None:
        item["variant"] = {"focus_ids": [variant_focus], "scenario": "温控装置缺少目标值，需要诊断。",
            "reasoning_task": "说明缺少的比较条件及其影响。",
            "scenario_changes": ["从解释概念改为诊断给定情景中的缺失环节。"]}
    return item


def grade_result(questions, answers, *, status="consolidated", source_version=1):
    rows = []
    for item in questions:
        answer = answers[item["id"]]
        if item["type"] == "short_answer":
            earned = 5 if status == "weak" else 10
            row = {"question_id": item["id"], "question_type": "short_answer", "answer": answer,
                "score": earned, "max_score": 10, "needs_review": status == "needs_review",
                "assessment_status": "graded", "confidence": 0.5 if status == "needs_review" else 0.9,
                "citations": item["citations"],
                "rubric_scores": [{"rubric_id": "point-1", "earned_points": earned, "needs_review": False,
                    "evidence_quote": QUOTE,
                    "grounding": {"assessment": "supported", "reason": "原文给出比较与调节规则。",
                        "sources": [{"segment_id": "segment-1", "quote": QUOTE}],
                        "citations": [{"slots": [{"text": QUOTE}]}], "given_assumptions": []}}]}
        else:
            row = {"question_id": item["id"], "question_type": item["type"], "answer": answer,
                "score": 10, "max_score": 10, "needs_review": False, "grading_method": "answer_key",
                "selected_option_ids": [answer], "correct_option_ids": ["A"], "citations": item["citations"],
                "rubric_scores": []}
        rows.append(row)
    return {"score": sum(row["score"] for row in rows), "max_score": sum(row["max_score"] for row in rows),
        "needs_review": any(row["needs_review"] for row in rows), "grading_version": "fixture-v4",
        "source_version": source_version, "answers": rows}


class EvidenceCursorTests(unittest.TestCase):
    def setUp(self):
        self.now = NOW
        self.context = WorkspaceContext("workspace-1", "student-1", "cursor-test")
        self.codec = LearningEvidenceCursorCodec(key=bytes(range(32)), key_id="evidence-test-key", clock=lambda: self.now)
        self.fence = EvidenceCursorPosition(BASE, "kt_" + "a" * 24)
        self.last = EvidenceCursorPosition(BASE - timedelta(microseconds=1), "kt_" + "b" * 24)
        self.filters = LearningEvidenceQuery(expected_workspace_id="workspace-1",
            expected_actor_id="student-1", state="read", series_id="series-1").cursor_filters()

    def token(self):
        return self.codec.encode(context=self.context, filters=self.filters, fence=self.fence, last=self.last)

    def test_roundtrip_and_owner_filter_binding(self):
        decoded = self.codec.decode(self.token(), context=self.context, filters=self.filters)
        self.assertEqual(decoded.fence, self.fence)
        self.assertEqual(decoded.last, self.last)
        self.assertEqual(LearningEvidenceQuery(expected_workspace_id="workspace-1", expected_actor_id="student-1",
            state="read", series_id="series-1", limit=1).cursor_filters(),
            LearningEvidenceQuery(expected_workspace_id="workspace-1", expected_actor_id="student-1",
                state="read", series_id="series-1", limit=50).cursor_filters())
        for context in (WorkspaceContext("workspace-2", "student-1", "x"),
                WorkspaceContext("workspace-1", "student-2", "x")):
            with self.subTest(context=context):
                with self.assertRaises(LearningEvidenceCursorInvalid):
                    self.codec.decode(self.token(), context=context, filters=self.filters)
        for changes in ({"state": "explained_once"}, {"series_id": "series-2"},
                {"created_from": "2026-12-01T00:00:00Z"}):
            with self.subTest(changes=changes):
                filters = LearningEvidenceQuery(expected_workspace_id="workspace-1",
                    expected_actor_id="student-1", **{"state": "read", "series_id": "series-1", **changes}).cursor_filters()
                with self.assertRaises(LearningEvidenceCursorInvalid):
                    self.codec.decode(self.token(), context=self.context, filters=filters)

    def test_tampering_and_expiry_are_rejected(self):
        token = self.token()
        body, signature = token.split(".")
        with self.assertRaises(LearningEvidenceCursorInvalid):
            self.codec.decode(body + "." + ("0" if signature[-1] != "0" else "1") * 64, context=self.context, filters=self.filters)
        self.now = NOW + timedelta(minutes=30)
        with self.assertRaises(LearningEvidenceCursorInvalid):
            self.codec.decode(token, context=self.context, filters=self.filters)


class LearningEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace-1", owner_scope_id="test", title="测试"))
            session.flush()
            session.add(Series(id="series-1", workspace_id="workspace-1", title="控制课程", position=0))
            session.flush()
            session.add(Video(id="video-1", series_id="series-1", title="闭环控制", source_kind="video",
                content_version=1, duration_ms=3_600_000))
        self.context = WorkspaceContext("workspace-1", "student-1", "request-1")
        self.now = NOW
        self.codec = LearningEvidenceCursorCodec(key=bytes(range(32)), key_id="repo-test-key", clock=lambda: self.now)
        self.repository = SqlLearningEvidenceRepository(self.sessions, workspace_id="workspace-1", cursor=self.codec)
        self.service = LearningEvidenceService(self.repository)
        self.sequence = 0

    def identifier(self):
        self.sequence += 1
        return str(uuid4())

    def _query(self, **changes):
        return LearningEvidenceQuery(expected_workspace_id="workspace-1", expected_actor_id="student-1", **changes)

    def _timeline(self, **changes):
        return self.repository.timeline(self.context, self._query(**changes))

    def _add_set(self, questions, *, series_id="series-1", video_id="video-1", source_version=1, created_at=BASE,
                 options=None, actor_id="student-1", status="succeeded", deleted_at=None):
        set_id, job_id = self.identifier(), new_ulid()
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id="workspace-1", actor_id=actor_id, resource_type="video",
                resource_id=video_id, operation="generate_video_practice", status=status,
                request_payload={"series_id": series_id, "video_id": video_id, "set_id": set_id}))
            session.flush()
            session.add(PracticeSet(id=set_id, workspace_id="workspace-1", actor_id=actor_id, series_id=series_id,
                video_id=video_id, request_id=self.identifier(), request_hash="fixture-generation", job_id=job_id,
                title="练习", source_version=source_version, source_snapshot={},
                options=options or {"question_count": len(questions)}, questions=questions, created_at=created_at,
                deleted_at=deleted_at))
        return {"set_id": set_id, "job_id": job_id, "questions": questions, "series_id": series_id,
            "video_id": video_id, "source_version": source_version}

    def _add_attempt(self, practice, *, status="consolidated", answers=None, created_at=BASE,
                     source_version=None, job_status="succeeded", actor_id="student-1"):
        attempt_id, job_id = self.identifier(), new_ulid()
        answers = answers or {item["id"]: ANSWER for item in practice["questions"]}
        result = grade_result(practice["questions"], answers, status=status,
            source_version=source_version if source_version is not None else practice["source_version"])
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id="workspace-1", actor_id=actor_id, resource_type="video",
                resource_id=practice["video_id"], operation="grade_video_practice", status=job_status,
                request_payload={"series_id": practice["series_id"], "video_id": practice["video_id"],
                    "set_id": practice["set_id"], "attempt_id": attempt_id}))
            session.flush()
            session.add(PracticeAttempt(id=attempt_id, set_id=practice["set_id"], workspace_id="workspace-1",
                actor_id=actor_id, request_id=self.identifier(), request_hash="fixture-attempt", job_id=job_id,
                answers=[{"question_id": key, "answer": value} for key, value in answers.items()],
                result=result, created_at=created_at))
        return attempt_id

    def _add_issue(self, practice, question_id, *, attempt_id=None, state="pending", created_at=BASE,
                   source_version=None, target="grading"):
        with self.sessions.begin() as session:
            session.add(PracticeIssue(id=self.identifier(), workspace_id="workspace-1", actor_id="student-1",
                series_id=practice["series_id"], video_id=practice["video_id"], set_id=practice["set_id"],
                question_id=question_id, attempt_id=attempt_id,
                source_version=source_version if source_version is not None else practice["source_version"],
                target=target, state=state, row_version=1, reference_visible=False, snapshot={},
                snapshot_hash="fixture", created_at=created_at, updated_at=created_at))

    def _add_mark(self, start, end, *, quote=QUOTE, created_at=BASE, deleted_at=None):
        with self.sessions.begin() as session:
            session.add(ReadingMark(workspace_id="workspace-1", actor_id="student-1", id=self.identifier(),
                series_id="series-1", video_id="video-1", kind="excerpt", title="摘录", quote=quote,
                reference={"source_kind": "transcript", "source_version": 1,
                    "content_version": "sha256:" + "0" * 64, "start_seconds": start, "end_seconds": end},
                row_version=1, mutation_hash="fixture", deleted_at=deleted_at, created_at=created_at))

    def _add_progress(self, position, *, completed=False, source_version=1, last_studied_at=BASE):
        with self.sessions.begin() as session:
            session.add(LearningProgress(workspace_id="workspace-1", actor_id="student-1", series_id="series-1",
                video_id="video-1", row_version=1, source_version=source_version, position_seconds=position,
                reading={}, last_tool="ai-summary", completed=completed, field_versions={},
                last_mutation_id=self.identifier(), last_mutation_hash="fixture", last_studied_at=last_studied_at))

    def _target(self, result, objective):
        return next(item for item in result["items"] if item["objective"] == objective)

    def test_saved_evidence_produces_states_and_never_a_percentage(self):
        origin_question = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        origin = self._add_set([origin_question], created_at=BASE)
        self._add_attempt(origin, created_at=BASE)
        self._add_attempt(origin, created_at=BASE + timedelta(hours=26))
        self._add_mark(10, 20)

        variant_question = question("q2", 30, 60, "在温控情景中运用比较与调节",
            variant_focus=f"{origin_question['id']}:point-1")
        variant = self._add_set([variant_question], created_at=BASE + timedelta(hours=1),
            options={"question_count": 1, "variant_origin": {"set_id": origin["set_id"],
                "attempt_id": None, "title": "原练习", "source_version": 1,
                "points": [{"focus_id": f"{origin_question['id']}:point-1",
                    "question_id": origin_question["id"], "point_id": "point-1", "description": "比较与调节"}]}})
        self._add_attempt(variant, created_at=BASE + timedelta(hours=2))

        result = self._timeline()
        target = self._target(result, "解释闭环控制中的比较与调节")
        self.assertTrue(target["states"]["read"])
        self.assertTrue(target["states"]["explained_once"])
        self.assertTrue(target["states"]["applied_in_new_scenario"])
        self.assertTrue(target["states"]["retained_next_day"])
        self.assertFalse(target["states"]["pending_review"])
        for state, evidence in target["states"].items():
            self.assertIsInstance(evidence, list)
            for item in evidence:
                if item["kind"] == "retention":
                    self.assertIn("first_attempt", item)
                    self.assertIn("later_attempt", item)
                else:
                    self.assertIn("navigation", item)
        self.assertEqual(target["states"]["explained_once"][0]["navigation"]["attempt_id"],
            target["states"]["explained_once"][0]["attempt_id"])
        serialized = json.dumps(result, ensure_ascii=False)
        for private in (PRIVATE_REFERENCE, "PRIVATE_STUDENT_ANSWER", "reference_answer", "rubric_scores",
                "correct_option_ids"):
            self.assertNotIn(private, serialized)
        self.assertNotIn("percent", serialized.lower())
        self.assertNotIn("mastery_score", serialized)

    def test_pending_review_and_selection_answers_are_not_explanation(self):
        short = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        practice = self._add_set([short], created_at=BASE)
        attempt_id = self._add_attempt(practice, created_at=BASE)
        self._add_issue(practice, short["id"], attempt_id=attempt_id)
        choice = question("q2", 30, 60, "识别闭环控制中的比较步骤", kind="single_choice")
        choice_set = self._add_set([choice], created_at=BASE + timedelta(minutes=1))
        self._add_attempt(choice_set, answers={"q2": "A"}, created_at=BASE + timedelta(minutes=2))

        result = self._timeline()
        pending = self._target(result, "解释闭环控制中的比较与调节")
        self.assertFalse(pending["states"]["explained_once"])
        self.assertTrue(pending["states"]["pending_review"])
        self.assertTrue(any(item["kind"] == "issue" for item in pending["states"]["pending_review"]))
        self.assertFalse(any(item.get("reliable") for item in pending["states"]["pending_review"]))
        recognized = self._target(result, "识别闭环控制中的比较步骤")
        self.assertFalse(recognized["states"]["explained_once"])
        self.assertTrue(recognized["practice_evidence"])
        self.assertFalse(recognized["practice_evidence"][0]["counts_as_explanation"])

        state_filtered = self._timeline(state="pending_review")
        self.assertEqual([item["target_id"] for item in state_filtered["items"]], [pending["target_id"]])

    def test_reading_position_only_counts_after_the_target(self):
        early = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        late = question("q2", 120, 150, "解释闭环控制中的延时环节")
        self._add_set([early, late], created_at=BASE)
        self._add_progress(100, source_version=1)
        result = self._timeline()
        self.assertTrue(self._target(result, "解释闭环控制中的比较与调节")["states"]["read"])
        self.assertFalse(self._target(result, "解释闭环控制中的延时环节")["states"]["read"])

        with self.sessions.begin() as session:
            session.execute(update(LearningProgress).values(position_seconds=150, completed=True))
        result = self._timeline()
        self.assertTrue(self._target(result, "解释闭环控制中的延时环节")["states"]["read"])

    def test_stale_source_is_reported_but_never_counted_as_mastery(self):
        item = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        practice = self._add_set([item], created_at=BASE, source_version=1)
        self._add_attempt(practice, created_at=BASE)
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2

        result = self._timeline()
        target = self._target(result, "解释闭环控制中的比较与调节")
        self.assertEqual(target["source_status"], "stale")
        self.assertFalse(target["states"]["explained_once"])
        self.assertFalse(target["states"]["retained_next_day"])
        self.assertTrue(target["stale_evidence"])
        self.assertFalse(any(item["reliable"] for item in target["stale_evidence"]))
        self.assertEqual(target["stale_evidence"][0]["assessment_status"], "stale")

    def test_deleted_practice_attempt_mark_and_issue_leave_no_fake_progress(self):
        first = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        second = question("q2", 30, 60, "解释闭环控制中的反馈作用")
        first_practice = self._add_set([first], created_at=BASE)
        second_practice = self._add_set([second], created_at=BASE)
        first_attempt = self._add_attempt(first_practice, created_at=BASE)
        self._add_attempt(second_practice, created_at=BASE)
        self._add_mark(0, 30)
        self._add_issue(second_practice, second["id"], created_at=BASE)

        with self.sessions.begin() as session:
            attempt = session.get(PracticeAttempt, first_attempt)
            session.delete(attempt)
            session.execute(update(ReadingMark).values(deleted_at=NOW))
            session.execute(update(PracticeIssue).values(state="confirmed"))

        result = self._timeline()
        first_target = self._target(result, "解释闭环控制中的比较与调节")
        self.assertFalse(first_target["states"]["explained_once"])
        self.assertFalse(first_target["states"]["read"])
        second_target = self._target(result, "解释闭环控制中的反馈作用")
        self.assertFalse(second_target["states"]["pending_review"])
        self.assertFalse(second_target["states"]["read"])
        self.assertTrue(second_target["states"]["explained_once"])

        with self.sessions.begin() as session:
            session.execute(update(PracticeSet).values(deleted_at=NOW))
        self.assertEqual(self._timeline()["items"], [])

    def test_long_course_tail_is_linked_and_paginated(self):
        created = []
        for index in range(60):
            start = index * 60
            item = question(f"q-{index}", start, start + 30, f"解释课程第{index}个知识点", quote=f"第{index}个知识点原文")
            practice = self._add_set([item], created_at=BASE + timedelta(seconds=index))
            created.append((index, item, practice))
        last_index, last_question, last_practice = created[-1]
        self._add_attempt(last_practice, created_at=BASE + timedelta(seconds=60))
        self._add_mark(3590, 3600, quote=f"第{last_index}个知识点原文")

        items, cursor = [], None
        while True:
            page = self._timeline(limit=50, cursor=cursor)
            items.extend(page["items"])
            if not page["has_more"]:
                break
            cursor = page["next_cursor"]
        self.assertEqual(len(items), 60)
        self.assertEqual(len({item["target_id"] for item in items}), 60)
        tail = self._target({"items": items}, f"解释课程第{last_index}个知识点")
        self.assertTrue(tail["states"]["explained_once"])
        self.assertTrue(tail["states"]["read"])
        self.assertGreaterEqual(tail["anchors"][0]["start_seconds"], 3540)

    def test_target_versions_are_retained_and_differences_are_explained(self):
        objective = "解释闭环控制中的比较与调节"
        old_question = question("q1", 0, 30, objective, quote="旧版原文")
        old = self._add_set([old_question], created_at=BASE, source_version=1)
        self._add_attempt(old, created_at=BASE)
        new_question = question("q2", 0, 30, objective, quote="新版原文")
        new_question["citations"].append(citation(30, 60, "新增的调节规则"))
        new = self._add_set([new_question], created_at=BASE + timedelta(hours=1), source_version=2)
        self._add_attempt(new, created_at=BASE + timedelta(hours=2))
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2

        result = self._timeline()
        targets = [item for item in result["items"] if item["objective"] == objective]
        self.assertEqual(len(targets), 2)
        self.assertEqual({item["family_id"] for item in targets}, {targets[0]["family_id"]})
        old_target = next(item for item in targets if item["source_version"] == 1)
        new_target = next(item for item in targets if item["source_version"] == 2)
        self.assertTrue(old_target["superseded"])
        self.assertEqual(old_target["superseded_by"], new_target["target_id"])
        self.assertEqual(new_target["superseded_by"], None)
        differences = old_target["changes_to_successor"]
        self.assertEqual(differences["source_version"], {"from": 1, "to": 2})
        self.assertTrue(differences["added_anchors"])
        self.assertTrue(differences["changed_anchors"])
        self.assertEqual(new_target["changes_from_predecessor"], differences)
        self.assertTrue(old_target["stale_evidence"])
        self.assertTrue(new_target["states"]["explained_once"])

    def test_same_anchor_targets_are_neutral_peers_not_superseded_versions(self):
        first = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        second = question("q2", 0, 30, "在温控情景中运用比较与调节")
        practice = self._add_set([first, second], created_at=BASE)
        self._add_attempt(practice, created_at=BASE)
        lone = question("q3", 60, 90, "解释延时环节对稳定性的影响", quote="延时环节的相位滞后")
        self._add_set([lone], created_at=BASE)

        result = self._timeline()
        first_target = self._target(result, "解释闭环控制中的比较与调节")
        second_target = self._target(result, "在温控情景中运用比较与调节")
        self.assertEqual([peer["target_id"] for peer in first_target["same_anchor_targets"]],
            [second_target["target_id"]])
        self.assertEqual([peer["target_id"] for peer in second_target["same_anchor_targets"]],
            [first_target["target_id"]])
        peer = first_target["same_anchor_targets"][0]
        self.assertEqual(set(peer), {"target_id", "objective_excerpt", "first_seen_at", "source_version"})
        self.assertEqual(peer["objective_excerpt"], "在温控情景中运用比较与调节")
        self.assertEqual(peer["first_seen_at"], BASE.isoformat())
        self.assertEqual(peer["source_version"], 1)
        for target in (first_target, second_target):
            self.assertIsNone(target["changes_to_successor"])
            self.assertIsNone(target["changes_from_predecessor"])
            self.assertFalse(target["superseded"])
            self.assertIsNone(target["superseded_by"])
        self.assertEqual(self._target(result, "解释延时环节对稳定性的影响")["same_anchor_targets"], [])

    def test_same_anchor_targets_do_not_cross_videos_or_require_matching_anchor_sets(self):
        first = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        first_practice = self._add_set([first], created_at=BASE)
        self._add_attempt(first_practice, created_at=BASE)
        with self.sessions.begin() as session:
            session.add(Video(id="video-2", series_id="series-1", title="另一节课", source_kind="video",
                content_version=1, duration_ms=60000))
        other_video = question("q2", 0, 30, "在同一片段解释另一知识点")
        other_practice = self._add_set([other_video], video_id="video-2", created_at=BASE)
        self._add_attempt(other_practice, created_at=BASE)
        partial = question("q3", 0, 30, "只引用部分相同锚点的目标")
        partial["citations"].append(citation(30, 60, "另一段原文"))
        partial_practice = self._add_set([partial], created_at=BASE)
        self._add_attempt(partial_practice, created_at=BASE)

        result = self._timeline()
        for objective in ("解释闭环控制中的比较与调节", "在同一片段解释另一知识点", "只引用部分相同锚点的目标"):
            self.assertEqual(self._target(result, objective)["same_anchor_targets"], [], objective)

    def test_same_anchor_targets_include_peers_on_other_pages_and_filtered_by_state(self):
        read_question = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        read_practice = self._add_set([read_question], created_at=BASE + timedelta(hours=1))
        self._add_attempt(read_practice, created_at=BASE + timedelta(hours=1))
        self._add_mark(0, 30)
        pending_question = question("q2", 0, 30, "同一片段上另一个待核对目标")
        pending_practice = self._add_set([pending_question], created_at=BASE)
        self._add_issue(pending_practice, pending_question["id"], created_at=BASE)

        everything = self._timeline()
        peer_id = self._target(everything, "同一片段上另一个待核对目标")["target_id"]
        target_id = self._target(everything, "解释闭环控制中的比较与调节")["target_id"]
        first_page = self._timeline(limit=1)
        self.assertEqual([item["target_id"] for item in first_page["items"]], [target_id])
        self.assertEqual([peer["target_id"] for peer in first_page["items"][0]["same_anchor_targets"]], [peer_id])
        second_page = self._timeline(limit=1, cursor=first_page["next_cursor"])
        self.assertEqual([item["target_id"] for item in second_page["items"]], [peer_id])
        self.assertEqual([peer["target_id"] for peer in second_page["items"][0]["same_anchor_targets"]], [target_id])
        filtered = self._timeline(state="read", limit=1)
        self.assertEqual([item["target_id"] for item in filtered["items"]],
            [self._target(everything, "解释闭环控制中的比较与调节")["target_id"]])
        self.assertEqual([peer["target_id"] for peer in filtered["items"][0]["same_anchor_targets"]], [peer_id])

    def test_same_anchor_targets_are_ordered_and_every_item_carries_the_field(self):
        for index in range(4):
            item = question(f"q{index}", 0, 30, f"同一片段上的第{index}个目标")
            practice = self._add_set([item], created_at=BASE + timedelta(seconds=index))
            self._add_attempt(practice, created_at=BASE + timedelta(seconds=index))
        no_evidence = question("q-lone", 120, 150, "没有证据的目标", quote="无证据原文")
        self._add_set([no_evidence], created_at=BASE)

        result = self._timeline(limit=50)
        self.assertEqual(len(result["items"]), 5)
        for item in result["items"]:
            self.assertIn("same_anchor_targets", item)
        listed = self._target(result, "同一片段上的第0个目标")["same_anchor_targets"]
        self.assertEqual(len(listed), 3)
        self.assertEqual([peer["objective_excerpt"] for peer in listed],
            ["同一片段上的第1个目标", "同一片段上的第2个目标", "同一片段上的第3个目标"])
        self.assertEqual(listed, sorted(listed, key=lambda peer: (peer["first_seen_at"], peer["target_id"])))
        self.assertEqual(self._target(result, "没有证据的目标")["same_anchor_targets"], [])

    def test_other_accounts_and_series_are_not_visible(self):
        mine = question("q1", 0, 30, "解释闭环控制中的比较与调节")
        self._add_set([mine], created_at=BASE)
        other = question("q2", 0, 30, "他人的知识点")
        self._add_set([other], created_at=BASE, actor_id="student-2")
        with self.sessions.begin() as session:
            session.add(Series(id="series-2", workspace_id="workspace-1", title="另一门课", position=1))
            session.flush()
            session.add(Video(id="video-2", series_id="series-2", title="其他课程", source_kind="video",
                content_version=1, duration_ms=60000))
        self._add_set([question("q3", 0, 30, "其他课程知识点")], series_id="series-2", video_id="video-2",
            created_at=BASE)

        result = self._timeline()
        objectives = {item["objective"] for item in result["items"]}
        self.assertIn("解释闭环控制中的比较与调节", objectives)
        self.assertIn("其他课程知识点", objectives)
        self.assertNotIn("他人的知识点", objectives)
        filtered = self._timeline(series_id="series-2")
        self.assertEqual({item["objective"] for item in filtered["items"]}, {"其他课程知识点"})
        with self.assertRaises(LearningEvidenceScopeChanged):
            self.repository.timeline(self.context, LearningEvidenceQuery(expected_workspace_id="workspace-1",
                expected_actor_id="student-2"))


class LearningEvidenceApiTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace-1", owner_scope_id="test", title="测试"))
            session.flush()
            session.add(Series(id="series-1", workspace_id="workspace-1", title="课程", position=0))
            session.flush()
            session.add(Video(id="video-1", series_id="series-1", title="视频", source_kind="video",
                content_version=1, duration_ms=60000))
        self.context = WorkspaceContext("workspace-1", "student-1", "request-1")
        self.service = LearningEvidenceService(SqlLearningEvidenceRepository(self.sessions, workspace_id="workspace-1"))
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_context] = lambda: self.context
        app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(learning_evidence_service=self.service)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def _params(self, **changes):
        return {"expected_workspace_id": self.context.workspace_id,
            "expected_actor_id": self.context.actor_id, **changes}

    def test_endpoint_returns_safe_shape_and_rejects_unknown_or_invalid_cursor(self):
        response = self.client.get("/api/learning/evidence-timeline", params=self._params())
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(set(response.json()), {"scope", "items", "limit", "has_more", "next_cursor"})
        self.assertEqual(response.json()["scope"],
            {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
        self.assertEqual(self.client.get("/api/learning/evidence-timeline",
            params={**self._params(), "unknown": "1"}).status_code, 422)
        self.assertEqual(self.client.get("/api/learning/evidence-timeline",
            params={**self._params(), "cursor": "bad"}).status_code, 409)

    def test_endpoint_is_unavailable_without_service(self):
        self.client.app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace()
        response = self.client.get("/api/learning/evidence-timeline", params=self._params())
        self.assertEqual(response.status_code, 503)


if __name__ == "__main__":
    unittest.main()
