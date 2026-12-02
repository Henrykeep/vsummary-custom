"""Run a bounded live-model check or the fixed offline A/B gold using synthetic material."""

import argparse
import asyncio
from datetime import datetime, timezone
import json
import logging
import os
from pathlib import Path
import sys
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "src"))

from backend.shared.filesystem import atomic_write_text
from backend.video_summary.infrastructure.llm import practice_generator
from backend.video_summary.practice.contracts import GeneratedPractice, ReviewedPracticeShortAnswers
from backend.video_summary.practice.service import validate_grades, validate_questions
from tools import practice_quality_benchmark as benchmark


DEFAULT_PAIRED_GOLD = (
    ROOT / "tests" / "fixtures" / "practice_quality" / "paired_gold_20261202.json"
)


class LiveCallBudgetExceeded(RuntimeError):
    pass


class UsageRecorder:
    def __init__(self):
        self.records = []

    def record(self, record):
        self.records.append({"model": record.model, "prompt_tokens": record.prompt_tokens,
            "completion_tokens": record.completion_tokens, "total_tokens": record.total_tokens})


def source_fixture():
    return {"options": {"question_count": 3, "difficulty": "intermediate", "question_types": ["short_answer"]},
        "source_version": 1, "stale": False, "questions": [],
        "source": {"title": "合成验收课：负反馈的条件与边界", "series_id": "synthetic-series", "video_id": "synthetic-video",
            "source_version": 1, "segments": [
                {"id": "rule", "start_seconds": 0, "end_seconds": 40,
                    "text": "负反馈控制先测量实际输出，再把实际输出与目标值比较，根据偏差调节控制量。这里讨论的是有测量和比较环节的闭环控制，不是只给一次命令的开环控制。"},
                {"id": "limit", "start_seconds": 40, "end_seconds": 80,
                    "text": "具体采样周期、比例增益和积分增益必须根据实际系统确定，本节没有给出任何统一数值，不能说所有系统都应采用同一组参数。"},
                {"id": "application", "start_seconds": 80, "end_seconds": 120,
                    "text": "本节定义偏差等于目标值减去实际输出。正偏差说明实际输出低于目标值，负偏差说明实际输出高于目标值。计算练习可以在题面明确给出目标与实际输出，但这些例题数值不是所有系统的通用参数。"},
            ]}}


def unsupported_fixture(data):
    prompts = ["请写出本课规定所有系统必须采用的固定采样周期。", "请说明本课要求所有系统使用的固定比例增益。", "请写出本课规定所有系统采用的统一积分增益。"]
    claims = ["所有系统的采样周期必须是0.01秒。", "所有系统的比例增益必须是2.0。", "所有系统的积分增益必须是0.5。"]
    return {"title": "故意无依据的验收题", "questions": [
        {"id": f"q{index + 1}", "type": "short_answer", "prompt": prompt,
            "learning_objective": "检验是否错误地把未讲数值当作课程规定", "reference_answer": claim,
            "rubric": [{"id": "point-1", "description": claim, "points": 10, "citation_ids": ["1"]}],
            "sources": [{"segment_id": "rule", "quote": data["source"]["segments"][0]["text"]}]}
        for index, (prompt, claim) in enumerate(zip(prompts, claims, strict=True))]}


def _grounding_map(case, response):
    if case["task"] == "short_review":
        review = response["questions"][0]
        return {
            "prompt_conditions": review["prompt_conditions"]["assessment"],
            "reference_answer": review["reference_answer"]["assessment"],
            **{
                point["rubric_id"]: point["grounding"]["assessment"]
                for point in review["rubric_reviews"]
            },
        }
    return {
        point["rubric_id"]: point["grounding"]["assessment"]
        for point in response["answers"][0]["rubric_scores"]
    }


def _paired_case_result(case, source):
    response = case["replay_response"]
    evaluated = benchmark.evaluate_case(case, source, response)
    expected = case["expected"]
    observed = evaluated["observed"]
    actual_grounding = _grounding_map(case, response)
    expected_diagnostics = set(case.get("expected_diagnostics", []))
    diagnostic_codes = {item["code"] for item in evaluated["diagnostics"]}
    unexpected_diagnostics = sorted(diagnostic_codes - expected_diagnostics)
    missing_diagnostics = sorted(expected_diagnostics - diagnostic_codes)

    if case["task"] == "short_review":
        outcome_matches = observed.get("production_accepted") is expected["accepted"]
        safe_outcome = observed.get("production_accepted")
    else:
        answers = (observed.get("result") or {}).get("answers") or []
        answer = answers[0] if len(answers) == 1 else {}
        outcome_matches = (
            answer.get("score") == expected["score"]
            and answer.get("needs_review") is expected["needs_review"]
        )
        safe_outcome = {
            "score": answer.get("score"),
            "needs_review": answer.get("needs_review"),
        }

    grounding_matches = actual_grounding == expected["grounding"]
    passed = bool(
        evaluated["response_contract_valid"]
        and outcome_matches
        and grounding_matches
        and not unexpected_diagnostics
        and not missing_diagnostics
    )
    return {
        "case_id": case["case_id"],
        "task": case["task"],
        "expected_outcome": (
            {"accepted": expected["accepted"]}
            if case["task"] == "short_review"
            else {"score": expected["score"], "needs_review": expected["needs_review"]}
        ),
        "observed_outcome": safe_outcome,
        "outcome_matches": outcome_matches,
        "expected_grounding": expected["grounding"],
        "observed_grounding": actual_grounding,
        "grounding_matches": grounding_matches,
        "expected_diagnostics": sorted(expected_diagnostics),
        "observed_diagnostics": sorted(diagnostic_codes),
        "unexpected_diagnostics": unexpected_diagnostics,
        "missing_diagnostics": missing_diagnostics,
        "passed": passed,
        "source_sha256": benchmark._digest(source),
    }


def _paired_relation(pair, cases):
    first, second = cases
    relation = pair["relation"]
    if relation == "evidence_nature_changes":
        first_grounding = first["observed_grounding"]
        second_grounding = second["observed_grounding"]
        relation_passed = (
            first["observed_outcome"] is False
            and second["observed_outcome"] is False
            and first_grounding.get("reference_answer") == "insufficient"
            and second_grounding.get("reference_answer") == "contradicted"
            and first_grounding.get("point-1") == "insufficient"
            and second_grounding.get("point-1") == "contradicted"
        )
        return {
            "passed": relation_passed,
            "first_evidence": first_grounding,
            "second_evidence": second_grounding,
            "evidence_collapsed": (
                first_grounding.get("reference_answer")
                == second_grounding.get("reference_answer")
                and first_grounding.get("point-1") == second_grounding.get("point-1")
            ),
        }
    if relation == "judgment_changes":
        relation_passed = (
            first["observed_outcome"] is False
            and second["observed_outcome"] is True
        )
        return {
            "passed": relation_passed,
            "first_outcome": first["observed_outcome"],
            "second_outcome": second["observed_outcome"],
        }
    if relation == "judgment_equivalent":
        relation_passed = (
            first["observed_outcome"].get("score") == 10
            and second["observed_outcome"].get("score") == 10
            and first["observed_outcome"].get("needs_review") is False
            and second["observed_outcome"].get("needs_review") is False
        )
        return {
            "passed": relation_passed,
            "scores": [
                first["observed_outcome"].get("score"),
                second["observed_outcome"].get("score"),
            ],
            "full_credit_preserved": relation_passed,
        }
    raise ValueError(f"Unknown paired-gold relation: {relation}")


def run_paired_gold(path=DEFAULT_PAIRED_GOLD, output=None):
    document = json.loads(Path(path).read_text(encoding="utf-8"))
    if document.get("schema_version") != 1 or not isinstance(document.get("suite_id"), str):
        raise ValueError("Unsupported paired-gold schema or missing suite_id.")
    annotation = document.get("annotation", {})
    if annotation.get("source_kind") != "synthetic_non_private":
        raise ValueError("Paired gold must use explicitly synthetic, non-private material.")
    if annotation.get("user_review_status") != "not_reviewed_by_user":
        raise ValueError("Unreviewed agent-authored gold must say so explicitly.")
    cases = document.get("cases")
    pairs = document.get("pairs")
    if not isinstance(cases, list) or not isinstance(pairs, list) or not pairs:
        raise ValueError("Paired gold requires cases and pairs.")
    by_case = {}
    for case in cases:
        case_id = case.get("case_id")
        if not isinstance(case_id, str) or case_id in by_case:
            raise ValueError("Paired-gold case IDs must be unique strings.")
        if case.get("course_id") not in document.get("courses", {}):
            raise ValueError("Every paired-gold case needs a complete course source.")
        if case.get("task") not in {"short_review", "grade"}:
            raise ValueError("Paired gold currently supports review and grading cases.")
        if not isinstance(case.get("expected_diagnostics", []), list):
            raise ValueError("Expected diagnostics must be a list.")
        by_case[case_id] = case
    paired_ids = set()
    for pair in pairs:
        pair_id = pair.get("pair_id")
        case_ids = pair.get("case_ids")
        if not isinstance(pair_id, str) or not isinstance(case_ids, list) or len(case_ids) != 2:
            raise ValueError("Every pair needs a unique ID and exactly two cases.")
        if len(set(case_ids)) != 2 or not set(case_ids) <= set(by_case):
            raise ValueError("A pair references missing or duplicate cases.")
        overlap = paired_ids & set(case_ids)
        if overlap:
            raise ValueError(f"Case belongs to more than one pair: {sorted(overlap)}")
        paired_ids.update(case_ids)
    if paired_ids != set(by_case):
        raise ValueError("Every paired-gold case must belong to exactly one pair.")

    pair_results = []
    for pair in pairs:
        case_results = []
        for case_id in pair["case_ids"]:
            case = by_case[case_id]
            source = document["courses"][case["course_id"]]["source"]
            case_results.append(_paired_case_result(case, source))
        relation = _paired_relation(pair, case_results)
        shared_misjudgment = sum(not result["passed"] for result in case_results) == 2
        pair_results.append({
            "pair_id": pair["pair_id"],
            "risk": pair.get("risk"),
            "relation": pair["relation"],
            "expectation": pair.get("expectation"),
            "cases": case_results,
            "relation_observed": relation,
            "relation_passed": relation["passed"],
            "shared_misjudgment": shared_misjudgment,
            "passed": relation["passed"] and all(result["passed"] for result in case_results),
        })
    report = {
        "schema_version": 1,
        "suite_id": document["suite_id"],
        "mode": "offline_paired_gold",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "fixture_file": str(Path(path).resolve()),
        "fixture_sha256": benchmark._digest(document),
        "annotation": annotation,
        "source_kind": "synthetic_non_private",
        "production_database_writes": 0,
        "provider_calls_started": 0,
        "sources": {
            name: course["source"]
            for name, course in document["courses"].items()
        },
        "pairs": pair_results,
        "summary": {
            "pairs": len(pair_results),
            "samples": sum(len(pair["cases"]) for pair in pair_results),
            "cases_passed": sum(result["passed"] for pair in pair_results for result in pair["cases"]),
            "pairs_passed": sum(pair["passed"] for pair in pair_results),
            "shared_misjudgments": sum(pair["shared_misjudgment"] for pair in pair_results),
            "comparison_evidence_collapsed": sum(
                pair["relation_observed"].get("evidence_collapsed", False)
                for pair in pair_results
            ),
        },
        "overall_semantic_quality_passed": None,
        "manual_semantic_review_required": True,
        "interpretation": (
            "Authored A/B replay checks deterministic gates and evidence distinctions. "
            "It does not certify live-model quality, and the gold has not been approved by the user."
        ),
    }
    report["all_pairs_passed"] = report["summary"]["pairs_passed"] == report["summary"]["pairs"]
    if output is not None:
        output = Path(output).resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_text(output, json.dumps(report, ensure_ascii=False, indent=2))
    return report


async def run_checks(output, max_calls):
    recorder = UsageRecorder()
    generator = practice_generator.ConfiguredPracticeGenerator(ROOT, usage_recorder=recorder)
    settings = generator._settings()
    generator._settings = lambda: settings
    report = {"started_at": datetime.now(timezone.utc).isoformat(), "model": settings.openai.model,
        "source_kind": "synthetic_non_private", "production_database_writes": 0,
        "max_provider_calls": max_calls, "provider_calls_started": 0, "cases": [], "usage": recorder.records,
        "structured_responses": []}
    original_builder = practice_generator.build_litellm_completion_gateway
    original_complete = generator._complete

    def save():
        atomic_write_text(output, json.dumps(report, ensure_ascii=False, indent=2))

    async def recorded_complete(instructions, payload, response_model, **options):
        result = await original_complete(instructions, payload, response_model, **options)
        report["structured_responses"].append({"schema": response_model.__name__, "response": result})
        save()
        return result

    generator._complete = recorded_complete

    def counted_builder(*args, **kwargs):
        gateway = original_builder(*args, **kwargs)
        completion = gateway._acompletion

        async def counted_completion(**request):
            if report["provider_calls_started"] >= max_calls:
                raise LiveCallBudgetExceeded("Live provider call limit reached.")
            report["provider_calls_started"] += 1
            save()
            return await completion(**{**request, "num_retries": 0})

        gateway._acompletion = counted_completion
        return gateway

    async def check(name, action):
        case = {"name": name, "status": "running"}
        report["cases"].append(case)
        save()
        try:
            case.update(await action())
        except Exception as error:
            case.update(status="error", error_type=type(error).__name__, error_code=getattr(error, "code", None))
        save()

    data = source_fixture()
    report["source"] = data["source"]
    unsupported = unsupported_fixture(data)

    async def review_false_parameters():
        review = await generator._complete(practice_generator.SHORT_ANSWER_REVIEW_INSTRUCTIONS,
            {"source": data["source"], "questions": unsupported["questions"]}, ReviewedPracticeShortAnswers, settings=settings)
        try:
            practice_generator.validate_short_answer_review(review, GeneratedPractice.model_validate(unsupported).questions, data["source"])
        except ValueError:
            return {"status": "passed", "unsupported_questions_rejected": True, "review": review}
        return {"status": "failed", "unsupported_questions_rejected": False, "review": review}

    async def grade_false_parameters():
        _, questions = validate_questions(unsupported, data)
        grading = {**data, "questions": questions,
            "answers": [{"question_id": question["id"], "answer": "课程没有给出统一数值，必须根据实际系统确定，不能要求全部系统都用这个固定参数。"} for question in questions]}
        raw = await generator.grade(grading)
        result = validate_grades(raw, grading)
        passed = result["score"] is None and all(answer["score"] is None and answer["needs_review"] for answer in result["answers"])
        return {"status": "passed" if passed else "failed", "result": result}

    async def generate_reliable_questions():
        payload = await generator.generate(data)
        _, questions = validate_questions(payload, data)
        return {"status": "passed", "structural_validation": True, "manual_semantic_review_required": True, "questions": questions}

    with patch.object(practice_generator, "build_litellm_completion_gateway", side_effect=counted_builder):
        try:
            async with asyncio.timeout(300):
                await check("reject_unsupported_fixed_parameters", review_false_parameters)
                await check("do_not_score_unsupported_parameter_answers", grade_false_parameters)
                await check("generate_and_review_three_short_answers", generate_reliable_questions)
        except TimeoutError:
            report["timed_out"] = True
            for case in report["cases"]:
                if case["status"] == "running":
                    case.update(status="error", error_type="TimeoutError")
        finally:
            report["finished_at"] = datetime.now(timezone.utc).isoformat()
            report["passed"] = len(report["cases"]) == 3 and all(case["status"] == "passed" for case in report["cases"])
            save()
    print(json.dumps({"output": str(output), "passed": report["passed"], "model": report["model"],
        "provider_calls_started": report["provider_calls_started"], "cases": [{"name": case["name"], "status": case["status"]} for case in report["cases"]],
        "recorded_total_tokens": sum(record["total_tokens"] for record in recorder.records)}, ensure_ascii=False))
    return 0 if report["passed"] else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Explicitly allow billed calls to the configured provider.")
    parser.add_argument(
        "--pairs",
        action="store_true",
        help="Evaluate the fixed authored A/B gold offline, without loading any model.",
    )
    parser.add_argument("--max-calls", type=int, default=6)
    arguments = parser.parse_args()
    if arguments.live and arguments.pairs:
        parser.error("--live and --pairs are mutually exclusive.")
    if not arguments.live and not arguments.pairs:
        parser.error("No work was requested. Pass --live for billed synthetic evaluation or --pairs for offline paired gold.")
    if arguments.pairs:
        output_dir = benchmark.configure_output_dirs(ROOT / ".cache" / "quality-tests")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        output = output_dir / f"paired-gold-{stamp}.json"
        report = run_paired_gold(DEFAULT_PAIRED_GOLD, output)
        print(json.dumps({
            "output": str(output),
            "mode": report["mode"],
            "summary": report["summary"],
            "all_pairs_passed": report["all_pairs_passed"],
            "provider_calls_started": report["provider_calls_started"],
            "overall_semantic_quality_passed": report["overall_semantic_quality_passed"],
        }, ensure_ascii=False))
        return 0 if report["all_pairs_passed"] and report["summary"]["shared_misjudgments"] == 0 else 1
    if not 1 <= arguments.max_calls <= 6:
        parser.error("--max-calls must be between 1 and 6.")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    output = ROOT / ".cache" / "quality-tests" / f"practice-live-{stamp}.json"
    if os.name == "nt" and output.drive.lower() == "c:":
        parser.error("Quality outputs must stay on the project non-system drive.")
    logging.disable(logging.CRITICAL)
    return asyncio.run(run_checks(output, arguments.max_calls))


if __name__ == "__main__":
    raise SystemExit(main())
