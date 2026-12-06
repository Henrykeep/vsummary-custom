from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
import json
from types import SimpleNamespace
import unittest
from uuid import uuid4

from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository


PRIVATE_MARKER = "PRIVATE_SOURCE_REFERENCE_RUBRIC_OR_ANSWER"
UNRELATED_MARKER = "UNRELATED_JOB_PRIVATE_DIAGNOSTIC"
RECORD_TIME = datetime(2026, 11, 20, 8, 0, 0)


def _question():
    return {"id": "question-1", "type": "single_choice", "prompt": "选择课程明确支持的做法。",
        "learning_objective": "识别闭环控制过程", "max_score": 10,
        "options": [{"id": "A", "text": "测量实际输出", "explanation": PRIVATE_MARKER, "private_metadata": PRIVATE_MARKER},
            {"id": "B", "text": "忽略实际输出", "explanation": PRIVATE_MARKER}],
        "reference_answer": PRIVATE_MARKER, "correct_option_ids": ["A"],
        "rubric": [{"id": "point-1", "description": PRIVATE_MARKER, "points": 10}],
        "citations": [{"id": "1", "slots": [{"text": PRIVATE_MARKER}]}], "private_metadata": PRIVATE_MARKER}


class PracticeReadQueryTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        self.context = WorkspaceContext("workspace-1", "student", "read-query-test")
        self.repository = SqlPracticeRepository(self.sessions, workspace_id="workspace-1", job_repository=None)
        self.job_number = 0
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace-1", owner_scope_id="owner-1", title="课程空间"),
                Workspace(id="workspace-2", owner_scope_id="owner-2", title="其他空间")])
            session.flush()
            session.add(Series(id="series-1", workspace_id="workspace-1", title="控制课程", position=0))
            session.flush()
            session.add(Video(id="video-1", series_id="series-1", title="闭环控制", source_kind="video", content_version=3))

    def add_set(self, *, status="succeeded", source_version=3, questions=None, actor_id="student"):
        set_id = str(uuid4())
        job_id = self.next_job_id()
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id="workspace-1", actor_id=actor_id, resource_type="video", resource_id="video-1",
                operation="generate_video_practice", status=status, request_payload={"series_id": "series-1", "video_id": "video-1", "set_id": set_id},
                failure_detail="生成失败" if status == "failed" else "不应显示的非失败状态诊断", created_at=RECORD_TIME, updated_at=RECORD_TIME))
            session.flush()
            session.add(PracticeSet(id=set_id, workspace_id="workspace-1", actor_id=actor_id, series_id="series-1", video_id="video-1",
                request_id=str(uuid4()), request_hash="test-fingerprint", job_id=job_id, title=f"练习 {self.job_number}", source_version=source_version,
                source_snapshot={"segments": [{"text": PRIVATE_MARKER * 100}]},
                options={"question_count": 3, "difficulty": "intermediate", "question_types": ["single_choice"]},
                questions=deepcopy([_question()] if questions is None else questions), created_at=RECORD_TIME, updated_at=RECORD_TIME))
        return SimpleNamespace(set_id=set_id, job_id=job_id, status=status)

    def add_attempt(self, practice, *, status="succeeded", actor_id="student", workspace_id="workspace-1",
                    answers=None, result=None):
        attempt_id = str(uuid4())
        job_id = self.next_job_id()
        stored_result = {"score": 10, "max_score": 10, "needs_review": False,
            "answers": [{"question_id": "question-1", "answer": "A", "reference_answer": PRIVATE_MARKER,
                "score": 10, "needs_review": False, "rubric_scores": [{"rubric_id": "point-1", "earned_points": 10,
                    "description": PRIVATE_MARKER, "needs_review": False}]}]}
        if result is not None:
            stored_result = deepcopy(result)
        stored_answers = [{"question_id": "question-1", "answer": "A", "private_metadata": PRIVATE_MARKER}]
        if answers is not None:
            stored_answers = deepcopy(answers)
        with self.sessions.begin() as session:
            session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id, resource_type="video", resource_id="video-1",
                operation="grade_video_practice", status=status,
                request_payload={"series_id": "series-1", "video_id": "video-1", "set_id": practice.set_id, "attempt_id": attempt_id},
                failure_detail="评阅失败" if status == "failed" else "不应显示的非失败状态诊断", created_at=RECORD_TIME, updated_at=RECORD_TIME))
            session.flush()
            session.add(PracticeAttempt(id=attempt_id, set_id=practice.set_id, workspace_id=workspace_id, actor_id=actor_id,
                request_id=str(uuid4()), request_hash="attempt-fingerprint", job_id=job_id,
                answers=stored_answers,
                result=deepcopy(stored_result), created_at=RECORD_TIME, updated_at=RECORD_TIME))
        return SimpleNamespace(attempt_id=attempt_id, job_id=job_id, status=status)

    def next_job_id(self):
        self.job_number += 1
        return f"{self.job_number:026d}"

    @contextmanager
    def counted_selects(self):
        statements = []

        def collect(_connection, _cursor, statement, _parameters, _context, _executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", collect)
        try:
            yield statements
        finally:
            event.remove(self.engine, "before_cursor_execute", collect)

    def list_sets(self):
        return self.repository.list_sets(self.context, "series-1", "video-1")

    def get_set(self, practice):
        return self.repository.get_set(self.context, "series-1", "video-1", practice.set_id)

    def get_attempt(self, practice, attempt):
        return self.repository.get_attempt(self.context, "series-1", "video-1", practice.set_id, attempt.attempt_id)

    def assert_no_private_summary(self, result):
        serialized = json.dumps(result, ensure_ascii=False)
        for private in (PRIVATE_MARKER, "source_snapshot", "reference_answer", "correct_option_ids", "rubric_scores", "private_metadata"):
            self.assertNotIn(private, serialized)

    def corrupt_job(self, job_id, kind):
        if kind == "missing_job":
            with self.engine.connect() as connection:
                connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
                connection.exec_driver_sql("DELETE FROM jobs WHERE id = ?", (job_id,))
                connection.commit()
                connection.exec_driver_sql("PRAGMA foreign_keys=ON")
                connection.commit()
            return
        with self.sessions.begin() as session:
            job = session.get(Job, job_id)
            job.status = "failed"
            job.failure_detail = UNRELATED_MARKER
            if kind in {"actor_id", "workspace_id", "resource_id", "resource_type", "operation"}:
                values = {"actor_id": "different-student", "workspace_id": "workspace-2", "resource_id": "different-video",
                    "resource_type": "series", "operation": "different-operation"}
                setattr(job, kind, values[kind])
            elif kind == "null_payload":
                job.request_payload = None
            elif kind == "list_payload":
                job.request_payload = ["not-a-payload"]
            else:
                job.request_payload = {**job.request_payload, kind: f"different-{kind}"}

    def test_list_query_count_is_two_for_one_eight_and_thirty_two_sets(self):
        practices = []
        for count in (1, 8, 32):
            while len(practices) < count:
                practices.append(self.add_set())
            with self.subTest(count=count), self.counted_selects() as statements:
                result = self.list_sets()
            self.assertEqual(len(statements), 2)
            self.assertEqual(result["scope"], {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
            self.assertEqual([item["id"] for item in result["sets"]], [item.set_id for item in reversed(practices)])
            self.assert_no_private_summary(result)

    def test_list_projection_never_loads_private_source_snapshots(self):
        self.add_set()
        with self.counted_selects() as statements:
            result = self.list_sets()
        self.assertNotIn("practice_sets.source_snapshot", "\n".join(statements))
        self.assert_no_private_summary(result)

    def test_detail_query_count_is_five_for_one_eight_and_thirty_two_attempts(self):
        practice = self.add_set()
        attempts = []
        for count in (1, 8, 32):
            while len(attempts) < count:
                attempts.append(self.add_attempt(practice))
            with self.subTest(count=count), self.counted_selects() as statements:
                result = self.get_set(practice)
            self.assertEqual(len(statements), 5)
            self.assertEqual([item["id"] for item in result["attempts"]], [item.attempt_id for item in reversed(attempts)])
            self.assert_no_private_summary(result)

    def test_detail_projection_never_loads_source_snapshots_or_historical_answers(self):
        practice = self.add_set()
        self.add_attempt(practice)
        with self.counted_selects() as statements:
            result = self.get_set(practice)
        sql = "\n".join(statements)
        self.assertNotIn("practice_sets.source_snapshot", sql)
        self.assertNotIn("practice_attempts.answers", sql)
        self.assert_no_private_summary(result)

    def test_list_keeps_sorting_status_errors_question_counts_and_active_job(self):
        succeeded = self.add_set()
        hidden_failed = self.add_set(status="failed", source_version=2, questions=[])
        failed = self.add_set(status="failed", source_version=2)
        running = self.add_set(status="running", questions=[])
        result = self.list_sets()
        self.assertEqual([item["id"] for item in result["sets"]], [running.set_id, failed.set_id, succeeded.set_id])
        self.assertNotIn(hidden_failed.set_id, {item["id"] for item in result["sets"]})
        self.assertEqual(result["active_job_id"], running.job_id)
        self.assertTrue(result["supports_request_lookup"])
        self.assertEqual(result["supported_question_types"], ["single_choice", "short_answer", "multiple_choice"])
        by_id = {item["id"]: item for item in result["sets"]}
        self.assertEqual(by_id[succeeded.set_id]["question_count"], 1)
        self.assertEqual(by_id[failed.set_id]["question_count"], 1)
        self.assertTrue(by_id[failed.set_id]["stale"])
        self.assertEqual(by_id[failed.set_id]["error"], "生成失败")
        for record in (succeeded, running):
            self.assertEqual(by_id[record.set_id]["status"], record.status)
            self.assertIsNone(by_id[record.set_id]["error"])
        self.assert_no_private_summary(result)

    def test_detail_keeps_public_question_whitelist_and_attempt_status_semantics(self):
        practice = self.add_set()
        succeeded = self.add_attempt(practice)
        failed = self.add_attempt(practice, status="failed")
        running = self.add_attempt(practice, status="running")
        result = self.get_set(practice)
        self.assertEqual(result["difficulty"], "intermediate")
        self.assertEqual(result["question_types"], ["single_choice"])
        question = result["questions"][0]
        self.assertEqual(set(question), {"id", "type", "prompt", "learning_objective", "max_score", "options"})
        self.assertTrue(all(set(option) == {"id", "text"} for option in question["options"]))
        self.assertEqual([item["id"] for item in result["attempts"]], [running.attempt_id, failed.attempt_id, succeeded.attempt_id])
        by_id = {item["id"]: item for item in result["attempts"]}
        self.assertEqual(by_id[succeeded.attempt_id]["score"], 10)
        self.assertEqual(by_id[succeeded.attempt_id]["max_score"], 10)
        self.assertFalse(by_id[succeeded.attempt_id]["needs_review"])
        self.assertEqual(by_id[failed.attempt_id]["error"], "评阅失败")
        for record in (failed, running):
            self.assertIsNone(by_id[record.attempt_id]["score"])
            self.assertIsNone(by_id[record.attempt_id]["max_score"])
        self.assertIsNone(by_id[running.attempt_id]["error"])
        self.assert_no_private_summary(result)

    def test_stale_history_hides_scores_without_rewriting_saved_results(self):
        practice = self.add_set(source_version=2)
        attempted = self.add_attempt(practice)
        result = self.get_set(practice)
        self.assertTrue(result["stale"])
        self.assertIsNone(result["attempts"][0]["score"])
        self.assertTrue(result["attempts"][0]["needs_review"])
        self.assertEqual(result["attempts"][0]["max_score"], 10)
        detail = self.get_attempt(practice, attempted)
        self.assertIsNone(detail["score"])
        self.assertIsNone(detail["answers"][0]["score"])
        self.assertIsNone(detail["answers"][0]["rubric_scores"][0]["earned_points"])
        with self.sessions() as session:
            self.assertEqual(session.get(PracticeAttempt, attempted.attempt_id).result["score"], 10)

    def test_legacy_empty_answers_do_not_make_the_whole_attempt_need_review(self):
        practice = self.add_set()
        legacy_result = {
            "score": None,
            "max_score": 30,
            "needs_review": True,
            "grading_version": "practice-rubric-v2",
            "answers": [
                {"question_id": "question-1", "answer": "", "score": None, "needs_review": True},
                {"question_id": "question-2", "answer": "   ", "score": None, "needs_review": True},
                {"question_id": "question-3", "answer": "bzd", "score": None, "needs_review": True},
            ],
        }
        attempted = self.add_attempt(practice, result=legacy_result)

        detail = self.get_attempt(practice, attempted)

        self.assertTrue(detail["needs_review"])
        self.assertEqual(
            [answer["assessment_status"] for answer in detail["answers"]],
            ["unanswered", "unanswered", "needs_review"],
        )
        self.assertEqual(
            [answer["needs_review"] for answer in detail["answers"]],
            [False, False, True],
        )

        empty_only = deepcopy(legacy_result)
        empty_only["answers"] = empty_only["answers"][:2]
        empty_attempt = self.add_attempt(practice, result=empty_only)
        empty_detail = self.get_attempt(practice, empty_attempt)
        self.assertFalse(empty_detail["needs_review"])
        self.assertTrue(all(answer["assessment_status"] == "unanswered"
            for answer in empty_detail["answers"]))
        by_id = {item["id"]: item for item in self.get_set(practice)["attempts"]}
        self.assertFalse(by_id[empty_attempt.attempt_id]["needs_review"])

    def variant_set(self, *, variant=None, origin=None, source_version=3):
        question = _question()
        scenario = "给定空的普通整数列表 numbers"
        question["prompt"] = f"{scenario}，解释初始化与返回时机。"
        question["variant"] = deepcopy(variant if variant is not None else {
            "focus_ids": ["origin-question:point-1"], "scenario": scenario,
            "reasoning_task": PRIVATE_MARKER, "scenario_changes": [PRIVATE_MARKER], "private_metadata": PRIVATE_MARKER})
        practice = self.add_set(questions=[question], source_version=source_version)
        with self.sessions.begin() as session:
            row = session.get(PracticeSet, practice.set_id)
            row.options = {**row.options, "variant_origin": deepcopy(origin if origin is not None else {
                "set_id": "origin-set", "attempt_id": "origin-attempt", "source_version": source_version,
                "points": [{"focus_id": "origin-question:point-1", "question_id": "origin-question", "point_id": "point-1"}]})}
        return practice

    def test_variant_detail_only_publishes_neutral_origin_bound_links_and_scenario(self):
        practice = self.variant_set()
        result = self.get_set(practice)
        question = result["questions"][0]
        self.assertEqual(question["variant"], {"focus_ids": ["origin-question:point-1"], "scenario": "给定空的普通整数列表 numbers"})
        self.assertEqual(set(question), {"id", "type", "prompt", "learning_objective", "max_score", "options", "variant"})
        self.assert_no_private_summary(result)
        question["variant"]["focus_ids"].clear()
        self.assertEqual(self.get_set(practice)["questions"][0]["variant"]["focus_ids"], ["origin-question:point-1"])

    def test_variant_detail_fails_closed_for_each_invalid_question_link(self):
        scenario = "给定空的普通整数列表 numbers"
        invalid = [None, [], {"focus_ids": [], "scenario": scenario},
            {"focus_ids": ["unknown"], "scenario": scenario},
            {"focus_ids": ["origin-question:point-1", "unknown"], "scenario": scenario},
            {"focus_ids": ["origin-question:point-1"] * 2, "scenario": scenario},
            {"focus_ids": ["origin-question:point-1"] * 4, "scenario": scenario},
            {"focus_ids": [42], "scenario": scenario}, {"focus_ids": [["origin-question:point-1"]], "scenario": scenario},
            {"focus_ids": ["origin-question:point-1"], "scenario": "不属于原题面的情景"},
            {"focus_ids": ["origin-question:point-1"], "scenario": "给定"},
            {"focus_ids": ["origin-question:point-1"], "scenario": True}]
        for variant in invalid:
            with self.subTest(variant=variant):
                practice = self.variant_set(variant=variant if variant is not None else {"focus_ids": None, "scenario": scenario})
                question = self.get_set(practice)["questions"][0]
                self.assertNotIn("variant", question)
                self.assertNotIn(PRIVATE_MARKER, json.dumps(question))

    def test_variant_detail_requires_a_unique_self_consistent_saved_origin(self):
        origin = {"source_version": 3, "points": [{"focus_id": "origin-question:point-1",
            "question_id": "origin-question", "point_id": "point-1"}]}
        alternatives = [[], {**origin, "source_version": 2}, {**origin, "source_version": True},
            {**origin, "source_version": "3"}, {**origin, "points": []},
            {**origin, "points": origin["points"] * 2}, {**origin, "points": origin["points"] * 4},
            {**origin, "points": [{**origin["points"][0], "question_id": "another-question"}]},
            {**origin, "points": [{**origin["points"][0], "focus_id": ["origin-question:point-1"]}]},
            {**origin, "points": [{"focus_id": "origin-question:point-1"}]}]
        for saved in alternatives:
            with self.subTest(origin=saved):
                self.assertNotIn("variant", self.get_set(self.variant_set(origin=saved))["questions"][0])

    def test_historical_variant_preserves_link_metadata_without_restoring_scores(self):
        result = self.get_set(self.variant_set(source_version=2))
        self.assertTrue(result["stale"])
        self.assertEqual(result["questions"][0]["variant"]["focus_ids"], ["origin-question:point-1"])

    def test_public_reads_echo_verified_actor_scope_over_saved_result_fields(self):
        practice = self.add_set()
        attempted = self.add_attempt(practice)
        with self.sessions.begin() as session:
            row = session.get(PracticeAttempt, attempted.attempt_id)
            row.result = {**row.result, "scope": {"workspace_id": "other-workspace", "actor_id": "other-actor"}}
        expected = {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id}
        self.assertEqual(self.list_sets()["scope"], expected)
        self.assertEqual(self.get_set(practice)["scope"], expected)
        self.assertEqual(self.get_attempt(practice, attempted)["scope"], expected)

    def test_unpublished_parent_series_is_unavailable_to_read_and_locked_practice_paths(self):
        practice = self.add_set()
        attempted = self.add_attempt(practice)
        with self.sessions.begin() as session:
            session.get(Series, "series-1").import_published = False
        for operation in (self.list_sets, lambda: self.get_set(practice), lambda: self.get_attempt(practice, attempted)):
            with self.subTest(operation=operation), self.assertRaises(LookupError):
                operation()
        with self.sessions.begin() as session, self.assertRaises(LookupError):
            self.repository._video(session, "series-1", "video-1", lock=True)

    def test_unsucceeded_set_never_publishes_saved_private_questions(self):
        for status in ("running", "failed", "cancelled"):
            with self.subTest(status=status):
                result = self.get_set(self.add_set(status=status))
                self.assertEqual(result["questions"], [])
                self.assert_no_private_summary(result)

    def test_read_collections_filter_wrong_actor_or_workspace_rows(self):
        practice = self.add_set()
        self.add_set(actor_id="other-student")
        visible = self.add_attempt(practice)
        self.add_attempt(practice, actor_id="other-student")
        self.add_attempt(practice, workspace_id="workspace-2")
        self.assertEqual([item["id"] for item in self.list_sets()["sets"]], [practice.set_id])
        self.assertEqual([item["id"] for item in self.get_set(practice)["attempts"]], [visible.attempt_id])

    def test_wrong_context_or_deleted_resources_are_not_readable(self):
        practice = self.add_set()
        with self.assertRaises(LookupError):
            self.repository.get_set(WorkspaceContext("workspace-2", "student", "request"), "series-1", "video-1", practice.set_id)
        for model, identifier in ((Workspace, "workspace-1"), (Series, "series-1"), (Video, "video-1")):
            with self.subTest(model=model.__name__):
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = RECORD_TIME
                with self.assertRaises(LookupError):
                    self.list_sets()
                with self.assertRaises(LookupError):
                    self.get_set(practice)
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None

    def test_corrupt_generation_job_is_filtered_and_both_details_refuse_access(self):
        valid = self.add_set()
        for kind in ("actor_id", "workspace_id", "resource_id", "resource_type", "operation", "series_id", "video_id", "set_id", "null_payload", "list_payload", "missing_job"):
            with self.subTest(kind=kind):
                corrupt = self.add_set()
                attempt = self.add_attempt(corrupt)
                self.corrupt_job(corrupt.job_id, kind)
                listing = self.list_sets()
                self.assertEqual([item["id"] for item in listing["sets"]], [valid.set_id])
                self.assertNotIn(UNRELATED_MARKER, json.dumps(listing))
                with self.assertRaises(LookupError):
                    self.get_set(corrupt)
                with self.assertRaises(LookupError):
                    self.get_attempt(corrupt, attempt)

    def test_corrupt_attempt_job_is_filtered_from_history_and_direct_detail_refuses_access(self):
        practice = self.add_set()
        valid = self.add_attempt(practice)
        for kind in ("actor_id", "workspace_id", "resource_id", "resource_type", "operation", "series_id", "video_id", "set_id", "attempt_id", "null_payload", "list_payload", "missing_job"):
            with self.subTest(kind=kind):
                corrupt = self.add_attempt(practice)
                self.corrupt_job(corrupt.job_id, kind)
                detail = self.get_set(practice)
                self.assertEqual([item["id"] for item in detail["attempts"]], [valid.attempt_id])
                self.assertNotIn(UNRELATED_MARKER, json.dumps(detail))
                with self.assertRaises(LookupError):
                    self.get_attempt(practice, corrupt)

    def test_same_actor_generation_job_from_another_set_cannot_alias_its_receipt(self):
        genuine = self.add_set()
        misbound = self.add_set()
        child_attempt = self.add_attempt(misbound)
        with self.sessions.begin() as session:
            session.get(PracticeSet, misbound.set_id).job_id = genuine.job_id
        self.assertEqual([item["id"] for item in self.list_sets()["sets"]], [genuine.set_id])
        with self.assertRaises(LookupError):
            self.get_set(misbound)
        with self.assertRaises(LookupError):
            self.get_attempt(misbound, child_attempt)
        self.assertEqual(self.get_set(genuine)["id"], genuine.set_id)

    def test_same_actor_grading_job_from_another_attempt_cannot_alias_its_result(self):
        practice = self.add_set()
        genuine = self.add_attempt(practice)
        misbound = self.add_attempt(practice)
        with self.sessions.begin() as session:
            session.get(PracticeAttempt, misbound.attempt_id).job_id = genuine.job_id
        history = self.get_set(practice)["attempts"]
        self.assertEqual([item["id"] for item in history], [genuine.attempt_id])
        with self.assertRaises(LookupError):
            self.get_attempt(practice, misbound)
        self.assertEqual(self.get_attempt(practice, genuine)["attempt_id"], genuine.attempt_id)

    def test_nonobject_job_payload_is_rejected_by_lookup_replay_and_recovery_helpers(self):
        for kind in ("null_payload", "list_payload"):
            with self.subTest(kind=kind):
                practice = self.add_set()
                attempt = self.add_attempt(practice)
                self.corrupt_job(practice.job_id, kind)
                self.corrupt_job(attempt.job_id, kind)
                with self.sessions() as session:
                    saved_set = session.get(PracticeSet, practice.set_id)
                    saved_attempt = session.get(PracticeAttempt, attempt.attempt_id)
                    with self.assertRaises(LookupError):
                        self.repository._generation_receipt(session, self.context, "video-1", saved_set.request_id, saved_set.request_hash)
                    with self.assertRaises(LookupError):
                        self.repository._attempt_receipt(session, self.context, "video-1", practice.set_id,
                            saved_attempt.request_id, saved_attempt.request_hash)
                    for request_id, operation in ((saved_set.request_id, "generate"), (saved_attempt.request_id, "grade")):
                        with self.assertRaises(LookupError):
                            self.repository._request_job(session, self.context, request_id, kind=operation)
                        with self.assertRaises(LookupError):
                            self.repository.lookup_request(self.context, "series-1", "video-1", request_id, kind=operation)


if __name__ == "__main__":
    unittest.main()
