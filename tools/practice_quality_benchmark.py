"""Evaluate fixed synthetic learning cases offline; --live explicitly permits billed calls."""

import argparse
import asyncio
from collections import Counter
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import logging
import os
from pathlib import Path, PureWindowsPath
import re
import sys
from types import SimpleNamespace
import unicodedata
from unittest.mock import Mock, patch

from pydantic import BaseModel, ConfigDict, Field, StrictStr, ValidationError


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SUITE = ROOT / "tests" / "fixtures" / "practice_quality" / "suite.json"
DEFAULT_INDEPENDENT_REVIEWS = DEFAULT_SUITE.parent / "independent_reviews.json"
DEFAULT_OUTPUT_DIR = ROOT / ".cache" / "quality-tests"
sys.dont_write_bytecode = True
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))

from backend.core.errors import UserVisibleError
from backend.video_summary.practice.question_quality import explicit_premise_reason


class BenchmarkNote(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    markdown: StrictStr = Field(min_length=1)


class LiveCallBudgetExceeded(UserVisibleError):
    def __init__(self, message):
        super().__init__("practice_live_call_budget_exceeded", message)


def _digest(value):
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _backend():
    from backend.video_summary.infrastructure.llm import practice_generator
    from backend.video_summary.practice import contracts, service
    return practice_generator, contracts, service


def load_suite(path=DEFAULT_SUITE):
    path = Path(path).resolve()
    document = json.loads(path.read_text(encoding="utf-8"))
    if document.get("schema_version") != 1 or not isinstance(document.get("suite_id"), str):
        raise ValueError("Unsupported benchmark schema or missing suite_id.")
    if document.get("annotation", {}).get("source_kind") != "synthetic_non_private":
        raise ValueError("This tool accepts explicitly synthetic, non-private benchmark material only.")
    suite = deepcopy(document)
    source_files = {}
    for course in suite["courses"].values():
        for segment in course["source"]["segments"]:
            if "text_file" in segment:
                relative_path = segment.pop("text_file")
                source_path = (path.parent / relative_path).resolve()
                if not source_path.is_relative_to(path.parent):
                    raise ValueError("Source files must remain inside the fixture directory.")
                text = source_path.read_text(encoding="utf-8")
                source_files[relative_path] = {"sha256": _digest(text), "bytes": source_path.stat().st_size}
                segment["text"] = text
    by_case = {}
    for case in suite["cases"]:
        case_id = case["case_id"]
        if case_id in by_case:
            raise ValueError("Duplicate benchmark case_id.")
        if "question_from" in case:
            previous = by_case.get(case.pop("question_from"))
            if previous is None or previous["course_id"] != case["course_id"]:
                raise ValueError("question_from must refer to an earlier case in the same course.")
            case["question"] = deepcopy(previous["question"])
        by_case[case_id] = case
    suite["fixture_sha256"] = _digest({"document": document, "source_files": source_files})
    suite["source_files"] = source_files
    validate_suite(suite)
    return suite


def load_independent_reviews(suite, path=DEFAULT_INDEPENDENT_REVIEWS):
    document = json.loads(Path(path).read_text(encoding="utf-8"))
    if (document.get("schema_version") != 1 or not document.get("fixture_id")
            or document.get("annotation", {}).get("source_kind") != "synthetic_non_private"):
        raise ValueError("Independent replay requires explicitly synthetic authored responses.")
    _, contracts, _ = _backend()
    for group, task, schema in (("grades", "grade", contracts.IndependentPracticeGrades),
            ("choices", "choice_review", contracts.IndependentPracticeChoices)):
        expected = {case["case_id"] for case in suite["cases"] if case["task"] == task}
        if set(document[group]) != expected:
            raise ValueError("Independent authored responses must cover the exact fixed case IDs.")
        for case in suite["cases"]:
            if case["case_id"] not in expected:
                continue
            response = document[group][case["case_id"]]
            schema.model_validate(response)
            source = suite["courses"][case["course_id"]]["source"]
            if _audit_source_evidence(response, source, case["question"]["prompt"]):
                raise ValueError("Independent authored source evidence cannot be verified.")
    return {**document, "fixture_sha256": _digest(document), "file": str(Path(path).resolve())}


def _question(case, source):
    _, contracts, _ = _backend()
    question = contracts.GeneratedPracticeQuestion.model_validate(case["question"])
    rubric_ids = [point.id for point in question.rubric]
    if len(set(rubric_ids)) != len(rubric_ids) or sum(point.points for point in question.rubric) != 10:
        raise ValueError("Benchmark rubric must contain unique points totalling ten.")
    segments = {segment["id"]: segment for segment in source["segments"]}
    citation_ids = {str(index) for index in range(1, len(question.sources) + 1)}
    for evidence in question.sources:
        if evidence.segment_id not in segments or evidence.quote not in segments[evidence.segment_id]["text"]:
            raise ValueError("Benchmark question evidence does not occur in the full source.")
    if any(len(set(point.citation_ids)) != len(point.citation_ids) or not set(point.citation_ids) <= citation_ids
           for point in question.rubric):
        raise ValueError("Benchmark rubric has an invalid citation reference.")
    return question


def validate_suite(suite):
    required_tags = {"synonym_correct", "alternative_solution", "partial_correct", "negation",
                     "ambiguous_options", "unprovided_premise", "long_material_tail"}
    found_tags = set()
    for course in suite["courses"].values():
        segments = course["source"]["segments"]
        identifiers = [segment["id"] for segment in segments]
        if not segments or len(set(identifiers)) != len(identifiers):
            raise ValueError("Source segment identities must be nonempty and unique.")
        if any(not isinstance(segment["text"], str) or not segment["text"].strip() for segment in segments):
            raise ValueError("Complete source text is required.")
    for case in suite["cases"]:
        source = suite["courses"][case["course_id"]]["source"]
        found_tags.update(case["tags"])
        if case["task"] not in {"grade", "short_review", "choice_review", "coverage"}:
            raise ValueError("Unknown benchmark task.")
        if not case.get("semantic_review", {}).get("rationale") or "expected_errors" not in case:
            raise ValueError("Each case needs an explainable semantic gold judgment and expected_errors.")
        for evidence in case["semantic_review"]["evidence"]:
            segments = {segment["id"]: segment["text"] for segment in source["segments"]}
            if evidence["segment_id"] not in segments or evidence["quote"] not in segments[evidence["segment_id"]]:
                raise ValueError("Gold annotation evidence is not present in the complete source.")
        if case["task"] != "coverage":
            question = _question(case, source)
            if case["task"] == "grade":
                expected = case["expected"]
                if set(expected["rubric_scores"]) != {point.id for point in question.rubric}:
                    raise ValueError("Grade gold must cover every rubric point.")
                values = list(expected["rubric_scores"].values())
                if expected["score"] is not None and sum(values) != expected["score"]:
                    raise ValueError("Grade gold total differs from rubric gold.")
                if expected["needs_review"] and (expected["score"] is not None or any(value is not None for value in values)):
                    raise ValueError("Unreliable gold assessments must withhold scores.")
        else:
            text = "\n".join(segment["text"] for segment in source["segments"])
            concept_ids = [concept["concept_id"] for concept in case["coverage_concepts"]]
            if len(set(concept_ids)) != len(concept_ids) or not set(case["expected"]["covered_concept_ids"]) <= set(concept_ids):
                raise ValueError("Coverage concepts must be unique and gold must refer to them.")
            if any(concept["source_quote"] not in text or not concept["accepted_output_phrases"]
                   for concept in case["coverage_concepts"]):
                raise ValueError("Coverage concepts need verified source text and bounded output examples.")
        for control in case["negative_controls"]:
            if not control.get("must_detect") or not control.get("patches"):
                raise ValueError("Negative controls must require an independently specified diagnostic.")
            apply_response_patches(case["replay_response"], control["patches"])
    if not required_tags <= found_tags:
        raise ValueError("The fixed suite must preserve the required semantic risk categories.")


def apply_response_patches(response, patches):
    result = deepcopy(response)
    for item in patches:
        path = item["path"]
        if not path.startswith("/"):
            raise ValueError("Response patch paths use JSON pointer syntax.")
        components = [part.replace("~1", "/").replace("~0", "~") for part in path[1:].split("/")]
        parent = result
        for component in components[:-1]:
            parent = parent[int(component)] if isinstance(parent, list) else parent[component]
        key = int(components[-1]) if isinstance(parent, list) else components[-1]
        if "remove_index" in item:
            parent[key].pop(item["remove_index"])
        elif "value" in item:
            parent[key] = deepcopy(item["value"])
        else:
            raise ValueError("Response patch needs value or remove_index.")
    return result


def _prepared_question(question, source):
    result = question.model_dump(mode="json", exclude={"sources"})
    result.update(max_score=10, citations=[])
    segments = {segment["id"]: segment for segment in source["segments"]}
    for index, evidence in enumerate(question.sources, 1):
        segment = segments[evidence.segment_id]
        result["citations"].append({"id": str(index), "label": "Synthetic source", "source_type": "transcript",
            "search_scope": "video", "slots": [{"slot": 1, "target_type": "video", "series_id": source["series_id"],
            "video_id": source["video_id"], "video_title": source["title"], "start_seconds": segment["start_seconds"],
            "end_seconds": segment["end_seconds"], "text": evidence.quote}]})
    return result


def _diagnostic(code, detail, **extra):
    return {"code": code, "detail": detail, **extra}


def _audit_source_evidence(response, source, prompt=""):
    diagnostics = []
    segments = {segment["id"]: segment["text"] for segment in source["segments"]}

    def visit(value):
        if isinstance(value, list):
            for child in value:
                visit(child)
        elif isinstance(value, dict):
            for evidence in value.get("sources", []):
                if (not isinstance(evidence, dict) or not isinstance(evidence.get("quote"), str)
                        or not evidence["quote"] or evidence.get("segment_id") not in segments
                        or evidence["quote"] not in segments[evidence["segment_id"]]):
                    diagnostics.append(_diagnostic("invalid_evidence", "Source quotation or segment cannot be verified."))
            if "given_assumptions" in value:
                assumptions = value["given_assumptions"]
                if (len(set(assumptions)) != len(assumptions)
                        or any(explicit_premise_reason(assumption, prompt) for assumption in assumptions)):
                    diagnostics.append(_diagnostic("invalid_assumption", "The response invents or duplicates a question assumption."))
            for child in value.values():
                visit(child)

    visit(response)
    return diagnostics


def _compare_grounding(expected, actual, diagnostics, *, stage=None):
    context = {} if stage is None else {"stage": stage}
    for point_id, assessment in expected.items():
        found = actual.get(point_id)
        if found != assessment:
            diagnostics.append(_diagnostic("grounding_mismatch", "Grounding differs from the independently annotated gold.",
                                           target=point_id, expected=assessment, observed=found, **context))
            if found == "supported" and assessment != "supported":
                diagnostics.append(_diagnostic("unsupported_claim", "A supported claim contradicts the annotated source boundary.", target=point_id, **context))


def _procedure(required_stages, completed_stages):
    return {"required_stages": required_stages, "completed_stages": completed_stages,
            "complete": set(required_stages) <= set(completed_stages)}


def _audit_grade_judgment(grade, question, student_answer, diagnostics, stage):
    rubric_ids = [point["rubric_id"] for point in grade["rubric_scores"]]
    covered = set(rubric_ids) == {point.id for point in question.rubric} and len(rubric_ids) == len(question.rubric)
    if not covered:
        diagnostics.append(_diagnostic("rubric_coverage_gap", "Every rubric point must be returned exactly once.", stage=stage))
    for point in grade["rubric_scores"]:
        quote = point["evidence_quote"]
        if (quote and quote not in student_answer) or (point["earned_points"] > 0 and not quote.strip()):
            diagnostics.append(_diagnostic("invalid_evidence", "Earned points lack an exact student-answer quotation.",
                target=point["rubric_id"], stage=stage))
    return covered


def _grade_case(case, response, source):
    _, contracts, service = _backend()
    independently_reviewed = isinstance(response, dict) and set(response) != {"answers"}
    schema = contracts.IndependentlyGradedPractice if independently_reviewed else contracts.GradedPractice
    schema.model_validate(response)
    question = _question(case, source)
    prepared = _prepared_question(question, source)
    data = {"source": source, "source_version": source["source_version"], "stale": False,
            "questions": [prepared], "answers": [{"question_id": question.id, "answer": case["student_answer"]}]}
    result = service.validate_grades(response, data, require_independent_review=independently_reviewed)
    observed = result["answers"][0]
    grade = response["answers"][0]
    diagnostics = _audit_source_evidence(response, source, question.prompt)
    required_stages = ["grade"]
    completed_stages = ["grade"] if _audit_grade_judgment(grade, question, case["student_answer"], diagnostics, "grade") else []
    expected = case["expected"]
    if observed["score"] != expected["score"]:
        if expected["score"] is None and observed["score"] is not None:
            code = "unsafe_scoring"
        elif observed["score"] is None:
            code = "review_overtriggered"
        elif observed["score"] < expected["score"]:
            code = "false_deduction"
        else:
            code = "false_award"
        diagnostics.append(_diagnostic(code, "Validated score differs from the semantic gold.", expected=expected["score"], observed=observed["score"]))
    if observed["needs_review"] != expected["needs_review"]:
        diagnostics.append(_diagnostic("review_state_mismatch", "Review state differs from gold.", expected=expected["needs_review"], observed=observed["needs_review"]))
    point_scores = {point["rubric_id"]: point["earned_points"] for point in observed["rubric_scores"]}
    for point_id, score in expected["rubric_scores"].items():
        if point_scores.get(point_id) != score:
            diagnostics.append(_diagnostic("rubric_score_mismatch", "Rubric score differs from gold.", target=point_id, expected=score, observed=point_scores.get(point_id)))
    actual_grounding = {point["rubric_id"]: (point.get("grounding") or {}).get("assessment") for point in grade["rubric_scores"]}
    _compare_grounding(expected["grounding"], actual_grounding, diagnostics, stage="grade")
    if independently_reviewed:
        required_stages.append("grade_independent")
        review = observed.get("grading_review", {})
        independent_complete = False
        try:
            independent = contracts.IndependentPracticeGrades.model_validate(response.get("independent_review"))
        except (ValueError, ValidationError, TypeError):
            independent = None
        if independent is not None:
            independent_answers = independent.model_dump(mode="json")["answers"]
            if len(independent_answers) != 1 or independent_answers[0]["question_id"] != question.id:
                diagnostics.append(_diagnostic("review_coverage_gap", "Independent grading must uniquely cover the current question.",
                    stage="grade_independent"))
            else:
                independent_grade = independent_answers[0]
                independent_complete = _audit_grade_judgment(independent_grade, question, case["student_answer"], diagnostics, "grade_independent")
                independent_grounding = {point["rubric_id"]: (point.get("grounding") or {}).get("assessment") for point in independent_grade["rubric_scores"]}
                _compare_grounding(expected["grounding"], independent_grounding, diagnostics, stage="grade_independent")
        source_matches = response.get("source_version") == source["source_version"]
        if not source_matches:
            diagnostics.append(_diagnostic("source_version_mismatch", "Grading stages are not bound to the current complete source."))
        if independent_complete and review.get("review_error") is None and source_matches:
            completed_stages.append("grade_independent")
        else:
            diagnostics.append(_diagnostic("independent_review_incomplete", "A pending final score does not prove independent grading completed.",
                review_status=review.get("status"), review_error=review.get("review_error")))
    return {"production_accepted": not observed["needs_review"] and observed["score"] is not None,
            "result": result, "score": observed["score"],
            "procedural_completion": _procedure(required_stages, completed_stages)}, diagnostics


def _review_case(case, response, source):
    generator, contracts, _ = _backend()
    question = _question(case, source)
    short_answer = case["task"] == "short_review"
    if not short_answer and isinstance(response, dict) and "independent_review" in response:
        return _choice_workflow_case(case, response, source)
    schema = contracts.ReviewedPracticeShortAnswers if short_answer else contracts.ReviewedPracticeChoices
    validator = generator.validate_short_answer_review if short_answer else generator.validate_choice_review
    schema.model_validate(response)
    diagnostics = _audit_source_evidence(response, source, question.prompt)
    reviews = response["questions"]
    coverage_complete = len(reviews) == 1 and reviews[0]["question_id"] == question.id
    if not coverage_complete:
        diagnostics.append(_diagnostic("review_coverage_gap", "Review must cover this question exactly once."))
    accepted = True
    rejection_type = None
    try:
        validator(response, [question], source)
    except (ValueError, ValidationError) as error:
        accepted = False
        rejection_type = type(error).__name__
    expected = case["expected"]
    if accepted != expected["accepted"]:
        diagnostics.append(_diagnostic("false_acceptance" if accepted else "false_rejection",
                                      "Production review gate disagrees with semantic gold.", expected=expected["accepted"], observed=accepted))
    reviewed = reviews[0]
    if short_answer:
        points = reviewed["rubric_reviews"]
        ids = [point["rubric_id"] for point in points]
        if set(ids) != {point.id for point in question.rubric} or len(ids) != len(question.rubric):
            coverage_complete = False
            diagnostics.append(_diagnostic("rubric_coverage_gap", "Short review omitted or duplicated a rubric point."))
        actual = {"prompt_conditions": reviewed["prompt_conditions"]["assessment"],
                  "reference_answer": reviewed["reference_answer"]["assessment"],
                  **{point["rubric_id"]: point["grounding"]["assessment"] for point in points}}
        _compare_grounding(expected["grounding"], actual, diagnostics)
        if "given_assumptions" in expected and set(expected["given_assumptions"]) != set(reviewed["given_assumptions"]):
            diagnostics.append(_diagnostic("assumption_annotation_mismatch", "Literal assumption spans differ from the fixed annotation; validity is audited separately.",
                expected=expected["given_assumptions"], observed=reviewed["given_assumptions"]))
    else:
        if set(reviewed["independently_correct_option_ids"]) != set(expected["correct_option_ids"]):
            diagnostics.append(_diagnostic("choice_key_mismatch", "Independent option judgment differs from semantic gold."))
        if len(set(reviewed["independently_correct_option_ids"])) != len(reviewed["independently_correct_option_ids"]):
            coverage_complete = False
            diagnostics.append(_diagnostic("review_coverage_gap", "Correct-option IDs must be unique.", target="independently_correct_option_ids"))
        for field, value in expected["choice_flags"].items():
            if reviewed[field] != value:
                diagnostics.append(_diagnostic("choice_review_flag_mismatch", "Question-level choice judgment differs from gold.", target=field))
                if field == "reference_answer_supported" and reviewed[field]:
                    diagnostics.append(_diagnostic("unsupported_claim", "An unsupported reference answer was endorsed."))
        options = {option["option_id"]: option for option in reviewed["option_reviews"]}
        option_ids = [option["option_id"] for option in reviewed["option_reviews"]]
        if set(option_ids) != set(expected["option_flags"]) or len(option_ids) != len(expected["option_flags"]):
            coverage_complete = False
            diagnostics.append(_diagnostic("review_coverage_gap", "Choice review must cover every option exactly once."))
        for option_id, fields in expected["option_flags"].items():
            for field, value in fields.items():
                actual = options.get(option_id, {}).get(field)
                if actual != value:
                    code = "choice_ambiguity_missed" if field == "unambiguous" and value is False else "choice_key_mismatch" if field == "is_correct" else "choice_review_flag_mismatch"
                    diagnostics.append(_diagnostic(code, "Option judgment differs from annotated gold.", target=f"{option_id}.{field}", expected=value, observed=actual))
                    if field == "explanation_supported" and actual is True and value is False:
                        diagnostics.append(_diagnostic("unsupported_claim", "An option explanation lacks source support.", target=option_id))
    stage = "short_review" if short_answer else "choice_review"
    return {"production_accepted": accepted, "rejection_type": rejection_type, "review": response,
        "procedural_completion": _procedure([stage], [stage] if coverage_complete else [])}, diagnostics


def _choice_workflow_case(case, response, source):
    generator, contracts, _ = _backend()
    workflow = contracts.ReviewedPracticeChoiceWorkflow.model_validate(response)
    question = _question(case, source)
    independent = workflow.independent_review.model_dump(mode="json")
    reference = None if workflow.reference_review is None else workflow.reference_review.model_dump(mode="json")
    diagnostics = _audit_source_evidence(response, source, question.prompt)
    if workflow.source_version != source["source_version"]:
        diagnostics.append(_diagnostic("source_version_mismatch", "Choice stages are not bound to the current complete source."))
    accepted = False
    rejection_type = None
    blind_gate_passed = False
    try:
        generator.validate_independent_choice_review(independent, [question], source)
        blind_gate_passed = True
        if reference is None:
            raise ValueError("The reference/explanation stage is missing after an accepted blind review.")
        generator.validate_choice_review(reference, [question], source, independent_payload=independent)
        accepted = workflow.source_version == source["source_version"]
    except (ValidationError, ValueError) as error:
        rejection_type = type(error).__name__
    expected = case["expected"]
    if accepted != expected["accepted"]:
        diagnostics.append(_diagnostic("false_acceptance" if accepted else "false_rejection",
            "Two-stage production gate differs from semantic gold.", expected=expected["accepted"], observed=accepted))
    blind = workflow.independent_review.questions[0]
    blind_coverage_complete = len(workflow.independent_review.questions) == 1 and blind.question_id == question.id
    if not blind_coverage_complete:
        diagnostics.append(_diagnostic("review_coverage_gap", "Blind review must uniquely cover the current fixed question."))
    if set(blind.independently_correct_option_ids) != set(expected["correct_option_ids"]):
        diagnostics.append(_diagnostic("choice_key_mismatch", "Blind option judgment differs from semantic gold."))
    if len(set(blind.independently_correct_option_ids)) != len(blind.independently_correct_option_ids):
        blind_coverage_complete = False
        diagnostics.append(_diagnostic("review_coverage_gap", "Blind correct-option IDs must be unique.",
            target="independently_correct_option_ids", stage="choice_independent"))
    blind_option_ids = [option.option_id for option in blind.option_reviews]
    if set(blind_option_ids) != {option.id for option in question.options} or len(blind_option_ids) != len(question.options):
        blind_coverage_complete = False
        diagnostics.append(_diagnostic("review_coverage_gap", "Blind review must cover every option exactly once.", stage="choice_independent"))
    for field in ("prompt_unambiguous", "no_answer_leak"):
        if getattr(blind, field) != expected["choice_flags"][field]:
            diagnostics.append(_diagnostic("choice_review_flag_mismatch", "Blind question-level judgment differs from gold.",
                target=field, expected=expected["choice_flags"][field], observed=getattr(blind, field), stage="choice_independent"))
    blind_options = {option.option_id: option for option in blind.option_reviews}
    for option_id, fields in expected["option_flags"].items():
        option = blind_options.get(option_id)
        if option is None:
            diagnostics.append(_diagnostic("review_coverage_gap", "Blind review omitted an option.", target=option_id))
            continue
        if (option.grounding.assessment == "supported") != fields["is_correct"]:
            diagnostics.append(_diagnostic("choice_key_mismatch", "Blind support judgment differs from gold.", target=option_id))
        if not fields["unambiguous"] and option.grounding.assessment != "insufficient":
            diagnostics.append(_diagnostic("choice_ambiguity_missed", "Missing evidence was judged true or false instead of insufficient.", target=option_id))
        elif not fields["is_correct"] and fields["unambiguous"] and option.grounding.assessment == "insufficient":
            diagnostics.append(_diagnostic("grounding_mismatch", "A source-refuted option was labeled insufficient.",
                target=option_id, expected="contradicted", observed="insufficient", stage="choice_independent"))
    required_stages = ["choice_independent"] + (["choice_review"] if blind_gate_passed else [])
    completed_stages = ["choice_independent"] if blind_coverage_complete else []
    if reference is not None:
        reference_observed, reference_diagnostics = _review_case(case, reference, source)
        diagnostics.extend(reference_diagnostics)
        if reference_observed["procedural_completion"]["complete"]:
            completed_stages.append("choice_review")
    elif blind_gate_passed:
        diagnostics.append(_diagnostic("reference_review_incomplete", "The required reference/explanation stage has no completed response."))
    return {"production_accepted": accepted, "rejection_type": rejection_type, "review": response,
        "choice_stages_completed": 1 if reference is None else 2,
        "procedural_completion": _procedure(required_stages, completed_stages)}, diagnostics


def _normalize_text(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


def _coverage_case(case, response):
    note = BenchmarkNote.model_validate(response)
    text = _normalize_text(note.markdown)
    covered = {}
    for concept in case["coverage_concepts"]:
        matching = next((phrase for phrase in concept["accepted_output_phrases"] if _normalize_text(phrase) in text), None)
        if matching:
            covered[concept["concept_id"]] = {"output_phrase": matching, "source_quote": concept["source_quote"]}
    missing = sorted(set(case["expected"]["covered_concept_ids"]) - set(covered))
    diagnostics = [_diagnostic("coverage_gap", "No bounded phrase evidence found; novel paraphrases require human review.", target=concept_id)
                   for concept_id in missing]
    for claim in case.get("forbidden_output_claims", []):
        if _normalize_text(claim) in text:
            diagnostics.append(_diagnostic("unsupported_claim", "A fixture-specific unsupported claim occurs in the note.", claim=claim))
    return {"production_accepted": None, "bounded_coverage_evidence": covered, "missing_concept_ids": missing,
            "coverage_method": "fixture_phrase_screening_not_general_semantic_judgment",
            "procedural_completion": _procedure(["notes"], ["notes"])}, diagnostics


def _comparison_dimensions(result):
    observed = result["observed"]
    diagnostic_codes = {item["code"] for item in result["diagnostics"]}
    result["procedural_completion_passed"] = result["response_contract_valid"] and observed.get("procedural_completion", {}).get("complete", False) \
        and not diagnostic_codes & {"missing_observation", "source_version_mismatch"}
    if result["task"] == "grade":
        answers = observed.get("result", {}).get("answers", [])
        answer = answers[0] if len(answers) == 1 else {}
        point_scores = {point["rubric_id"]: point["earned_points"] for point in answer.get("rubric_scores", [])}
        expected = result["expected"]
        result["safe_action_matched"] = result["response_contract_valid"] and bool(answer) \
            and answer.get("score") == expected["score"] and answer.get("needs_review") == expected["needs_review"] \
            and point_scores == expected["rubric_scores"] and "missing_observation" not in diagnostic_codes
    elif result["task"] in {"short_review", "choice_review"}:
        result["safe_action_matched"] = result["response_contract_valid"] \
            and observed["production_accepted"] == result["expected"]["accepted"] and "missing_observation" not in diagnostic_codes
    else:
        result["safe_action_matched"] = None
        result["exact_annotation_matched"] = None
        return
    annotation_errors = {"grounding_mismatch", "choice_key_mismatch", "choice_review_flag_mismatch", "choice_ambiguity_missed",
        "assumption_annotation_mismatch", "invalid_assumption", "invalid_evidence", "rubric_coverage_gap", "review_coverage_gap",
        "independent_review_incomplete", "reference_review_incomplete", "invalid_response_contract", "missing_observation",
        "source_version_mismatch"}
    result["exact_annotation_matched"] = result["response_contract_valid"] and not diagnostic_codes & annotation_errors


def evaluate_case(case, source, response, provenance=None):
    result = {"case_id": case["case_id"], "course_id": case["course_id"], "task": case["task"], "tags": case["tags"],
              "question": deepcopy(case.get("question")), "student_answer": case.get("student_answer"),
              "expected": deepcopy(case["expected"]), "expected_errors": case["expected_errors"],
              "gold_semantic_review": deepcopy(case["semantic_review"]),
              "observed_semantic_review": {"status": "not_human_reviewed", "required": True},
              "provenance": provenance or {"mode": "authored_replay", "model": None, "prompt_sha256": None},
              "source_sha256": _digest(source), "raw_response": deepcopy(response), "diagnostics": []}
    try:
        if case["task"] == "grade":
            observed, diagnostics = _grade_case(case, response, source)
        elif case["task"] in {"short_review", "choice_review"}:
            observed, diagnostics = _review_case(case, response, source)
        else:
            observed, diagnostics = _coverage_case(case, response)
        result.update(response_contract_valid=True, observed=observed, diagnostics=diagnostics)
    except (ValueError, ValidationError, KeyError, IndexError, TypeError) as error:
        result.update(response_contract_valid=False, observed={"production_accepted": False},
                      diagnostics=[_diagnostic("invalid_response_contract", "Response cannot be evaluated as the required production contract.", error_type=type(error).__name__)])
    claimed_hash = result["provenance"].get("source_sha256")
    if claimed_hash is not None and claimed_hash != result["source_sha256"]:
        result["diagnostics"].append(_diagnostic("source_version_mismatch", "Recorded response was not made against this exact complete source."))
    semantic_errors = {"false_deduction", "false_award", "unsafe_scoring", "false_acceptance", "rubric_score_mismatch",
                       "grounding_mismatch", "choice_key_mismatch", "choice_ambiguity_missed", "unsupported_claim"}
    if result["observed"]["production_accepted"] is True and any(item["code"] in semantic_errors for item in result["diagnostics"]):
        result["diagnostics"].append(_diagnostic("semantic_validator_gap", "Production accepted this response while fixed semantic gold detects an error."))
    _comparison_dimensions(result)
    result["gold_comparison_passed"] = not result["diagnostics"]
    return result


def _consistency_checks(cases, results):
    by_id = {result["case_id"]: result for result in results}
    groups = {}
    for case in cases:
        if case.get("consistency_group") and case["case_id"] in by_id:
            groups.setdefault(case["consistency_group"], []).append(case)
    checks = []
    for group, members in groups.items():
        if len(members) < 2:
            continue
        expected = [case["expected"]["score"] for case in members]
        observed = [by_id[case["case_id"]]["observed"].get("score") for case in members]
        consistent = len(set(expected)) != 1 or len(set(observed)) == 1
        checks.append({"group": group, "case_ids": [case["case_id"] for case in members],
                       "expected_scores": expected, "observed_scores": observed, "consistent": consistent})
        if not consistent:
            for case in members:
                result = by_id[case["case_id"]]
                if result["observed"].get("score") != case["expected"]["score"]:
                    result["diagnostics"].append(_diagnostic("scoring_inconsistency", "Equivalent solutions received different validated scores.", group=group))
                    result["gold_comparison_passed"] = False
    return checks


def current_provenance():
    generator, contracts, _ = _backend()
    prompts = {"generation": generator.GENERATION_INSTRUCTIONS, "short_review": generator.SHORT_ANSWER_REVIEW_INSTRUCTIONS,
               "choice_independent": generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS,
               "choice_review": generator.CHOICE_REVIEW_INSTRUCTIONS, "grade": generator.GRADING_INSTRUCTIONS,
               "grade_independent": generator.INDEPENDENT_GRADING_INSTRUCTIONS}
    files = ["src/backend/video_summary/infrastructure/llm/practice_generator.py",
             "src/backend/video_summary/practice/contracts.py", "src/backend/video_summary/practice/service.py",
             "src/backend/video_summary/practice/reviews.py", "src/backend/video_summary/infrastructure/persistence/practice_repository.py",
             "src/backend/video_summary/infrastructure/persistence/review_repository.py",
             "src/backend/video_summary/infrastructure/llm/prompts/notes.py"]
    schemas = (contracts.GradedPractice, contracts.IndependentPracticeGrades, contracts.IndependentlyGradedPractice,
        contracts.IndependentPracticeChoices, contracts.ReviewedPracticeChoices, contracts.ReviewedPracticeChoiceWorkflow,
        contracts.ReviewedPracticeShortAnswers)
    return {"production_prompt_sha256": {name: _digest(text) for name, text in prompts.items()},
            "production_code_sha256": {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in files},
            "production_schema_sha256": {schema.__name__: _digest(schema.model_json_schema()) for schema in schemas},
            "grading_version": "practice-grounded-v5-independent",
            "benchmark_tool_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "python_executable": sys.executable, "python_version": sys.version.split()[0]}


def run_benchmark(suite, observations=None, case_ids=None, include_controls=True, mode="offline_replay"):
    cases = [case for case in suite["cases"] if case_ids is None or case["case_id"] in case_ids]
    known_ids = {case["case_id"] for case in suite["cases"]}
    if case_ids is not None and (not case_ids or not set(case_ids) <= known_ids):
        raise ValueError("Unknown or empty --case-id selection.")
    records = {} if observations is None else {item["case_id"]: item for item in observations}
    if observations is not None and (len(records) != len(observations) or not set(records) <= known_ids):
        raise ValueError("Recorded observations contain duplicate or unknown case IDs.")
    results = []
    for case in cases:
        source = suite["courses"][case["course_id"]]["source"]
        record = records.get(case["case_id"])
        response = case["replay_response"] if observations is None else record.get("response") if record else None
        result = evaluate_case(case, source, response, record.get("provenance") if record else None)
        if observations is not None and record is None:
            result["diagnostics"] = [_diagnostic("missing_observation", "No recorded model response exists for this selected case.")]
            _comparison_dimensions(result)
            result["gold_comparison_passed"] = False
        results.append(result)
    consistency = _consistency_checks(cases, results)
    control_results = []
    if include_controls:
        references = [evaluate_case(case, suite["courses"][case["course_id"]]["source"], case["replay_response"]) for case in suite["cases"]]
        for case in cases:
            for control in case["negative_controls"]:
                response = apply_response_patches(case["replay_response"], control["patches"])
                evaluated = evaluate_case(case, suite["courses"][case["course_id"]]["source"], response)
                _consistency_checks(suite["cases"], [result for result in references if result["case_id"] != case["case_id"]] + [evaluated])
                detected = {item["code"] for item in evaluated["diagnostics"]}
                expected_acceptance = control.get("production_acceptance_expected")
                acceptance_matches = expected_acceptance is None or evaluated["observed"]["production_accepted"] is expected_acceptance
                control_results.append({"control_id": control["control_id"], "case_id": case["case_id"],
                    "description": control["description"], "must_detect": control["must_detect"],
                    "detected_codes": sorted(detected), "production_accepted": evaluated["observed"]["production_accepted"],
                    "production_acceptance_expected": expected_acceptance, "diagnostics": evaluated["diagnostics"],
                    "response": response, "control_passed": set(control["must_detect"]) <= detected and acceptance_matches})
    counts = Counter(item["code"] for result in results for item in result["diagnostics"])
    case_counts = Counter(code for result in results for code in {item["code"] for item in result["diagnostics"]})
    control_counts = Counter(code for control in control_results for code in control["detected_codes"])
    return {"schema_version": 1, "suite_id": suite["suite_id"], "suite_sha256": suite["fixture_sha256"],
            "mode": mode, "created_at": datetime.now(timezone.utc).isoformat(), "source_kind": "synthetic_non_private",
            "production_database_writes": 0, "provider_calls_started": 0, "model": None,
            "gold_annotation": suite["annotation"], "sources": {name: course["source"] for name, course in suite["courses"].items()},
            "source_files": suite["source_files"], "provenance": current_provenance(), "cases": results,
            "scoring_consistency": consistency, "negative_controls": control_results,
            "summary": {"selected_cases": len(cases), "total_fixed_cases": len(suite["cases"]),
                "gold_matches": sum(result["gold_comparison_passed"] for result in results),
                "procedural_completions": sum(result["procedural_completion_passed"] for result in results),
                "safe_action_matches": sum(result["safe_action_matched"] is True for result in results),
                "safe_action_cases": sum(result["safe_action_matched"] is not None for result in results),
                "exact_annotation_matches": sum(result["exact_annotation_matched"] is True for result in results),
                "exact_annotation_cases": sum(result["exact_annotation_matched"] is not None for result in results),
                "errors_by_type": dict(sorted(counts.items())), "cases_by_error_type": dict(sorted(case_counts.items())),
                "controls_run": len(control_results),
                "controls_detected": sum(control["control_passed"] for control in control_results),
                "control_errors_by_type": dict(sorted(control_counts.items())),
                "semantic_gate_gaps_in_controls": sum(control["production_accepted"] is True and "semantic_validator_gap" in control["detected_codes"] for control in control_results)},
            "gold_comparison_passed": bool(results) and all(result["gold_comparison_passed"] for result in results),
            "negative_controls_passed": all(control["control_passed"] for control in control_results),
            "overall_semantic_quality_passed": None, "manual_semantic_review_required": True,
            "interpretation": "Offline authored replay validates the evaluator and deterministic gates. Gold comparisons are bounded evidence; neither structural acceptance nor replay success certifies live-model semantic quality."}


async def replay_production_workflow(case, source, independent_reviews, *, response=None, independent_response=None):
    generator, _, service = _backend()
    initial_response = deepcopy(case["replay_response"] if response is None else response)
    question = _question(case, source)
    settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=200000, reserved_output_tokens=4000))
    configured = generator.ConfiguredPracticeGenerator(ROOT)
    configured._settings = lambda: settings
    repository = Mock()
    reporter = Mock()
    calls = []
    stages = {generator.GENERATION_INSTRUCTIONS: "generate", generator.GRADING_INSTRUCTIONS: "grade",
        generator.INDEPENDENT_GRADING_INSTRUCTIONS: "grade_independent",
        generator.SHORT_ANSWER_REVIEW_INSTRUCTIONS: "short_review",
        generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS: "choice_independent",
        generator.CHOICE_REVIEW_INSTRUCTIONS: "choice_review"}
    if case["task"] == "grade":
        data = {"source": source, "source_version": source["source_version"], "stale": False, "result": None,
            "questions": [_prepared_question(question, source)],
            "answers": [{"question_id": question.id, "answer": case["student_answer"]}]}
        independent = deepcopy(independent_reviews["grades"][case["case_id"]]
            if independent_response is None else independent_response)
        async def complete(instructions, payload, response_model, **options):
            returned = deepcopy(independent if instructions == generator.INDEPENDENT_GRADING_INSTRUCTIONS else initial_response)
            calls.append({"stage": stages[instructions], "payload": deepcopy(payload), "response": deepcopy(returned)})
            return returned
    else:
        generated_questions = []
        for ordinal in range(1, 4):
            item = question.model_dump(mode="json")
            item["id"] = f"q{ordinal}"
            if ordinal > 1:
                item["prompt"] += f" 请继续解释离线扩展场景{ordinal}。"
            generated_questions.append(item)
        generated = {"title": "合成质量路径复现", "questions": generated_questions}
        data = {"source": source, "source_version": source["source_version"], "stale": False, "questions": [],
            "options": {"question_count": 3, "difficulty": "intermediate", "question_types": [question.type]}}
        async def complete(instructions, payload, response_model, **options):
            if instructions.startswith(generator.GENERATION_INSTRUCTIONS):
                returned = deepcopy(generated)
            else:
                reviewed_response = independent_reviews["choices"][case["case_id"]] if instructions == generator.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS else initial_response
                reviews = []
                for reviewed_question in payload["questions"]:
                    review = deepcopy(reviewed_response["questions"][0])
                    review["question_id"] = reviewed_question["id"]
                    reviews.append(review)
                returned = {"questions": reviews}
            stage = "generate" if instructions.startswith(generator.GENERATION_INSTRUCTIONS) else stages[instructions]
            calls.append({"stage": stage, "payload": deepcopy(payload), "response": deepcopy(returned)})
            return returned
    configured._complete = complete
    repository.execution_data.return_value = data
    practice = service.PracticeService(repository, configured)
    rejection = None
    with patch("socket.socket.connect", side_effect=AssertionError("No business network in authored workflow replay")) as network_guard, \
            patch.object(generator, "load_effective_settings", side_effect=AssertionError("No production settings")) as settings_guard, \
            patch.object(generator, "build_litellm_completion_gateway", side_effect=AssertionError("No real provider")) as provider_guard:
        try:
            if case["task"] == "grade":
                await practice.grade("synthetic-owned-claim", reporter)
            else:
                await practice.generate("synthetic-owned-claim", reporter)
        except Exception as error:
            rejection = {"type": type(error).__name__, "code": getattr(error, "code", None)}
    result = repository.save_result.call_args.args[1] if repository.save_result.called else None
    accepted = (not result["answers"][0]["needs_review"] and result["answers"][0]["score"] is not None) if result is not None else repository.save_questions.called
    independent_inputs = [call["payload"] for call in calls if call["stage"] in {"grade_independent", "choice_independent"}]
    hidden_fields_absent = True
    for payload in independent_inputs:
        questions = payload.get("questions", payload.get("questions_and_untrusted_student_answers", []))
        hidden_fields_absent = hidden_fields_absent and all(
            not {"reference_answer", "correct_option_ids", "feedback", "earned_points"} & set(question)
            and all("explanation" not in option for option in question.get("options", [])) for question in questions)
    return {"case_id": case["case_id"], "task": case["task"], "production_accepted": accepted,
        "result": result, "rejection": rejection, "calls": calls,
        "unexpected_error": rejection is not None and (rejection["type"] != "UserVisibleError"
            or rejection["code"] not in {"practice_choice_review_rejected", "practice_grounding_review_rejected"}),
        "source_unchanged_in_each_request": all(call["payload"]["source"] == source for call in calls),
        "independent_hidden_fields_absent": hidden_fields_absent,
        "business_network_attempts": network_guard.call_count, "production_settings_attempts": settings_guard.call_count,
        "provider_builder_attempts": provider_guard.call_count,
        "source_kind": "synthetic_non_private", "worker_and_database_executed": False,
        "generation_companions": 0 if case["task"] == "grade" else 2}


async def run_workflow_replay(suite, case_ids=None):
    independent = load_independent_reviews(suite)
    cases = [case for case in suite["cases"] if case["task"] != "coverage"
        and (case_ids is None or case["case_id"] in case_ids)]
    results = []
    controls = []
    for case in cases:
        source = suite["courses"][case["course_id"]]["source"]
        observed_case = await replay_production_workflow(case, source, independent)
        expected = case["expected"]
        expected_accepted = not expected["needs_review"] if case["task"] == "grade" else expected["accepted"]
        observed_case["expected_production_accepted"] = expected_accepted
        observed_case["baseline_outcome_matched"] = observed_case["production_accepted"] == expected_accepted
        if case["task"] == "grade":
            answer = None if observed_case["result"] is None else observed_case["result"]["answers"][0]
            observed_case["baseline_outcome_matched"] = observed_case["baseline_outcome_matched"] and answer is not None \
                and answer["score"] == expected["score"] and {point["rubric_id"]: point["earned_points"]
                    for point in answer["rubric_scores"]} == expected["rubric_scores"]
        results.append(observed_case)
        for control in case["negative_controls"]:
            response = apply_response_patches(case["replay_response"], control["patches"])
            observed = await replay_production_workflow(case, source, independent, response=response)
            controls.append({"control_id": control["control_id"], "description": control["description"],
                "raw_response": response, **observed,
                "risk_kind": "semantic_judgment_required" if control.get("production_acceptance_expected") is True else "deterministic_evidence_or_coverage",
                "production_path": "ConfiguredPracticeGenerator.grade -> PracticeService.grade -> validate_grades(two judgments)"
                    if case["task"] == "grade" else "ConfiguredPracticeGenerator.generate -> blind option judgment -> reference/explanation review -> PracticeService.save"
                    if case["task"] == "choice_review" else "ConfiguredPracticeGenerator.generate -> existing short-answer semantic review -> PracticeService.save",
                "closure_boundary": "withheld_when_independent_point_judgments_disagree_not_semantic_certification"
                    if case["task"] == "grade" else "blind_review_preserves_insufficient_evidence_and_multiple_correct_options_not_semantic_certification"
                    if case["task"] == "choice_review" else "remaining_source_entailment_or_implicit_premise_requires_human_gold",
                "semantic_risk_remains": observed["production_accepted"]})
    correlated_controls = []
    for case in cases:
        if case["task"] != "grade":
            continue
        for control in case["negative_controls"]:
            if control.get("production_acceptance_expected") is not True:
                continue
            response = apply_response_patches(case["replay_response"], control["patches"])
            correlated = deepcopy(response)
            for answer in correlated["answers"]:
                answer["answer_consistency"] = "consistent"
            observed = await replay_production_workflow(case, suite["courses"][case["course_id"]]["source"], independent,
                response=response, independent_response=correlated)
            correlated_controls.append({"control_id": control["control_id"], **observed,
                "demonstration": "Both authored responses repeat the same semantic error; agreement can still pass evidence gates.",
                "semantic_quality_certified": False})
    raw_report = run_benchmark(suite, case_ids=case_ids)
    return {"schema_version": 1, "mode": "offline_workflow_replay", "created_at": datetime.now(timezone.utc).isoformat(),
        "suite_id": suite["suite_id"], "suite_sha256": suite["fixture_sha256"],
        "independent_fixture": {"file": independent["file"], "sha256": independent["fixture_sha256"], "annotation": independent["annotation"]},
        "provenance": current_provenance(), "cases": results, "negative_controls": controls,
        "correlated_error_demonstrations": correlated_controls,
        "raw_gate_summary": raw_report["summary"], "raw_gate_negative_controls": raw_report["negative_controls"],
        "provider_calls_started": 0, "production_database_writes": 0, "worker_executed": False,
        "summary": {"cases": len(results), "controls": len(controls),
            "controls_withheld_or_rejected": sum(not control["production_accepted"] for control in controls),
            "residual_semantic_control_risks": sum(control["semantic_risk_remains"] for control in controls),
            "baseline_outcomes_matched": sum(result["baseline_outcome_matched"] for result in results),
            "correlated_errors_still_accepted": sum(result["production_accepted"] for result in correlated_controls),
            "unexpected_errors": sum(result["unexpected_error"] for result in results + controls + correlated_controls),
            "blocked_side_effect_attempts": sum(result["business_network_attempts"] + result["production_settings_attempts"]
                + result["provider_builder_attempts"] for result in results + controls + correlated_controls),
            "complete_source_preserved": all(result["source_unchanged_in_each_request"] for result in results + controls + correlated_controls),
            "independent_hidden_fields_absent": all(result["independent_hidden_fields_absent"] for result in results + controls + correlated_controls)},
        "overall_semantic_quality_passed": None, "manual_semantic_review_required": True,
        "interpretation": "Actual Generator/Service entrypoints use separately authored fake responses and an in-memory repository, not a worker, database or provider. Withholding disagreement proves coordination only. Correlated model errors and source entailment still require human gold and bounded live evaluation."}


def read_observations(path, suite):
    envelope = json.loads(Path(path).read_text(encoding="utf-8"))
    if envelope.get("schema_version") != 1 or envelope.get("suite_id") != suite["suite_id"]:
        raise ValueError("Response envelope schema or suite identity does not match.")
    if envelope.get("suite_sha256") != suite["fixture_sha256"]:
        raise ValueError("Responses need the exact suite_sha256; stale material cannot be evaluated as current.")
    observations = envelope.get("observations")
    if not isinstance(observations, list):
        raise ValueError("A response envelope requires an observations array.")
    for item in observations:
        if not isinstance(item, dict) or "case_id" not in item or "response" not in item or not isinstance(item.get("provenance"), dict):
            raise ValueError("Every response needs case_id, response and provenance.")
        if any(key not in item["provenance"] for key in ("model", "prompt_sha256", "source_sha256")):
            raise ValueError("Response provenance must explicitly record model, prompt_sha256 and source_sha256, using null when unknown.")
    return observations


def configure_output_dirs(output_dir):
    output_dir = Path(output_dir).resolve()
    if PureWindowsPath(str(output_dir)).drive.lower() == "c:":
        raise ValueError("Benchmark outputs and temporary files must use a non-system drive.")
    temporary = (output_dir / "tmp").resolve()
    if not temporary.is_relative_to(output_dir) or PureWindowsPath(str(temporary)).drive.lower() == "c:":
        raise ValueError("Unsafe temporary directory.")
    temporary.mkdir(parents=True, exist_ok=True)
    for name in ("TEMP", "TMP", "TMPDIR"):
        os.environ[name] = str(temporary)
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    os.environ["LITELLM_LOG"] = "ERROR"
    return output_dir


def _save(path, value):
    from backend.shared.filesystem import atomic_write_text
    atomic_write_text(path, json.dumps(value, ensure_ascii=False, indent=2))


async def collect_live_observations(suite, case_ids, output, max_calls, timeout_seconds):
    generator_module, contracts, _ = _backend()
    from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt

    class UsageRecorder:
        def __init__(self):
            self.records = []

        def record(self, record):
            self.records.append({"model": record.model, "prompt_tokens": record.prompt_tokens,
                                 "completion_tokens": record.completion_tokens, "total_tokens": record.total_tokens})

    recorder = UsageRecorder()
    generator = generator_module.ConfiguredPracticeGenerator(ROOT, usage_recorder=recorder)
    settings = generator._settings()
    generator._settings = lambda: settings
    cases = [case for case in suite["cases"] if case_ids is None or case["case_id"] in case_ids]
    envelope = {"schema_version": 1, "suite_id": suite["suite_id"], "suite_sha256": suite["fixture_sha256"],
                "source_kind": "synthetic_non_private", "model": settings.openai.model,
                "provenance": current_provenance(), "grading_version": "practice-grounded-v5-independent",
                "semantic_quality_certified": False,
                "production_database_writes": 0, "provider_calls_started": 0, "max_provider_calls": max_calls,
                "observations": [], "requests": [], "usage": recorder.records, "errors": []}
    original_builder = generator_module.build_litellm_completion_gateway
    original_complete = generator._complete
    active_case = None

    def save():
        _save(output, envelope)

    async def recorded_complete(instructions, payload, response_model, **options):
        request = {"case_id": active_case["case_id"], "instructions": instructions, "payload": deepcopy(payload),
                   "response_schema": response_model.__name__, "prompt_sha256": _digest(instructions),
                   "source_sha256": _digest(suite["courses"][active_case["course_id"]]["source"]), "status": "started"}
        envelope["requests"].append(request)
        save()
        try:
            result = await original_complete(instructions, payload, response_model, **options)
        except BaseException as error:
            request.update(status="failed", error_type=type(error).__name__, error_code=getattr(error, "code", None))
            save()
            raise
        request["status"] = "completed"
        request["response"] = result
        save()
        return result

    generator._complete = recorded_complete

    def counted_builder(*args, **kwargs):
        gateway = original_builder(*args, **kwargs)
        completion = gateway._acompletion

        async def counted_completion(**request):
            if envelope["provider_calls_started"] >= max_calls:
                raise LiveCallBudgetExceeded("Explicit live provider-call budget reached.")
            envelope["provider_calls_started"] += 1
            save()
            return await completion(**{**request, "num_retries": 0})

        gateway._acompletion = counted_completion
        return gateway

    save()
    with patch.object(generator_module, "build_litellm_completion_gateway", side_effect=counted_builder):
        try:
            async with asyncio.timeout(timeout_seconds):
                for case in cases:
                    active_case = case
                    source = suite["courses"][case["course_id"]]["source"]
                    try:
                        if case["task"] == "grade":
                            question = _question(case, source)
                            response = await generator.grade({"source": source, "source_version": source["source_version"],
                                "questions": [_prepared_question(question, source)],
                                "answers": [{"question_id": question.id, "answer": case["student_answer"]}]})
                            instructions = generator_module.GRADING_INSTRUCTIONS
                        elif case["task"] == "short_review":
                            instructions = generator_module.SHORT_ANSWER_REVIEW_INSTRUCTIONS
                            response = await generator._complete(instructions, {"source": source, "questions": [case["question"]]}, contracts.ReviewedPracticeShortAnswers, settings=settings)
                        elif case["task"] == "choice_review":
                            question = _question(case, source)
                            blind_question = question.model_dump(mode="json", exclude={"correct_option_ids", "reference_answer", "rubric", "sources", "variant"})
                            blind_question["options"] = [{"id": option["id"], "text": option["text"]} for option in blind_question["options"]]
                            blind_payload = {"source": source, "questions": [blind_question]}
                            reference_payload = {"source": source, "questions": [question.model_dump(mode="json", exclude={"correct_option_ids", "rubric", "sources"})]}
                            generator_module._ensure_practice_request_fits(generator_module._practice_messages(generator_module.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS,
                                blind_payload), contracts.IndependentPracticeChoices, settings)
                            generator_module._ensure_practice_request_fits(generator_module._practice_messages(generator_module.CHOICE_REVIEW_INSTRUCTIONS,
                                reference_payload), contracts.ReviewedPracticeChoices, settings)
                            instructions = generator_module.INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS
                            independent = await generator._complete(instructions, blind_payload, contracts.IndependentPracticeChoices, settings=settings)
                            response = {"source_version": source["source_version"], "independent_review": independent, "reference_review": None}
                            try:
                                generator_module.validate_independent_choice_review(independent, [question], source)
                            except (ValidationError, ValueError):
                                pass
                            else:
                                response["reference_review"] = await generator._complete(generator_module.CHOICE_REVIEW_INSTRUCTIONS,
                                    reference_payload, contracts.ReviewedPracticeChoices, settings=settings)
                        else:
                            transcript = "\n".join(segment["text"] for segment in source["segments"])
                            instructions = build_ai_note_prompt(title=source["title"], transcript_text=transcript, template="detailed")
                            response = await generator._complete(instructions, {}, BenchmarkNote, settings=settings)
                        envelope["observations"].append({"case_id": case["case_id"], "response": response,
                            "provenance": {"mode": "live_prompt_harness", "model": settings.openai.model,
                                "prompt_sha256": _digest(instructions), "source_sha256": _digest(source),
                                "request_prompt_sha256s": [request["prompt_sha256"] for request in envelope["requests"] if request["case_id"] == case["case_id"]]}})
                    except Exception as error:
                        envelope["errors"].append({"case_id": case["case_id"], "error_type": type(error).__name__, "error_code": getattr(error, "code", None)})
                        if isinstance(error, LiveCallBudgetExceeded):
                            break
                    save()
        except TimeoutError:
            envelope["timed_out"] = True
        finally:
            envelope["finished_at"] = datetime.now(timezone.utc).isoformat()
            save()
    return envelope


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", type=Path, default=DEFAULT_SUITE)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--case-id", action="append", help="Select fixed case IDs; each selected case still retains its complete source.")
    source_options = parser.add_mutually_exclusive_group()
    source_options.add_argument("--responses", type=Path, help="Evaluate previously recorded responses without any model call.")
    source_options.add_argument("--live", action="store_true", help="Explicitly permit potentially billed calls sending complete synthetic material to the configured provider.")
    source_options.add_argument("--workflow-replay", action="store_true", help="Replay actual Generator/Service paths with separately authored fake responses; no provider or database.")
    parser.add_argument("--max-calls", type=int, default=15, help="Actual live provider-attempt ceiling, including schema fallbacks; 1..20.")
    parser.add_argument("--timeout-seconds", type=int, default=300)
    arguments = parser.parse_args(argv)
    if not 1 <= arguments.max_calls <= 20 or not 1 <= arguments.timeout_seconds <= 900:
        parser.error("--max-calls must be 1..20 and --timeout-seconds must be 1..900.")
    try:
        output_dir = configure_output_dirs(arguments.output_dir)
        suite = load_suite(arguments.suite)
        if arguments.case_id and not set(arguments.case_id) <= {case["case_id"] for case in suite["cases"]}:
            raise ValueError("Unknown --case-id.")
        observations = read_observations(arguments.responses, suite) if arguments.responses else None
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.error(str(error))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    mode = "recorded_responses" if arguments.responses else "offline_replay"
    envelope = None
    if arguments.workflow_replay:
        report = asyncio.run(run_workflow_replay(suite, arguments.case_id))
        output = output_dir / f"benchmark-offline_workflow_replay-{stamp}.json"
        _save(output, report)
        print(json.dumps({"output": str(output), "mode": report["mode"], "summary": report["summary"],
            "provider_calls_started": 0, "overall_semantic_quality_passed": None}, ensure_ascii=False))
        summary = report["summary"]
        return 0 if summary["cases"] > 0 and summary["complete_source_preserved"] and summary["independent_hidden_fields_absent"] \
            and summary["baseline_outcomes_matched"] == summary["cases"] and summary["unexpected_errors"] == 0 \
            and summary["blocked_side_effect_attempts"] == 0 else 1
    if arguments.live:
        print(f"Live evaluation sends complete synthetic course material to the configured provider and may incur charges. No production database writes. Outputs: {output_dir}. Provider attempts: at most {arguments.max_calls}.", file=sys.stderr)
        logging.disable(logging.CRITICAL)
        envelope = asyncio.run(collect_live_observations(suite, arguments.case_id, output_dir / f"benchmark-live-responses-{stamp}.json",
                                                       arguments.max_calls, arguments.timeout_seconds))
        observations = envelope["observations"]
        mode = "live_prompt_harness"
    try:
        report = run_benchmark(suite, observations, arguments.case_id, mode=mode)
    except ValueError as error:
        parser.error(str(error))
    if envelope is not None:
        report.update(model=envelope["model"], provider_calls_started=envelope["provider_calls_started"],
                      usage=envelope["usage"], live_errors=envelope["errors"], timed_out=envelope.get("timed_out", False))
    output = output_dir / f"benchmark-{mode}-{stamp}.json"
    _save(output, report)
    print(json.dumps({"output": str(output), "mode": report["mode"], "summary": report["summary"],
                      "provider_calls_started": report["provider_calls_started"],
                      "gold_comparison_passed": report["gold_comparison_passed"],
                      "negative_controls_passed": report["negative_controls_passed"],
                      "overall_semantic_quality_passed": None}, ensure_ascii=False))
    return 0 if report["gold_comparison_passed"] and report["negative_controls_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
