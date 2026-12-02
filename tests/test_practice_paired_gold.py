import importlib.util
import json
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "tools" / "verify_practice_quality.py"
FIXTURE_PATH = ROOT / "tests" / "fixtures" / "practice_quality" / "paired_gold_20261202.json"


def _module():
    spec = importlib.util.spec_from_file_location("verify_practice_quality_pairs", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PairedPracticeGoldTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = _module()
        cls.document = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
        cls.cases = {case["case_id"]: case for case in cls.document["cases"]}

    def test_fixture_is_five_pairs_with_complete_synthetic_sources(self):
        self.assertEqual(len(self.document["pairs"]), 5)
        self.assertEqual(len(self.document["cases"]), 10)
        self.assertEqual(self.document["annotation"]["user_review_status"], "not_reviewed_by_user")
        paired = [case_id for pair in self.document["pairs"] for case_id in pair["case_ids"]]
        self.assertEqual(len(paired), len(set(paired)))
        self.assertEqual(set(paired), set(self.cases))
        for case in self.document["cases"]:
            source = self.document["courses"][case["course_id"]]["source"]
            self.assertTrue(source["segments"])
            self.assertTrue(all(segment["text"].strip() for segment in source["segments"]))

    def test_offline_runner_preserves_evidence_distinctions_and_full_credit(self):
        report = self.module.run_paired_gold()
        self.assertTrue(report["all_pairs_passed"])
        self.assertEqual(report["summary"]["pairs"], 5)
        self.assertEqual(report["summary"]["samples"], 10)
        self.assertEqual(report["summary"]["cases_passed"], 10)
        self.assertEqual(report["summary"]["pairs_passed"], 5)
        self.assertEqual(report["summary"]["shared_misjudgments"], 0)
        self.assertEqual(report["summary"]["comparison_evidence_collapsed"], 0)
        self.assertEqual(report["provider_calls_started"], 0)
        self.assertIsNone(report["overall_semantic_quality_passed"])
        self.assertTrue(report["manual_semantic_review_required"])

        pairs = {pair["pair_id"]: pair for pair in report["pairs"]}
        for pair_id in ("comparison-evidence", "mechanism-vs-counterexample"):
            with self.subTest(pair_id=pair_id):
                first, second = pairs[pair_id]["cases"]
                self.assertEqual(first["observed_grounding"]["reference_answer"], "insufficient")
                self.assertEqual(first["observed_grounding"]["point-1"], "insufficient")
                self.assertEqual(second["observed_grounding"]["reference_answer"], "contradicted")
                self.assertEqual(second["observed_grounding"]["point-1"], "contradicted")
                self.assertFalse(pairs[pair_id]["relation_observed"]["evidence_collapsed"])

        for pair_id in ("negated-vs-explicit-premise", "missing-vs-explicit-domain"):
            with self.subTest(pair_id=pair_id):
                first, second = pairs[pair_id]["cases"]
                self.assertFalse(first["observed_outcome"])
                self.assertTrue(second["observed_outcome"])

        equivalence = pairs["equivalent-solutions"]
        self.assertEqual(
            [case["observed_outcome"]["score"] for case in equivalence["cases"]],
            [10, 10],
        )
        self.assertTrue(equivalence["relation_observed"]["full_credit_preserved"])
        self.assertEqual(report["sources"], {
            name: course["source"]
            for name, course in self.document["courses"].items()
        })

    def test_negated_premise_is_rejected_by_the_production_short_review_gate(self):
        generator, contracts, _ = self.module.benchmark._backend()
        for case_id, expected_acceptance in (
            ("paired-premise-negated", False),
            ("paired-premise-explicit", True),
        ):
            case = self.cases[case_id]
            source = self.document["courses"][case["course_id"]]["source"]
            question = contracts.GeneratedPracticeQuestion.model_validate(case["question"])
            with self.subTest(case_id=case_id):
                if expected_acceptance:
                    generator.validate_short_answer_review(case["replay_response"], [question], source)
                else:
                    with self.assertRaisesRegex(ValueError, "否定、取消"):
                        generator.validate_short_answer_review(case["replay_response"], [question], source)

    def test_benchmark_audit_flags_literal_span_in_a_negated_condition(self):
        case = self.cases["paired-premise-negated"]
        source = self.document["courses"][case["course_id"]]["source"]
        evaluated = self.module.benchmark.evaluate_case(case, source, case["replay_response"])
        self.assertIn("invalid_assumption", {
            diagnostic["code"] for diagnostic in evaluated["diagnostics"]
        })
        self.assertFalse(evaluated["observed"]["production_accepted"])


if __name__ == "__main__":
    unittest.main()
