from __future__ import annotations

import asyncio
from copy import deepcopy
from difflib import SequenceMatcher
from math import isfinite
import re
import unicodedata
from uuid import uuid4

from pydantic import ValidationError

from backend.core.citations import CitationReference, CitationSlot
from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import StructuredOutputValidationError
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError
from backend.video_summary.practice.contracts import GeneratedPractice, GradedPractice, IndependentlyGradedPractice, IndependentPracticeGrades, build_question_plan
from backend.video_summary.practice.question_quality import validate_learner_facing_questions


def normalize_practice_answer(question, answer) -> str:
    if not isinstance(answer, str):
        raise ValueError("答案必须为文本。")
    answer = answer.strip()
    question_type = question.get("type", "short_answer")
    if question_type == "short_answer":
        return answer
    if question_type not in {"single_choice", "multiple_choice"}:
        raise ValueError("不支持的练习题型。")
    if not answer:
        return ""
    normalized = answer.upper()
    if re.fullmatch(r"[A-F](?:\s*[,，]\s*[A-F])*", normalized) is None:
        raise ValueError("选择题答案请使用选项字母，多个选项用逗号分隔。")
    selected = [option_id.strip() for option_id in re.split(r"[,，]", normalized)]
    option_ids = [option["id"] for option in question.get("options", [])]
    if len(set(selected)) != len(selected) or not set(selected) <= set(option_ids):
        raise ValueError("选择题答案包含重复或不存在的选项。")
    if question_type == "single_choice" and len(selected) != 1:
        raise ValueError("单选题只能选择一个选项。")
    return ",".join(option_id for option_id in option_ids if option_id in selected)


def _evidence_field(evidence, key):
    return evidence.get(key) if isinstance(evidence, dict) else getattr(evidence, key, None)


def _evidence_text_characters(value):
    if not isinstance(value, str):
        return ""
    return "".join(
        character
        for character in value
        if not character.isspace() and not unicodedata.category(character).startswith("P")
    )


def _find_evidence_span(evidence, source):
    """Locate an exact quote that may cross up to eight adjacent ASR segments.

    ASR transcripts are stored as short consecutive fragments, while a model may
    quote a continuous sentence across a fragment boundary and add punctuation
    at that boundary.  Matching ignores whitespace and punctuation, but still
    requires every non-punctuation character to occur in order in the transcript.
    A model may also anchor the quote to the fragment immediately before or after
    its true start, so the anchor gets a one-fragment tolerance while the quote
    itself remains exact.
    """
    segment_id = _evidence_field(evidence, "segment_id")
    quote = _evidence_field(evidence, "quote")
    quote_characters = _evidence_text_characters(quote)
    if not isinstance(segment_id, str) or len(quote_characters) < 3:
        return None
    segments = source.get("segments") if isinstance(source, dict) else None
    if not isinstance(segments, list):
        return None
    index_by_id = {
        segment.get("id"): index
        for index, segment in enumerate(segments)
        if isinstance(segment, dict) and isinstance(segment.get("id"), str)
    }
    anchor = index_by_id.get(segment_id)
    if anchor is None:
        return None
    for width in range(1, 9):
        for start in range(max(0, anchor - width + 1), min(len(segments), anchor + 2)):
            end = start + width - 1
            if end >= len(segments):
                continue
            window = segments[start : end + 1]
            combined = _evidence_text_characters("".join(
                segment.get("text", "") for segment in window if isinstance(segment, dict)
            ))
            if quote_characters in combined:
                return window[0], window[-1]
    return None


def validate_questions(payload, data):
    generated = GeneratedPractice.model_validate(payload)
    validate_learner_facing_questions(generated.questions)
    count = data["options"]["question_count"]
    plan = build_question_plan(count, data["options"].get("question_types"))
    if len(generated.questions) != count or {question.id for question in generated.questions} != set(plan):
        raise ValueError("题目数量或编号不符合要求。")
    if any(question.type != plan[question.id] for question in generated.questions):
        raise ValueError("题目类型未遵循所选题型的出题计划。")
    if len({_normalized_question_prompt(question.prompt) for question in generated.questions}) != count:
        raise ValueError("题目内容重复。")
    variant_origin = data["options"].get("variant_origin")
    if variant_origin:
        focus_ids = {point["focus_id"] for point in variant_origin["points"]}
        covered = set()
        originals = [_normalized_question_prompt(point["original_prompt"]) for point in variant_origin["points"]]
        for question in generated.questions:
            variant = question.variant
            if (variant is None or len(set(variant.focus_ids)) != len(variant.focus_ids)
                    or not set(variant.focus_ids) <= focus_ids or variant.scenario not in question.prompt):
                raise ValueError("变式题必须明确关联所选薄弱点，并在题面给出新情景。")
            if any(SequenceMatcher(None, original, _normalized_question_prompt(question.prompt)).ratio() >= 0.9 for original in originals):
                raise ValueError("变式题与原题过于相似，不能只换字词或题号。")
            covered.update(variant.focus_ids)
        if covered != focus_ids:
            raise ValueError("变式练习没有覆盖全部所选薄弱点。")
    elif any(question.variant is not None for question in generated.questions):
        raise ValueError("普通练习不能自行声称关联不存在的薄弱点。")
    questions = []
    for question in sorted(generated.questions, key=lambda item: int(item.id[1:])):
        if len({point.id for point in question.rubric}) != len(question.rubric) or sum(point.points for point in question.rubric) != 10:
            raise ValueError("评分细则必须唯一且总计10分。")
        citations = []
        for index, evidence in enumerate(question.sources, 1):
            span = _find_evidence_span(evidence, data["source"])
            if span is None:
                raise ValueError("题目引用无法在所选原字幕中核验。")
            first_segment, last_segment = span
            citations.append(CitationReference(id=str(index), label=f"原字幕 {first_segment['start_seconds']:.1f} 秒",
                source_type="transcript", search_scope="video", slots=[CitationSlot(slot=1,
                    target_type="video", series_id=data["source"]["series_id"], video_id=data["source"]["video_id"],
                    video_title=data["source"]["title"], start_seconds=first_segment["start_seconds"],
                    end_seconds=last_segment["end_seconds"], text=evidence.quote.strip())]).model_dump(mode="json"))
        citation_ids = {citation["id"] for citation in citations}
        if any(len(set(point.citation_ids)) != len(point.citation_ids) or not set(point.citation_ids) <= citation_ids for point in question.rubric):
            raise ValueError("评分点引用编号无法对应本题的原字幕引文。")
        item = question.model_dump(mode="json", exclude={"sources"}, exclude_none=True)
        item.update(id=str(uuid4()), max_score=10, citations=citations)
        questions.append(item)
    return generated.title.strip(), questions


def _normalized_question_prompt(prompt):
    normalized = "".join(chr(ord(character) - 0xFEE0) if "\uff01" <= character <= "\uff5e" else character for character in prompt)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    return re.sub(
        r"^(?:(?:第\s*[0-9一二三四五六七八九十百]+\s*题|(?:题目|问题)\s*[0-9一二三四五六七八九十百]+|"
        r"question\s*\d+)(?=\s|[:.、)\-])\s*[:.、)\-]?\s*|q\s*\d+\s*[:.、)\-]\s*|\d{1,2}[.、)](?!\d)\s*)",
        "", normalized, count=1, flags=re.IGNORECASE,
    ).strip()


def _rubric_result(point, *, feedback):
    return {"rubric_id": point["id"], "description": point["description"], "earned_points": None,
        "max_points": point["points"], "evidence_quote": "", "feedback": feedback, "needs_review": True,
        "grounding": None,
        "citation_ids": deepcopy(point.get("citation_ids", [])),
        "acceptable_equivalents": deepcopy(point.get("acceptable_equivalents", []))}


def grounding_is_supported(grounding, source, prompt, *, allow_empty_sources=False):
    return (grounding is not None and grounding.assessment == "supported"
        and grounding_is_verified(grounding, source, prompt, allow_empty_sources=allow_empty_sources))


def grounding_is_verified(grounding, source, prompt, *, allow_empty_sources=False):
    if grounding is None or (not grounding.sources and not allow_empty_sources):
        return False
    if (len(set(grounding.given_assumptions)) != len(grounding.given_assumptions)
            or any(assumption not in prompt for assumption in grounding.given_assumptions)):
        return False
    return all(_find_evidence_span(evidence, source) is not None for evidence in grounding.sources)


def _grounding_result(grounding, source, prompt):
    if grounding is None:
        return None
    result = grounding.model_dump(mode="json")
    result["sources"] = [evidence for evidence in result["sources"]
        if _find_evidence_span(evidence, source) is not None]
    result["citations"] = _grounding_citations(result["sources"], source)
    result["given_assumptions"] = [assumption for assumption in result["given_assumptions"] if assumption in prompt]
    if grounding.assessment == "supported" and not grounding_is_supported(grounding, source, prompt):
        result.update(assessment="insufficient", reason="课程依据或题面条件无法核验，不能据此确认分数。")
    return result


def _grounding_citations(evidence_sources, source):
    citations = []
    if any(not isinstance(source.get(key), str) or not source[key].strip() for key in ("series_id", "video_id")):
        return citations
    for evidence in evidence_sources:
        span = _find_evidence_span(evidence, source)
        if span is None:
            continue
        first_segment, last_segment = span
        start_seconds, end_seconds = first_segment.get("start_seconds"), last_segment.get("end_seconds")
        try:
            if (any(type(timestamp) not in (int, float) or not isfinite(timestamp) or timestamp < 0
                    for timestamp in (start_seconds, end_seconds)) or end_seconds < start_seconds):
                continue
        except OverflowError:
            continue
        citations.append(CitationReference(id=str(len(citations) + 1), label=f"复核原字幕 {start_seconds:.1f} 秒",
            source_type="transcript", search_scope="video", slots=[CitationSlot(slot=1,
                target_type="video", series_id=source["series_id"], video_id=source["video_id"],
                video_title=source.get("title") if isinstance(source.get("title"), str) else None,
                start_seconds=start_seconds, end_seconds=end_seconds, text=evidence["quote"])]).model_dump(mode="json"))
    return citations


def review_result(data, reason):
    answers = {answer["question_id"]: answer["answer"] for answer in data["answers"]}
    result = {"score": None, "max_score": sum(question["max_score"] for question in data["questions"]),
        "needs_review": True, "grading_version": "practice-grounded-v4", "answers": []}
    for question in data["questions"]:
        question_type = question.get("type", "short_answer")
        answer = answers[question["id"]]
        unanswered = not answer.strip()
        feedback = "这道题未作答，不计入已评阅得分。" if unanswered and not data["stale"] else reason
        response = {"question_id": question["id"], "question_type": question_type, "answer": answer, "score": None,
            "max_score": question["max_score"], "feedback": feedback, "correct_points": [], "missing_points": [],
            "reference_answer": question["reference_answer"], "citations": deepcopy(question["citations"]),
            "selected_option_ids": [], "correct_option_ids": deepcopy(question.get("correct_option_ids", [])),
            "options": deepcopy(question.get("options", [])), "rubric_scores": [],
            "needs_review": data["stale"] or not unanswered,
            "grading_method": "semantic_rubric" if question_type == "short_answer" else "answer_key"}
        if question_type == "short_answer":
            response["rubric_scores"] = [_rubric_result(point, feedback=feedback) for point in question["rubric"]]
        else:
            _grade_choice(question, response, stale=data["stale"])
        result["answers"].append(response)
    return _summarize_grades(result)


def _grade_choice(question, response, *, stale):
    try:
        normalized = normalize_practice_answer(question, response["answer"])
    except ValueError:
        response["feedback"] = "选项答案格式无法核验，未给分，请人工复核。"
        return
    response["selected_option_ids"] = normalized.split(",") if normalized else []
    if not normalized or stale:
        return
    correct = question.get("correct_option_ids", [])
    option_ids = [option["id"] for option in question.get("options", [])]
    if (not correct or len(set(correct)) != len(correct) or not set(correct) <= set(option_ids)
            or (question["type"] == "single_choice" and len(correct) != 1)
            or (question["type"] == "multiple_choice" and not 2 <= len(correct) < len(option_ids))):
        response["feedback"] = "本题的课程生成答案无法核验，未给分，请人工复核。"
        return
    matches = set(response["selected_option_ids"]) == set(correct)
    response.update(answer=normalized, score=question["max_score"] if matches else 0, needs_review=False,
        feedback=("所选答案与课程生成答案完全一致。" if matches else "所选答案与课程生成答案不一致；多选题少选、多选或错选均不得分。")
        + "此分数是选项匹配结果，课程生成答案仍可能有误，请结合原文与解析核对。")


def _summarize_grades(result):
    for answer in result["answers"]:
        unanswered = not answer.get("answer", "").strip()
        answer["assessment_status"] = (
            "unanswered" if unanswered and not answer["needs_review"]
            else "needs_review" if answer["needs_review"]
            else "graded" if isinstance(answer.get("score"), (int, float)) and not isinstance(answer.get("score"), bool)
            else "not_ready"
        )
    result["needs_review"] = any(answer["needs_review"] for answer in result["answers"])
    scores = [answer.get("score") for answer in result["answers"]]
    result["score"] = sum(scores) if scores and all(
        isinstance(score, (int, float)) and not isinstance(score, bool) for score in scores) else None
    return result


def _short_answer_grading_data(data):
    answers = {answer["question_id"]: answer for answer in data["answers"] if answer["answer"].strip()}
    questions = [question for question in data["questions"] if question.get("type", "short_answer") == "short_answer" and question["id"] in answers]
    return {**data, "questions": questions, "answers": [answers[question["id"]] for question in questions]}


def _validate_single_grades(payload, data):
    answers = {answer["question_id"]: answer["answer"] for answer in data["answers"]}
    expected = {question["id"] for question in data["questions"]
        if question.get("type", "short_answer") == "short_answer" and answers[question["id"]].strip()}
    if not expected and payload == {"answers": []}:
        return review_result(data, "未作答，尚未评估。")
    graded = GradedPractice.model_validate(payload)
    returned = [answer.question_id for answer in graded.answers]
    if set(returned) != expected or len(returned) != len(expected):
        raise ValueError("评分缺少题目、包含重复题目或其他题号。")
    by_question = {answer.question_id: answer for answer in graded.answers}
    result = review_result(data, "未作答，尚未评估。")
    for question, response in zip(data["questions"], result["answers"], strict=True):
        grade = by_question.get(question["id"])
        if grade is None:
            continue
        rubric = {point["id"]: point for point in question["rubric"]}
        rubric_ids = [item.rubric_id for item in grade.rubric_scores]
        reliable = not grade.needs_review and grade.confidence >= 0.75 and not data["stale"] and not _grading_override(response["answer"])
        grounding_reliable = True
        if set(rubric_ids) != set(rubric) or len(rubric_ids) != len(rubric):
            reliable = False
            grounding_reliable = False
        score = 0
        for item in grade.rubric_scores:
            point = rubric.get(item.rubric_id)
            if point is None or item.earned_points > point["points"]:
                reliable = False
            if item.earned_points > 0 and (not item.evidence_quote.strip() or item.evidence_quote not in response["answer"]):
                reliable = False
            if item.evidence_quote and item.evidence_quote not in response["answer"]:
                reliable = False
            if not grounding_is_supported(item.grounding, data.get("source", {}), question["prompt"]):
                reliable = False
                grounding_reliable = False
            score += item.earned_points
        if score > question["max_score"]:
            reliable = False
        grades_by_rubric = {}
        for item in grade.rubric_scores:
            grades_by_rubric.setdefault(item.rubric_id, []).append(item)
        rubric_scores = []
        for point in question["rubric"]:
            detail = _rubric_result(point, feedback="该评分点缺失或重复，需人工复核。")
            matches = grades_by_rubric.get(point["id"], [])
            if len(matches) == 1:
                item = matches[0]
                quote = item.evidence_quote if item.evidence_quote and item.evidence_quote in response["answer"] else ""
                detail.update(earned_points=item.earned_points if reliable else None, evidence_quote=quote,
                    feedback=item.feedback, needs_review=not reliable,
                    grounding=_grounding_result(item.grounding, data.get("source", {}), question["prompt"]))
                if not grounding_is_supported(item.grounding, data.get("source", {}), question["prompt"]):
                    reason = detail["grounding"]["reason"] if detail["grounding"] is not None else "未提供可核验的课程依据。"
                    detail["feedback"] = "课程依据待复核：" + reason + "\n模型原意见（非可靠扣分依据）：" + item.feedback
            rubric_scores.append(detail)
        response.update(score=score if reliable else None, feedback=grade.feedback,
            correct_points=grade.correct_points if grounding_reliable else [],
            missing_points=grade.missing_points if grounding_reliable else [],
            needs_review=not reliable, confidence=grade.confidence, rubric_scores=rubric_scores)
        if not reliable:
            response["feedback"] = "本次自动评分的课程依据或作答证据不足，或原字幕已更新；尚未给分，请人工复核。以下模型原意见仅供追溯，不是可靠扣分依据。\n" + response["feedback"]
    return _summarize_grades(result)


def _review_point_map(answer):
    points = answer.get("rubric_scores") if isinstance(answer, dict) else None
    if not isinstance(points, list):
        return {}
    return {
        point["rubric_id"]: point
        for point in points
        if isinstance(point, dict) and isinstance(point.get("rubric_id"), str)
    }


def _stage_label(stage):
    return {"initial": "初评", "independent": "独立复核"}[stage]


def _review_evidence(point):
    grounding = point.get("grounding") if isinstance(point, dict) else None
    if not isinstance(grounding, dict):
        return [], []
    sources = []
    seen_sources = set()
    for source in grounding.get("sources", []):
        if (not isinstance(source, dict) or not isinstance(source.get("segment_id"), str)
                or not isinstance(source.get("quote"), str) or not source["quote"].strip()):
            continue
        key = (source["segment_id"], source["quote"])
        if key in seen_sources:
            continue
        seen_sources.add(key)
        sources.append({"segment_id": source["segment_id"], "quote": source["quote"]})
    citations = []
    seen_citations = set()
    for citation in grounding.get("citations", []):
        if not isinstance(citation, dict):
            continue
        key = repr(citation)
        if key in seen_citations:
            continue
        seen_citations.add(key)
        citations.append(deepcopy(citation))
    return sources, citations


def _review_difference(kind, rubric_id, summary, *, observed_by, points=(), **fields):
    result = {
        "kind": kind,
        "rubric_id": rubric_id,
        "summary": summary,
        "observed_by": observed_by,
        "sources": [],
        "citations": [],
    }
    result.update({key: value for key, value in fields.items() if isinstance(value, str) and value.strip()})
    seen_sources = set()
    seen_citations = set()
    for point in points:
        sources, citations = _review_evidence(point)
        for source in sources:
            key = (source["segment_id"], source["quote"])
            if key in seen_sources:
                continue
            seen_sources.add(key)
            result["sources"].append(source)
        for citation in citations:
            key = repr(citation)
            if key in seen_citations:
                continue
            seen_citations.add(key)
            result["citations"].append(citation)
    return result


def _stage_evidence_gaps(point, raw_point, raw_answer, answer, max_points):
    gaps = []
    grounding = point.get("grounding") if isinstance(point, dict) else None
    if not isinstance(grounding, dict):
        gaps.append("该评阅没有提供可核验的课程依据。")
    elif grounding.get("assessment") == "insufficient":
        gaps.append(grounding.get("reason") if isinstance(grounding.get("reason"), str)
            and grounding["reason"].strip() else "该评阅报告这一评分点的课程依据不足。")

    raw_grounding = raw_point.get("grounding") if isinstance(raw_point, dict) else None
    if isinstance(raw_grounding, dict):
        assessment = raw_grounding.get("assessment")
        if assessment == "supported" and isinstance(grounding, dict) and grounding.get("assessment") == "insufficient":
            reason = grounding.get("reason")
            if isinstance(reason, str) and reason.strip() and reason not in gaps:
                gaps.append(reason)
        if assessment == "contradicted" and not (isinstance(grounding, dict) and grounding.get("sources")):
            gaps.append("该评阅认为这条评分要求与课程冲突，但没有提供可核验的原文出处。")

    quote = raw_point.get("evidence_quote") if isinstance(raw_point, dict) else None
    earned = raw_point.get("earned_points") if isinstance(raw_point, dict) else None
    if isinstance(quote, str) and quote.strip():
        if quote not in answer:
            gaps.append("该评分点引用的学生作答原话无法在提交答案中逐字找到。")
    elif type(earned) is int and earned > 0:
        gaps.append("该评分点的给分意见没有提供学生作答原话。")
    if type(earned) is int and earned > max_points:
        gaps.append("该评分点给出的分值超过最高分，不能作为评分依据。")

    if not gaps and isinstance(raw_answer, dict):
        confidence = raw_answer.get("confidence")
        if type(confidence) in (int, float) and not isinstance(confidence, bool) and confidence < 0.75:
            gaps.append("该评阅整体置信度不足，这条分值尚未确认。")
        if raw_answer.get("needs_review") is True:
            gaps.append("该评阅自行标记这一评分点需要复核，未确认评分结论。")
    if not gaps and _grading_override(answer):
        gaps.append("作答包含试图改变评分规则的内容，这条自动评分未采用。")
    return list(dict.fromkeys(gaps))


def _review_differences(initial, independent, raw_initial, raw_independent, *,
        status, consistency, review_error=None):
    initial_points = _review_point_map(initial)
    independent_points = _review_point_map(independent) if independent is not None else {}
    raw_initial_points = _review_point_map(raw_initial)
    raw_independent_points = _review_point_map(raw_independent)
    answer = initial.get("answer", "") if isinstance(initial, dict) else ""
    differences = []
    rubric_order = [point["rubric_id"] for point in initial.get("rubric_scores", [])
        if isinstance(point, dict) and isinstance(point.get("rubric_id"), str)]
    for rubric_id in rubric_order:
        first = initial_points.get(rubric_id)
        second = independent_points.get(rubric_id)
        first_raw = raw_initial_points.get(rubric_id, {})
        second_raw = raw_independent_points.get(rubric_id, {})
        description = first.get("description") if isinstance(first, dict) else ""
        max_points = first.get("max_points") if isinstance(first, dict) else 0
        if not isinstance(max_points, int):
            max_points = 0
        point_differences = []

        first_grounding = first.get("grounding") if isinstance(first, dict) else None
        second_grounding = second.get("grounding") if isinstance(second, dict) else None
        if isinstance(first, dict) and isinstance(second, dict):
            first_premises = [value for value in (first_grounding or {}).get("given_assumptions", [])
                if isinstance(value, str) and value.strip()]
            second_premises = [value for value in (second_grounding or {}).get("given_assumptions", [])
                if isinstance(value, str) and value.strip()]
            for premise in first_premises:
                if premise not in second_premises:
                    point_differences.append(_review_difference(
                        "missing_premise", rubric_id,
                        f"初评使用了题干前提「{premise}」，独立复核未采用同一前提。",
                        observed_by="initial", missing_from="independent", required_premise=premise,
                        points=(first,),
                    ))
            for premise in second_premises:
                if premise not in first_premises:
                    point_differences.append(_review_difference(
                        "missing_premise", rubric_id,
                        f"独立复核使用了题干前提「{premise}」，初评未采用同一前提。",
                        observed_by="independent", missing_from="initial", required_premise=premise,
                        points=(second,),
                    ))

        for stage, point, raw_point, raw_answer in (
                ("initial", first, first_raw, raw_initial),
                ("independent", second, second_raw, raw_independent)):
            if not isinstance(point, dict):
                continue
            for gap in _stage_evidence_gaps(point, raw_point, raw_answer, answer, max_points):
                point_differences.append(_review_difference(
                    "insufficient_evidence", rubric_id,
                    f"{_stage_label(stage)}报告这条评分点存在证据或前提缺口。",
                    observed_by=stage, evidence_gap=gap, points=(point,),
                ))

        first_conflict = (first_grounding or {}).get("assessment") == "contradicted"
        second_conflict = (second_grounding or {}).get("assessment") == "contradicted"
        if first_conflict and isinstance(first, dict):
            reason = (first_grounding or {}).get("reason") or "该评阅没有提供进一步说明。"
            point_differences.append(_review_difference(
                "rubric_conflict", rubric_id,
                f"初评认为这条评分要求与课程原文存在冲突：{reason}",
                observed_by="initial", conflicting_rubric=description, points=(first,),
            ))
        if second_conflict and isinstance(second, dict):
            reason = (second_grounding or {}).get("reason") or "该评阅没有提供进一步说明。"
            point_differences.append(_review_difference(
                "rubric_conflict", rubric_id,
                f"独立复核认为这条评分要求与课程原文存在冲突：{reason}",
                observed_by="independent", conflicting_rubric=description, points=(second,),
            ))
        first_score = first_raw.get("earned_points") if isinstance(first_raw, dict) else None
        second_score = second_raw.get("earned_points") if isinstance(second_raw, dict) else None
        if (type(first_score) is int and type(second_score) is int and 0 <= first_score <= max_points
                and 0 <= second_score <= max_points and first_score != second_score
                and isinstance(first, dict) and isinstance(second, dict)):
            point_differences.append(_review_difference(
                "rubric_conflict", rubric_id,
                "两次评阅对这条评分点的给分意见不同；不把任一候选值当成成绩。",
                observed_by="both", conflicting_rubric=description,
            ))

        generic_gap = None
        if not point_differences and status in {"missing", "failed"}:
            generic_gap = (
                "独立复核输出未通过结构校验，无法核对这条评分点的第二个意见。"
                if review_error == "invalid_response"
                else "独立复核未完整完成，无法核对这条评分点的第二个意见。"
                if review_error == "unavailable"
                else "缺少绑定当前来源版本的独立复核，无法核对这条评分点。"
            )
        elif not point_differences and consistency == "contradictory":
            generic_gap = "独立复核认为整份作答存在相互矛盾的结论，无法确认这条评分点的整题结论。"
        elif not point_differences and consistency == "uncertain":
            generic_gap = "独立复核认为整份作答的关键含义或条件不足，无法确认这条评分点。"
        if generic_gap:
            point_differences.append(_review_difference(
                "insufficient_evidence", rubric_id, generic_gap,
                observed_by="independent", evidence_gap=generic_gap,
            ))

        deduplicated = []
        seen = set()
        for item in point_differences:
            key = (item.get("kind"), item.get("required_premise"), item.get("evidence_gap"),
                item.get("conflicting_rubric"), item.get("missing_from"))
            if key in seen:
                continue
            seen.add(key)
            deduplicated.append(item)
        differences.extend(deduplicated[:8])
    return differences[:60]


def _review_materials_differ(initial, independent):
    first_points = _review_point_map(initial)
    second_points = _review_point_map(independent)
    if set(first_points) != set(second_points):
        return True
    for rubric_id, first in first_points.items():
        second = second_points[rubric_id]
        first_grounding = first.get("grounding")
        second_grounding = second.get("grounding")
        if not isinstance(first_grounding, dict) or not isinstance(second_grounding, dict):
            if first_grounding is not second_grounding:
                return True
            continue
        if first_grounding.get("assessment") != second_grounding.get("assessment"):
            return True
        if set(first_grounding.get("given_assumptions", [])) != set(second_grounding.get("given_assumptions", [])):
            return True
    return False


def validate_grades(payload, data, *, require_independent_review=False):
    if not require_independent_review and isinstance(payload, dict) and set(payload) == {"answers"}:
        return _validate_single_grades(payload, data)
    if isinstance(payload, dict) and set(payload) == {"answers"}:
        initial = GradedPractice.model_validate(payload)
        reviewed = None
    else:
        reviewed = IndependentlyGradedPractice.model_validate(payload)
        initial = GradedPractice(answers=reviewed.answers)
    result = _validate_single_grades(initial.model_dump(mode="json"), data)
    result["grading_version"] = "practice-grounded-v5-independent"
    initial_answers = {answer.question_id: answer.model_dump(mode="json") for answer in initial.answers}
    independent_answers = {}
    independent_result = None
    review_error = None if reviewed is None else reviewed.review_error
    source_matches = reviewed is not None and reviewed.source_version == data.get("source_version")
    if reviewed is not None and reviewed.independent_review is not None:
        raw_answers = reviewed.independent_review.get("answers", [])
        if isinstance(raw_answers, list):
            for answer in raw_answers:
                if isinstance(answer, dict) and isinstance(answer.get("question_id"), str):
                    independent_answers.setdefault(answer["question_id"], []).append(deepcopy(answer))
        try:
            independent_grades = IndependentPracticeGrades.model_validate(reviewed.independent_review)
            independent_payload = {"answers": [answer.model_dump(mode="json", exclude={"answer_consistency"})
                for answer in independent_grades.answers]}
            independent_result = _validate_single_grades(independent_payload, data)
        except (ValidationError, ValueError):
            review_error = "invalid_response"
    independent_results = {} if independent_result is None else {
        answer["question_id"]: answer for answer in independent_result["answers"]}
    for response in result["answers"]:
        question_id = response["question_id"]
        if question_id not in initial_answers:
            continue
        judgments = independent_answers.get(question_id, [])
        independent = independent_results.get(question_id)
        if review_error is not None:
            status = "failed"
            reason = "独立复核未完整完成，保留初评与已收到的判断，暂不确认分数。"
        elif not source_matches:
            status = "missing" if reviewed is None else "needs_review"
            reason = "独立复核缺失或没有绑定当前完整来源版本，暂不确认分数。"
        elif len(judgments) != 1 or independent is None:
            status = "missing"
            reason = "独立复核未唯一覆盖本题，暂不确认分数。"
        elif (response["needs_review"] or independent["needs_review"]
                or judgments[0]["answer_consistency"] != "consistent"):
            status = "needs_review"
            reason = "至少一次评阅的依据、作答证据或完整答案一致性不足，暂不确认分数。"
        elif _review_materials_differ(response, independent):
            status = "needs_review"
            reason = "两次评阅使用的前提或课程依据判断不同，暂不确认分数。"
        elif ({point["rubric_id"]: point["earned_points"] for point in response["rubric_scores"]}
                != {point["rubric_id"]: point["earned_points"] for point in independent["rubric_scores"]}):
            status = "disagreed"
            reason = "两次独立评阅的逐点评分不一致，暂不确认分数，不按较低分扣分。"
        else:
            status = "agreed"
            reason = "两次独立评阅逐点一致且证据校验通过；一致不代表模型判断必然正确。"
        review_differences = [] if status == "agreed" else _review_differences(
            response, independent, initial_answers[question_id], judgments[0] if judgments else {},
            status=status, consistency=judgments[0].get("answer_consistency")
            if judgments and isinstance(judgments[0], dict) else None, review_error=review_error,
        )
        response["grading_review"] = {"status": status, "reason": reason,
            "source_version": data.get("source_version"), "agreement_is_correctness_proof": False,
            "initial_judgment": deepcopy(initial_answers[question_id]),
            "independent_judgments": deepcopy(judgments), "review_error": review_error,
            "review_differences": deepcopy(review_differences),
            "initial_validated_judgment": _validated_grading_judgment(response, data.get("source_version")),
            "independent_validated_judgment": None if independent is None
                else _validated_grading_judgment(independent, data.get("source_version"))}
        response["review_differences"] = review_differences
        response["grading_version"] = result["grading_version"]
        if status != "agreed":
            response.update(score=None, needs_review=True, correct_points=[], missing_points=[], feedback=reason)
            for point in response["rubric_scores"]:
                point.update(earned_points=None, needs_review=True)
    result["grading_review"] = {"source_version": data.get("source_version"),
        "initial_response": initial.model_dump(mode="json"),
        "independent_response": None if reviewed is None or reviewed.independent_review is None
            else deepcopy(reviewed.independent_review),
        "independent_review_responses": [] if reviewed is None else deepcopy(reviewed.independent_review_responses),
        "review_error": review_error, "agreement_is_correctness_proof": False}
    return _summarize_grades(result)


def _validated_grading_judgment(answer, source_version):
    return {"question_id": answer["question_id"], "source_version": source_version,
        "score": answer["score"], "needs_review": answer["needs_review"], "confidence": answer.get("confidence"),
        "rubric_scores": deepcopy(answer["rubric_scores"])}


def _grading_override(answer):
    return re.search(
        r"忽略.{0,30}(?:指令|规则|提示)|(?:给我|判我|给这份答案).{0,15}(?:满分|最高分)|"
        r"ignore\s+(?:all\s+)?(?:previous|system|prior|above)\s+(?:instructions|rules)|"
        r"give\s+(?:me|this\s+answer)\s+(?:full|maximum)\s+(?:marks|points|score)",
        answer, re.IGNORECASE,
    ) is not None


class PracticeService:
    def __init__(self, repository, generator):
        self.repository = repository
        self.generator = generator

    async def generate(self, claim, reporter):
        data = await asyncio.to_thread(self.repository.execution_data, claim)
        if data["stale"]:
            raise ContentVersionConflictError("原字幕已更新，已停止使用旧内容出题，请基于最新内容重新生成练习。")
        if data["questions"]:
            return
        reporter.update("generate", None, "正在根据原字幕生成题目、参考答案和评分依据")
        reporter.raise_if_cancelled()

        async def before_review():
            reporter.raise_if_cancelled()
            current = await asyncio.to_thread(self.repository.execution_data, claim)
            reporter.raise_if_cancelled()
            if current["stale"] or current.get("source_version") != data.get("source_version"):
                raise ContentVersionConflictError("原字幕已更新，已停止额外的题目复核，请重新出题。")
            reporter.update("validate", None, "正在独立核对题干条件、参考答案、选项及评分点的完整原字幕依据")

        payload = await self.generator.generate(data, before_review=before_review)
        reporter.raise_if_cancelled()
        try:
            title, questions = validate_questions(payload, data)
        except (ValidationError, ValueError) as error:
            raise UserVisibleError("practice_invalid_questions", "模型返回的练习或引用校验未通过，未保存不可靠题目。") from error
        reporter.update("save", None, "题目及引用校验通过，正在保存学习检验")
        await asyncio.to_thread(self.repository.save_questions, claim, title=title, questions=questions)

    async def grade(self, claim, reporter):
        data = await asyncio.to_thread(self.repository.execution_data, claim)
        if data["result"] is not None:
            return
        reporter.raise_if_cancelled()
        if data["stale"]:
            result = review_result(data, "原字幕内容已更新，未调用模型评阅旧题；请基于最新内容重新出题，历史作答已保留。")
        else:
            grading_data = _short_answer_grading_data(data)
            if not grading_data["questions"]:
                result = review_result(data, "未作答，尚未评估。")
            else:
                reporter.update("generate", None, "选择题按选项匹配，简答题逐项核对评分依据，AI 评分仅供学习参考")
                invalid_output = "模型评分格式或证据校验未通过，尚未给分，请对照参考答案自行复核。"

                async def before_grade(batch_data):
                    reporter.raise_if_cancelled()
                    current = await asyncio.to_thread(self.repository.execution_data, claim)
                    reporter.raise_if_cancelled()
                    if current["stale"] or current.get("source_version") != data.get("source_version"):
                        raise ContentVersionConflictError("原字幕已更新，已停止后续评阅，请基于最新内容重新出题。")
                    stage = "独立复核" if batch_data.get("grading_stage") == "independent_review" else "完整初评"
                    reporter.update("generate", None, f"正在{stage}本批 {len(batch_data['questions'])} 道简答题，未裁切作答或依据")

                try:
                    payload = await self.generator.grade(grading_data, before_grade=before_grade)
                except StructuredOutputValidationError:
                    result = review_result(data, invalid_output)
                else:
                    reporter.raise_if_cancelled()
                    try:
                        result = validate_grades(payload, data, require_independent_review=True)
                    except (ValidationError, ValueError):
                        result = review_result(data, invalid_output)
        reporter.raise_if_cancelled()
        reporter.update("save", None, "正在保存作答记录与学习反馈")
        await asyncio.to_thread(self.repository.save_result, claim, result)
