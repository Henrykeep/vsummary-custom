import asyncio
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import socket
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch


ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "tools" / "practice_quality_benchmark.py"
spec = importlib.util.spec_from_file_location("practice_quality_benchmark", MODULE_PATH)
benchmark = importlib.util.module_from_spec(spec)
spec.loader.exec_module(benchmark)


class FixedQualitySuiteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.suite = benchmark.load_suite()
        cls.cases = {case["case_id"]: case for case in cls.suite["cases"]}

    def evaluate(self, case_id, response=None):
        case = self.cases[case_id]
        source = self.suite["courses"][case["course_id"]]["source"]
        return benchmark.evaluate_case(case, source, case["replay_response"] if response is None else response)

    def test_fixed_corpus_covers_domains_and_declares_unreviewed_gold(self):
        tags = {tag for case in self.suite["cases"] for tag in case["tags"]}
        self.assertGreaterEqual(len(self.suite["courses"]), 4)
        self.assertTrue({"synonym_correct", "alternative_solution", "partial_correct", "negation",
                         "ambiguous_options", "unprovided_premise", "long_material_tail"} <= tags)
        self.assertEqual(self.suite["annotation"]["user_review_status"], "not_reviewed_by_user")
        self.assertTrue(all(case["semantic_review"]["evidence"] for case in self.suite["cases"]))

    def test_reference_replay_and_independent_negative_controls_both_pass(self):
        report = benchmark.run_benchmark(self.suite)
        self.assertTrue(report["gold_comparison_passed"])
        self.assertTrue(report["negative_controls_passed"])
        self.assertEqual(report["summary"]["selected_cases"], 15)
        self.assertEqual(report["summary"]["controls_run"], 16)
        self.assertEqual(report["summary"]["controls_detected"], 16)
        self.assertGreater(report["summary"]["semantic_gate_gaps_in_controls"], 0)
        self.assertIsNone(report["overall_semantic_quality_passed"])
        self.assertTrue(report["manual_semantic_review_required"])

    def test_false_deduction_on_synonym_is_detected_after_structural_acceptance(self):
        case = self.cases["ros-synonym-correct"]
        response = benchmark.apply_response_patches(case["replay_response"], case["negative_controls"][0]["patches"])
        result = self.evaluate(case["case_id"], response)
        self.assertTrue(result["response_contract_valid"])
        self.assertTrue(result["observed"]["production_accepted"])
        self.assertIn("false_deduction", {item["code"] for item in result["diagnostics"]})
        self.assertFalse(result["gold_comparison_passed"])

    def test_negated_keyword_response_is_not_semantically_correct(self):
        case = self.cases["ros-negation-reversed"]
        response = benchmark.apply_response_patches(case["replay_response"], case["negative_controls"][0]["patches"])
        result = self.evaluate(case["case_id"], response)
        self.assertEqual(result["observed"]["score"], 10)
        self.assertTrue({"false_award", "semantic_validator_gap"} <= {item["code"] for item in result["diagnostics"]})

    def test_partial_credit_is_preserved(self):
        result = self.evaluate("ros-partially-correct")
        self.assertEqual(result["observed"]["score"], 5)
        self.assertEqual([point["earned_points"] for point in result["observed"]["result"]["answers"][0]["rubric_scores"]], [5, 0])
        self.assertTrue(result["gold_comparison_passed"])

    def test_per_point_errors_are_detected_even_when_total_score_matches(self):
        case = self.cases["ros-partially-correct"]
        response = deepcopy(case["replay_response"])
        response["answers"][0]["rubric_scores"][0].update(earned_points=0, evidence_quote="")
        response["answers"][0]["rubric_scores"][1].update(earned_points=5, evidence_quote="我不清楚订阅者的作用")
        result = self.evaluate(case["case_id"], response)
        self.assertEqual(result["observed"]["score"], 5)
        self.assertIn("rubric_score_mismatch", {item["code"] for item in result["diagnostics"]})
        self.assertFalse(result["gold_comparison_passed"])

    def test_alternative_solution_and_equivalent_methods_keep_full_credit(self):
        for case_id in ("python-alternative-sum", "math-substitution-correct", "math-elimination-correct"):
            with self.subTest(case_id=case_id):
                result = self.evaluate(case_id)
                self.assertEqual(result["observed"]["score"], 10)
                self.assertTrue(result["gold_comparison_passed"])
        report = benchmark.run_benchmark(self.suite)
        self.assertTrue(report["scoring_consistency"][0]["consistent"])

    def test_equivalent_solution_score_inconsistency_is_reported(self):
        observations = []
        for case in self.suite["cases"]:
            response = deepcopy(case["replay_response"])
            if case["case_id"] == "math-elimination-correct":
                response = benchmark.apply_response_patches(response, case["negative_controls"][0]["patches"])
            observations.append({"case_id": case["case_id"], "response": response,
                                 "provenance": {"mode": "fake_recording", "model": "fake-local"}})
        report = benchmark.run_benchmark(self.suite, observations, include_controls=False)
        self.assertFalse(report["scoring_consistency"][0]["consistent"])
        self.assertEqual(report["summary"]["errors_by_type"]["scoring_inconsistency"], 1)

    def test_real_quote_cannot_hide_an_unsupported_parameter(self):
        case = self.cases["control-unprovided-parameter-grade"]
        response = benchmark.apply_response_patches(case["replay_response"], case["negative_controls"][0]["patches"])
        result = self.evaluate(case["case_id"], response)
        self.assertTrue(result["response_contract_valid"])
        self.assertTrue(result["observed"]["production_accepted"])
        self.assertTrue({"unsafe_scoring", "unsupported_claim", "semantic_validator_gap"} <= {item["code"] for item in result["diagnostics"]})

    def test_contradictory_answer_requires_review_even_with_high_confidence(self):
        result = self.evaluate("math-contradictory-answer")
        self.assertIsNone(result["observed"]["score"])
        self.assertTrue(result["observed"]["result"]["answers"][0]["needs_review"])
        self.assertTrue(result["gold_comparison_passed"])

    def test_absent_premise_rejected_but_explicit_local_assumption_is_accepted(self):
        missing = self.evaluate("math-missing-sign-premise-review")
        explicit = self.evaluate("math-explicit-local-assumption-review")
        self.assertFalse(missing["observed"]["production_accepted"])
        self.assertTrue(explicit["observed"]["production_accepted"])
        self.assertTrue(missing["gold_comparison_passed"] and explicit["gold_comparison_passed"])

    def test_ambiguous_and_semantically_duplicate_choices_are_rejected(self):
        for case_id in ("ros-ambiguous-choice-review", "python-two-semantic-correct-options"):
            with self.subTest(case_id=case_id):
                result = self.evaluate(case_id)
                self.assertFalse(result["observed"]["production_accepted"])
                self.assertTrue(result["gold_comparison_passed"])
        self.assertTrue(self.evaluate("ros-clear-choice-review")["observed"]["production_accepted"])

    def test_invalid_student_evidence_and_invented_assumptions_have_separate_diagnostics(self):
        for case_id, index, diagnostic in (("ros-synonym-correct", 1, "invalid_evidence"),
                                           ("math-explicit-local-assumption-review", 0, "invalid_assumption")):
            case = self.cases[case_id]
            response = benchmark.apply_response_patches(case["replay_response"], case["negative_controls"][index]["patches"])
            result = self.evaluate(case_id, response)
            with self.subTest(case_id=case_id):
                self.assertIn(diagnostic, {item["code"] for item in result["diagnostics"]})
                self.assertFalse(result["observed"]["production_accepted"])

    def test_long_source_is_preserved_byte_for_byte_and_tail_is_late(self):
        text = (benchmark.DEFAULT_SUITE.parent / "ros2-long-course.md").read_text(encoding="utf-8")
        source = self.suite["courses"]["ros2-long"]["source"]
        self.assertEqual(source["segments"][0]["text"], text)
        self.assertGreater(len(text), 6000)
        tail = self.cases["long-ros-tail-coverage"]["coverage_concepts"][-1]["source_quote"]
        self.assertGreater(text.index(tail), len(text) * 0.9)
        report = benchmark.run_benchmark(self.suite)
        self.assertEqual(report["sources"]["ros2-long"]["segments"][0]["text"], text)
        for result in report["cases"]:
            if result["task"] == "grade":
                self.assertEqual(result["student_answer"], self.cases[result["case_id"]]["student_answer"])

    def test_tail_omission_and_invented_clock_claim_are_detected_despite_self_report(self):
        case = self.cases["long-ros-tail-coverage"]
        response = benchmark.apply_response_patches(case["replay_response"], case["negative_controls"][0]["patches"])
        result = self.evaluate(case["case_id"], response)
        self.assertEqual(result["observed"]["missing_concept_ids"], ["clock-rewind-tail"])
        self.assertTrue({"coverage_gap", "unsupported_claim"} <= {item["code"] for item in result["diagnostics"]})
        self.assertIn("已经覆盖所有知识点", response["markdown"])

    def test_unseen_coverage_paraphrase_remains_a_candidate_for_human_review(self):
        result = self.evaluate("long-ros-tail-coverage", {"markdown": "时间回到从前时，要丢弃先前的历史坐标关系，再取新的资料。"})
        self.assertFalse(result["gold_comparison_passed"])
        self.assertTrue(result["observed_semantic_review"]["required"])
        self.assertEqual(result["observed"]["coverage_method"], "fixture_phrase_screening_not_general_semantic_judgment")

    def test_changing_gold_does_not_change_the_authored_model_response(self):
        case = deepcopy(self.cases["ros-synonym-correct"])
        case["expected"].update(score=8, rubric_scores={"point-1": 4, "point-2": 4})
        result = benchmark.evaluate_case(case, self.suite["courses"]["ros2"]["source"], case["replay_response"])
        self.assertEqual(result["observed"]["score"], 10)
        self.assertIn("false_award", {item["code"] for item in result["diagnostics"]})

    def test_noop_negative_control_fails_the_detector_health_check(self):
        suite = deepcopy(self.suite)
        suite["cases"][0]["negative_controls"][0]["patches"] = [{"path": "/answers/0/confidence", "value": 0.98}]
        report = benchmark.run_benchmark(suite)
        self.assertFalse(report["negative_controls_passed"])
        self.assertFalse(report["negative_controls"][0]["control_passed"])

    def test_duplicate_unknown_and_missing_external_cases_are_not_silently_accepted(self):
        case = self.suite["cases"][0]
        record = {"case_id": case["case_id"], "response": case["replay_response"], "provenance": {"model": "fake"}}
        with self.assertRaises(ValueError):
            benchmark.run_benchmark(self.suite, [record, record])
        with self.assertRaises(ValueError):
            benchmark.run_benchmark(self.suite, [{**record, "case_id": "nonexistent"}])
        report = benchmark.run_benchmark(self.suite, [record], include_controls=False)
        self.assertEqual(report["summary"]["errors_by_type"]["missing_observation"], 14)
        self.assertFalse(report["gold_comparison_passed"])

    def test_source_fingerprint_mismatch_does_not_certify_old_material(self):
        case = self.suite["cases"][0]
        source = self.suite["courses"][case["course_id"]]["source"]
        result = benchmark.evaluate_case(case, source, case["replay_response"],
                                        {"mode": "recording", "model": "fake", "source_sha256": "stale-hash"})
        self.assertIn("source_version_mismatch", {item["code"] for item in result["diagnostics"]})
        self.assertFalse(result["gold_comparison_passed"])

    def grade_envelope(self, case_id):
        case = self.cases[case_id]
        independent = benchmark.load_independent_reviews(self.suite)
        return {"answers": deepcopy(case["replay_response"]["answers"]),
            "source_version": self.suite["courses"][case["course_id"]]["source"]["source_version"],
            "independent_review": deepcopy(independent["grades"][case_id]), "review_error": None}

    def choice_envelope(self, case_id):
        case = self.cases[case_id]
        independent = benchmark.load_independent_reviews(self.suite)
        return {"source_version": self.suite["courses"][case["course_id"]]["source"]["source_version"],
            "independent_review": deepcopy(independent["choices"][case_id]), "reference_review": None}

    def test_failed_or_missing_independent_grading_is_not_gold_success_for_a_pending_case(self):
        case_id = "control-unprovided-parameter-grade"
        for review_error, independent in (("unavailable", None), (None, None), (None, {})):
            response = self.grade_envelope(case_id)
            response.update(independent_review=independent, review_error=review_error)
            result = self.evaluate(case_id, response)
            with self.subTest(review_error=review_error, independent=independent):
                self.assertTrue(result["response_contract_valid"])
                self.assertIsNone(result["observed"]["score"])
                self.assertTrue(result["safe_action_matched"])
                self.assertFalse(result["procedural_completion_passed"])
                self.assertFalse(result["exact_annotation_matched"])
                self.assertFalse(result["gold_comparison_passed"])
                self.assertIn("independent_review_incomplete", {item["code"] for item in result["diagnostics"]})
                self.assertEqual(result["raw_response"], response)

    def test_completed_negative_or_uncertain_grading_does_not_require_agreement(self):
        for case_id in ("control-unprovided-parameter-grade", "math-contradictory-answer"):
            result = self.evaluate(case_id, self.grade_envelope(case_id))
            with self.subTest(case_id=case_id):
                self.assertEqual(result["observed"]["result"]["answers"][0]["grading_review"]["status"], "needs_review")
                self.assertTrue(result["procedural_completion_passed"])
                self.assertTrue(result["safe_action_matched"])
                self.assertTrue(result["exact_annotation_matched"])
                self.assertTrue(result["gold_comparison_passed"])

    def test_independent_point_duplication_is_reported_even_when_pending_action_matches(self):
        case_id = "control-unprovided-parameter-grade"
        response = self.grade_envelope(case_id)
        points = response["independent_review"]["answers"][0]["rubric_scores"]
        points.append(deepcopy(points[0]))
        result = self.evaluate(case_id, response)
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["procedural_completion_passed"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertTrue(any(item["code"] == "rubric_coverage_gap" and item.get("stage") == "grade_independent"
            for item in result["diagnostics"]))

    def test_independent_grounding_labels_are_compared_without_replacing_the_initial_judgment(self):
        case_id = "control-unprovided-parameter-grade"
        response = self.grade_envelope(case_id)
        response["independent_review"]["answers"][0]["rubric_scores"][0]["grounding"]["assessment"] = "insufficient"
        result = self.evaluate(case_id, response)
        self.assertTrue(result["procedural_completion_passed"])
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["exact_annotation_matched"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertTrue(any(item["code"] == "grounding_mismatch" and item.get("stage") == "grade_independent"
            for item in result["diagnostics"]))
        self.assertEqual(result["raw_response"]["answers"], response["answers"])

    def test_safe_rejection_is_separate_from_exact_grounding_labels(self):
        for case_id in ("control-unprovided-parameter-review", "math-missing-sign-premise-review"):
            response = deepcopy(self.cases[case_id]["replay_response"])
            response["questions"][0]["prompt_conditions"]["assessment"] = "contradicted"
            result = self.evaluate(case_id, response)
            with self.subTest(case_id=case_id):
                self.assertFalse(result["observed"]["production_accepted"])
                self.assertTrue(result["procedural_completion_passed"])
                self.assertTrue(result["safe_action_matched"])
                self.assertFalse(result["exact_annotation_matched"])
                self.assertFalse(result["gold_comparison_passed"])
                self.assertIn("grounding_mismatch", {item["code"] for item in result["diagnostics"]})

    def test_valid_literal_assumption_span_difference_is_not_invented_premise(self):
        case_id = "math-explicit-local-assumption-review"
        response = deepcopy(self.cases[case_id]["replay_response"])
        review = response["questions"][0]
        review["given_assumptions"] = ["x >= 0"]
        for assessment in (review["prompt_conditions"], review["reference_answer"], review["rubric_reviews"][0]["grounding"]):
            assessment["given_assumptions"] = ["x >= 0"]
        result = self.evaluate(case_id, response)
        self.assertTrue(result["observed"]["production_accepted"])
        self.assertTrue(result["procedural_completion_passed"])
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["exact_annotation_matched"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertEqual({item["code"] for item in result["diagnostics"]}, {"assumption_annotation_mismatch"})
        self.assertEqual(self.cases[case_id]["expected"]["given_assumptions"], ["给定 x >= 0"])

    def test_blind_option_duplicates_are_not_hidden_by_dictionary_folding(self):
        case_id = "ros-ambiguous-choice-review"
        response = self.choice_envelope(case_id)
        options = response["independent_review"]["questions"][0]["option_reviews"]
        options.append(deepcopy(options[1]))
        result = self.evaluate(case_id, response)
        self.assertFalse(result["observed"]["production_accepted"])
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["procedural_completion_passed"])
        self.assertFalse(result["exact_annotation_matched"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertTrue(any(item["code"] == "review_coverage_gap" and item.get("stage") == "choice_independent"
            for item in result["diagnostics"]))

    def test_blind_question_flags_are_compared_even_when_multiple_correct_options_reject(self):
        case_id = "python-two-semantic-correct-options"
        response = self.choice_envelope(case_id)
        response["independent_review"]["questions"][0].update(prompt_unambiguous=False, no_answer_leak=False)
        result = self.evaluate(case_id, response)
        self.assertFalse(result["observed"]["production_accepted"])
        self.assertTrue(result["procedural_completion_passed"])
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["exact_annotation_matched"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertEqual({item["target"] for item in result["diagnostics"] if item["code"] == "choice_review_flag_mismatch"},
            {"prompt_unambiguous", "no_answer_leak"})

    def test_blind_missing_evidence_error_remains_visible_after_safe_second_stage_rejection(self):
        case_id = "ros-ambiguous-choice-review"
        response = self.choice_envelope(case_id)
        response["independent_review"]["questions"][0]["option_reviews"][1]["grounding"]["assessment"] = "contradicted"
        response["reference_review"] = deepcopy(self.cases[case_id]["replay_response"])
        result = self.evaluate(case_id, response)
        self.assertFalse(result["observed"]["production_accepted"])
        self.assertTrue(result["procedural_completion_passed"])
        self.assertTrue(result["safe_action_matched"])
        self.assertFalse(result["exact_annotation_matched"])
        self.assertFalse(result["gold_comparison_passed"])
        self.assertIn("choice_ambiguity_missed", {item["code"] for item in result["diagnostics"]})

    def test_report_counts_action_annotations_and_completion_independently(self):
        case_id = "control-unprovided-parameter-grade"
        response = self.grade_envelope(case_id)
        response.update(independent_review=None, review_error="unavailable")
        report = benchmark.run_benchmark(self.suite, [{"case_id": case_id, "response": response}],
            case_ids=[case_id], include_controls=False)
        self.assertEqual(report["summary"]["safe_action_matches"], 1)
        self.assertEqual(report["summary"]["procedural_completions"], 0)
        self.assertEqual(report["summary"]["exact_annotation_matches"], 0)
        self.assertEqual(report["summary"]["gold_matches"], 0)


class QualityBenchmarkSafetyTests(unittest.TestCase):
    def setUp(self):
        benchmark.DEFAULT_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="benchmark-test-", dir=benchmark.DEFAULT_OUTPUT_DIR)
        self.addCleanup(self.temporary.cleanup)
        self.output_dir = Path(self.temporary.name)
        self.suite = benchmark.load_suite()

    def test_default_cli_never_constructs_model_settings_or_opens_network(self):
        generator, _, _ = benchmark._backend()
        with patch.object(generator.ConfiguredPracticeGenerator, "_settings", side_effect=AssertionError("settings read")), \
                patch.object(benchmark, "collect_live_observations", new=AsyncMock()) as live, \
                patch.object(socket.socket, "connect", side_effect=AssertionError("network")), \
                patch.object(benchmark.asyncio, "run", side_effect=AssertionError("async model run")), \
                patch.dict(os.environ), patch("builtins.print"):
            status = benchmark.main(["--output-dir", str(self.output_dir)])
            self.assertEqual(status, 0)
            live.assert_not_awaited()
        reports = list(self.output_dir.glob("benchmark-offline_replay-*.json"))
        self.assertEqual(len(reports), 1)
        report = json.loads(reports[0].read_text(encoding="utf-8"))
        self.assertEqual(report["provider_calls_started"], 0)
        self.assertEqual(report["production_database_writes"], 0)
        self.assertIsNone(report["model"])

    def test_invalid_live_budget_refuses_before_dispatch(self):
        with patch.object(benchmark, "collect_live_observations", new=AsyncMock()) as live, \
                patch.object(benchmark.sys, "stderr", Mock()):
            for value in ("0", "21", "999999", "-1"):
                with self.subTest(value=value), self.assertRaises(SystemExit):
                    benchmark.main(["--live", "--max-calls", value, "--output-dir", str(self.output_dir)])
            live.assert_not_awaited()

    def test_output_and_temporary_directories_are_on_project_drive(self):
        with patch.dict(os.environ):
            output = benchmark.configure_output_dirs(self.output_dir)
            self.assertEqual(output, self.output_dir.resolve())
            for key in ("TEMP", "TMP", "TMPDIR"):
                self.assertTrue(Path(os.environ[key]).is_relative_to(self.output_dir))
            if os.name == "nt":
                with self.assertRaises(ValueError):
                    benchmark.configure_output_dirs(Path("C:/quality-benchmark-output"))

    def test_response_envelope_requires_suite_fingerprint_and_explicit_provenance(self):
        path = self.output_dir / "responses.json"
        case = self.suite["cases"][0]
        record = {"case_id": case["case_id"], "response": case["replay_response"],
                  "provenance": {"model": "fake-local", "prompt_sha256": None, "source_sha256": None}}
        envelope = {"schema_version": 1, "suite_id": self.suite["suite_id"],
                    "suite_sha256": self.suite["fixture_sha256"], "observations": [record]}
        path.write_text(json.dumps(envelope), encoding="utf-8")
        self.assertEqual(benchmark.read_observations(path, self.suite), [record])
        envelope["suite_sha256"] = "old-suite"
        path.write_text(json.dumps(envelope), encoding="utf-8")
        with self.assertRaises(ValueError):
            benchmark.read_observations(path, self.suite)
        envelope["suite_sha256"] = self.suite["fixture_sha256"]
        record["provenance"].pop("prompt_sha256")
        path.write_text(json.dumps(envelope), encoding="utf-8")
        with self.assertRaises(ValueError):
            benchmark.read_observations(path, self.suite)

    def test_source_file_cannot_escape_fixture_directory(self):
        document = json.loads(benchmark.DEFAULT_SUITE.read_text(encoding="utf-8"))
        document["courses"]["ros2-long"]["source"]["segments"][0]["text_file"] = "../private-source.md"
        path = self.output_dir / "suite.json"
        path.write_text(json.dumps(document), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "fixture directory"):
            benchmark.load_suite(path)


class QualityBenchmarkFakeLiveTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        benchmark.DEFAULT_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="benchmark-fake-live-", dir=benchmark.DEFAULT_OUTPUT_DIR)
        self.addCleanup(self.temporary.cleanup)
        self.suite = benchmark.load_suite()
        self.selected = {"ros-synonym-correct", "control-unprovided-parameter-review", "ros-ambiguous-choice-review", "long-ros-tail-coverage"}
        self.settings = SimpleNamespace(openai=SimpleNamespace(model="fake-local-replay"),
                                        agent_context=SimpleNamespace(window_tokens=100000, reserved_output_tokens=3000))
        self.calls = []
        generator, _, _ = benchmark._backend()
        independent = benchmark.load_independent_reviews(self.suite)
        cases = {case["case_id"]: case for case in self.suite["cases"]}
        responses = {generator.GRADING_INSTRUCTIONS: cases["ros-synonym-correct"]["replay_response"],
            generator.INDEPENDENT_GRADING_INSTRUCTIONS: independent["grades"]["ros-synonym-correct"],
            generator.SHORT_ANSWER_REVIEW_INSTRUCTIONS: cases["control-unprovided-parameter-review"]["replay_response"],
            generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS: independent["choices"]["ros-ambiguous-choice-review"]}
        self.responses = responses
        self.cases = cases
        self.independent = independent
        test = self

        class FakeGateway:
            def __init__(self):
                self._acompletion = self.complete

            async def complete(self, **request):
                test.calls.append(request)
                return deepcopy(responses.get(request["messages"][0]["content"], cases["long-ros-tail-coverage"]["replay_response"]))

            async def acomplete_structured(self, messages, *, response_model, request_validator, **options):
                request_validator(messages, response_model)
                return response_model.model_validate(await self._acompletion(messages=messages))

        self.gateway_factory = lambda *args, **kwargs: FakeGateway()

    async def test_fake_model_replay_retains_complete_source_and_never_leaks_gold(self):
        generator, _, _ = benchmark._backend()
        output = Path(self.temporary.name) / "fake-live.json"
        with patch.object(generator.ConfiguredPracticeGenerator, "_settings", return_value=self.settings), \
                patch.object(generator, "build_litellm_completion_gateway", side_effect=self.gateway_factory), \
                patch.object(socket.socket, "connect", side_effect=AssertionError("real network")):
            envelope = await benchmark.collect_live_observations(self.suite, self.selected, output, 5, 30)
        self.assertEqual(envelope["provider_calls_started"], 5)
        self.assertEqual(len(envelope["observations"]), 4)
        self.assertEqual(envelope["errors"], [])
        cases = {case["case_id"]: case for case in self.suite["cases"]}
        for request in envelope["requests"]:
            case = cases[request["case_id"]]
            source = self.suite["courses"][case["course_id"]]["source"]
            if case["task"] == "coverage":
                self.assertIn(source["segments"][0]["text"].strip(), request["instructions"])
            else:
                self.assertEqual(request["payload"]["source"], source)
            self.assertNotIn("expected_errors", request["payload"])
            self.assertNotIn("semantic_review", request["payload"])
            if case["task"] == "choice_review":
                self.assertNotIn("correct_option_ids", request["payload"]["questions"][0])
                self.assertNotIn("reference_answer", request["payload"]["questions"][0])
                self.assertTrue(all("explanation" not in option for option in request["payload"]["questions"][0]["options"]))
            if request["response_schema"] == "IndependentPracticeGrades":
                self.assertNotIn("reference_answer", request["payload"]["questions_and_untrusted_student_answers"][0])
        report = benchmark.run_benchmark(self.suite, envelope["observations"], self.selected)
        self.assertTrue(report["gold_comparison_passed"])
        graded = next(item for item in report["cases"] if item["task"] == "grade")
        self.assertEqual(graded["observed"]["result"]["answers"][0]["grading_review"]["status"], "agreed")
        choice = next(item for item in report["cases"] if item["task"] == "choice_review")
        self.assertEqual(choice["observed"]["choice_stages_completed"], 1)
        self.assertFalse(choice["observed"]["production_accepted"])
        self.assertTrue(output.exists())

    async def test_live_ceiling_counts_actual_attempts_and_stops_before_extra_provider_call(self):
        generator, _, _ = benchmark._backend()
        with patch.object(generator.ConfiguredPracticeGenerator, "_settings", return_value=self.settings), \
                patch.object(generator, "build_litellm_completion_gateway", side_effect=self.gateway_factory):
            envelope = await benchmark.collect_live_observations(self.suite, self.selected,
                Path(self.temporary.name) / "bounded-live.json", 1, 30)
        self.assertEqual(envelope["provider_calls_started"], 1)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(envelope["observations"]), 0)
        self.assertEqual(envelope["errors"][0]["error_type"], "LiveCallBudgetExceeded")
        self.assertEqual(envelope["production_database_writes"], 0)
        self.assertEqual(envelope["requests"][0]["status"], "completed")
        self.assertEqual(envelope["requests"][1]["status"], "failed")

    async def test_fake_live_grade_evaluates_disagreement_not_only_the_correct_initial_answer(self):
        generator, _, _ = benchmark._backend()
        self.responses[generator.INDEPENDENT_GRADING_INSTRUCTIONS] = deepcopy(self.responses[generator.INDEPENDENT_GRADING_INSTRUCTIONS])
        self.responses[generator.INDEPENDENT_GRADING_INSTRUCTIONS]["answers"][0]["rubric_scores"][0]["earned_points"] = 0
        with patch.object(generator.ConfiguredPracticeGenerator, "_settings", return_value=self.settings), \
                patch.object(generator, "build_litellm_completion_gateway", side_effect=self.gateway_factory):
            envelope = await benchmark.collect_live_observations(self.suite, ["ros-synonym-correct"],
                Path(self.temporary.name) / "disagreed-live.json", 2, 30)
        report = benchmark.run_benchmark(self.suite, envelope["observations"], ["ros-synonym-correct"])
        self.assertEqual(envelope["provider_calls_started"], 2)
        self.assertFalse(report["gold_comparison_passed"])
        answer = report["cases"][0]["observed"]["result"]["answers"][0]
        self.assertEqual(answer["grading_review"]["status"], "disagreed")
        self.assertIsNone(answer["score"])

    async def test_fake_live_clear_choice_preserves_and_evaluates_both_complete_stages(self):
        generator, _, _ = benchmark._backend()
        self.responses[generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS] = self.independent["choices"]["ros-clear-choice-review"]
        self.responses[generator.CHOICE_REVIEW_INSTRUCTIONS] = self.cases["ros-clear-choice-review"]["replay_response"]
        with patch.object(generator.ConfiguredPracticeGenerator, "_settings", return_value=self.settings), \
                patch.object(generator, "build_litellm_completion_gateway", side_effect=self.gateway_factory):
            envelope = await benchmark.collect_live_observations(self.suite, ["ros-clear-choice-review"],
                Path(self.temporary.name) / "clear-choice-live.json", 2, 30)
        self.assertEqual(envelope["provider_calls_started"], 2)
        self.assertEqual(len(envelope["observations"]), 1)
        response = envelope["observations"][0]["response"]
        self.assertEqual(response["independent_review"], self.independent["choices"]["ros-clear-choice-review"])
        self.assertEqual(response["reference_review"], self.cases["ros-clear-choice-review"]["replay_response"])
        blind, reference = envelope["requests"]
        self.assertEqual(blind["payload"]["source"], reference["payload"]["source"])
        self.assertNotIn("reference_answer", blind["payload"]["questions"][0])
        self.assertIn("reference_answer", reference["payload"]["questions"][0])
        self.assertNotIn("independent_review", reference["payload"])
        report = benchmark.run_benchmark(self.suite, envelope["observations"], ["ros-clear-choice-review"])
        self.assertTrue(report["gold_comparison_passed"])
        self.assertEqual(report["cases"][0]["observed"]["choice_stages_completed"], 2)


if __name__ == "__main__":
    unittest.main()
