import asyncio
from copy import deepcopy
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

from pydantic import ValidationError

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import StructuredOutputValidationError
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.infrastructure.llm.practice_generator import (
    CHOICE_REVIEW_INSTRUCTIONS,
    ConfiguredPracticeGenerator,
    GENERATION_INSTRUCTIONS,
    INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS,
    INDEPENDENT_GRADING_INSTRUCTIONS,
    SHORT_ANSWER_REVIEW_INSTRUCTIONS,
    VARIANT_REVIEW_INSTRUCTIONS,
    _practice_complete_request_tokens,
    _practice_messages,
    validate_choice_review,
)
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError, JobLeaseLostError
from backend.video_summary.infrastructure.persistence.job_worker import _classified_error, _is_retryable, _retry_delay_seconds
from backend.video_summary.practice.contracts import GeneratedPractice, PracticeGenerationRequest, ReviewedPracticeChoices, build_question_plan
from backend.video_summary.practice.service import (
    PracticeService,
    _find_evidence_span,
    normalize_practice_answer,
    review_result,
    validate_grades,
    validate_questions,
)


QUESTION_TYPES = ["single_choice", "short_answer", "multiple_choice"]
SOURCE_TEXT = "闭环控制测量实际输出，与目标值比较，再根据偏差调节控制量。负反馈把输出变化反馈到输入端，从而抑制偏差并稳定系统。"


def _source_data(question_types=None, *, count=3):
    return {"options": {"question_count": count, "difficulty": "intermediate", "question_types": question_types},
        "source_version": 1, "stale": False, "questions": [],
        "source": {"title": "闭环控制", "series_id": "series-1", "video_id": "video-1", "source_version": 1,
            "segments": [{"id": "segment-1", "start_seconds": 0, "end_seconds": 60, "text": SOURCE_TEXT},
                {"id": "segment-2", "start_seconds": 60, "end_seconds": 120, "text": "闭环控制中的目标值是比较的基准，实际输出来自测量。"}]}}


def _generation_payload(data):
    questions = []
    for number, question_type in enumerate(build_question_plan(data["options"]["question_count"], data["options"].get("question_types")).values(), 1):
        question = {"id": f"q{number}", "type": question_type, "prompt": f"分析第{number}种闭环控制的描述。",
            "learning_objective": "理解闭环控制中的比较与调节", "reference_answer": "比较实际输出与目标值，再依据偏差调节控制量。",
            "rubric": [{"id": "point-1", "description": "说明比较和反馈的作用", "points": 10, "citation_ids": ["1"]}],
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "options": [], "correct_option_ids": []}
        if question_type != "short_answer":
            question["options"] = [
                {"id": "A", "text": "比较实际输出和目标值", "explanation": "原字幕说明比较的两项是实际输出与目标值。"},
                {"id": "B", "text": "忽略实际测量", "explanation": "原字幕要求测量实际输出，不能忽略测量。"},
                {"id": "C", "text": "根据偏差调节控制量", "explanation": "原字幕说明在比较之后根据偏差调节。"},
                {"id": "D", "text": "闭环控制不反馈输出", "explanation": "原字幕说明输出变化要反馈到输入端。"},
            ]
            question["correct_option_ids"] = ["A"] if question_type == "single_choice" else ["A", "C"]
        questions.append(question)
    return {"title": "闭环控制学习检验", "questions": questions}


def _execution_data(question_types=None):
    data = _source_data(QUESTION_TYPES if question_types is None else question_types)
    _, data["questions"] = validate_questions(_generation_payload(data), data)
    answer_by_type = {"single_choice": "A", "multiple_choice": "A,C", "short_answer": "比较测得的输出与目标，并根据偏差调节。"}
    data.update(result=None, answers=[{"question_id": question["id"], "answer": answer_by_type[question["type"]]} for question in data["questions"]])
    return data


def _grade_payload(data, *, before_grade=None):
    answers = {answer["question_id"]: answer["answer"] for answer in data["answers"]}
    return {"answers": [{"question_id": question["id"], "rubric_scores": [{"rubric_id": "point-1", "earned_points": 10,
        "evidence_quote": answers[question["id"]], "feedback": "已说明比较与调节。",
        "grounding": {"assessment": "supported", "reason": "比较和调节均来自原字幕。",
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "given_assumptions": []}}], "feedback": "能够解释闭环控制过程。",
        "correct_points": ["比较与调节"], "missing_points": [], "confidence": 0.9, "needs_review": False}
        for question in data["questions"] if question["type"] == "short_answer" and answers[question["id"]]]}


def _independently_graded(data, *, before_grade=None):
    initial = _grade_payload(data)
    independent = deepcopy(initial)
    for answer in independent["answers"]:
        answer["answer_consistency"] = "consistent"
    return {"answers": initial["answers"], "source_version": data["source_version"], "independent_review": independent,
        "review_error": None}


def _blind_review_payload(generated):
    return {"questions": [{"question_id": question["id"], "independently_correct_option_ids": question["correct_option_ids"],
        "prompt_unambiguous": True, "no_answer_leak": True,
        "option_reviews": [{"option_id": option["id"], "grounding": {"assessment": "supported" if option["id"] in question["correct_option_ids"] else "contradicted",
            "reason": "合成传输夹具中的课程判断。", "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "given_assumptions": []}}
            for option in question["options"]]} for question in generated["questions"] if question["type"] != "short_answer"]}


def _review_payload(generated):
    return {"questions": [{"question_id": question["id"], "independently_correct_option_ids": question["correct_option_ids"],
        "prompt_unambiguous": True, "reference_answer_supported": True, "no_answer_leak": True,
        "option_reviews": [{"option_id": option["id"], "is_correct": option["id"] in question["correct_option_ids"],
            "unambiguous": True, "explanation_supported": True, "reason": "已对照原字幕中的比较与调节过程。",
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}]} for option in question["options"]]}
        for question in generated["questions"] if question["type"] != "short_answer"]}


def _short_review_payload(generated):
    grounding = {"assessment": "supported", "reason": "原字幕支持比较与反馈机制。",
        "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "given_assumptions": []}
    return {"questions": [{"question_id": question["id"], "prompt_conditions": deepcopy(grounding),
        "reference_answer": deepcopy(grounding), "given_assumptions": [],
        "rubric_reviews": [{"rubric_id": point["id"], "grounding": deepcopy(grounding)} for point in question["rubric"]]}
        for question in generated["questions"] if question["type"] == "short_answer"]}


def _practice_router(generated, *, blind=None, blind_error=None, choice=None, choice_error=None,
                     short=None, short_error=None, variant=None, variant_error=None):
    def route(instructions, payload, response_model, **kwargs):
        if instructions.startswith(GENERATION_INSTRUCTIONS):
            return generated
        value, error = {
            INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS: (blind, blind_error),
            CHOICE_REVIEW_INSTRUCTIONS: (choice, choice_error),
            SHORT_ANSWER_REVIEW_INSTRUCTIONS: (short, short_error),
            VARIANT_REVIEW_INSTRUCTIONS: (variant, variant_error),
        }.get(instructions, (None, None))
        if error is not None:
            raise error
        if value is None:
            raise AssertionError(f"unexpected practice request: {instructions[:40]}")
        return value(payload) if callable(value) else value

    return route


def _cache_settings(model="offline-practice-model"):
    return SimpleNamespace(
        openai=SimpleNamespace(provider="openai", base_url="https://invalid.example/v1", model=model),
        agent_context=SimpleNamespace(window_tokens=100000, reserved_output_tokens=1000,
            reasoning_effort="high"),
    )


class PracticeQuestionTypeContractTests(unittest.TestCase):
    def test_legacy_default_and_none_remain_short_answer(self):
        for extra in ({}, {"question_types": None}):
            request = PracticeGenerationRequest(request_id=uuid4(), **extra)
            self.assertIsNone(request.question_types)
            self.assertEqual(set(build_question_plan(5, request.question_types).values()), {"short_answer"})

    def test_requested_types_have_canonical_order_and_balanced_exact_plan(self):
        request = PracticeGenerationRequest(request_id=uuid4(), question_types=["multiple_choice", "single_choice", "short_answer"])
        self.assertEqual(request.question_types, QUESTION_TYPES)
        self.assertEqual(build_question_plan(5, request.question_types), {
            "q1": "single_choice", "q2": "short_answer", "q3": "multiple_choice", "q4": "single_choice", "q5": "short_answer"})
        self.assertEqual(build_question_plan(3, ["multiple_choice", "single_choice"]), {
            "q1": "single_choice", "q2": "multiple_choice", "q3": "single_choice"})

    def test_invalid_question_type_lists_and_count_are_rejected(self):
        for question_types in ([], ["short_answer", "short_answer"], ["essay"], [True], ["single_choice"] * 4, "single_choice"):
            with self.subTest(question_types=question_types), self.assertRaises(ValidationError):
                PracticeGenerationRequest(request_id=uuid4(), question_types=question_types)
        for count, question_types in ((True, None), (2, QUESTION_TYPES), (11, None), (3, []), (3, ["essay"]), (3, ["single_choice"] * 2)):
            with self.subTest(count=count, question_types=question_types), self.assertRaises(ValueError):
                build_question_plan(count, question_types)

    def test_generated_choice_contract_and_canonical_keys(self):
        data = _source_data(QUESTION_TYPES)
        payload = _generation_payload(data)
        payload["questions"][2]["correct_option_ids"] = ["C", "A"]
        _, questions = validate_questions(payload, data)
        self.assertEqual([question["type"] for question in questions], QUESTION_TYPES)
        self.assertEqual(questions[2]["correct_option_ids"], ["A", "C"])
        self.assertEqual(questions[1]["options"], [])
        self.assertEqual(questions[0]["options"][0]["explanation"], payload["questions"][0]["options"][0]["explanation"])

    def test_wrong_types_and_shuffled_ids_cannot_change_the_plan(self):
        data = _source_data(QUESTION_TYPES)
        payload = _generation_payload(data)
        payload["questions"] = list(reversed(payload["questions"]))
        _, questions = validate_questions(payload, data)
        self.assertEqual([question["type"] for question in questions], QUESTION_TYPES)
        payload["questions"][0]["id"], payload["questions"][1]["id"] = payload["questions"][1]["id"], payload["questions"][0]["id"]
        with self.assertRaisesRegex(ValueError, "出题计划"):
            validate_questions(payload, data)

    def test_option_structure_rejects_invalid_keys_text_and_explanations(self):
        mutations = {
            "few_options": lambda question: question.update(options=question["options"][:2]),
            "many_options": lambda question: question.update(options=question["options"] * 2),
            "duplicate_id": lambda question: question["options"][1].update(id="A"),
            "duplicate_text": lambda question: question["options"][1].update(text=question["options"][0]["text"]),
            "duplicate_normalized_text": lambda question: question["options"][1].update(text="  " + question["options"][0]["text"] + "  "),
            "invalid_id": lambda question: question["options"][1].update(id="G"),
            "blank_text": lambda question: question["options"][1].update(text=" "),
            "blank_explanation": lambda question: question["options"][1].update(explanation=" "),
            "no_explanation": lambda question: question["options"][1].pop("explanation"),
            "missing_key": lambda question: question.update(correct_option_ids=[]),
            "duplicate_key": lambda question: question.update(correct_option_ids=["A", "A"]),
            "unknown_key": lambda question: question.update(correct_option_ids=["E"]),
            "numeric_key": lambda question: question.update(correct_option_ids=[1]),
            "multiple_single_keys": lambda question: question.update(correct_option_ids=["A", "C"]),
        }
        data = _source_data(QUESTION_TYPES)
        for name, mutation in mutations.items():
            payload = _generation_payload(data)
            mutation(payload["questions"][0])
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_questions(payload, data)
        for keys in ([], ["A"], ["A", "B", "C", "D"]):
            payload = _generation_payload(data)
            payload["questions"][2]["correct_option_ids"] = keys
            with self.subTest(keys=keys), self.assertRaises(ValueError):
                validate_questions(payload, data)

    def test_short_answer_cannot_carry_hidden_choices_or_keys(self):
        data = _source_data(QUESTION_TYPES)
        for key in ("options", "correct_option_ids"):
            payload = _generation_payload(data)
            payload["questions"][1][key] = deepcopy(payload["questions"][0][key])
            with self.subTest(key=key), self.assertRaises(ValueError):
                validate_questions(payload, data)

    def test_choice_source_evidence_and_total_rubric_are_still_required(self):
        data = _source_data(QUESTION_TYPES)
        for name in ("source", "rubric", "citation"):
            payload = _generation_payload(data)
            if name == "source":
                payload["questions"][0]["sources"][0]["quote"] = "字幕中不存在的引文"
            elif name == "rubric":
                payload["questions"][0]["rubric"][0]["points"] = 9
            else:
                payload["questions"][0]["rubric"][0]["citation_ids"] = ["2"]
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_questions(payload, data)

    def test_source_quote_can_span_adjacent_asr_segments(self):
        data = _source_data(QUESTION_TYPES)
        first, second = data["source"]["segments"][:2]
        payload = _generation_payload(data)
        payload["questions"][0]["sources"][0] = {
            "segment_id": first["id"],
            "quote": first["text"][-8:] + "，" + second["text"][:8],
        }
        _, questions = validate_questions(payload, data)
        citation = questions[0]["citations"][0]["slots"][0]
        self.assertEqual(citation["start_seconds"], first["start_seconds"])
        self.assertEqual(citation["end_seconds"], second["end_seconds"])


class PracticeAnswerNormalizationTests(unittest.TestCase):
    def setUp(self):
        self.data = _execution_data()
        self.single, self.short, self.multiple = self.data["questions"]

    def test_choice_answers_are_canonicalized_in_option_order(self):
        self.assertEqual(normalize_practice_answer(self.single, " a "), "A")
        for answer in ("C,A", "c, a", "c，a", " A, C "):
            with self.subTest(answer=answer):
                self.assertEqual(normalize_practice_answer(self.multiple, answer), "A,C")
        self.multiple["options"].reverse()
        self.assertEqual(normalize_practice_answer(self.multiple, "A,C"), "C,A")

    def test_empty_choices_and_free_text_remain_valid(self):
        self.assertEqual(normalize_practice_answer(self.single, "  "), "")
        self.assertEqual(normalize_practice_answer(self.multiple, ""), "")
        self.assertEqual(normalize_practice_answer(self.short, "  a,b 和实际目标的比较  "), "a,b 和实际目标的比较")
        self.short.pop("type")
        self.assertEqual(normalize_practice_answer(self.short, " legacy "), "legacy")

    def test_malformed_duplicate_and_unknown_choices_are_not_silently_fixed(self):
        for answer in ("A,A", "a,A", "E", "A,E", "AB", "A C", "A;C", "A/C", "A,", ",A", "A,,C", "['A']", "选A", "Ａ", "G"):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                normalize_practice_answer(self.multiple, answer)
        for answer in ("A,C", "a，c", 3, ["A"]):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                normalize_practice_answer(self.single, answer)


class PracticeMixedGradingTests(unittest.TestCase):
    def setUp(self):
        self.data = _execution_data()

    def test_mixed_grading_keeps_objective_scores_separate_from_semantic_rubric(self):
        result = validate_grades(_grade_payload(self.data), self.data)
        self.assertEqual(result["score"], 30)
        self.assertFalse(result["needs_review"])
        for index in (0, 2):
            answer = result["answers"][index]
            question = self.data["questions"][index]
            self.assertEqual(answer["score"], 10)
            self.assertEqual(answer["question_type"], question["type"])
            self.assertEqual(answer["grading_method"], "answer_key")
            self.assertEqual(answer["selected_option_ids"], question["correct_option_ids"])
            self.assertEqual(answer["correct_option_ids"], question["correct_option_ids"])
            self.assertEqual(answer["options"], question["options"])
            self.assertEqual(answer["rubric_scores"], [])
            self.assertNotIn("confidence", answer)
            self.assertIn("仍可能有误", answer["feedback"])
        self.assertEqual(result["answers"][1]["grading_method"], "semantic_rubric")
        self.assertEqual(result["answers"][1]["rubric_scores"][0]["earned_points"], 10)

    def test_objective_partial_extra_and_wrong_selections_score_zero(self):
        self.data["answers"][0]["answer"] = "B"
        for selection in ("A", "A,B,C", "B,D"):
            self.data["answers"][2]["answer"] = selection
            result = validate_grades(_grade_payload(self.data), self.data)
            with self.subTest(selection=selection):
                self.assertEqual([answer["score"] for answer in result["answers"]], [0, 10, 0])
                self.assertEqual(result["score"], 10)

    def test_empty_or_stale_objective_answers_are_unassessed_not_zero(self):
        self.data["answers"][0]["answer"] = ""
        result = validate_grades(_grade_payload(self.data), self.data)
        self.assertIsNone(result["answers"][0]["score"])
        self.assertEqual(result["answers"][0]["selected_option_ids"], [])
        self.assertIn("未作答", result["answers"][0]["feedback"])
        self.assertEqual(result["answers"][2]["score"], 10)
        self.assertIsNone(result["score"])
        self.data["stale"] = True
        result = review_result(self.data, "原字幕更新")
        self.assertTrue(all(answer["score"] is None and answer["needs_review"] for answer in result["answers"]))
        self.assertEqual(result["answers"][2]["selected_option_ids"], ["A", "C"])

    def test_invalid_legacy_answer_or_corrupted_key_does_not_guess_a_score(self):
        for answer, keys in (("A,A", ["A"]), ("A", []), ("A", ["A", "C"]), ("A", ["E"])):
            data = deepcopy(self.data)
            data["answers"][0]["answer"] = answer
            data["questions"][0]["correct_option_ids"] = keys
            with self.subTest(answer=answer, keys=keys):
                result = review_result(data, "待复核")
                self.assertIsNone(result["answers"][0]["score"])
                self.assertEqual(result["answers"][2]["score"], 10)

    def test_unreliable_short_answer_does_not_erase_objective_scores(self):
        payload = _grade_payload(self.data)
        payload["answers"][0]["rubric_scores"][0]["evidence_quote"] = "这句话不在学生答案中"
        result = validate_grades(payload, self.data)
        self.assertEqual([answer["score"] for answer in result["answers"]], [10, None, 10])
        self.assertIsNone(result["score"])
        self.assertTrue(result["needs_review"])

    def test_model_cannot_grade_objective_ids_or_change_total(self):
        payload = _grade_payload(self.data)
        fabricated = deepcopy(payload["answers"][0])
        fabricated["question_id"] = self.data["questions"][0]["id"]
        payload["answers"].append(fabricated)
        with self.assertRaisesRegex(ValueError, "其他题号"):
            validate_grades(payload, self.data)

    def test_result_options_and_keys_are_not_shared_with_saved_questions(self):
        result = review_result(self.data, "简答待复核")
        result["answers"][0]["options"][0]["explanation"] = "changed"
        result["answers"][0]["correct_option_ids"].append("B")
        self.assertNotEqual(self.data["questions"][0]["options"][0]["explanation"], "changed")
        self.assertEqual(self.data["questions"][0]["correct_option_ids"], ["A"])


class PracticeMixedServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=100000, reserved_output_tokens=1000))
        settings_patch = patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings", return_value=settings)
        settings_patch.start()
        self.addCleanup(settings_patch.stop)
        self.data = _execution_data()
        self.repository = SimpleNamespace(execution_data=Mock(return_value=self.data), save_result=Mock(), save_questions=Mock())
        self.generator = SimpleNamespace(grade=AsyncMock(side_effect=_independently_graded), generate=AsyncMock())
        self.service = PracticeService(self.repository, self.generator)
        self.reporter = Mock()

    async def test_model_receives_only_nonempty_short_questions_and_answers(self):
        await self.service.grade(object(), self.reporter)
        self.generator.grade.assert_awaited_once()
        graded_data = self.generator.grade.call_args.args[0]
        self.assertEqual([question["type"] for question in graded_data["questions"]], ["short_answer"])
        self.assertEqual(graded_data["answers"], [self.data["answers"][1]])
        self.assertEqual(self.repository.save_result.call_args.args[1]["score"], 30)

    async def test_only_choice_or_unanswered_short_requires_no_model_call(self):
        for types, empty_short in ((["single_choice", "multiple_choice"], False), (QUESTION_TYPES, True)):
            data = _execution_data(types)
            if empty_short:
                data["answers"][1]["answer"] = ""
            self.repository.execution_data.return_value = data
            await self.service.grade(object(), self.reporter)
            with self.subTest(types=types):
                self.generator.grade.assert_not_awaited()
                result = self.repository.save_result.call_args.args[1]
                self.assertIsNone(result["score"]) if empty_short else self.assertEqual(result["score"], 30)
                if empty_short:
                    self.assertEqual(result["answers"][1]["assessment_status"], "unanswered")
                    self.assertFalse(result["answers"][1]["needs_review"])

    async def test_invalid_short_output_preserves_objective_grades(self):
        for outcome in (StructuredOutputValidationError("bad schema"), {"answers": []}, {"unexpected": True}):
            self.generator.grade = AsyncMock(side_effect=outcome) if isinstance(outcome, Exception) else AsyncMock(return_value=outcome)
            await self.service.grade(object(), self.reporter)
            with self.subTest(outcome=outcome):
                result = self.repository.save_result.call_args.args[1]
                self.assertEqual([answer["score"] for answer in result["answers"]], [10, None, 10])
                self.assertIn("校验未通过", result["answers"][1]["feedback"])

    async def test_stale_source_skips_all_model_calls_and_scores(self):
        self.data["stale"] = True
        await self.service.grade(object(), self.reporter)
        self.generator.grade.assert_not_awaited()
        result = self.repository.save_result.call_args.args[1]
        self.assertTrue(all(answer["score"] is None for answer in result["answers"]))

    async def test_configuration_network_cancellation_and_lease_errors_do_not_become_fake_feedback(self):
        for error in (ValueError("configuration invalid"), TimeoutError("provider timeout"), GenerateCancelledError("cancelled"), JobLeaseLostError("lost lease")):
            self.generator.grade = AsyncMock(side_effect=error)
            with self.subTest(error=type(error)), self.assertRaises(type(error)):
                await self.service.grade(object(), self.reporter)
        self.repository.save_result.assert_not_called()

    async def test_before_review_checks_cancellation_lease_and_staleness(self):
        source_data = _source_data(QUESTION_TYPES)
        payload = _generation_payload(source_data)

        async def generate(data, *, before_review):
            await before_review()
            return payload

        self.generator.generate.side_effect = generate
        cases = [GenerateCancelledError("cancelled"), JobLeaseLostError("lease lost"), {**source_data, "stale": True}]
        for failure in cases:
            self.repository.execution_data.side_effect = [source_data, failure]
            if isinstance(failure, GenerateCancelledError):
                self.reporter.raise_if_cancelled.side_effect = [None, failure]
            else:
                self.reporter.raise_if_cancelled.side_effect = None
            expected = type(failure) if isinstance(failure, Exception) else ContentVersionConflictError
            with self.subTest(failure=failure), self.assertRaises(expected):
                await self.service.generate(object(), self.reporter)
        self.repository.save_questions.assert_not_called()

    async def test_real_generator_review_failure_never_publishes_questions(self):
        source_data = _source_data(QUESTION_TYPES)
        payload = _generation_payload(source_data)
        self.repository.execution_data.return_value = source_data
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        self.service.generator = generator
        for failure_kind in ("key", "missing_option", "false_flag", "fake_quote", "timeout"):
            review = _review_payload(payload)
            if failure_kind == "key":
                review["questions"][0]["independently_correct_option_ids"] = ["B"]
            elif failure_kind == "missing_option":
                review["questions"][0]["option_reviews"].pop()
            elif failure_kind == "false_flag":
                review["questions"][0]["option_reviews"][0]["explanation_supported"] = False
            elif failure_kind == "fake_quote":
                review["questions"][0]["option_reviews"][0]["sources"][0]["quote"] = "虚构的原文"
            else:
                review = TimeoutError("review unavailable")
            if failure_kind == "timeout":
                router = _practice_router(payload, blind_error=review,
                    short=_short_review_payload(payload))
            else:
                router = _practice_router(payload, blind=_blind_review_payload(payload),
                    short=_short_review_payload(payload), choice=review)
            generator._complete = AsyncMock(side_effect=router)
            with self.subTest(failure_kind=failure_kind), self.assertRaises(UserVisibleError) as raised:
                await self.service.generate(object(), self.reporter)
            self.assertIsNone(_retry_delay_seconds(raised.exception))
            generation_calls = sum(call.args[0].startswith(GENERATION_INSTRUCTIONS)
                for call in generator._complete.call_args_list)
            self.assertEqual(generation_calls, 1 if failure_kind == "timeout" else 2)
            self.assertEqual(generator._complete.await_count, 3 if failure_kind == "timeout" else 8)
        self.repository.save_questions.assert_not_called()

    async def test_real_generator_checks_new_staleness_before_paying_for_review(self):
        source_data = _source_data(QUESTION_TYPES)
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        generator._complete = AsyncMock(return_value=_generation_payload(source_data))
        self.service.generator = generator
        self.repository.execution_data.side_effect = [source_data, {**source_data, "stale": True},
            {**source_data, "stale": True}]
        with self.assertRaises(ContentVersionConflictError):
            await self.service.generate(object(), self.reporter)
        generator._complete.assert_awaited_once()
        self.repository.save_questions.assert_not_called()

    async def test_real_generator_checks_cancellation_before_paying_for_review(self):
        source_data = _source_data(QUESTION_TYPES)
        self.repository.execution_data.return_value = source_data
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        generator._complete = AsyncMock(return_value=_generation_payload(source_data))
        self.service.generator = generator
        self.reporter.raise_if_cancelled.side_effect = [None, GenerateCancelledError("cancelled before review"),
            GenerateCancelledError("cancelled before review"), GenerateCancelledError("cancelled before review"),
            GenerateCancelledError("cancelled before review")]
        with self.assertRaises(GenerateCancelledError):
            await self.service.generate(object(), self.reporter)
        generator._complete.assert_awaited_once()
        self.repository.save_questions.assert_not_called()


class PracticeGenerationCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = _source_data(QUESTION_TYPES)
        self.payload = _generation_payload(self.data)
        target = Path(__file__).resolve().parents[1] / ".cache/tests"
        target.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=target, prefix="practice-cache-")
        self.addCleanup(directory.cleanup)
        self.cache = Path(directory.name)

    def _router(self):
        return _practice_router(
            self.payload, blind=_blind_review_payload(self.payload),
            choice=_review_payload(self.payload), short=_short_review_payload(self.payload))

    async def test_validated_result_is_reused_and_invalidated_by_tamper_and_model(self):
        settings = _cache_settings()
        first = ConfiguredPracticeGenerator(Path("D:/event/vsummary"), response_cache_dir=self.cache)
        first._complete = AsyncMock(side_effect=self._router())
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                return_value=settings):
            original = await first.generate(self.data)
        self.assertEqual(first._complete.await_count, 4)

        second = ConfiguredPracticeGenerator(Path("D:/event/vsummary"), response_cache_dir=self.cache)
        second._complete = AsyncMock(side_effect=AssertionError("cache hit must not call model"))
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                return_value=settings):
            self.assertEqual(await second.generate(self.data), original)
        self.assertEqual(second._complete.await_count, 0)

        cache_file = next((self.cache / "llm-response-cache" / "practice").glob("*.json"))
        envelope = json.loads(cache_file.read_text(encoding="utf-8"))
        envelope["payload"]["responses"]["practice"]["questions"] = []
        cache_file.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
        third = ConfiguredPracticeGenerator(Path("D:/event/vsummary"), response_cache_dir=self.cache)
        third._complete = AsyncMock(side_effect=self._router())
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                return_value=settings):
            repaired = await third.generate(self.data)
        self.assertGreater(third._complete.await_count, 0)
        self.assertEqual(len(repaired["questions"]), 3)

        fourth = ConfiguredPracticeGenerator(Path("D:/event/vsummary"), response_cache_dir=self.cache)
        fourth._complete = AsyncMock(side_effect=self._router())
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                return_value=_cache_settings("other-practice-model")):
            await fourth.generate(self.data)
        self.assertGreater(fourth._complete.await_count, 0)

    async def test_bound_job_checkpoint_reuses_the_fully_reviewed_result(self):
        settings = _cache_settings()
        with bind_generation_checkpoints(self.cache, "practice-job"):
            first = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
            first._complete = AsyncMock(side_effect=self._router())
            with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                    return_value=settings):
                original = await first.generate(self.data)
            second = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
            second._complete = AsyncMock(side_effect=AssertionError("checkpoint hit must not call model"))
            with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                    return_value=settings):
                self.assertEqual(await second.generate(self.data), original)
            self.assertEqual(second._complete.await_count, 0)


class PracticeReviewConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_reference_choice_review_does_not_wait_for_short_answer_review(self):
        data = _source_data(QUESTION_TYPES)
        payload = _generation_payload(data)
        short_started = asyncio.Event()
        release_short = asyncio.Event()
        choice_started = asyncio.Event()

        async def route(instructions, review_payload, response_model, **kwargs):
            if instructions.startswith(GENERATION_INSTRUCTIONS):
                return payload
            if instructions == INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS:
                return _blind_review_payload(payload)
            if instructions == SHORT_ANSWER_REVIEW_INSTRUCTIONS:
                short_started.set()
                await release_short.wait()
                return _short_review_payload(payload)
            if instructions == CHOICE_REVIEW_INSTRUCTIONS:
                choice_started.set()
                return _review_payload(payload)
            raise AssertionError(f"unexpected practice request: {instructions[:40]}")

        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        generator._complete = AsyncMock(side_effect=route)
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings",
                return_value=_cache_settings()):
            generation = asyncio.create_task(generator.generate(data))
            await asyncio.wait_for(short_started.wait(), timeout=1)
            await asyncio.wait_for(choice_started.wait(), timeout=1)
            self.assertFalse(release_short.is_set())
            release_short.set()
            self.assertEqual(await asyncio.wait_for(generation, timeout=1), payload)


class PracticeEvidenceSpanTests(unittest.TestCase):
    def test_short_exact_and_cross_segment_quotes_are_verified(self):
        source = {"segments": [
            {"id": "segment-1", "start_seconds": 0, "end_seconds": 1, "text": "每次通信时"},
            {"id": "segment-2", "start_seconds": 1, "end_seconds": 2, "text": "双方建立连接。"},
        ]}
        self.assertEqual(
            _find_evidence_span({"segment_id": "segment-1", "quote": "每次通信时"}, source),
            (source["segments"][0], source["segments"][0]),
        )
        self.assertEqual(
            _find_evidence_span({"segment_id": "segment-1", "quote": "每次通信时双方建立连接"}, source),
            (source["segments"][0], source["segments"][1]),
        )
        self.assertEqual(
            _find_evidence_span({"segment_id": "segment-1", "quote": "双方建立连接"}, source),
            (source["segments"][1], source["segments"][1]),
        )
        self.assertIsNone(_find_evidence_span({"segment_id": "segment-1", "quote": "通信"}, source))


class PracticeChoiceReviewTests(unittest.TestCase):
    def setUp(self):
        self.data = _source_data(QUESTION_TYPES)
        self.payload = _generation_payload(self.data)
        self.questions = [question for question in GeneratedPractice.model_validate(self.payload).questions if question.type != "short_answer"]

    def test_reviewer_must_independently_cover_every_question_option_and_key(self):
        mutations = {
            "missing_question": lambda review: review["questions"].pop(),
            "duplicate_question": lambda review: review["questions"].append(deepcopy(review["questions"][0])),
            "unknown_question": lambda review: review["questions"][0].update(question_id="q8"),
            "wrong_key": lambda review: review["questions"][0].update(independently_correct_option_ids=["B"]),
            "duplicate_key": lambda review: review["questions"][0].update(independently_correct_option_ids=["A", "A"]),
            "missing_option": lambda review: review["questions"][0]["option_reviews"].pop(),
            "duplicate_option": lambda review: review["questions"][0]["option_reviews"][1].update(option_id="A"),
            "unknown_option": lambda review: review["questions"][0]["option_reviews"][1].update(option_id="E"),
            "mismatched_correctness": lambda review: review["questions"][0]["option_reviews"][1].update(is_correct=True),
        }
        validate_choice_review(_review_payload(self.payload), self.questions, self.data["source"])
        for name, mutation in mutations.items():
            review = _review_payload(self.payload)
            mutation(review)
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_choice_review(review, self.questions, self.data["source"])

    def test_ambiguous_unsupported_or_fabricated_review_is_rejected(self):
        mutations = {
            "ambiguous_prompt": lambda review: review["questions"][0].update(prompt_unambiguous=False),
            "unsupported_reference": lambda review: review["questions"][0].update(reference_answer_supported=False),
            "answer_leak": lambda review: review["questions"][0].update(no_answer_leak=False),
            "ambiguous_option": lambda review: review["questions"][0]["option_reviews"][0].update(unambiguous=False),
            "unsupported_explanation": lambda review: review["questions"][0]["option_reviews"][0].update(explanation_supported=False),
            "fabricated_quote": lambda review: review["questions"][0]["option_reviews"][0]["sources"][0].update(quote="不在原字幕的文字"),
            "fabricated_source": lambda review: review["questions"][0]["option_reviews"][0]["sources"][0].update(segment_id="imaginary"),
            "no_source": lambda review: review["questions"][0]["option_reviews"][0].update(sources=[]),
            "string_boolean": lambda review: review["questions"][0].update(prompt_unambiguous="true"),
            "numeric_boolean": lambda review: review["questions"][0]["option_reviews"][0].update(is_correct=1),
        }
        for name, mutation in mutations.items():
            review = _review_payload(self.payload)
            mutation(review)
            with self.subTest(name=name), self.assertRaises(ValueError):
                validate_choice_review(review, self.questions, self.data["source"])


class PracticeMixedGeneratorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=100000, reserved_output_tokens=1000))
        settings_patch = patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings", return_value=settings)
        settings_patch.start()
        self.addCleanup(settings_patch.stop)
        self.generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        self.data = _source_data(QUESTION_TYPES)
        self.payload = _generation_payload(self.data)

    async def test_generation_uses_explicit_plan_then_source_complete_choice_and_short_reviews(self):
        self.generator._complete = AsyncMock(side_effect=_practice_router(
            self.payload, blind=_blind_review_payload(self.payload),
            choice=_review_payload(self.payload), short=_short_review_payload(self.payload)))
        before_review = AsyncMock()
        result = await self.generator.generate(self.data, before_review=before_review)
        self.assertEqual(result, self.payload)
        self.assertEqual(self.generator._complete.await_count, 4)
        self.assertEqual(before_review.await_count, 3)
        calls = self.generator._complete.call_args_list
        generation_call = next(call for call in calls if call.args[0].startswith(GENERATION_INSTRUCTIONS))
        blind_call = next(call for call in calls if call.args[0] == INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS)
        review_call = next(call for call in calls if call.args[0] == CHOICE_REVIEW_INSTRUCTIONS)
        short_review_call = next(call for call in calls if call.args[0] == SHORT_ANSWER_REVIEW_INSTRUCTIONS)
        self.assertEqual(blind_call.args[0], INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS)
        self.assertEqual(blind_call.args[1]["source"], self.data["source"])
        for question in blind_call.args[1]["questions"]:
            self.assertNotIn("reference_answer", question)
            self.assertNotIn("correct_option_ids", question)
            self.assertTrue(all(set(option) == {"id", "text"} for option in question["options"]))
        self.assertEqual(short_review_call.args[1]["source"], self.data["source"])
        self.assertEqual([question["id"] for question in short_review_call.args[1]["questions"]], ["q2"])
        self.assertEqual(generation_call.args[0], GENERATION_INSTRUCTIONS)
        self.assertEqual(generation_call.args[1]["question_plan"], build_question_plan(3, QUESTION_TYPES))
        self.assertEqual(review_call.args[0], CHOICE_REVIEW_INSTRUCTIONS)
        self.assertEqual(review_call.args[1]["source"], self.data["source"])
        reviewed_questions = review_call.args[1]["questions"]
        self.assertEqual([question["id"] for question in reviewed_questions], ["q1", "q3"])
        for question in reviewed_questions:
            self.assertNotIn("correct_option_ids", question)
            self.assertNotIn("sources", question)
            self.assertNotIn("rubric", question)
            self.assertTrue(question["options"][0]["explanation"])
            self.assertTrue(question["learning_objective"])
        self.assertIn("learning_objective", CHOICE_REVIEW_INSTRUCTIONS)

    async def test_default_short_answer_generation_now_requires_grounding_review(self):
        data = _source_data()
        payload = _generation_payload(data)
        self.generator._complete = AsyncMock(side_effect=[payload, _short_review_payload(payload)])
        before_review = AsyncMock()
        self.assertEqual(await self.generator.generate(data, before_review=before_review), payload)
        self.assertEqual(self.generator._complete.await_count, 2)
        before_review.assert_awaited_once()

    async def test_ordinary_generation_discards_spurious_variant_labels(self):
        payload = deepcopy(self.payload)
        payload["questions"][1]["variant"] = {
            "focus_ids": ["segment-1"],
            "scenario": "模型自行添加的普通题目情景",
            "reasoning_task": "模型自行添加的普通题目任务",
            "scenario_changes": ["模型自行添加"],
        }
        self.generator._complete = AsyncMock(side_effect=_practice_router(
            payload, blind=_blind_review_payload(payload),
            choice=_review_payload(payload), short=_short_review_payload(payload)))

        result = await self.generator.generate(self.data)

        self.assertIsNone(result["questions"][1]["variant"])
        self.assertEqual(result["questions"][1]["type"], "short_answer")

    async def test_invalid_generation_gets_one_repair_attempt_before_reviews(self):
        self.payload["questions"][0]["sources"][0]["quote"] = "无法在原文核验的内容"
        self.generator._complete = AsyncMock(return_value=self.payload)
        before_review = AsyncMock()
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.generate(self.data, before_review=before_review)
        self.assertEqual(raised.exception.code, "practice_invalid_questions")
        self.assertEqual(self.generator._complete.await_count, 2)
        before_review.assert_awaited_once()

    async def test_invalid_generation_can_succeed_on_the_repaired_attempt(self):
        invalid = deepcopy(self.payload)
        invalid["questions"][0]["sources"][0]["quote"] = "无法在原文核验的内容"
        generation_calls = 0
        valid_route = _practice_router(
            self.payload,
            blind=_blind_review_payload(self.payload),
            choice=_review_payload(self.payload),
            short=_short_review_payload(self.payload),
        )

        def route(instructions, payload, response_model, **kwargs):
            nonlocal generation_calls
            if instructions.startswith(GENERATION_INSTRUCTIONS):
                generation_calls += 1
                return invalid if generation_calls == 1 else self.payload
            return valid_route(instructions, payload, response_model, **kwargs)

        self.generator._complete = AsyncMock(side_effect=route)
        before_review = AsyncMock()

        result = await self.generator.generate(self.data, before_review=before_review)

        self.assertEqual(result, self.payload)
        self.assertEqual(generation_calls, 2)
        review_calls = sum(not call.args[0].startswith(GENERATION_INSTRUCTIONS)
            for call in self.generator._complete.call_args_list)
        self.assertEqual(before_review.await_count, review_calls + 1)

    async def test_each_structural_rejection_gets_one_clean_repair(self):
        for code in (
            "practice_invalid_questions",
            "practice_choice_review_rejected",
            "practice_grounding_review_rejected",
            "practice_variant_review_rejected",
        ):
            self.generator._generate_attempt = AsyncMock(side_effect=[
                UserVisibleError(code, "rejected"),
                self.payload,
            ])
            before_repair = AsyncMock()
            with self.subTest(code=code):
                self.assertEqual(
                    await self.generator.generate(self.data, before_review=before_repair),
                    self.payload,
                )
                self.assertEqual(self.generator._generate_attempt.await_count, 2)
                before_repair.assert_awaited_once()

    async def test_cancellation_lease_or_stale_source_prevents_repair_generation(self):
        for failure in (
            GenerateCancelledError("cancelled"),
            JobLeaseLostError("lease lost"),
            ContentVersionConflictError("source changed"),
        ):
            self.generator._generate_attempt = AsyncMock(
                side_effect=UserVisibleError("practice_invalid_questions", "rejected")
            )
            before_repair = AsyncMock(side_effect=failure)
            with self.subTest(failure=type(failure)), self.assertRaises(type(failure)):
                await self.generator.generate(self.data, before_review=before_repair)
            self.generator._generate_attempt.assert_awaited_once()
            before_repair.assert_awaited_once()

    async def test_failed_review_does_not_retry_generation_or_return_unchecked_questions(self):
        for failure in (TimeoutError("timeout"), ConnectionError("connection"), StructuredOutputValidationError("schema invalid")):
            self.generator._complete = AsyncMock(side_effect=_practice_router(
                self.payload, blind_error=failure, short=_short_review_payload(self.payload)))
            with self.subTest(failure=type(failure)), self.assertRaises(UserVisibleError) as raised:
                await self.generator.generate(self.data)
            self.assertEqual(raised.exception.code, "practice_choice_review_failed")
            self.assertIs(raised.exception.__cause__, failure)
            self.assertFalse(_is_retryable(_classified_error(raised.exception)))
            self.assertIsNone(_retry_delay_seconds(raised.exception))
            self.assertLessEqual(self.generator._complete.await_count, 3)
            self.assertGreaterEqual(self.generator._complete.await_count, 2)

    async def test_review_rejects_disagreement_without_auto_correcting_key(self):
        review = _blind_review_payload(self.payload)
        review["questions"][0]["independently_correct_option_ids"] = ["B"]
        self.generator._complete = AsyncMock(side_effect=_practice_router(
            self.payload, blind=review, short=_short_review_payload(self.payload)))
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.generate(self.data)
        self.assertEqual(raised.exception.code, "practice_choice_review_rejected")
        self.assertEqual(self.payload["questions"][0]["correct_option_ids"], ["A"])
        self.assertEqual(self.generator._complete.await_count, 6)

    async def test_review_rejection_triggers_one_clean_regeneration(self):
        rejected = _blind_review_payload(self.payload)
        rejected["questions"][0]["prompt_unambiguous"] = False
        blind_calls = []

        def route(instructions, payload, response_model, **kwargs):
            if instructions.startswith(GENERATION_INSTRUCTIONS):
                return self.payload
            if instructions == INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS:
                blind_calls.append(instructions)
                return rejected if len(blind_calls) == 1 else _blind_review_payload(self.payload)
            if instructions == CHOICE_REVIEW_INSTRUCTIONS:
                return _review_payload(self.payload)
            if instructions == SHORT_ANSWER_REVIEW_INSTRUCTIONS:
                return _short_review_payload(self.payload)
            raise AssertionError(f"unexpected practice request: {instructions[:40]}")

        self.generator._complete = AsyncMock(side_effect=route)

        result = await self.generator.generate(self.data)

        self.assertEqual(result, self.payload)
        self.assertGreaterEqual(self.generator._complete.await_count, 6)
        self.assertLessEqual(self.generator._complete.await_count, 7)
        generation_calls = [call for call in self.generator._complete.call_args_list
            if call.args[0].startswith(GENERATION_INSTRUCTIONS)]
        self.assertEqual(len(generation_calls), 2)
        retry_instructions = generation_calls[-1].args[0]
        self.assertIn("重新出题", retry_instructions)
        self.assertIn("不能复述正确选项", retry_instructions)

    async def test_review_configuration_cancellation_and_lease_errors_propagate(self):
        for failure in (ValueError("configuration invalid"), GenerateCancelledError("cancelled"), JobLeaseLostError("lost lease"), ContentVersionConflictError("source changed"), asyncio.CancelledError()):
            self.generator._complete = AsyncMock(side_effect=_practice_router(
                self.payload, blind_error=failure, short=_short_review_payload(self.payload)))
            with self.subTest(failure=type(failure)), self.assertRaises(type(failure)):
                await self.generator.generate(self.data)

    async def test_cancellation_before_review_prevents_second_paid_request(self):
        self.generator._complete = AsyncMock(return_value=self.payload)
        before_review = AsyncMock(side_effect=GenerateCancelledError("cancelled"))
        with self.assertRaises(GenerateCancelledError):
            await self.generator.generate(self.data, before_review=before_review)
        self.generator._complete.assert_awaited_once()

    async def test_review_request_has_its_own_full_context_budget_check(self):
        self.payload["questions"][0]["reference_answer"] = "保留完整参考回答。" * 600
        for option in self.payload["questions"][0]["options"]:
            option["explanation"] = "保留完整选项解析。" * 400
        generated = GeneratedPractice.model_validate(self.payload)
        generation_payload = {"question_count": 3, "difficulty": "intermediate", "question_plan": build_question_plan(3, QUESTION_TYPES),
            "source": self.data["source"]}
        generation_size = _practice_complete_request_tokens(_practice_messages(GENERATION_INSTRUCTIONS, generation_payload), GeneratedPractice)
        first_choice = generated.questions[0].model_dump(mode="json", exclude={"correct_option_ids", "rubric", "sources"})
        review_size = _practice_complete_request_tokens(_practice_messages(CHOICE_REVIEW_INSTRUCTIONS,
            {"source": self.data["source"], "questions": [first_choice]}), ReviewedPracticeChoices)
        self.assertGreater(review_size, generation_size)
        settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=int((generation_size + 20) / 0.8) + 1000, reserved_output_tokens=1000))
        gateway = SimpleNamespace(acomplete_structured=AsyncMock(return_value=GeneratedPractice.model_validate(self.payload)))
        with patch("backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings", return_value=settings) as loader, patch("backend.video_summary.infrastructure.llm.practice_generator.build_litellm_completion_gateway", return_value=gateway):
            with self.assertRaises(UserVisibleError) as raised:
                await self.generator.generate(self.data)
        loader.assert_called_once()
        self.assertEqual(raised.exception.code, "practice_context_too_large")
        gateway.acomplete_structured.assert_awaited_once()
        sent = json.loads(gateway.acomplete_structured.call_args.args[0][1]["content"])
        self.assertEqual(sent["source"], self.data["source"])

    async def test_grader_defensively_excludes_objectives_and_empty_short_answers(self):
        data = _execution_data()
        envelope = _independently_graded(data)
        self.generator._complete = AsyncMock(side_effect=[{"answers": envelope["answers"]}, envelope["independent_review"]])
        await self.generator.grade(data)
        self.assertEqual(self.generator._complete.await_count, 2)
        for call in self.generator._complete.call_args_list:
            sent = call.args[1]["questions_and_untrusted_student_answers"]
            self.assertEqual([question["type"] for question in sent], ["short_answer"])
        data["answers"][1]["answer"] = ""
        self.generator._complete.reset_mock()
        self.assertEqual(await self.generator.grade(data), {"answers": []})
        self.generator._complete.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
