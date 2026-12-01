"""Run a bounded, opt-in live-model check using only synthetic course material."""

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
sys.path.insert(0, str(ROOT / "src"))

from backend.shared.filesystem import atomic_write_text
from backend.video_summary.infrastructure.llm import practice_generator
from backend.video_summary.practice.contracts import GeneratedPractice, ReviewedPracticeShortAnswers
from backend.video_summary.practice.service import validate_grades, validate_questions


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
    parser.add_argument("--max-calls", type=int, default=6)
    arguments = parser.parse_args()
    if not arguments.live:
        parser.error("No model call was made. Pass --live only when billed synthetic evaluation is intended.")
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
