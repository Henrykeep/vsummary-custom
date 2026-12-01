from __future__ import annotations

from math import isfinite

from backend.video_summary.practice.service import normalize_practice_answer


def _number(value):
    if type(value) not in (int, float):
        return False
    try:
        return isfinite(value)
    except OverflowError:
        return False


def review_question_is_readable(question):
    """Weakness and retention evidence require a complete, displayable saved question."""
    if (not isinstance(question, dict)
            or any(not isinstance(question.get(key), str) or not question[key].strip()
                for key in ("id", "prompt", "learning_objective"))
            or not _number(question.get("max_score")) or question["max_score"] <= 0):
        return False
    question_type = question.get("type", "short_answer")
    if (not isinstance(question_type, str) or question_type not in {"short_answer", "single_choice", "multiple_choice"}
            or "question_type" in question and question["question_type"] != question_type):
        return False
    if question_type == "short_answer":
        return True
    options = question.get("options")
    return (isinstance(options, list) and 3 <= len(options) <= 6
        and all(isinstance(option, dict) and isinstance(option.get("id"), str) and option["id"] in "ABCDEF"
            and len(option["id"]) == 1 and isinstance(option.get("text"), str) and option["text"].strip()
            for option in options)
        and len({option["id"] for option in options}) == len(options))


def index_review_questions(questions):
    if not isinstance(questions, list) or not questions:
        return {}
    result = {}
    for question in questions:
        if (not isinstance(question, dict) or not isinstance(question.get("id"), str)
                or not question["id"].strip() or question["id"] in result):
            return {}
        result[question["id"]] = question
    return result


def bind_review_answers(questions, submitted_answers, result):
    """A saved mark must describe the complete, exact saved submission, not an invented answer."""
    questions = index_review_questions(questions)
    if not questions or not isinstance(submitted_answers, list) or not isinstance(result, dict):
        return None
    submitted = {}
    for answer in submitted_answers:
        if (not isinstance(answer, dict) or not isinstance(answer.get("question_id"), str)
                or answer["question_id"] in submitted or not isinstance(answer.get("answer"), str)):
            return None
        submitted[answer["question_id"]] = answer["answer"]
    raw_results = result.get("answers")
    if not isinstance(raw_results, list) or set(submitted) != set(questions):
        return None
    results = {}
    for answer in raw_results:
        if (not isinstance(answer, dict) or not isinstance(answer.get("question_id"), str)
                or answer["question_id"] not in questions or answer["question_id"] in results
                or not isinstance(answer.get("answer"), str)
                or answer["answer"] != submitted[answer["question_id"]]):
            return None
        question = questions[answer["question_id"]]
        if (answer.get("question_type", question.get("type", "short_answer")) != question.get("type", "short_answer")
                or answer.get("max_score", question.get("max_score", 10)) != question.get("max_score", 10)):
            return None
        results[answer["question_id"]] = answer
    return results if set(results) == set(questions) else None


def _rubric(question):
    points = question.get("rubric")
    if not isinstance(points, list) or not points:
        return None
    result = {}
    for point in points:
        if (not isinstance(point, dict) or not isinstance(point.get("id"), str) or not point["id"].strip()
                or point["id"] in result or not isinstance(point.get("description"), str) or not point["description"].strip()
                or not _number(point.get("points")) or point["points"] <= 0):
            return None
        result[point["id"]] = point
    return result if sum(point["points"] for point in result.values()) == question.get("max_score", 10) else None


def _valid_details(details, rubric):
    if not isinstance(details, list) or len(details) != len(rubric):
        return False
    identifiers = []
    for point in details:
        if not isinstance(point, dict) or not isinstance(point.get("rubric_id"), str):
            return False
        identifiers.append(point["rubric_id"])
    return len(set(identifiers)) == len(identifiers) and set(identifiers) == set(rubric)


def _valid_citations(citations):
    return (isinstance(citations, list) and bool(citations)
        and all(isinstance(citation, dict) and isinstance(citation.get("slots"), list) and citation["slots"]
            and all(isinstance(slot, dict) and isinstance(slot.get("text"), str) and slot["text"].strip()
                for slot in citation["slots"]) for citation in citations))


def _grounding_is_bound(grounding, prompt):
    if (not isinstance(grounding, dict) or grounding.get("assessment") != "supported"
            or not isinstance(grounding.get("sources"), list) or not grounding["sources"]
            or not _valid_citations(grounding.get("citations"))):
        return False
    assumptions = grounding.get("given_assumptions")
    if (not isinstance(assumptions, list) or not isinstance(prompt, str)
            or any(not isinstance(assumption, str) or not assumption.strip() or assumption not in prompt for assumption in assumptions)
            or len(set(assumptions)) != len(assumptions)):
        return False
    verified_quotes = [slot["text"] for citation in grounding["citations"] for slot in citation["slots"]]
    return all(isinstance(source, dict) and isinstance(source.get("segment_id"), str)
        and isinstance(source.get("quote"), str) and source["quote"].strip()
        and source["quote"] in verified_quotes for source in grounding["sources"])


def _independent_judgments_are_bound(question, result, source_version):
    review = result.get("grading_review")
    if not isinstance(review, dict) or review.get("status") != "agreed" or review.get("review_error") is not None:
        return False
    version = review.get("source_version")
    if type(version) is not int or version < 1 or source_version is not None and version != source_version:
        return False
    raw_independent = review.get("independent_judgments")
    if (not isinstance(raw_independent, list) or len(raw_independent) != 1
            or not isinstance(raw_independent[0], dict) or raw_independent[0].get("answer_consistency") != "consistent"):
        return False
    rubric = _rubric(question)
    if rubric is None:
        return False
    result_details = result.get("rubric_scores")
    if not _valid_details(result_details, rubric):
        return False
    result_scores = {point.get("rubric_id"): point.get("earned_points") for point in result_details}
    for raw, judgment in ((review.get("initial_judgment"), review.get("initial_validated_judgment")),
            (raw_independent[0], review.get("independent_validated_judgment"))):
        if (not isinstance(raw, dict) or not isinstance(judgment, dict)
                or raw.get("question_id") != question["id"] or judgment.get("question_id") != question["id"]
                or type(judgment.get("source_version")) is not int or judgment.get("source_version") != version
                or raw.get("needs_review") is not False
                or judgment.get("needs_review") is not False or judgment.get("score") != result.get("score")
                or not _number(raw.get("confidence")) or not 0.75 <= raw["confidence"] <= 1
                or judgment.get("confidence") != raw["confidence"]):
            return False
        for details in (raw.get("rubric_scores"), judgment.get("rubric_scores")):
            if not _valid_details(details, rubric):
                return False
            for point in details:
                earned = point.get("earned_points")
                quote = point.get("evidence_quote", "")
                grounding = point.get("grounding")
                if (not _number(earned) or earned != result_scores.get(point["rubric_id"])
                        or not isinstance(quote, str) or quote and quote not in result["answer"]
                        or earned > 0 and not quote or not isinstance(grounding, dict)
                        or grounding.get("assessment") != "supported" or not isinstance(grounding.get("sources"), list)
                        or not grounding["sources"]):
                    return False
        for point in judgment["rubric_scores"]:
            grounding = point["grounding"]
            raw_point = next(detail for detail in raw["rubric_scores"] if detail["rubric_id"] == point["rubric_id"])
            citations = grounding.get("citations")
            if (raw_point.get("evidence_quote") != point.get("evidence_quote")
                    or raw_point["grounding"].get("sources") != grounding.get("sources")
                    or raw_point["grounding"].get("given_assumptions") != grounding.get("given_assumptions")
                    or not _grounding_is_bound(grounding, question.get("prompt"))):
                return False
            if any(not isinstance(citation, dict) or not isinstance(citation.get("slots"), list) for citation in citations):
                return False
            verified_quotes = [slot.get("text") for citation in citations if isinstance(citation, dict)
                for slot in citation.get("slots", []) if isinstance(slot, dict) and isinstance(slot.get("text"), str)]
            if (any(not isinstance(source, dict) or not isinstance(source.get("quote"), str)
                    or source["quote"] not in verified_quotes for source in grounding["sources"])):
                return False
    return True


def describe_review_question(question, result, *, stale=False, attempt_status=None, grading_version=None, source_version=None):
    """Derive learning evidence without changing an attempt or trusting uncertain marks."""
    if not isinstance(question, dict):
        question = {}
    base = {"assessment_status": "pending", "weak_points": [], "score": None,
        "max_score": question.get("max_score", 10)}
    if stale:
        return {**base, "assessment_status": "stale"}
    if not review_question_is_readable(question):
        return {**base, "assessment_status": "needs_review"}
    if attempt_status != "succeeded" or not isinstance(result, dict):
        return base
    answer = result.get("answer")
    if not isinstance(answer, str) or not answer.strip():
        return {**base, "assessment_status": "unanswered"}
    score, maximum = result.get("score"), question.get("max_score", 10)
    if (result.get("needs_review") is not False or result.get("assessment_status") not in (None, "graded")
            or not _number(score) or not _number(maximum) or maximum <= 0 or not 0 <= score <= maximum):
        return {**base, "assessment_status": "needs_review"}
    question_type = question.get("type", "short_answer")
    if not isinstance(question_type, str) or question_type not in {"short_answer", "single_choice", "multiple_choice"}:
        return {**base, "assessment_status": "needs_review"}
    weak_points = []
    if question_type == "short_answer":
        if (grading_version == "practice-grounded-v5-independent" or result.get("grading_version") == "practice-grounded-v5-independent"
                or "grading_review" in result) and not _independent_judgments_are_bound(question, result, source_version):
            return {**base, "assessment_status": "needs_review"}
        confidence = result.get("confidence")
        rubric = _rubric(question)
        details = result.get("rubric_scores", [])
        if (not _number(confidence) or not 0.75 <= confidence <= 1 or not rubric or not _valid_details(details, rubric)):
            return {**base, "assessment_status": "needs_review"}
        total = 0
        for detail in details:
            point = rubric[detail["rubric_id"]]
            earned, points = detail.get("earned_points"), point["points"]
            grounding = detail.get("grounding")
            quote = detail.get("evidence_quote", "")
            if (detail.get("needs_review") is not False or not _number(earned) or not 0 <= earned <= points
                    or not _grounding_is_bound(grounding, question.get("prompt"))
                    or not isinstance(quote, str) or earned > 0 and (not quote or quote not in answer)
                    or quote and quote not in answer):
                return {**base, "assessment_status": "needs_review"}
            total += earned
            if earned < points:
                weak_points.append({"focus_id": f"{question['id']}:{point['id']}", "question_id": question["id"],
                    "point_id": point["id"], "description": point["description"],
                    "learning_objective": question.get("learning_objective", ""),
                    "earned_points": earned, "max_points": points})
        if total != score:
            return {**base, "assessment_status": "needs_review"}
    else:
        raw_options, correct = question.get("options"), question.get("correct_option_ids")
        if (not isinstance(raw_options, list)
                or any(not isinstance(option, dict) or not isinstance(option.get("id"), str) for option in raw_options)
                or not isinstance(correct, list) or any(not isinstance(identifier, str) for identifier in correct)):
            return {**base, "assessment_status": "needs_review"}
        try:
            selected = normalize_practice_answer(question, answer).split(",")
        except ValueError:
            return {**base, "assessment_status": "needs_review"}
        options = {option["id"] for option in raw_options}
        if (question_type not in {"single_choice", "multiple_choice"} or len(options) < 3
                or len(options) != len(raw_options)
                or not correct or len(correct) != len(set(correct)) or not set(correct) <= options
                or question_type == "single_choice" and len(correct) != 1
                or question_type == "multiple_choice" and not 2 <= len(correct) < len(options)
                or result.get("grading_method") != "answer_key"
                or score != (maximum if set(selected) == set(correct) else 0)):
            return {**base, "assessment_status": "needs_review"}
        if score < maximum:
            weak_points.append({"focus_id": f"{question['id']}:objective", "question_id": question["id"],
                "point_id": "objective", "description": question.get("learning_objective") or question["prompt"],
                "learning_objective": question.get("learning_objective", ""),
                "earned_points": score, "max_points": maximum})
    if not _valid_citations(result.get("citations")):
        return {**base, "assessment_status": "needs_review"}
    return {**base, "assessment_status": "weak" if weak_points else "consolidated", "score": score,
        "weak_points": weak_points}


def review_retention_eligible(question, result, evidence, *, grading_version, source_version):
    if evidence.get("assessment_status") != "consolidated" or not isinstance(result, dict):
        return False
    if question.get("type", "short_answer") in {"single_choice", "multiple_choice"}:
        return result.get("grading_method") == "answer_key"
    return (grading_version == "practice-grounded-v5-independent"
        and result.get("grading_version") == "practice-grounded-v5-independent"
        and _independent_judgments_are_bound(question, result, source_version))


def review_schedule_active(purpose, evidence, *, source_version, practice_source_version, origin_attempt_id, latest_attempt_id):
    if type(source_version) is not int or source_version != practice_source_version:
        return False
    if purpose == "remediation":
        return evidence.get("assessment_status") == "weak"
    return (purpose == "retention" and evidence.get("assessment_status") == "consolidated"
        and evidence.get("retention_eligible") is True
        and isinstance(origin_attempt_id, str) and origin_attempt_id == latest_attempt_id)
