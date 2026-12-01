import asyncio
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm import practice_generator as generator
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError, JobLeaseLostError
from backend.video_summary.practice.reviews import describe_review_question
from backend.video_summary.practice.service import PracticeService, validate_grades
from tools import practice_quality_benchmark as benchmark


class PracticeIndependentWorkflowTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.suite = benchmark.load_suite()
        cls.independent = benchmark.load_independent_reviews(cls.suite)
        cls.cases = {case["case_id"]: case for case in cls.suite["cases"]}

    def setUp(self):
        self.settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=200000, reserved_output_tokens=4000))
        self.configured = generator.ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        self.configured._settings = Mock(return_value=self.settings)
        self.repository = SimpleNamespace(execution_data=Mock(), save_result=Mock(), save_questions=Mock())
        self.reporter = Mock()
        self.service = PracticeService(self.repository, self.configured)

    def grade_data(self, case_id="ros-synonym-correct"):
        case = self.cases[case_id]
        source = deepcopy(self.suite["courses"][case["course_id"]]["source"])
        question = benchmark._prepared_question(benchmark._question(case, source), source)
        return {"source": source, "source_version": source["source_version"], "stale": False, "result": None,
            "questions": [question], "answers": [{"question_id": question["id"], "answer": case["student_answer"]}]}

    def grade_envelope(self, case_id="ros-synonym-correct"):
        case = self.cases[case_id]
        return {"answers": deepcopy(case["replay_response"]["answers"]),
            "source_version": self.suite["courses"][case["course_id"]]["source"]["source_version"],
            "independent_review": deepcopy(self.independent["grades"][case_id]), "review_error": None}

    async def invoke_grade(self, *, data=None, initial=None, independent=None):
        data = self.grade_data() if data is None else data
        self.repository.execution_data.return_value = data
        self.configured._complete = AsyncMock(side_effect=[
            deepcopy(self.cases["ros-synonym-correct"]["replay_response"] if initial is None else initial),
            deepcopy(self.independent["grades"]["ros-synonym-correct"] if independent is None else independent)])
        await self.service.grade("synthetic-owned-claim", self.reporter)
        return self.repository.save_result.call_args.args[1]

    async def test_separately_authored_fixture_has_exact_coverage_and_real_source_quotations(self):
        self.assertEqual(len(self.independent["grades"]), 8)
        self.assertEqual(len(self.independent["choices"]), 3)
        self.assertEqual(self.independent["annotation"]["user_review_status"], "not_reviewed_by_user")
        self.assertEqual(self.independent["annotation"]["source_kind"], "synthetic_non_private")

    async def test_both_grading_prompts_and_schemas_define_premises_not_task_summaries(self):
        _, contracts, _ = benchmark._backend()
        for schema in (contracts.GradedPractice, contracts.IndependentPracticeGrades):
            description = schema.model_json_schema()["$defs"]["PracticeGroundingAssessment"]["properties"]["given_assumptions"]["description"]
            self.assertIn("Use [] when there are no such premises", description)
            self.assertIn("verbatim contiguous spans", description)
            self.assertIn("Explicit input types, equations, and bounds", description)
        for instructions in (generator.GRADING_INSTRUCTIONS, generator.INDEPENDENT_GRADING_INSTRUCTIONS):
            self.assertIn("没有实际明示的局部前提时必须为[]", instructions)
            self.assertIn("已知条件的逐字连续片段", instructions)
            self.assertIn("不包含提问任务、主题或待求结果", instructions)
        self.assertIn("事实的反例与证据不足", generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS)

    async def test_actual_literal_input_types_and_equations_remain_valid_premises(self):
        assumptions = {"ros-synonym-correct": [], "python-alternative-sum": ["普通整数列表 numbers"],
            "math-elimination-correct": ["2x + y = 7", "x - y = 2"]}
        for case_id, given in assumptions.items():
            response = self.grade_envelope(case_id)
            for stage in (response, response["independent_review"]):
                for point in stage["answers"][0]["rubric_scores"]:
                    point["grounding"]["given_assumptions"] = deepcopy(given)
            result = validate_grades(response, self.grade_data(case_id), require_independent_review=True)
            answer = result["answers"][0]
            with self.subTest(case_id=case_id):
                self.assertEqual(answer["score"], 10)
                self.assertFalse(answer["needs_review"])
                self.assertEqual(answer["grading_review"]["status"], "agreed")
                for stage in (answer["grading_review"]["initial_judgment"], answer["grading_review"]["independent_judgments"][0]):
                    self.assertEqual(stage["rubric_scores"][0]["grounding"]["given_assumptions"], given)

    async def test_nonverbatim_live_style_summaries_remain_withheld_and_preserved(self):
        summaries = {"ros-synonym-correct": "题干询问 ROS 2 话题通信中的发布者与订阅者职责。",
            "python-alternative-sum": "题面条件：numbers 是普通整数列表。",
            "math-elimination-correct": "方程组为 2x + y = 7 与 x - y = 2。"}
        for case_id, summary in summaries.items():
            response = self.grade_envelope(case_id)
            for point in response["independent_review"]["answers"][0]["rubric_scores"]:
                point["grounding"]["given_assumptions"] = [summary]
            result = validate_grades(response, self.grade_data(case_id), require_independent_review=True)
            answer = result["answers"][0]
            with self.subTest(case_id=case_id):
                self.assertIsNone(answer["score"])
                self.assertTrue(answer["needs_review"])
                self.assertEqual(answer["grading_review"]["independent_judgments"], response["independent_review"]["answers"])
                self.assertEqual(answer["answer"], self.cases[case_id]["student_answer"])

    async def test_equivalents_partial_credit_negation_and_both_math_methods_keep_gold_scores(self):
        for case_id in ("ros-synonym-correct", "ros-partially-correct", "ros-negation-reversed",
                "python-alternative-sum", "math-substitution-correct", "math-elimination-correct"):
            case = self.cases[case_id]
            observed = await benchmark.replay_production_workflow(case,
                self.suite["courses"][case["course_id"]]["source"], self.independent)
            with self.subTest(case=case_id):
                answer = observed["result"]["answers"][0]
                self.assertEqual(answer["score"], case["expected"]["score"])
                self.assertEqual(answer["grading_review"]["status"], "agreed")
                self.assertFalse(answer["grading_review"]["agreement_is_correctness_proof"])
                self.assertEqual(len(observed["calls"]), 2)
                self.assertEqual(answer["answer"], case["student_answer"])

    async def test_all_eleven_semantic_gaps_are_mapped_without_calling_agreement_correctness(self):
        report = await benchmark.run_workflow_replay(self.suite)
        self.assertEqual(report["raw_gate_summary"]["semantic_gate_gaps_in_controls"], 11)
        self.assertEqual(report["summary"]["baseline_outcomes_matched"], 14)
        self.assertEqual(report["summary"]["controls_withheld_or_rejected"], 13)
        self.assertEqual(report["summary"]["residual_semantic_control_risks"], 2)
        self.assertEqual(report["summary"]["unexpected_errors"], 0)
        self.assertEqual(report["summary"]["blocked_side_effect_attempts"], 0)
        self.assertEqual(report["provider_calls_started"], 0)
        self.assertEqual(report["production_database_writes"], 0)
        self.assertIsNone(report["overall_semantic_quality_passed"])
        residual = {item["control_id"] for item in report["negative_controls"] if item["semantic_risk_remains"]}
        self.assertEqual(residual, {"agree-with-invented-reference", "silently-assume-nonnegative"})
        self.assertTrue(all(item["production_path"] and item["closure_boundary"] for item in report["negative_controls"]))
        self.assertEqual(len(report["correlated_error_demonstrations"]), 7)
        self.assertEqual(report["summary"]["correlated_errors_still_accepted"], 7)
        self.assertTrue(all(not item["semantic_quality_certified"] for item in report["correlated_error_demonstrations"]))

    async def test_seven_bad_initial_grades_withhold_the_entire_question_and_keep_both_judgments(self):
        controls_run = 0
        for case in self.suite["cases"]:
            if case["task"] != "grade":
                continue
            for control in case["negative_controls"]:
                if control.get("production_acceptance_expected") is not True:
                    continue
                controls_run += 1
                bad = benchmark.apply_response_patches(case["replay_response"], control["patches"])
                observed = await benchmark.replay_production_workflow(case,
                    self.suite["courses"][case["course_id"]]["source"], self.independent, response=bad)
                with self.subTest(control=control["control_id"]):
                    answer = observed["result"]["answers"][0]
                    self.assertIsNone(answer["score"])
                    self.assertTrue(answer["needs_review"])
                    self.assertEqual(answer["assessment_status"], "needs_review")
                    self.assertEqual(answer["answer"], case["student_answer"])
                    self.assertEqual(answer["correct_points"], [])
                    self.assertEqual(answer["missing_points"], [])
                    self.assertTrue(all(point["earned_points"] is None for point in answer["rubric_scores"]))
                    self.assertEqual(answer["grading_review"]["initial_judgment"], bad["answers"][0])
                    self.assertEqual(answer["grading_review"]["independent_judgments"], self.independent["grades"][case["case_id"]]["answers"])
                    self.assertEqual(len(observed["calls"]), 2)
        self.assertEqual(controls_run, 7)

    async def test_self_reported_contradiction_or_uncertainty_overrides_high_confidence(self):
        for consistency in ("contradictory", "uncertain"):
            envelope = self.grade_envelope()
            envelope["independent_review"]["answers"][0]["answer_consistency"] = consistency
            result = validate_grades(envelope, self.grade_data(), require_independent_review=True)
            with self.subTest(consistency=consistency):
                self.assertIsNone(result["score"])
                self.assertEqual(result["answers"][0]["grading_review"]["status"], "needs_review")

    async def test_same_total_but_different_rubric_scores_is_disagreement_not_the_lower_score(self):
        data = self.grade_data()
        envelope = self.grade_envelope()
        for point in envelope["answers"][0]["rubric_scores"]:
            point["earned_points"] = 3
        review_points = envelope["independent_review"]["answers"][0]["rubric_scores"]
        review_points[0]["earned_points"], review_points[1]["earned_points"] = 2, 4
        result = validate_grades(envelope, data, require_independent_review=True)
        self.assertIsNone(result["score"])
        self.assertEqual(result["answers"][0]["grading_review"]["status"], "disagreed")

    async def test_source_version_mismatch_cannot_confirm_a_score(self):
        envelope = self.grade_envelope()
        envelope["source_version"] += 1
        result = validate_grades(envelope, self.grade_data(), require_independent_review=True)
        self.assertIsNone(result["score"])
        self.assertEqual(result["answers"][0]["grading_review"]["status"], "needs_review")

    async def test_missing_duplicate_and_other_question_or_rubric_ids_cannot_be_bound(self):
        for invalid in ("missing_question", "duplicate_question", "other_question", "missing_point", "duplicate_point", "other_point"):
            envelope = self.grade_envelope()
            answers = envelope["independent_review"]["answers"]
            if invalid == "missing_question":
                answers.clear()
            elif invalid == "duplicate_question":
                answers.append(deepcopy(answers[0]))
            elif invalid == "other_question":
                answers[0]["question_id"] = "other"
            elif invalid == "missing_point":
                answers[0]["rubric_scores"].pop()
            elif invalid == "duplicate_point":
                answers[0]["rubric_scores"][1] = deepcopy(answers[0]["rubric_scores"][0])
            else:
                answers[0]["rubric_scores"][0]["rubric_id"] = "other-point"
            result = validate_grades(envelope, self.grade_data(), require_independent_review=True)
            with self.subTest(invalid=invalid):
                self.assertIsNone(result["score"])
                self.assertEqual(result["grading_review"]["initial_response"]["answers"], envelope["answers"])
                self.assertEqual(result["grading_review"]["independent_response"], envelope["independent_review"])

    async def test_fabricated_student_or_source_evidence_remains_visible_but_unscored(self):
        for evidence in ("student", "source", "assumption"):
            envelope = self.grade_envelope()
            point = envelope["independent_review"]["answers"][0]["rubric_scores"][0]
            if evidence == "student":
                point["evidence_quote"] = "没有出现的学生引文"
            elif evidence == "source":
                point["grounding"]["sources"][0]["quote"] = "没有出现的课程引文"
            else:
                point["grounding"]["given_assumptions"] = ["不存在的题面假设"]
            result = validate_grades(envelope, self.grade_data(), require_independent_review=True)
            with self.subTest(evidence=evidence):
                self.assertIsNone(result["score"])
                self.assertEqual(result["grading_review"]["independent_response"], envelope["independent_review"])

    async def test_legacy_single_response_from_a_new_grading_action_is_pending_not_silently_trusted(self):
        response = self.cases["ros-synonym-correct"]["replay_response"]
        result = validate_grades(response, self.grade_data(), require_independent_review=True)
        self.assertIsNone(result["score"])
        self.assertEqual(result["answers"][0]["grading_review"]["status"], "missing")
        self.assertEqual(result["grading_review"]["initial_response"], response)
        legacy = validate_grades(response, self.grade_data())
        self.assertEqual(legacy["score"], 10)
        self.assertEqual(legacy["grading_version"], "practice-grounded-v4")

    async def test_malformed_independent_response_retains_received_raw_data_and_initial_opinion(self):
        invalid = {"answers": "完整收到但不符合结构的复核输出"}
        result = await self.invoke_grade(independent=invalid)
        self.assertIsNone(result["score"])
        self.assertEqual(result["answers"][0]["grading_review"]["status"], "failed")
        self.assertEqual(result["grading_review"]["initial_response"], self.cases["ros-synonym-correct"]["replay_response"])
        self.assertEqual(result["grading_review"]["independent_review_responses"][0]["response"], invalid)
        self.assertEqual(self.configured._complete.await_count, 2)

    async def test_unavailable_review_is_pending_and_has_no_automatic_retry(self):
        result = await self.invoke_grade(independent=TimeoutError("private provider failure"))
        self.assertIsNone(result["score"])
        self.assertEqual(result["grading_review"]["review_error"], "unavailable")
        self.assertEqual(self.configured._complete.await_count, 2)
        self.assertNotIn("private provider failure", str(result))
        self.repository.save_result.assert_called_once()

    async def test_later_independent_failure_keeps_all_initial_answers_and_received_review_batches(self):
        from tests.test_practice_context_batches import _budget_for_grades, _grading_data, _response_for, _settings_for_budget
        data = _grading_data()
        self.repository.execution_data.return_value = data
        self.configured._settings.return_value = _settings_for_budget(_budget_for_grades(data, 2))
        reviews = 0
        invalid = {"answers": "received invalid second review batch"}
        async def complete(instructions, payload, response_model, **kwargs):
            nonlocal reviews
            if instructions == generator.INDEPENDENT_GRADING_INSTRUCTIONS:
                reviews += 1
                if reviews == 2:
                    return invalid
            return _response_for(instructions, payload)
        self.configured._complete = AsyncMock(side_effect=complete)
        await self.service.grade("synthetic-owned-claim", self.reporter)
        result = self.repository.save_result.call_args.args[1]
        self.assertEqual(len(result["grading_review"]["initial_response"]["answers"]), 6)
        self.assertEqual(len(result["grading_review"]["independent_response"]["answers"]), 2)
        self.assertEqual(len(result["grading_review"]["independent_review_responses"]), 2)
        self.assertEqual(result["grading_review"]["independent_review_responses"][-1]["response"], invalid)
        self.assertEqual(self.configured._complete.await_count, 5)
        self.assertTrue(all(answer["score"] is None for answer in result["answers"]))
        self.assertEqual([answer["answer"] for answer in result["answers"]], [answer["answer"] for answer in data["answers"]])

    async def test_independent_inputs_hide_initial_scores_feedback_and_reference_but_keep_full_source_answer(self):
        result = await self.invoke_grade()
        first, second = self.configured._complete.call_args_list
        self.assertEqual(first.args[0], generator.GRADING_INSTRUCTIONS)
        self.assertEqual(second.args[0], generator.INDEPENDENT_GRADING_INSTRUCTIONS)
        self.assertIs(first.kwargs["settings"], second.kwargs["settings"])
        data = self.grade_data()
        for request in (first, second):
            self.assertEqual(request.args[1]["source"], data["source"])
            self.assertEqual(request.args[1]["source_version"], data["source_version"])
            self.assertEqual(request.args[1]["questions_and_untrusted_student_answers"][0]["student_answer"].encode(),
                data["answers"][0]["answer"].encode())
        question = second.args[1]["questions_and_untrusted_student_answers"][0]
        self.assertFalse({"reference_answer", "correct_option_ids", "feedback", "score", "earned_points"} & set(question))
        self.assertEqual(question["rubric"], data["questions"][0]["rubric"])
        self.assertEqual(result["answers"][0]["answer"], data["answers"][0]["answer"])
        self.assertTrue(any("独立复核" in call.args[2] for call in self.reporter.update.call_args_list))

    async def test_cancellation_lease_and_source_changes_before_independent_call_never_publish(self):
        for failure in (GenerateCancelledError("cancelled"), JobLeaseLostError("lost"), ContentVersionConflictError("changed")):
            self.repository.execution_data.side_effect = [self.grade_data(), self.grade_data(), failure]
            self.configured._complete = AsyncMock(return_value=self.cases["ros-synonym-correct"]["replay_response"])
            self.repository.save_result.reset_mock()
            with self.subTest(failure=type(failure)), self.assertRaises(type(failure)):
                await self.service.grade("synthetic-owned-claim", self.reporter)
            self.configured._complete.assert_awaited_once()
            self.repository.save_result.assert_not_called()

    async def test_async_cancel_before_independent_call_propagates_without_publication(self):
        data = self.grade_data()
        self.configured._complete = AsyncMock(return_value=self.cases["ros-synonym-correct"]["replay_response"])
        guard = AsyncMock(side_effect=[None, asyncio.CancelledError()])
        with self.assertRaises(asyncio.CancelledError):
            await self.configured.grade(data, before_grade=guard)
        self.configured._complete.assert_awaited_once()

    async def test_second_request_preflight_happens_before_the_first_model_call(self):
        data = self.grade_data()
        self.configured._complete = AsyncMock()
        oversized = generator.INDEPENDENT_GRADING_INSTRUCTIONS + "完整独立要求不能删减" * 20000
        with patch.object(generator, "INDEPENDENT_GRADING_INSTRUCTIONS", oversized):
            self.configured._settings.return_value = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=12000, reserved_output_tokens=2000))
            with self.assertRaises(UserVisibleError) as raised:
                await self.configured.grade(data)
        self.assertEqual(raised.exception.code, "practice_context_too_large")
        self.configured._complete.assert_not_awaited()

    async def test_saved_history_is_not_regraded_rewritten_or_loaded_into_settings(self):
        data = self.grade_data()
        data["result"] = {"grading_version": "practice-grounded-v4", "score": 10, "answers": []}
        self.repository.execution_data.return_value = data
        self.configured._complete = AsyncMock()
        await self.service.grade("synthetic-owned-claim", self.reporter)
        self.configured._complete.assert_not_awaited()
        self.configured._settings.assert_not_called()
        self.repository.save_result.assert_not_called()

    async def test_empty_or_objective_only_actions_make_no_model_or_settings_calls(self):
        data = self.grade_data()
        data["answers"][0]["answer"] = ""
        self.configured._complete = AsyncMock()
        self.assertEqual(await self.configured.grade(data), {"answers": []})
        data["questions"][0]["type"] = "single_choice"
        data["answers"][0]["answer"] = "A"
        self.assertEqual(await self.configured.grade(data), {"answers": []})
        self.configured._complete.assert_not_awaited()
        self.configured._settings.assert_not_called()

    async def test_blind_choice_never_reads_reference_or_explanations_and_clear_case_saves_once(self):
        case = self.cases["ros-clear-choice-review"]
        observed = await benchmark.replay_production_workflow(case,
            self.suite["courses"][case["course_id"]]["source"], self.independent)
        self.assertTrue(observed["production_accepted"])
        self.assertEqual([call["stage"] for call in observed["calls"]], ["generate", "choice_independent", "choice_review"])
        self.assertTrue(observed["independent_hidden_fields_absent"])
        blind = observed["calls"][1]["payload"]
        self.assertTrue(all(all(set(option) == {"id", "text"} for option in question["options"]) for question in blind["questions"]))
        self.assertNotIn("independent_review", observed["calls"][2]["payload"])

    async def test_unknown_speed_and_two_equivalent_single_choice_answers_stop_before_reference_review(self):
        for case_id in ("ros-ambiguous-choice-review", "python-two-semantic-correct-options"):
            case = self.cases[case_id]
            observed = await benchmark.replay_production_workflow(case,
                self.suite["courses"][case["course_id"]]["source"], self.independent)
            with self.subTest(case=case_id):
                self.assertFalse(observed["production_accepted"])
                self.assertEqual(observed["rejection"]["code"], "practice_choice_review_rejected")
                self.assertNotIn("choice_review", [call["stage"] for call in observed["calls"]])
                self.assertEqual([call["stage"] for call in observed["calls"][-2:]],
                    ["generate", "choice_independent"])
                expected_generation_calls = 2 if case_id == "ros-ambiguous-choice-review" else 1
                self.assertEqual([call["stage"] for call in observed["calls"]].count("generate"),
                    expected_generation_calls)

    async def test_multiple_choice_preserves_both_equivalent_correct_options(self):
        case = deepcopy(self.cases["python-two-semantic-correct-options"])
        case["question"]["type"] = "multiple_choice"
        case["question"]["correct_option_ids"] = ["A", "B"]
        observed = await benchmark.replay_production_workflow(case,
            self.suite["courses"][case["course_id"]]["source"], self.independent)
        self.assertTrue(observed["production_accepted"])
        self.assertEqual(len(observed["calls"]), 3)
        self.assertEqual(observed["calls"][1]["response"]["questions"][0]["independently_correct_option_ids"], ["A", "B"])

    async def test_reference_phase_cannot_override_blind_option_judgments(self):
        case = deepcopy(self.cases["ros-clear-choice-review"])
        bad_reference = deepcopy(case["replay_response"])
        bad_reference["questions"][0]["independently_correct_option_ids"] = ["B"]
        observed = await benchmark.replay_production_workflow(case,
            self.suite["courses"][case["course_id"]]["source"], self.independent, response=bad_reference)
        self.assertFalse(observed["production_accepted"])
        self.assertEqual(observed["rejection"]["code"], "practice_choice_review_rejected")
        self.assertEqual(len(observed["calls"]), 3)

    async def test_weak_focus_requires_both_evidence_validated_judgments_not_just_an_agreed_label(self):
        data = self.grade_data("ros-partially-correct")
        result = validate_grades(self.grade_envelope("ros-partially-correct"), data, require_independent_review=True)
        question, answer = data["questions"][0], result["answers"][0]
        evidence = describe_review_question(question, answer, attempt_status="succeeded", grading_version=result["grading_version"],
            source_version=data["source_version"])
        self.assertEqual(evidence["assessment_status"], "weak")
        for invalid in ("missing_trace", "missing_raw", "missing_validated", "score", "source", "evidence", "id", "malformed_citations"):
            changed = deepcopy(answer)
            if invalid == "missing_trace":
                changed.pop("grading_review")
                changed.pop("grading_version")
            elif invalid == "missing_raw":
                changed["grading_review"].pop("initial_judgment")
            elif invalid == "missing_validated":
                changed["grading_review"].pop("independent_validated_judgment")
            elif invalid == "score":
                changed["grading_review"]["independent_validated_judgment"]["rubric_scores"][0]["earned_points"] = 0
            elif invalid == "source":
                changed["grading_review"]["source_version"] += 1
            elif invalid == "evidence":
                changed["grading_review"]["initial_judgment"]["rubric_scores"][0]["grounding"]["sources"][0]["quote"] = "伪造"
            elif invalid == "malformed_citations":
                changed["grading_review"]["independent_validated_judgment"]["rubric_scores"][0]["grounding"]["citations"][0]["slots"] = None
            else:
                changed["grading_review"]["independent_validated_judgment"]["question_id"] = "other"
            evidence = describe_review_question(question, changed, attempt_status="succeeded", grading_version=result["grading_version"],
                source_version=data["source_version"])
            with self.subTest(invalid=invalid):
                self.assertEqual(evidence["assessment_status"], "needs_review")
                self.assertEqual(evidence["weak_points"], [])

    async def test_unexpected_workflow_exception_is_reported_not_certified_as_a_valid_rejection(self):
        case = self.cases["ros-synonym-correct"]
        with patch.object(PracticeService, "grade", new=AsyncMock(side_effect=AssertionError("guard failed"))):
            observed = await benchmark.replay_production_workflow(case,
                self.suite["courses"][case["course_id"]]["source"], self.independent)
        self.assertTrue(observed["unexpected_error"])
        self.assertEqual(observed["rejection"]["type"], "AssertionError")


if __name__ == "__main__":
    unittest.main()
