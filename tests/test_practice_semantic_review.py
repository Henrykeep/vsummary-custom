from copy import deepcopy
from datetime import datetime, timezone
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "tools/practice_semantic_review.py"
SPECIFICATION = importlib.util.spec_from_file_location("cookie_practice_semantic_review", MODULE_PATH)
review = importlib.util.module_from_spec(SPECIFICATION)
SPECIFICATION.loader.exec_module(review)
TEMPORARY_ROOT = ROOT / ".cache/quality-tests/cookie-retention-20261122/semantic-review/tmp"


class SemanticReviewWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        review.checked_path(TEMPORARY_ROOT)
        TEMPORARY_ROOT.mkdir(parents=True, exist_ok=True)
        cls.original_corpus = review.load_corpus()

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="isolated-semantic-test-", dir=TEMPORARY_ROOT)
        self.addCleanup(self.temporary.cleanup)
        self.root = review.checked_path(Path(self.temporary.name), existing=True)
        self.inputs = self.root / "inputs"
        self.inputs.mkdir()
        self.draft = self.inputs / "contrast-draft.md"
        self.suite = self.inputs / "suite.json"
        self.draft.write_bytes(review.DEFAULT_DRAFT.read_bytes())
        self.suite.write_bytes(review.DEFAULT_SUITE.read_bytes())
        for record in self.original_corpus["documents"][2:]:
            (self.inputs / Path(record["path"]).name).write_bytes(Path(record["path"]).read_bytes())
        self.corpus = review.load_corpus(self.draft, self.suite)

    def package(self):
        return review.make_package(self.corpus)

    def fake_completed_package(self):
        package = self.package()
        package["reviewer"] = {"id": "isolated-test-person", "name": "SYNTHETIC TEST IDENTITY, NOT A HUMAN REVIEW",
            "professional_background": "Fake declaration for integrity tests only; the sample decisions are deliberately not semantic labels.",
            "reviewed_at": datetime.now(timezone.utc).isoformat()}
        samples = {sample["sample_id"]: sample for pair in self.corpus["pairs"] for sample in pair["samples"]}
        for record in package["sample_reviews"]:
            sample = samples[record["sample_id"]]
            evidence = [{"field": "source", "quote": sample["source"]}, {"field": "answer", "quote": sample["answer"]}]
            record.update(status="confirmed", decision="correct", claim_relation="supported",
                rationale="SYNTHETIC STRUCTURAL TEST ONLY — not a domain judgment or reviewed gold.", evaluation_weight=1, evidence=evidence,
                scoring={"mode": "scored", "max_points": 10, "awarded_points": 10, "withheld_reason": "", "rubric_points": [
                    {"id": "test-point", "description": "Synthetic integrity check only", "max_points": 10, "awarded_points": 10,
                        "reason": "Fake reason, not a semantic assertion", "evidence": deepcopy(evidence)}]})
        for record in package["pair_reviews"]:
            record.update(status="confirmed", expected_relationship="judgment_equivalent",
                rationale="Synthetic structural test only; pair correctness has not been evaluated.")
        return package

    def fake_confirmation(self, package, raw):
        value = review.confirmation_template(review._digest_bytes(raw))
        value.update(reviewer_id=package["reviewer"]["id"], declared_role="human_domain_reviewer",
            statement_code=review.CONFIRMATION_CODE, confirmed_at=datetime.now(timezone.utc).isoformat())
        value["acknowledgements"] = {name: True for name in review.ACKNOWLEDGEMENTS}
        return value

    def write_fake_review_inputs(self, *, completed=True):
        package = self.fake_completed_package() if completed else self.package()
        raw = review._json_bytes(package)
        package_path = self.root / "fake-working-review.json"
        package_path.write_bytes(raw)
        confirmation = self.fake_confirmation(package, raw) if completed else review.confirmation_template(review._digest_bytes(raw))
        confirmation_path = self.root / "fake-test-confirmation.json"
        confirmation_path.write_bytes(review._json_bytes(confirmation))
        return package, package_path, confirmation_path

    def assert_refused(self, package):
        with self.assertRaises(review.SemanticReviewError):
            review.validate_package(package)

    def test_real_draft_retains_eleven_pairs_twenty_two_complete_samples(self):
        self.assertEqual([pair["pair_id"] for pair in self.corpus["pairs"]], list(review.PAIR_IDS))
        samples = [sample for pair in self.corpus["pairs"] for sample in pair["samples"]]
        self.assertEqual(len(samples), 22)
        self.assertEqual(len({sample["sample_id"] for sample in samples}), 22)
        for sample in samples:
            self.assertTrue(all(sample[key].strip() for key in ("source", "question", "answer", "focus_claim", "unapproved_draft_expectation")))

    def test_code_answer_and_shared_material_are_not_summarized(self):
        pair = self.corpus["pairs"][5]
        self.assertEqual(pair["samples"][0]["answer"], "```python\ndef add_values(values):\n    total = 0\n    for value in values:\n        total += value\n    return total\n```")
        self.assertEqual(pair["samples"][1]["answer"], "```python\ndef add_values(values):\n    return sum(values)\n```")
        self.assertEqual(pair["samples"][0]["source"], pair["samples"][1]["source"])
        self.assertIn("不要求必须写循环", pair["samples"][1]["question"])

    def test_entire_draft_fixture_and_long_tail_source_are_byte_preserved(self):
        for record in self.corpus["documents"]:
            raw = Path(record["path"]).read_bytes()
            self.assertEqual(record["text"].encode("utf-8"), raw)
            self.assertEqual(record["bytes"], len(raw))
            self.assertEqual(record["sha256"], review._digest_bytes(raw))
        self.assertEqual(len(self.corpus["documents"]), 3)
        self.assertGreater(self.corpus["documents"][-1]["bytes"], 19000)
        self.assertEqual(self.corpus["quality_fixture_linkage"].split(";")[0], "Preserved context only")

    def test_draft_never_prefills_machine_decisions_or_gold(self):
        package = self.package()
        report = review.validate_package(package)
        self.assertEqual(report["state"], "draft_incomplete")
        self.assertFalse(report["review_fields_complete"])
        self.assertEqual(len(report["incomplete"]), 34)
        self.assertTrue(all(record["decision"] is None and record["evaluation_weight"] is None for record in package["sample_reviews"]))
        self.assertFalse(report["gold_eligible"])
        self.assertFalse(report["human_identity_verified"])
        self.assertFalse(report["semantic_correctness_verified"])
        self.assertIsNone(report["model_correctness_rate"])

    def test_prepare_is_write_once_offline_and_source_read_only(self):
        source_bytes = {record["path"]: Path(record["path"]).read_bytes() for record in self.corpus["documents"]}
        with patch.object(socket, "socket", side_effect=AssertionError("Network is forbidden")):
            result = review.prepare(draft_path=self.draft, suite_path=self.suite, output=self.root / "prepared")
        self.assertEqual(result["state"], "prepared_pending_human_review")
        self.assertFalse(result["gold_eligible"])
        self.assertEqual(result["model_calls"], 0)
        self.assertEqual(result["production_sql_connections"], 0)
        self.assertEqual(set(path.name for path in Path(result["output"]).iterdir()),
            {"review-package.json", "human-confirmation.template.json", "READ-ME.md", "manifest.json"})
        for record in result["artifacts"]:
            raw = Path(record["path"]).read_bytes()
            self.assertEqual((len(raw), review._digest_bytes(raw)), (record["bytes"], record["sha256"]))
        self.assertTrue(all(Path(path).read_bytes() == raw for path, raw in source_bytes.items()))
        self.assertFalse((self.root / "prepared.partial").exists())

    def test_preparation_refuses_existing_output_without_touching_it(self):
        output = self.root / "existing"
        output.mkdir()
        marker = output / "keep.txt"
        marker.write_text("user data", encoding="utf-8")
        with self.assertRaises(review.SemanticReviewError):
            review.prepare(draft_path=self.draft, suite_path=self.suite, output=output)
        self.assertEqual(marker.read_text(encoding="utf-8"), "user data")

    def test_preparation_refuses_existing_partial(self):
        (self.root / "new.partial").mkdir()
        with self.assertRaises(review.SemanticReviewError):
            review.prepare(draft_path=self.draft, suite_path=self.suite, output=self.root / "new")

    def test_preparation_refuses_source_ancestor_output(self):
        with self.assertRaises(review.SemanticReviewError):
            review.prepare(draft_path=self.draft, suite_path=self.suite, output=self.inputs)

    def test_preparation_preserves_failure_partial_instead_of_publishing(self):
        with patch.object(review, "_publish", side_effect=OSError("synthetic publication failure")):
            with self.assertRaises(OSError):
                review.prepare(draft_path=self.draft, suite_path=self.suite, output=self.root / "failed")
        self.assertFalse((self.root / "failed").exists())
        failure = json.loads((self.root / "failed.partial/failure.json").read_text(encoding="utf-8"))
        self.assertEqual(failure["state"], "failed_partial_not_published")

    def test_fully_filled_fake_declarations_still_never_certify_human_or_semantics(self):
        report = review.validate_package(self.fake_completed_package())
        self.assertTrue(report["review_fields_complete"])
        self.assertEqual(report["state"], "self_attested_review_fields_complete")
        self.assertFalse(report["gold_eligible"])
        self.assertFalse(report["human_identity_verified"])
        self.assertFalse(report["semantic_correctness_verified"])
        self.assertIsNone(report["model_correctness_rate"])

    def test_one_pending_sample_prevents_complete_review(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["status"] = "pending"
        report = review.validate_package(package)
        self.assertFalse(report["review_fields_complete"])
        self.assertTrue(any(problem.startswith("PC01-A:") for problem in report["incomplete"]))

    def test_one_pending_pair_prevents_complete_review(self):
        package = self.fake_completed_package()
        package["pair_reviews"][-1]["rationale"] = " "
        report = review.validate_package(package)
        self.assertFalse(report["review_fields_complete"])
        self.assertTrue(any(problem.startswith("PC11:") for problem in report["incomplete"]))

    def test_profile_background_and_timestamp_are_required_for_complete_review(self):
        package = self.fake_completed_package()
        package["reviewer"]["professional_background"] = ""
        package["reviewer"]["reviewed_at"] = None
        self.assertFalse(review.validate_package(package)["review_fields_complete"])

    def test_incomplete_draft_cannot_be_sealed(self):
        _, package_path, confirmation_path = self.write_fake_review_inputs(completed=False)
        with self.assertRaises(review.SemanticReviewError):
            review.seal(package_path=package_path, confirmation_path=confirmation_path, output=self.root / "refused")
        self.assertFalse((self.root / "refused").exists())
        self.assertFalse((self.root / "refused.partial").exists())

    def test_pending_confirmation_template_cannot_authorize_seal(self):
        package, package_path, confirmation_path = self.write_fake_review_inputs()
        raw = package_path.read_bytes()
        confirmation_path.write_bytes(review._json_bytes(review.confirmation_template(review._digest_bytes(raw))))
        with self.assertRaises(review.SemanticReviewError):
            review.seal(package_path=package_path, confirmation_path=confirmation_path, output=self.root / "refused")

    def test_agent_role_does_not_authorize_seal(self):
        package, package_path, confirmation_path = self.write_fake_review_inputs()
        confirmation = self.fake_confirmation(package, package_path.read_bytes())
        confirmation["declared_role"] = "agent"
        confirmation_path.write_bytes(review._json_bytes(confirmation))
        with self.assertRaises(review.SemanticReviewError):
            review.seal(package_path=package_path, confirmation_path=confirmation_path, output=self.root / "refused")

    def test_confirmation_must_bind_exact_edited_package_bytes(self):
        _, package_path, confirmation_path = self.write_fake_review_inputs()
        package_path.write_bytes(package_path.read_bytes() + b"\n")
        with self.assertRaises(review.SemanticReviewError):
            review.seal(package_path=package_path, confirmation_path=confirmation_path, output=self.root / "refused")

    def test_every_acknowledgement_is_explicit_bool_true(self):
        package, package_path, confirmation_path = self.write_fake_review_inputs()
        for value in (False, 1, "true", None):
            with self.subTest(value=value):
                confirmation = self.fake_confirmation(package, package_path.read_bytes())
                confirmation["acknowledgements"][review.ACKNOWLEDGEMENTS[0]] = value
                with self.assertRaises(review.SemanticReviewError):
                    review.validate_confirmation(confirmation, package, package_path.read_bytes())

    def test_confirmation_cannot_refer_to_a_different_reviewer(self):
        package, package_path, _ = self.write_fake_review_inputs()
        confirmation = self.fake_confirmation(package, package_path.read_bytes())
        confirmation["reviewer_id"] = "another-test-person"
        with self.assertRaises(review.SemanticReviewError):
            review.validate_confirmation(confirmation, package, package_path.read_bytes())

    def test_fake_test_seal_is_byte_preserving_and_never_a_gold_output(self):
        _, package_path, confirmation_path = self.write_fake_review_inputs()
        original = {package_path: package_path.read_bytes(), confirmation_path: confirmation_path.read_bytes()}
        with patch.object(socket, "socket", side_effect=AssertionError("Network is forbidden")):
            result = review.seal(package_path=package_path, confirmation_path=confirmation_path, output=self.root / "fake-test-seal")
        self.assertEqual(result["state"], "integrity_sealed_self_attested_review")
        self.assertFalse(result["gold_eligible"])
        self.assertFalse(result["semantic_correctness_verified"])
        self.assertFalse(result["human_identity_verified"])
        self.assertIsNone(result["model_correctness_rate"])
        self.assertEqual((self.root / "fake-test-seal/review-package.json").read_bytes(), original[package_path])
        self.assertEqual((self.root / "fake-test-seal/human-confirmation.json").read_bytes(), original[confirmation_path])
        self.assertTrue(all(path.read_bytes() == raw for path, raw in original.items()))

    def test_seal_refuses_overwriting_a_previous_record(self):
        _, package_path, confirmation_path = self.write_fake_review_inputs()
        output = self.root / "previous-seal"
        review.seal(package_path=package_path, confirmation_path=confirmation_path, output=output)
        manifest = (output / "manifest.json").read_bytes()
        with self.assertRaises(review.SemanticReviewError):
            review.seal(package_path=package_path, confirmation_path=confirmation_path, output=output)
        self.assertEqual((output / "manifest.json").read_bytes(), manifest)

    def test_changed_draft_requires_a_new_package_not_stale_validation(self):
        package = self.fake_completed_package()
        self.draft.write_bytes(self.draft.read_bytes() + b"\nNew version\n")
        self.assert_refused(package)

    def test_changed_external_source_requires_a_new_package(self):
        package = self.fake_completed_package()
        source = Path(self.corpus["documents"][-1]["path"])
        source.write_bytes(source.read_bytes() + b"\nSource version change\n")
        self.assert_refused(package)

    def test_changed_fixture_requires_a_new_package(self):
        package = self.fake_completed_package()
        self.suite.write_bytes(self.suite.read_bytes() + b"\n")
        self.assert_refused(package)

    def test_recomputed_material_hash_does_not_hide_changed_extracted_answer(self):
        package = self.fake_completed_package()
        package["corpus"]["pairs"][0]["samples"][0]["answer"] = "fabricated"
        package["corpus_sha256"] = review._digest(package["corpus"])
        self.assert_refused(package)

    def test_unrecomputed_corpus_change_is_rejected(self):
        package = self.package()
        package["corpus"]["pairs"][0]["title"] = "changed"
        self.assert_refused(package)

    def test_duplicate_missing_and_unknown_sample_review_identity_are_rejected(self):
        for mutation in ("duplicate", "missing", "unknown"):
            package = self.fake_completed_package()
            if mutation == "missing":
                package["sample_reviews"].pop()
            else:
                package["sample_reviews"][0]["sample_id"] = "PC02-A" if mutation == "duplicate" else "PC12-A"
            with self.subTest(mutation=mutation):
                self.assert_refused(package)

    def test_duplicate_pair_review_identity_is_rejected(self):
        package = self.fake_completed_package()
        package["pair_reviews"][0]["pair_id"] = "PC02"
        self.assert_refused(package)

    def test_unknown_package_review_and_scoring_fields_are_rejected(self):
        for location in ("package", "review", "scoring", "reviewer"):
            package = self.fake_completed_package()
            target = package if location == "package" else package["sample_reviews"][0] if location == "review" \
                else package["sample_reviews"][0]["scoring"] if location == "scoring" else package["reviewer"]
            target["auto_gold"] = True
            with self.subTest(location=location):
                self.assert_refused(package)

    def test_invalid_decision_and_claim_relation_do_not_guess_a_judgment(self):
        for field, value in (("decision", "pass"), ("claim_relation", "probably supported"), ("decision", [])):
            package = self.fake_completed_package()
            package["sample_reviews"][0][field] = value
            with self.subTest(field=field, value=value):
                self.assert_refused(package)

    def test_weights_are_explicit_positive_integers_not_booleans(self):
        for value in (True, False, 0, -1, 101, 1.5, "1"):
            package = self.fake_completed_package()
            package["sample_reviews"][0]["evaluation_weight"] = value
            with self.subTest(value=value):
                self.assert_refused(package)

    def test_boolean_score_is_rejected(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["scoring"]["awarded_points"] = True
        self.assert_refused(package)

    def test_missing_half_score_and_empty_rubric_are_rejected(self):
        for field, value in (("max_points", None), ("awarded_points", None), ("rubric_points", [])):
            package = self.fake_completed_package()
            package["sample_reviews"][0]["scoring"][field] = value
            with self.subTest(field=field):
                self.assert_refused(package)

    def test_rubric_total_must_match_awarded_and_maximum_scores(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["scoring"]["rubric_points"][0]["max_points"] = 11
        self.assert_refused(package)

    def test_duplicate_rubric_rows_and_missing_evidence_are_rejected(self):
        for mutation in ("duplicate", "no-evidence", "missing-reason"):
            package = self.fake_completed_package()
            scoring = package["sample_reviews"][0]["scoring"]
            if mutation == "duplicate":
                scoring["rubric_points"].append(deepcopy(scoring["rubric_points"][0]))
            elif mutation == "no-evidence":
                scoring["rubric_points"][0]["evidence"] = []
            else:
                scoring["rubric_points"][0]["reason"] = ""
            with self.subTest(mutation=mutation):
                self.assert_refused(package)

    def test_correct_partial_and_incorrect_boundaries_are_not_conflated(self):
        for decision, award, accepted in (("correct", 10, True), ("correct", 5, False), ("partially_correct", 5, True),
            ("partially_correct", 0, False), ("partially_correct", 10, False), ("incorrect", 0, True), ("incorrect", 5, False)):
            package = self.fake_completed_package()
            record = package["sample_reviews"][0]
            record["decision"] = decision
            record["scoring"]["awarded_points"] = award
            record["scoring"]["rubric_points"][0]["awarded_points"] = award
            with self.subTest(decision=decision, award=award):
                if accepted:
                    self.assertTrue(review.validate_package(package)["review_fields_complete"])
                else:
                    self.assert_refused(package)

    def test_undetermined_is_withheld_not_zero_score(self):
        package = self.fake_completed_package()
        record = package["sample_reviews"][0]
        record.update(decision="undetermined", claim_relation="insufficient", scoring={"mode": "withheld", "max_points": None,
            "awarded_points": None, "withheld_reason": "Synthetic test uncertainty, not a real judgment", "rubric_points": []})
        self.assertTrue(review.validate_package(package)["review_fields_complete"])
        record["scoring"]["awarded_points"] = 0
        self.assert_refused(package)

    def test_withheld_reason_and_decision_are_required(self):
        package = self.fake_completed_package()
        record = package["sample_reviews"][0]
        record["scoring"] = {"mode": "withheld", "max_points": None, "awarded_points": None, "withheld_reason": "", "rubric_points": []}
        self.assert_refused(package)

    def test_evidence_requires_exact_complete_material_quotes_not_invented_text(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["evidence"][0]["quote"] = "This fabricated quote never occurs in source"
        self.assert_refused(package)

    def test_evidence_cannot_use_reference_answer_or_unknown_field(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["evidence"][0]["field"] = "reference_answer"
        self.assert_refused(package)

    def test_source_and_complete_answer_evidence_are_needed_before_sealing(self):
        package = self.fake_completed_package()
        package["sample_reviews"][0]["evidence"] = [package["sample_reviews"][0]["evidence"][0]]
        self.assertFalse(review.validate_package(package)["review_fields_complete"])

    def test_duplicate_evidence_and_unknown_fields_are_rejected(self):
        for mutation in ("duplicate", "unknown-field"):
            package = self.fake_completed_package()
            evidence = package["sample_reviews"][0]["evidence"]
            if mutation == "duplicate":
                evidence.append(deepcopy(evidence[0]))
            else:
                evidence[0]["verified_semantics"] = True
            with self.subTest(mutation=mutation):
                self.assert_refused(package)

    def test_timezone_missing_review_timestamp_is_rejected(self):
        package = self.fake_completed_package()
        package["reviewer"]["reviewed_at"] = "2026-11-22T10:00:00"
        self.assert_refused(package)

    def test_review_cannot_predate_material_package(self):
        package = self.fake_completed_package()
        package["reviewer"]["reviewed_at"] = "2000-01-01T00:00:00+00:00"
        self.assert_refused(package)

    def test_json_duplicate_keys_nan_and_overflow_are_rejected(self):
        for raw in (b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":Infinity}', b'{"x":1e999}', b'\xff'):
            with self.subTest(raw=raw):
                with self.assertRaises(review.SemanticReviewError):
                    review._strict_json(raw)

    def test_json_serializer_does_not_hide_non_finite_material(self):
        with self.assertRaises(review.SemanticReviewError):
            review._digest({"value": float("nan")})

    def test_draft_missing_duplicate_or_unknown_pair_heads_are_rejected(self):
        text = self.corpus["documents"][0]["text"]
        for replacement in ("## PC02：", "## PC12：", "## changed："):
            with self.subTest(replacement=replacement):
                with self.assertRaises(review.SemanticReviewError):
                    review.extract_pairs(text.replace("## PC01：", replacement, 1))

    def test_unknown_subsection_and_mismatched_sample_id_are_rejected(self):
        text = self.corpus["documents"][0]["text"]
        for replaced in (text.replace("### PC01-A", "### PC02-A", 1), text.replace("### PC01-B", "### PC01-C\n\n### PC01-B", 1)):
            with self.subTest():
                with self.assertRaises(review.SemanticReviewError):
                    review.extract_pairs(replaced)

    def test_missing_question_source_or_answer_is_not_guessed(self):
        text = self.corpus["documents"][0]["text"]
        for marker in ("- 问题：求方程", "- 作答：这道题只有", "**共同原文**"):
            with self.subTest(marker=marker):
                changed = text.replace(marker, "REMOVED FIELD", 1)
                with self.assertRaises(review.SemanticReviewError):
                    review.extract_pairs(changed)

    def test_unknown_private_fixture_kind_is_rejected_before_artifact_creation(self):
        suite = json.loads(self.suite.read_text(encoding="utf-8"))
        suite["annotation"]["source_kind"] = "private_production"
        self.suite.write_text(json.dumps(suite, ensure_ascii=False), encoding="utf-8")
        with self.assertRaises(review.SemanticReviewError):
            review.prepare(draft_path=self.draft, suite_path=self.suite, output=self.root / "refused")
        self.assertFalse((self.root / "refused").exists())

    def test_external_source_traversal_absolute_and_backslash_paths_are_rejected(self):
        original = json.loads(self.suite.read_text(encoding="utf-8"))
        for path in ("../outside.md", "/outside.md", "D:/outside.md", "..\\outside.md"):
            suite = deepcopy(original)
            suite["courses"]["ros2-long"]["source"]["segments"][0]["text_file"] = path
            self.suite.write_text(json.dumps(suite, ensure_ascii=False), encoding="utf-8")
            with self.subTest(path=path):
                with self.assertRaises(review.SemanticReviewError):
                    review.load_corpus(self.draft, self.suite)

    def test_path_refuses_relative_root_and_traversal(self):
        for target in (Path("relative-output"), Path(self.root.anchor), self.root / ".." / "escape"):
            with self.subTest(target=target):
                with self.assertRaises(review.SemanticReviewError):
                    review.checked_path(target)

    @unittest.skipUnless(os.name == "nt", "Windows C-drive enforcement")
    def test_windows_system_drive_source_and_output_are_refused(self):
        for target in (Path("C:/Users/test/input.json"), Path("C:/cache/review")):
            with self.subTest(target=target):
                with self.assertRaises(review.SemanticReviewError):
                    review.checked_path(target)

    def test_hardlinked_source_is_rejected(self):
        linked = self.inputs / "hardlinked-draft.md"
        try:
            os.link(self.draft, linked)
        except OSError as error:
            self.skipTest(f"Host cannot create isolated hardlink: {error}")
        with self.assertRaises(review.SemanticReviewError):
            review._read_file(linked)

    def test_reparse_attribute_is_rejected_even_without_symlink_text(self):
        metadata = SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=0x400)
        self.assertTrue(review._redirect(metadata))
        ordinary = SimpleNamespace(st_mode=stat.S_IFDIR, st_file_attributes=0)
        self.assertFalse(review._redirect(ordinary))

    def test_source_file_bound_refuses_large_inputs_without_truncation(self):
        with patch.object(review, "MAX_SOURCE_BYTES", 10):
            with self.assertRaises(review.SemanticReviewError):
                review._read_file(self.draft)

    def test_cli_validate_draft_is_structural_only_and_require_complete_exits_three(self):
        package_path = self.root / "pending.json"
        package_path.write_bytes(review._json_bytes(self.package()))
        for require_complete, expected in ((False, 0), (True, 3)):
            arguments = ["validate", "--package", str(package_path)] + (["--require-complete"] if require_complete else [])
            output = io.StringIO()
            with self.subTest(require_complete=require_complete), patch("sys.stdout", output):
                self.assertEqual(review.main(arguments), expected)
                result = json.loads(output.getvalue())
                self.assertEqual(result["state"], "draft_incomplete")
                self.assertFalse(result["gold_eligible"])

    def test_cli_bad_json_returns_explicit_refusal_without_stacktrace_or_artifact(self):
        package_path = self.root / "invalid.json"
        package_path.write_text('{"value":NaN}', encoding="utf-8")
        output = io.StringIO()
        with patch("sys.stderr", output):
            self.assertEqual(review.main(["validate", "--package", str(package_path)]), 2)
        self.assertEqual(json.loads(output.getvalue())["state"], "refused")

    def test_cli_prepare_returns_exact_d_drive_artifact_locations_and_zero_calls(self):
        output = io.StringIO()
        with patch("sys.stdout", output):
            code = review.main(["prepare", "--draft", str(self.draft), "--suite", str(self.suite), "--output", str(self.root / "cli-prepared")])
        result = json.loads(output.getvalue())
        self.assertEqual(code, 0)
        self.assertEqual(result["model_calls"], 0)
        self.assertEqual(result["production_sql_connections"], 0)
        self.assertTrue(all(Path(record["path"]).is_relative_to(self.root) for record in result["artifacts"]))


if __name__ == "__main__":
    unittest.main()
