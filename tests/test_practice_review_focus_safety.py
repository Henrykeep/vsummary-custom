from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
import unittest
from unittest.mock import Mock
from uuid import uuid4

from sqlalchemy import event, func, select, update
from sqlalchemy.dialects import mysql
from sqlalchemy.exc import OperationalError

from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.models import Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from backend.video_summary.infrastructure.persistence.review_models import LearningReviewItem
from backend.video_summary.practice.reviews import bind_review_answers, index_review_questions
from tests import test_practice as practice_fixtures


class ReviewAnswerBindingSafetyTests(unittest.TestCase):
    def setUp(self):
        self.questions = [{"id": "question-1", "type": "short_answer", "max_score": 10,
            "prompt": "解释测量和反馈之间的关系。", "learning_objective": "识别反馈机制"},
            {"id": "question-2", "type": "multiple_choice", "max_score": 10,
                "prompt": "选出闭环控制所需的环节。", "learning_objective": "识别闭环环节"}]
        self.answers = [{"question_id": "question-1", "answer": "比较输出，然后进行反馈。"},
            {"question_id": "question-2", "answer": "A,C"}]
        self.result = {"answers": [{**answer, "question_type": question["type"], "max_score": 10}
            for question, answer in zip(self.questions, self.answers)]}

    def test_complete_binding_is_order_independent_read_only_and_keeps_exact_answers(self):
        before = deepcopy((self.questions, self.answers, self.result))
        self.result["answers"].reverse()
        bound = bind_review_answers(self.questions, list(reversed(self.answers)), self.result)
        self.assertEqual(set(bound), {"question-1", "question-2"})
        self.assertEqual(bound["question-1"]["answer"], self.answers[0]["answer"])
        self.assertEqual(self.questions, before[0])
        self.assertEqual(self.answers, before[1])
        self.assertEqual(self.result["answers"], list(reversed(before[2]["answers"])))

    def test_answer_binding_does_not_normalize_invented_or_equivalent_saved_text(self):
        for answer in ("比较输出，然后进行反馈。 ", " 比较输出，然后进行反馈。", "比较输出，然后进行反馈。\n",
                "比较输出,然后进行反馈。", "比较输出，然后进行反馈。追加内容", "比较输出，然后进行反饋。"):
            result = deepcopy(self.result)
            result["answers"][0]["answer"] = answer
            with self.subTest(answer=answer):
                self.assertIsNone(bind_review_answers(self.questions, self.answers, result))
        result = deepcopy(self.result)
        result["answers"][1]["answer"] = "C,A"
        self.assertIsNone(bind_review_answers(self.questions, self.answers, result))

    def test_unanswered_records_still_need_complete_exact_binding(self):
        answers, result = deepcopy(self.answers), deepcopy(self.result)
        answers[0]["answer"] = ""
        result["answers"][0]["answer"] = ""
        self.assertIsNotNone(bind_review_answers(self.questions, answers, result))
        result["answers"].pop(0)
        self.assertIsNone(bind_review_answers(self.questions, answers, result))

    def test_malformed_duplicate_or_missing_question_identifiers_fail_closed(self):
        for questions in (None, {}, [], ["question-1"], [None], [{}], [{"id": []}], [{"id": {}}],
                [{"id": 1}], [{"id": True}], [{"id": ""}], [{"id": "   "}],
                [deepcopy(self.questions[0]), deepcopy(self.questions[0])]):
            with self.subTest(questions=questions):
                self.assertEqual(index_review_questions(questions), {})
                self.assertIsNone(bind_review_answers(questions, self.answers, self.result))

    def test_malformed_submission_shapes_identifiers_and_answer_types_fail_closed(self):
        malformed = [None, {}, [], [None], ["answer"], [{"question_id": []}], [{"question_id": {}}],
            [{"question_id": True}], [self.answers[0]], self.answers + [self.answers[0]],
            [{"question_id": "unknown", "answer": "answer"}, self.answers[1]]]
        for value in (None, [], {}, True, 10):
            malformed.append([{**self.answers[0], "answer": value}, self.answers[1]])
        for answers in malformed:
            with self.subTest(answers=answers):
                self.assertIsNone(bind_review_answers(self.questions, answers, self.result))

    def test_malformed_scored_shapes_duplicates_and_unknown_questions_fail_closed(self):
        malformed = [None, [], {}, {"answers": None}, {"answers": {}}, {"answers": []},
            {"answers": [None]}, {"answers": ["answer"]}, {"answers": [self.result["answers"][0]]},
            {"answers": self.result["answers"] + [self.result["answers"][0]]}]
        for value in (None, [], {}, True, 10, "unknown"):
            result = deepcopy(self.result)
            result["answers"][0]["question_id"] = value
            malformed.append(result)
        for value in (None, [], {}, True, 10):
            result = deepcopy(self.result)
            result["answers"][0]["answer"] = value
            malformed.append(result)
        for result in malformed:
            with self.subTest(result=result):
                self.assertIsNone(bind_review_answers(self.questions, self.answers, result))

    def test_scored_question_type_and_maximum_must_match_the_saved_question(self):
        for field, value in (("question_type", "single_choice"), ("question_type", []),
                ("max_score", 9), ("max_score", "10"), ("max_score", None)):
            result = deepcopy(self.result)
            result["answers"][0][field] = value
            with self.subTest(field=field, value=value):
                self.assertIsNone(bind_review_answers(self.questions, self.answers, result))


class CompletedReviewJobSafetyTests(unittest.TestCase):
    def setUp(self):
        self.context = WorkspaceContext("workspace-1", "student-1", "review-job-test")

    def test_completed_job_selector_is_scoped_current_read_and_nonblocking(self):
        session = Mock()
        job = Mock()
        session.scalar.return_value = job
        self.assertIs(SqlPracticeRepository._completed_review_job(
            session, self.context, "job-1", "video-1", "grade_video_practice"), job)
        query = session.scalar.call_args.args[0]
        compiled = query.compile(dialect=mysql.dialect())
        statement = str(compiled)
        for predicate in ("jobs.id =", "jobs.workspace_id =", "jobs.actor_id =", "jobs.resource_type =",
                "jobs.resource_id =", "jobs.operation =", "jobs.status ="):
            self.assertIn(predicate, statement)
        self.assertIn("FOR UPDATE NOWAIT", statement)
        self.assertTrue(query.get_execution_options()["populate_existing"])
        self.assertEqual(set(compiled.params.values()),
            {"job-1", "workspace-1", "student-1", "video", "video-1", "grade_video_practice", "succeeded"})

    def test_missing_or_ineligible_completed_job_is_a_conflict_not_a_fallback(self):
        session = Mock()
        session.scalar.return_value = None
        with self.assertRaises(ControlPlaneConflictError):
            SqlPracticeRepository._completed_review_job(session, self.context, "missing", "video-1", "grade_video_practice")

    def test_known_mysql_lock_conflicts_are_explicit_and_preserve_the_cause(self):
        for code in (3572, 1205, 1213):
            error = OperationalError("SAFE_REVIEW_JOB_SELECTOR", {}, Exception(code, "lock conflict"))
            session = Mock()
            session.scalar.side_effect = error
            with self.subTest(code=code), self.assertRaises(ControlPlaneConflictError) as caught:
                SqlPracticeRepository._completed_review_job(session, self.context, "job-1", "video-1", "grade_video_practice")
            self.assertIs(caught.exception.__cause__, error)

    def test_unrelated_database_and_programming_errors_are_not_disguised_as_lock_conflicts(self):
        for error in (OperationalError("SAFE_REVIEW_JOB_SELECTOR", {}, Exception(1045, "database error")),
                OperationalError("SAFE_REVIEW_JOB_SELECTOR", {}, Exception("1205", "non-numeric code")),
                RuntimeError("unexpected programming error")):
            session = Mock()
            session.scalar.side_effect = error
            with self.subTest(error=type(error).__name__), self.assertRaises(type(error)) as caught:
                SqlPracticeRepository._completed_review_job(session, self.context, "job-1", "video-1", "grade_video_practice")
            self.assertIs(caught.exception, error)


class PracticeReviewFocusSafetyTests(unittest.TestCase):
    _submit = practice_fixtures.PracticeApiIntegrationTests._submit
    _ready = practice_fixtures.PracticeApiIntegrationTests._ready
    _ready_with_types = practice_fixtures.PracticeApiIntegrationTests._ready_with_types
    _run_job = practice_fixtures.PracticeApiIntegrationTests._run_job

    def setUp(self):
        practice_fixtures.PracticeApiIntegrationTests.setUp(self)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace-2", owner_scope_id="other", title="其他课程空间"))

    @staticmethod
    def _weak_grade(data, *, before_grade=None):
        payload = practice_fixtures._grade_payload(data)
        answer = next(answer for answer in payload["answers"] if answer["question_id"] == data["questions"][0]["id"])
        answer["rubric_scores"][0]["earned_points"] = 5
        answer["missing_points"] = ["补充比较与反馈调节之间的关系。"]
        return practice_fixtures._independently_graded(data, payload)

    def _weak(self, *, choices=False):
        _submitted, practice = self._ready_with_types(["single_choice"]) if choices else self._ready()
        self.generator.grade.side_effect = self._weak_grade
        response = self.client.post(f"{self.base}/{practice['id']}/attempts", json={"request_id": str(uuid4()),
            "answers": [{"question_id": question["id"], "answer": "B" if choices else "比较实际输出和目标值，通过反馈调节。"}
                for question in practice["questions"]]})
        self.assertEqual(response.status_code, 202, response.text)
        self._run_job(response.json()["job_id"])
        return practice, response.json()["attempt_id"]

    def _get_focus(self, practice, attempt_id):
        return self.client.get(f"{self.base}/{practice['id']}/review-focus", params={"attempt_id": attempt_id})

    def _variant_body(self, practice, attempt_id):
        question = practice["questions"][0]
        return {"request_id": str(uuid4()), "origin_set_id": practice["id"], "origin_attempt_id": attempt_id,
            "question_count": 3, "question_types": ["short_answer"], "focus_points": [{"question_id": question["id"],
                "point_id": "objective" if question["type"] == "single_choice" else "point-1"}]}

    def _write_focus(self, practice, attempt_id, *, question_ids=None):
        with self.sessions.begin() as session:
            self.repository._video(session, "series-1", "video-1", lock=True)
            saved = self.repository._owned_set(session, self.context, "series-1", "video-1", practice["id"], lock=True)
            return self.repository.review_focus(session, self.context, saved, attempt_id,
                question_ids=question_ids if question_ids is not None else [practice["questions"][0]["id"]])

    def _counts(self):
        with self.sessions() as session:
            return tuple(session.scalar(select(func.count()).select_from(model))
                for model in (Job, PracticeSet, PracticeAttempt, LearningReviewItem))

    def _records(self, practice, attempt_id):
        with self.sessions() as session:
            saved, attempt = session.get(PracticeSet, practice["id"]), session.get(PracticeAttempt, attempt_id)
            return deepcopy(saved.questions), deepcopy(attempt.answers), deepcopy(attempt.result)

    def _save_records(self, practice, attempt_id, questions, answers, result):
        with self.sessions.begin() as session:
            session.get(PracticeSet, practice["id"]).questions = deepcopy(questions)
            attempt = session.get(PracticeAttempt, attempt_id)
            attempt.answers, attempt.result = deepcopy(answers), deepcopy(result)

    @staticmethod
    def _corrupt_presentation(questions, kind):
        question = questions[0]
        if kind == "missing_prompt":
            question.pop("prompt")
        elif kind == "prompt_type":
            question["prompt"] = {}
        elif kind == "blank_prompt":
            question["prompt"] = "   "
        elif kind == "missing_objective":
            question.pop("learning_objective")
        elif kind == "objective_type":
            question["learning_objective"] = {"unsafe": "not-a-label"}
        elif kind == "blank_objective":
            question["learning_objective"] = "   "
        elif kind == "missing_option_text":
            question["options"][0].pop("text")
        elif kind == "option_text_type":
            question["options"][0]["text"] = []
        else:
            question["options"][0]["text"] = "   "

    def _insert_attempt(self, practice, origin_attempt_id, *, job_id, created_at, actor_id="student-1",
                        workspace_id="workspace-1", status="succeeded", attempt_id=None, reuse_job=False):
        attempt_id = attempt_id or str(uuid4())
        with self.sessions.begin() as session:
            origin = session.get(PracticeAttempt, origin_attempt_id)
            payload = {"series_id": "series-1", "video_id": "video-1", "set_id": practice["id"], "attempt_id": attempt_id}
            if reuse_job:
                session.get(Job, job_id).request_payload = payload
            else:
                session.add(Job(id=job_id, workspace_id=workspace_id, actor_id=actor_id, resource_type="video", resource_id="video-1",
                    operation="grade_video_practice", status=status, request_payload=payload,
                    created_at=created_at, updated_at=created_at))
                session.flush()
            session.add(PracticeAttempt(id=attempt_id, set_id=practice["id"], workspace_id=workspace_id, actor_id=actor_id,
                request_id=str(uuid4()), request_hash="review-focus-test", job_id=job_id, answers=deepcopy(origin.answers),
                result=deepcopy(origin.result) if status == "succeeded" else None, created_at=created_at, updated_at=created_at))
        return attempt_id

    @contextmanager
    def _orm_statements(self):
        statements = []

        def observe(state):
            statement = state.statement
            statements.append((str(statement.compile(dialect=mysql.dialect())), state.execution_options,
                getattr(statement, "_for_update_arg", None)))

        event.listen(self.sessions.class_, "do_orm_execute", observe)
        try:
            yield statements
        finally:
            event.remove(self.sessions.class_, "do_orm_execute", observe)

    def test_valid_focus_get_is_owner_scoped_read_only_and_does_not_leak_private_answers(self):
        practice, attempt_id = self._weak()
        before = self._records(practice, attempt_id), self._counts()
        calls = self.generator.generate.await_count, self.generator.grade.await_count
        with self._orm_statements() as statements:
            response = self._get_focus(practice, attempt_id)
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload["scope"], {"workspace_id": "workspace-1", "actor_id": "student-1"})
        self.assertEqual((payload["set_id"], payload["attempt_id"], payload["source_version"]), (practice["id"], attempt_id, 1))
        self.assertEqual(len(payload["points"]), 1)
        self.assertEqual(payload["points"][0]["question_id"], practice["questions"][0]["id"])
        for private in ("reference_answer", "correct_option_ids", "independent_judgments", "source_snapshot", "rubric_scores"):
            self.assertNotIn(private, response.text)
        self.assertTrue(all(statement.lstrip().upper().startswith("SELECT") and lock is None
            for statement, _options, lock in statements))
        self.assertEqual(before, (self._records(practice, attempt_id), self._counts()))
        self.assertEqual(calls, (self.generator.generate.await_count, self.generator.grade.await_count))
        self.assertEqual(len(self._write_focus(practice, attempt_id)), 1)

    def test_incomplete_or_fabricated_saved_answer_bindings_never_authorize_variants(self):
        practice, attempt_id = self._weak()
        originals = self._records(practice, attempt_id)
        counts = self._counts()
        for kind in ("invented_answer", "missing_submission", "duplicate_submission", "bad_submission_id", "missing_result",
                "duplicate_result", "unknown_result", "unhashable_result_id", "bad_result_container", "wrong_type", "wrong_maximum"):
            questions, answers, result = deepcopy(originals)
            if kind == "invented_answer":
                result["answers"][0]["answer"] += "并未实际提交的补充内容。"
            elif kind == "missing_submission":
                answers.pop()
            elif kind == "duplicate_submission":
                answers.append(deepcopy(answers[0]))
            elif kind == "bad_submission_id":
                answers[0]["question_id"] = []
            elif kind == "missing_result":
                result["answers"].pop()
            elif kind == "duplicate_result":
                result["answers"].append(deepcopy(result["answers"][0]))
            elif kind == "unknown_result":
                result["answers"][0]["question_id"] = str(uuid4())
            elif kind == "unhashable_result_id":
                result["answers"][0]["question_id"] = {}
            elif kind == "bad_result_container":
                result["answers"] = {}
            elif kind == "wrong_type":
                result["answers"][0]["question_type"] = "single_choice"
            else:
                result["answers"][0]["max_score"] = 11
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind):
                response = self._get_focus(practice, attempt_id)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["points"], [])
                response = self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id))
                self.assertEqual(response.status_code, 409, response.text)
                self.assertEqual(self._counts(), counts)
                self.assertEqual(self._records(practice, attempt_id), (questions, answers, result))

    def test_malformed_question_arrays_are_not_partially_trusted(self):
        practice, attempt_id = self._weak()
        questions, answers, result = self._records(practice, attempt_id)
        for malformed in ([], {}, [None], [{"id": []}], [questions[0], questions[0]],
                [{**questions[0], "id": ""}, *questions[1:]]):
            self._save_records(practice, attempt_id, malformed, answers, result)
            with self.subTest(malformed=malformed):
                response = self._get_focus(practice, attempt_id)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["points"], [])
                with self.assertRaises(ControlPlaneConflictError):
                    self._write_focus(practice, attempt_id)

    def test_uncertain_or_malformed_grading_evidence_is_not_a_weakness(self):
        practice, attempt_id = self._weak()
        originals = self._records(practice, attempt_id)
        for kind in ("pending_score", "needs_review", "low_confidence", "unanswered", "duplicate_details", "invalid_quote",
                "unsupported_grounding", "bad_citations", "missing_independent", "independent_source", "source_boolean"):
            questions, answers, result = deepcopy(originals)
            answer = result["answers"][0]
            if kind == "pending_score":
                answer["score"] = None
            elif kind == "needs_review":
                answer["needs_review"] = True
            elif kind == "low_confidence":
                answer["confidence"] = 0.5
            elif kind == "unanswered":
                answer["answer"], answers[0]["answer"] = "", ""
            elif kind == "duplicate_details":
                answer["rubric_scores"].append(deepcopy(answer["rubric_scores"][0]))
            elif kind == "invalid_quote":
                answer["rubric_scores"][0]["evidence_quote"] = "没有实际提交的原话"
            elif kind == "unsupported_grounding":
                answer["rubric_scores"][0]["grounding"]["sources"] = ["invented"]
            elif kind == "bad_citations":
                answer["citations"] = [{"slots": "not-a-list"}]
            elif kind == "missing_independent":
                answer["grading_review"].pop("independent_validated_judgment")
            elif kind == "independent_source":
                answer["grading_review"]["independent_validated_judgment"]["source_version"] = 2
            else:
                answer["grading_review"]["source_version"] = True
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind):
                response = self._get_focus(practice, attempt_id)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["points"], [])
                with self.assertRaises(ControlPlaneConflictError):
                    self._write_focus(practice, attempt_id)

    def test_consolidated_and_unknown_questions_cannot_be_selected_as_weak_points(self):
        practice, attempt_id = self._weak()
        with self.assertRaises(ControlPlaneConflictError):
            self._write_focus(practice, attempt_id, question_ids=[practice["questions"][1]["id"]])
        with self.assertRaises(LookupError):
            self._write_focus(practice, attempt_id, question_ids=[str(uuid4())])

    def test_latest_submission_clock_precedes_database_created_time(self):
        practice, original = self._weak()
        older = self._insert_attempt(practice, original, job_id="8" * 26, created_at=datetime(2035, 1, 1))
        latest = self._insert_attempt(practice, original, job_id="9" * 26, created_at=datetime(2020, 1, 1))
        self.assertEqual(self._get_focus(practice, older).json()["points"], [])
        self.assertEqual(len(self._get_focus(practice, latest).json()["points"]), 1)
        with self.assertRaises(ControlPlaneConflictError):
            self._write_focus(practice, older)
        self.assertEqual(len(self._write_focus(practice, latest)), 1)

    def test_latest_ties_use_created_time_then_exact_attempt_id(self):
        practice, original = self._weak()
        job_id = "9" * 26
        oldest = self._insert_attempt(practice, original, job_id=job_id, created_at=datetime(2026, 1, 1),
            attempt_id="ffffffff-ffff-ffff-ffff-ffffffffffff")
        middle = self._insert_attempt(practice, original, job_id=job_id, created_at=datetime(2026, 1, 2),
            attempt_id="11111111-1111-1111-1111-111111111111", reuse_job=True)
        latest = self._insert_attempt(practice, original, job_id=job_id, created_at=datetime(2026, 1, 2),
            attempt_id="99999999-9999-9999-9999-999999999999", reuse_job=True)
        for attempt_id in (oldest, middle):
            with self.subTest(attempt_id=attempt_id):
                self.assertEqual(self._get_focus(practice, attempt_id).json()["points"], [])
                with self.assertRaises(ControlPlaneConflictError):
                    self._write_focus(practice, attempt_id)
        self.assertEqual(len(self._write_focus(practice, latest)), 1)

    def test_newer_pending_failed_or_unreliable_attempt_never_falls_back_to_old_weakness(self):
        practice, original = self._weak()
        latest = self._insert_attempt(practice, original, job_id="9" * 26, created_at=datetime(2026, 1, 1), status="queued")
        for status in ("queued", "running", "retrying", "failed", "cancelled", "succeeded"):
            with self.sessions.begin() as session:
                session.get(Job, "9" * 26).status = status
            with self.subTest(status=status):
                self.assertEqual(self._get_focus(practice, original).json()["points"], [])
                self.assertEqual(self._get_focus(practice, latest).json()["points"], [])
                for attempt_id in (original, latest):
                    with self.assertRaises(ControlPlaneConflictError):
                        self._write_focus(practice, attempt_id)

    def test_newer_foreign_owner_attempts_are_not_latest_for_this_owner(self):
        practice, original = self._weak()
        other_actor = self._insert_attempt(practice, original, job_id="8" * 26, created_at=datetime(2030, 1, 1), actor_id="other-student")
        other_workspace = self._insert_attempt(practice, original, job_id="9" * 26, created_at=datetime(2030, 1, 1), workspace_id="workspace-2")
        self.assertEqual(len(self._get_focus(practice, original).json()["points"]), 1)
        self.assertEqual(len(self._write_focus(practice, original)), 1)
        for foreign in (other_actor, other_workspace):
            with self.subTest(foreign=foreign):
                self.assertEqual(self._get_focus(practice, foreign).json()["points"], [])
                with self.assertRaises(ControlPlaneConflictError):
                    self._write_focus(practice, foreign)

    def test_context_actor_and_workspace_are_enforced_for_reads_and_variants(self):
        practice, attempt_id = self._weak()
        counts = self._counts()
        for context in (WorkspaceContext("workspace-1", "other-student", "other"),
                WorkspaceContext("workspace-2", "student-1", "other")):
            self.context = context
            with self.subTest(context=context):
                self.assertEqual(self._get_focus(practice, attempt_id).status_code, 404)
                self.assertEqual(self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id)).status_code, 404)
                self.assertEqual(self._counts(), counts)

    def test_owned_set_and_published_parent_visibility_are_rechecked(self):
        practice, attempt_id = self._weak()
        counts = self._counts()
        for model, identifier, field, value in ((PracticeSet, practice["id"], "actor_id", "other-student"),
                (PracticeSet, practice["id"], "workspace_id", "workspace-2"),
                (PracticeSet, practice["id"], "deleted_at", datetime(2026, 1, 1)),
                (Workspace, "workspace-1", "deleted_at", datetime(2026, 1, 1)),
                (Series, "series-1", "deleted_at", datetime(2026, 1, 1)),
                (Series, "series-1", "import_published", False),
                (Series, "series-1", "workspace_id", "workspace-2"),
                (Video, "video-1", "deleted_at", datetime(2026, 1, 1))):
            with self.sessions.begin() as session:
                item = session.get(model, identifier)
                old = getattr(item, field)
                setattr(item, field, value)
            try:
                with self.subTest(model=model.__name__, field=field):
                    self.assertEqual(self._get_focus(practice, attempt_id).status_code, 404)
                    self.assertEqual(self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id)).status_code, 404)
                    self.assertEqual(self._counts(), counts)
            finally:
                with self.sessions.begin() as session:
                    setattr(session.get(model, identifier), field, old)

    def test_generation_and_grading_jobs_must_match_owner_resource_operation_and_status(self):
        practice, attempt_id = self._weak()
        with self.sessions() as session:
            jobs = [("generation", session.get(PracticeSet, practice["id"]).job_id),
                ("grading", session.get(PracticeAttempt, attempt_id).job_id)]
        counts = self._counts()
        for kind, job_id in jobs:
            for field, value in (("workspace_id", "workspace-2"), ("actor_id", "other-student"), ("actor_id", None),
                    ("resource_type", "series"), ("resource_id", "other-video"), ("operation", "generate_video_summary"),
                    ("status", "failed"), ("status", "running")):
                with self.sessions.begin() as session:
                    job = session.get(Job, job_id)
                    old = getattr(job, field)
                    setattr(job, field, value)
                try:
                    with self.subTest(kind=kind, field=field, value=value):
                        response = self._get_focus(practice, attempt_id)
                        expected = 200 if kind == "grading" and field == "status" else 404
                        self.assertEqual(response.status_code, expected, response.text)
                        if expected == 200:
                            self.assertEqual(response.json()["points"], [])
                        response = self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id))
                        self.assertEqual(response.status_code, 409, response.text)
                        self.assertEqual(self._counts(), counts)
                finally:
                    with self.sessions.begin() as session:
                        setattr(session.get(Job, job_id), field, old)

    def test_generation_and_grading_job_payloads_bind_exact_set_video_series_and_attempt(self):
        practice, attempt_id = self._weak()
        with self.sessions() as session:
            jobs = [("generation", session.get(PracticeSet, practice["id"]).job_id),
                ("grading", session.get(PracticeAttempt, attempt_id).job_id)]
        counts = self._counts()
        for kind, job_id in jobs:
            with self.sessions() as session:
                original = deepcopy(session.get(Job, job_id).request_payload)
            for field in ("null", "array", "series_id", "video_id", "set_id", *(["attempt_id"] if kind == "grading" else [])):
                payload = None if field == "null" else [] if field == "array" else {**original, field: str(uuid4())}
                with self.sessions.begin() as session:
                    session.get(Job, job_id).request_payload = payload
                try:
                    with self.subTest(kind=kind, field=field):
                        response = self._get_focus(practice, attempt_id)
                        self.assertEqual(response.status_code, 404, response.text)
                        response = self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id))
                        self.assertEqual(response.status_code, 404 if kind == "generation" else 409, response.text)
                        self.assertEqual(self._counts(), counts)
                finally:
                    with self.sessions.begin() as session:
                        session.get(Job, job_id).request_payload = original

    def test_current_source_version_invalidation_does_not_rebind_old_answers(self):
        practice, attempt_id = self._weak()
        originals, counts = self._records(practice, attempt_id), self._counts()
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 2
        response = self._get_focus(practice, attempt_id)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["points"], [])
        self.assertTrue(response.json()["reason"])
        with self.assertRaises(ControlPlaneConflictError):
            self._write_focus(practice, attempt_id)
        self.assertEqual(self._records(practice, attempt_id), originals)
        self.assertEqual(self._counts(), counts)

    def test_terminal_job_current_read_refreshes_stale_identity_map_payload(self):
        practice, attempt_id = self._weak()
        with self.sessions.begin() as session:
            attempt = session.get(PracticeAttempt, attempt_id)
            cached = session.get(Job, attempt.job_id)
            corrupt = {**cached.request_payload, "attempt_id": str(uuid4())}
            session.execute(update(Job).where(Job.id == cached.id).values(request_payload=corrupt)
                .execution_options(synchronize_session=False))
            self.assertNotEqual(cached.request_payload, corrupt)
            refreshed = self.repository._completed_review_job(session, self.context, cached.id, "video-1", "grade_video_practice")
            self.assertIs(refreshed, cached)
            self.assertEqual(refreshed.request_payload, corrupt)
            saved = self.repository._owned_set(session, self.context, "series-1", "video-1", practice["id"], lock=True)
            with self.assertRaises(ControlPlaneConflictError):
                self.repository.review_focus(session, self.context, saved, attempt_id, question_ids=[practice["questions"][0]["id"]])

    def test_owned_set_current_read_refreshes_stale_identity_map_questions(self):
        practice, attempt_id = self._weak()
        with self.sessions.begin() as session:
            cached = session.get(PracticeSet, practice["id"])
            session.execute(update(PracticeSet).where(PracticeSet.id == cached.id).values(questions=[])
                .execution_options(synchronize_session=False))
            self.assertTrue(cached.questions)
            refreshed = self.repository._owned_set(session, self.context, "series-1", "video-1", practice["id"], lock=True)
            self.assertIs(refreshed, cached)
            self.assertEqual(refreshed.questions, [])
            with self.assertRaises(ControlPlaneConflictError):
                self.repository.review_focus(session, self.context, refreshed, attempt_id, question_ids=[practice["questions"][0]["id"]])

    def test_video_current_read_refreshes_stale_identity_map_source_version(self):
        practice, attempt_id = self._weak()
        with self.sessions.begin() as session:
            cached = session.get(Video, "video-1")
            saved = session.get(PracticeSet, practice["id"])
            session.execute(update(Video).where(Video.id == cached.id).values(content_version=2)
                .execution_options(synchronize_session=False))
            self.assertEqual(cached.content_version, 1)
            with self.assertRaises(ControlPlaneConflictError):
                self.repository.review_focus(session, self.context, saved, attempt_id, question_ids=[practice["questions"][0]["id"]])
            self.assertEqual(cached.content_version, 2)

    def test_latest_current_read_refreshes_stale_identity_map_grading_evidence(self):
        practice, attempt_id = self._weak()
        with self.sessions.begin() as session:
            cached = session.get(PracticeAttempt, attempt_id)
            saved = session.get(PracticeSet, practice["id"])
            corrupt = deepcopy(cached.result)
            corrupt["answers"][0]["needs_review"] = True
            session.execute(update(PracticeAttempt).where(PracticeAttempt.id == cached.id).values(result=corrupt)
                .execution_options(synchronize_session=False))
            self.assertFalse(cached.result["answers"][0]["needs_review"])
            with self.assertRaises(ControlPlaneConflictError):
                self.repository.review_focus(session, self.context, saved, attempt_id, question_ids=[practice["questions"][0]["id"]])
            self.assertTrue(cached.result["answers"][0]["needs_review"])

    def test_variant_mutation_uses_current_parent_set_latest_reads_and_nowait_terminal_jobs(self):
        practice, attempt_id = self._weak()
        with self._orm_statements() as statements:
            response = self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id))
        self.assertEqual(response.status_code, 202, response.text)
        locked = [(statement, options, lock) for statement, options, lock in statements if lock is not None]
        positions = {table: next(index for index, (statement, _options, _lock) in enumerate(locked)
            if f"FROM {table} " in statement.replace("\n", " "))
            for table in ("workspaces", "series", "videos", "practice_sets", "practice_attempts")}
        self.assertEqual(list(positions.values()), sorted(positions.values()))
        for position in positions.values():
            statement, options, _lock = locked[position]
            self.assertTrue(options.get("populate_existing"), statement)
        latest = [(statement, options, lock) for statement, options, lock in locked
            if "FROM practice_attempts " in statement.replace("\n", " ")]
        self.assertEqual(len(latest), 1)
        self.assertIn("ORDER BY practice_attempts.job_id DESC, practice_attempts.created_at DESC, practice_attempts.id DESC", latest[0][0])
        self.assertIn("LIMIT", latest[0][0])
        for predicate in ("practice_attempts.set_id =", "practice_attempts.workspace_id =", "practice_attempts.actor_id ="):
            self.assertIn(predicate, latest[0][0])
        terminal = [(statement, options, lock) for statement, options, lock in locked
            if "FROM jobs " in statement.replace("\n", " ")]
        self.assertEqual(len(terminal), 2)
        for statement, options, lock in terminal:
            self.assertTrue(lock.nowait, statement)
            self.assertTrue(options.get("populate_existing"), statement)
            self.assertIn("FOR UPDATE NOWAIT", statement)
            self.assertIn("jobs.status =", statement)

    def test_terminal_job_lock_conflicts_rollback_api_submission_without_new_rows(self):
        practice, attempt_id = self._weak()
        with self.sessions() as session:
            job_ids = (session.get(PracticeSet, practice["id"]).job_id, session.get(PracticeAttempt, attempt_id).job_id)
        originals, counts = self._records(practice, attempt_id), self._counts()
        for job_id in job_ids:
            for code in (3572, 1205, 1213):
                def reject(state):
                    query = state.statement
                    lock = getattr(query, "_for_update_arg", None)
                    compiled = query.compile(dialect=mysql.dialect())
                    if (lock is not None and lock.nowait and "FROM jobs " in str(compiled).replace("\n", " ")
                            and job_id in compiled.params.values()):
                        raise OperationalError("SAFE_TERMINAL_JOB_LOCK", {}, Exception(code, "lock conflict"))

                event.listen(self.sessions.class_, "do_orm_execute", reject)
                try:
                    with self.subTest(job_id=job_id, code=code):
                        response = self.client.post(self.base + "/variants", json=self._variant_body(practice, attempt_id))
                        self.assertEqual(response.status_code, 409, response.text)
                finally:
                    event.remove(self.sessions.class_, "do_orm_execute", reject)
                self.assertEqual(self._counts(), counts)
                self.assertEqual(self._records(practice, attempt_id), originals)

    def test_malformed_choice_presentation_is_not_returned_as_trusted_focus(self):
        practice, attempt_id = self._weak(choices=True)
        originals = self._records(practice, attempt_id)
        for kind in ("missing_prompt", "prompt_type", "blank_prompt", "missing_objective", "objective_type", "blank_objective",
                "missing_option_text", "option_text_type", "blank_option_text"):
            questions, answers, result = deepcopy(originals)
            self._corrupt_presentation(questions, kind)
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind):
                response = self._get_focus(practice, attempt_id)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertNotIn(questions[0]["id"], {point["question_id"] for point in response.json()["points"]})

    def test_malformed_choice_presentation_cannot_authorize_variant_generation(self):
        practice, attempt_id = self._weak(choices=True)
        originals = self._records(practice, attempt_id)
        for kind in ("missing_prompt", "prompt_type", "blank_prompt", "missing_objective", "objective_type", "blank_objective",
                "missing_option_text", "option_text_type", "blank_option_text"):
            questions, answers, result = deepcopy(originals)
            self._corrupt_presentation(questions, kind)
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind), self.assertRaises(ControlPlaneConflictError):
                self._write_focus(practice, attempt_id)

    def test_malformed_short_answer_presentation_is_not_returned_as_trusted_focus(self):
        practice, attempt_id = self._weak()
        originals = self._records(practice, attempt_id)
        for kind in ("missing_prompt", "prompt_type", "blank_prompt", "missing_objective", "objective_type", "blank_objective"):
            questions, answers, result = deepcopy(originals)
            self._corrupt_presentation(questions, kind)
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind):
                response = self._get_focus(practice, attempt_id)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()["points"], [])

    def test_malformed_short_answer_presentation_cannot_authorize_variant_generation(self):
        practice, attempt_id = self._weak()
        originals = self._records(practice, attempt_id)
        for kind in ("missing_prompt", "prompt_type", "blank_prompt", "missing_objective", "objective_type", "blank_objective"):
            questions, answers, result = deepcopy(originals)
            self._corrupt_presentation(questions, kind)
            self._save_records(practice, attempt_id, questions, answers, result)
            with self.subTest(kind=kind), self.assertRaises(ControlPlaneConflictError):
                self._write_focus(practice, attempt_id)


if __name__ == "__main__":
    unittest.main()
