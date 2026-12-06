import asyncio
from copy import deepcopy
import json
from math import ceil
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway, StructuredOutputValidationError, _build_structured_request_modes
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm.practice_generator import (
    CHOICE_REVIEW_INSTRUCTIONS,
    ConfiguredPracticeGenerator,
    GENERATION_INSTRUCTIONS,
    GRADING_INSTRUCTIONS,
    INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS,
    INDEPENDENT_GRADING_INSTRUCTIONS,
    _practice_complete_request_tokens,
    _practice_input_budget,
    _practice_messages,
    _practice_question_batches,
    _practice_request_tokens,
)
from backend.video_summary.infrastructure.persistence.execution_context import ContentVersionConflictError, JobLeaseLostError
from backend.video_summary.infrastructure.persistence.job_worker import _retry_delay_seconds
from backend.video_summary.practice.contracts import GeneratedPractice, GradedPractice, IndependentPracticeChoices, IndependentPracticeGrades, ReviewedPracticeChoices
from backend.video_summary.practice.service import PracticeService


SOURCE_TEXT = "闭环控制比较实际输出与目标值，根据偏差调节控制量。负反馈抑制偏差并帮助系统保持稳定。"
LOAD_SETTINGS = "backend.video_summary.infrastructure.llm.practice_generator.load_effective_settings"
BUILD_GATEWAY = "backend.video_summary.infrastructure.llm.practice_generator.build_litellm_completion_gateway"
GRADE_KEY = "questions_and_untrusted_student_answers"


def _settings_for_budget(budget):
    return SimpleNamespace(agent_context=SimpleNamespace(window_tokens=ceil(budget / 0.8) + 2000, reserved_output_tokens=2000),
        provider="offline-test-provider", model="same-offline-model")


def _grading_data(count=6, *, answer_length=4000):
    questions = [{"id": f"question-{index}", "type": "short_answer", "prompt": f"完整解释第{index}个闭环控制问题。",
        "learning_objective": "理解比较、反馈与调节之间的关系", "reference_answer": "完整示范回答：比较实际输出和目标值，并根据偏差调节。" * 10,
        "rubric": [{"id": "point-1", "description": "说明比较与反馈机制", "points": 10,
            "citation_ids": ["1"], "acceptable_equivalents": ["将测得的值与期望值对照，再根据差异调整"]}],
        "citations": [{"id": "1", "label": "原字幕", "slots": [{"text": SOURCE_TEXT, "start_seconds": 3, "end_seconds": 60}]}],
        "max_score": 10, "options": [], "correct_option_ids": []} for index in range(1, count + 1)]
    return {"source_version": 1, "stale": False, "result": None, "questions": questions,
        "source": {"segments": [{"id": "segment-1", "start_seconds": 0, "end_seconds": 60, "text": SOURCE_TEXT}]},
        "answers": [{"question_id": question["id"], "answer": "完整作答" * (answer_length // 4) + f"尾部证据{index}"}
            for index, question in enumerate(questions, 1)]}


def _grade_questions(data):
    answers = {answer["question_id"]: answer["answer"] for answer in data["answers"]}
    return [{**question, "student_answer": answers[question["id"]]} for question in data["questions"]]


def _grade_payload(questions, source_version=1):
    return {"source_version": source_version, GRADE_KEY: questions,
        "source": {"segments": [{"id": "segment-1", "start_seconds": 0, "end_seconds": 60, "text": SOURCE_TEXT}]}}


def _grade_response(payload):
    return {"answers": [{"question_id": question["id"], "rubric_scores": [{"rubric_id": "point-1", "earned_points": 10,
        "evidence_quote": question["student_answer"][-50:], "feedback": "解释了比较与反馈的作用。",
        "grounding": {"assessment": "supported", "reason": "原字幕支持比较和反馈的评分点。",
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "given_assumptions": []}}],
        "feedback": "完整依据原字幕进行评价。", "correct_points": ["比较与调节"], "missing_points": [],
        "confidence": 0.9, "needs_review": False} for question in payload[GRADE_KEY]]}


def _response_for(instructions, payload):
    response = _grade_response(payload)
    if instructions == INDEPENDENT_GRADING_INSTRUCTIONS:
        for answer in response["answers"]:
            answer["answer_consistency"] = "consistent"
    return response


def _independent_grade_questions(data):
    return [{key: question[key] for key in ("id", "type", "prompt", "learning_objective", "rubric", "max_score", "citations", "student_answer")
        if key in question} for question in _grade_questions(data)]


def _budget_for_grades(data, batch_size):
    return max(_practice_complete_request_tokens(_practice_messages(instructions, _grade_payload(questions[start:start + batch_size])), schema)
        for instructions, questions, schema in ((GRADING_INSTRUCTIONS, _grade_questions(data), GradedPractice),
            (INDEPENDENT_GRADING_INSTRUCTIONS, _independent_grade_questions(data), IndependentPracticeGrades))
        for start in range(0, len(questions), batch_size))


def _generation_data(count=6):
    return {"options": {"question_count": count, "difficulty": "intermediate", "question_types": ["single_choice"]},
        "questions": [], "source_version": 1, "stale": False,
        "source": {"title": "控制课程", "series_id": "series-1", "video_id": "video-1", "source_version": 1,
            "segments": [{"id": "segment-1", "start_seconds": 0, "end_seconds": 60, "text": SOURCE_TEXT},
                {"id": "segment-2", "start_seconds": 60, "end_seconds": 120, "text": "完整保留未被生成题目引用的上下文内容。" * 100}]}}


def _generated_questions(data):
    return {"title": "闭环控制练习", "questions": [{"id": f"q{index}", "type": "single_choice",
        "prompt": f"请分析课程中第{index}个控制问题并选择正确描述。", "learning_objective": "理解闭环控制过程",
        "reference_answer": "原字幕要求比较实际输出与目标值，不能省略实际测量。" * 20,
        "rubric": [{"id": "point-1", "description": "选项与课程依据相符", "points": 10, "citation_ids": ["1"]}],
        "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "correct_option_ids": ["A"],
        "options": [{"id": option_id, "text": f"选项{option_id}的完整陈述", "explanation": f"完整解析{option_id}需依据课程内容判断。" * 20}
            for option_id in ("A", "B", "C", "D")]} for index in range(1, data["options"]["question_count"] + 1)]}


def _review_questions(generated):
    return [question.model_dump(mode="json", exclude={"correct_option_ids", "rubric", "sources"})
        for question in GeneratedPractice.model_validate(generated).questions]


def _review_response(payload):
    return {"questions": [{"question_id": question["id"], "independently_correct_option_ids": ["A"],
        "prompt_unambiguous": True, "reference_answer_supported": True, "no_answer_leak": True,
        "option_reviews": [{"option_id": option["id"], "is_correct": option["id"] == "A", "unambiguous": True,
            "explanation_supported": True, "reason": "判定依据来自原字幕的比较与测量要求。",
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}]} for option in question["options"]]}
        for question in payload["questions"]]}


def _blind_review_questions(generated):
    questions = [question.model_dump(mode="json", exclude={"correct_option_ids", "reference_answer", "rubric", "sources", "variant"})
        for question in GeneratedPractice.model_validate(generated).questions]
    for question in questions:
        question["options"] = [{"id": option["id"], "text": option["text"]} for option in question["options"]]
    return questions


def _choice_response_for(instructions, payload):
    if instructions != INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS:
        return _review_response(payload)
    return {"questions": [{"question_id": question["id"], "independently_correct_option_ids": ["A"],
        "prompt_unambiguous": True, "no_answer_leak": True,
        "option_reviews": [{"option_id": option["id"], "grounding": {"assessment": "supported" if option["id"] == "A" else "contradicted",
            "reason": "合成传输夹具中的课程判断。", "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}], "given_assumptions": []}}
            for option in question["options"]]} for question in payload["questions"]]}


def _review_plan(data, generated, settings):
    return [(instructions, schema, payload) for instructions, schema, questions in (
        (INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS, IndependentPracticeChoices, _blind_review_questions(generated)),
        (CHOICE_REVIEW_INSTRUCTIONS, ReviewedPracticeChoices, _review_questions(generated)))
        for payload in _practice_question_batches(instructions, {"source": data["source"]}, "questions", questions, schema, settings)]


def _budget_for_reviews(data, generated, batch_size):
    return max(_practice_complete_request_tokens(_practice_messages(instructions,
        {"source": data["source"], "questions": questions[start:start + batch_size]}), schema)
        for instructions, schema, questions in ((INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS, IndependentPracticeChoices, _blind_review_questions(generated)),
            (CHOICE_REVIEW_INSTRUCTIONS, ReviewedPracticeChoices, _review_questions(generated)))
        for start in range(0, len(questions), batch_size))


class PracticeBatchPlanningTests(unittest.TestCase):
    def test_budget_includes_exact_messages_schema_and_all_format_fallbacks(self):
        messages = _practice_messages(GRADING_INSTRUCTIONS, _grade_payload(_grade_questions(_grading_data(1))))
        modes = _build_structured_request_modes(cache_key="test-practice-batches", messages=messages,
            response_model=GradedPractice, validation_error=None)
        expected = max(_practice_request_tokens(request, response_format) for _, request, response_format in modes)
        self.assertEqual(_practice_complete_request_tokens(messages, GradedPractice), expected)
        self.assertGreater(_practice_request_tokens(messages, GradedPractice), _practice_request_tokens(messages, None))
        self.assertGreater(expected, _practice_request_tokens(messages, GradedPractice))

    def test_ten_max_length_answers_pack_without_dropping_any_question_content(self):
        data = _grading_data(10, answer_length=9994)
        settings = _settings_for_budget(_budget_for_grades(data, 2))
        questions = _grade_questions(data)
        batches = _practice_question_batches(GRADING_INSTRUCTIONS, {"source_version": 1, "source": data["source"]}, GRADE_KEY, questions, GradedPractice, settings)
        self.assertEqual([len(batch[GRADE_KEY]) for batch in batches], [2, 2, 2, 2, 2])
        self.assertEqual([question for batch in batches for question in batch[GRADE_KEY]], questions)
        self.assertTrue(all(batch["source_version"] == 1 for batch in batches))
        for batch in batches:
            self.assertLessEqual(_practice_complete_request_tokens(_practice_messages(GRADING_INSTRUCTIONS, batch), GradedPractice), _practice_input_budget(settings))
        self.assertGreater(_practice_complete_request_tokens(_practice_messages(GRADING_INSTRUCTIONS, _grade_payload(questions)), GradedPractice), _practice_input_budget(settings))
        self.assertTrue(all(question["student_answer"].endswith(f"尾部证据{index}") for index, question in enumerate(questions, 1)))

    def test_schema_fallback_overhead_is_checked_during_preflight(self):
        data = _grading_data(1)
        questions = _grade_questions(data)
        messages = _practice_messages(GRADING_INSTRUCTIONS, _grade_payload(questions))
        settings = _settings_for_budget(_practice_request_tokens(messages, GradedPractice))
        with self.assertRaises(UserVisibleError) as raised:
            _practice_question_batches(GRADING_INSTRUCTIONS, {"source_version": 1, "source": data["source"]}, GRADE_KEY, questions, GradedPractice, settings)
        self.assertEqual(raised.exception.code, "practice_context_too_large")

    def test_choice_batches_always_keep_the_entire_source_snapshot(self):
        data = _generation_data()
        generated = _generated_questions(data)
        questions = _review_questions(generated)
        settings = _settings_for_budget(_budget_for_reviews(data, generated, 2))
        batches = _practice_question_batches(CHOICE_REVIEW_INSTRUCTIONS, {"source": data["source"]}, "questions", questions, ReviewedPracticeChoices, settings)
        self.assertEqual([len(batch["questions"]) for batch in batches], [2, 2, 2])
        self.assertEqual([question for batch in batches for question in batch["questions"]], questions)
        self.assertTrue(all(batch["source"] == data["source"] for batch in batches))


class PracticeGradingBatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = _grading_data()
        self.settings = _settings_for_budget(_budget_for_grades(self.data, 2))
        self.loader = patch(LOAD_SETTINGS, return_value=self.settings).start()
        self.addCleanup(patch.stopall)
        self.generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        self.generator._complete = AsyncMock(side_effect=lambda instructions, payload, response_model, **kwargs: _response_for(instructions, payload))

    async def test_batches_keep_all_data_and_return_exact_original_question_order(self):
        before_grade = AsyncMock()
        result = await self.generator.grade(self.data, before_grade=before_grade)
        self.assertEqual(self.generator._complete.await_count, 6)
        self.assertEqual(before_grade.await_count, 6)
        self.assertEqual([answer["question_id"] for answer in result["answers"]], [question["id"] for question in self.data["questions"]])
        sent_questions = []
        independently_sent_questions = []
        for request, guard in zip(self.generator._complete.call_args_list, before_grade.call_args_list, strict=True):
            independent = request.args[0] == INDEPENDENT_GRADING_INSTRUCTIONS
            self.assertIs(request.args[2], IndependentPracticeGrades if independent else GradedPractice)
            self.assertIs(request.kwargs["settings"], self.settings)
            (independently_sent_questions if independent else sent_questions).extend(request.args[1][GRADE_KEY])
            self.assertNotIn("settings", request.args[1])
            batch_data = guard.args[0]
            self.assertEqual([question["id"] for question in batch_data["questions"]], [question["id"] for question in request.args[1][GRADE_KEY]])
            self.assertEqual([answer["answer"] for answer in batch_data["answers"]], [question["student_answer"] for question in request.args[1][GRADE_KEY]])
            self.assertTrue(all("student_answer" not in question for question in batch_data["questions"]))
            self.assertEqual(batch_data.get("grading_stage"), "independent_review" if independent else None)
        self.assertEqual(sent_questions, _grade_questions(self.data))
        self.assertEqual(independently_sent_questions, _independent_grade_questions(self.data))
        self.assertEqual([answer["question_id"] for answer in result["independent_review"]["answers"]], [question["id"] for question in self.data["questions"]])
        self.loader.assert_called_once()

    async def test_a_later_oversized_question_prevents_every_paid_batch(self):
        self.data["answers"][-1]["answer"] = "不允许裁切的完整答案" * 10000
        before_grade = AsyncMock()
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.grade(self.data, before_grade=before_grade)
        self.assertEqual(raised.exception.code, "practice_context_too_large")
        self.assertNotIn("不允许裁切的完整答案", str(raised.exception))
        self.generator._complete.assert_not_awaited()
        before_grade.assert_not_awaited()

    async def test_first_provider_failure_remains_retryable_but_later_failure_is_not(self):
        for failed_batch in (1, 2, 3):
            calls = 0
            failure = TimeoutError("provider unavailable")

            async def complete(instructions, payload, response_model, **kwargs):
                nonlocal calls
                calls += 1
                if calls == failed_batch:
                    raise failure
                return _grade_response(payload)

            self.generator._complete = AsyncMock(side_effect=complete)
            expected = TimeoutError if failed_batch == 1 else UserVisibleError
            with self.subTest(failed_batch=failed_batch), self.assertRaises(expected) as raised:
                await self.generator.grade(self.data)
            if failed_batch == 1:
                self.assertIs(raised.exception, failure)
                self.assertIsNotNone(_retry_delay_seconds(raised.exception))
            else:
                self.assertEqual(raised.exception.code, "practice_grading_batch_failed")
                self.assertIs(raised.exception.__cause__, failure)
                self.assertIsNone(_retry_delay_seconds(raised.exception))
            self.assertEqual(self.generator._complete.await_count, failed_batch)

    async def test_later_guard_network_error_cannot_retry_completed_batches(self):
        before_grade = AsyncMock(side_effect=[None, ConnectionError("lease query unavailable")])
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.grade(self.data, before_grade=before_grade)
        self.assertEqual(raised.exception.code, "practice_grading_batch_failed")
        self.assertIsNone(_retry_delay_seconds(raised.exception))
        self.generator._complete.assert_awaited_once()

    async def test_batch_schema_and_exact_id_checks_stop_before_next_batch(self):
        for invalid in ("schema", "missing", "duplicate", "other_batch"):
            calls = 0

            async def complete(instructions, payload, response_model, **kwargs):
                nonlocal calls
                calls += 1
                result = _grade_response(payload)
                if calls == 2:
                    if invalid == "schema":
                        return {"answers": "private unvalidated output"}
                    if invalid == "missing":
                        result["answers"].pop()
                    elif invalid == "duplicate":
                        result["answers"][1] = deepcopy(result["answers"][0])
                    else:
                        result["answers"][0]["question_id"] = self.data["questions"][0]["id"]
                return result

            self.generator._complete = AsyncMock(side_effect=complete)
            with self.subTest(invalid=invalid), self.assertRaises(StructuredOutputValidationError) as raised:
                await self.generator.grade(self.data)
            self.assertNotIn("private unvalidated output", str(raised.exception))
            self.assertEqual(self.generator._complete.await_count, 2)

    async def test_late_cancel_lease_stale_or_configuration_error_is_not_swallowed(self):
        for failure in (GenerateCancelledError("cancelled"), JobLeaseLostError("lease lost"), ContentVersionConflictError("source changed"), ValueError("configuration invalid"), asyncio.CancelledError()):
            before_grade = AsyncMock(side_effect=[None, failure])
            self.generator._complete.reset_mock()
            with self.subTest(failure=type(failure)), self.assertRaises(type(failure)) as raised:
                await self.generator.grade(self.data, before_grade=before_grade)
            self.assertIs(raised.exception, failure)
            self.generator._complete.assert_awaited_once()

    async def test_objective_or_empty_answers_do_not_load_settings_or_call_any_model(self):
        for question in self.data["questions"]:
            question["type"] = "single_choice"
        self.assertEqual(await self.generator.grade(self.data), {"answers": []})
        self.loader.assert_not_called()
        self.generator._complete.assert_not_awaited()

    async def test_complete_keeps_the_same_model_output_settings_and_checks_actual_requests(self):
        self.generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        calls = []

        async def structured(messages, **kwargs):
            calls.append((messages, kwargs))
            kwargs["request_validator"](messages, kwargs["response_model"])
            return kwargs["response_model"].model_validate(_response_for(messages[0]["content"], json.loads(messages[1]["content"])))

        gateway = SimpleNamespace(acomplete_structured=AsyncMock(side_effect=structured))
        with patch(BUILD_GATEWAY, return_value=gateway) as factory:
            result = await self.generator.grade(self.data)
        self.assertEqual(len(result["answers"]), len(self.data["questions"]))
        self.loader.assert_called_once()
        self.assertEqual(factory.call_count, 6)
        for call in factory.call_args_list:
            self.assertIs(call.args[0], self.settings)
        for messages, kwargs in calls:
            self.assertEqual(kwargs["retries"], 0)
            self.assertIs(kwargs["response_model"], IndependentPracticeGrades if messages[0]["content"] == INDEPENDENT_GRADING_INSTRUCTIONS else GradedPractice)
            self.assertNotIn("max_tokens", kwargs)
            self.assertNotIn("max_completion_tokens", kwargs)
            self.assertEqual(self.settings.agent_context.reserved_output_tokens, 2000)
            self.assertNotIn("same-offline-model", json.dumps(messages))
            self.assertNotIn("offline-test-provider", json.dumps(messages))


class PracticeChoiceReviewBatchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = _generation_data()
        self.generated = _generated_questions(self.data)
        self.settings = _settings_for_budget(_budget_for_reviews(self.data, self.generated, 2))
        self.loader = patch(LOAD_SETTINGS, return_value=self.settings).start()
        self.addCleanup(patch.stopall)
        self.generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        self.generator._complete = AsyncMock(side_effect=self.complete)

    async def complete(self, instructions, payload, response_model, **kwargs):
        return self.generated if instructions.startswith(GENERATION_INSTRUCTIONS) else _choice_response_for(instructions, payload)

    async def test_every_review_batch_has_full_source_and_a_fresh_guard(self):
        before_review = AsyncMock()
        result = await self.generator.generate(self.data, before_review=before_review)
        self.assertEqual(result, self.generated)
        plan = _review_plan(self.data, self.generated, self.settings)
        self.assertEqual(self.generator._complete.await_count, len(plan) + 1)
        self.assertEqual(before_review.await_count, len(plan))
        reviewed_questions = {INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS: [], CHOICE_REVIEW_INSTRUCTIONS: []}
        for call, (instructions, schema, payload) in zip(self.generator._complete.call_args_list[1:], plan, strict=True):
            self.assertEqual(call.args[0], instructions)
            self.assertIs(call.args[2], schema)
            self.assertEqual(call.args[1], payload)
            self.assertEqual(call.args[1]["source"], self.data["source"])
            self.assertEqual(call.args[1]["source"]["segments"][1]["text"], self.data["source"]["segments"][1]["text"])
            reviewed_questions[instructions].extend(call.args[1]["questions"])
            self.assertIs(call.kwargs["settings"], self.settings)
        self.assertEqual(reviewed_questions[CHOICE_REVIEW_INSTRUCTIONS], _review_questions(self.generated))
        self.assertEqual(reviewed_questions[INDEPENDENT_CHOICE_REVIEW_INSTRUCTIONS], _blind_review_questions(self.generated))
        self.assertTrue(all("correct_option_ids" not in question for group in reviewed_questions.values() for question in group))
        self.loader.assert_called_once()

    async def test_later_single_question_overflow_stops_all_review_requests(self):
        for option in self.generated["questions"][-1]["options"]:
            option["explanation"] = "不可裁切的完整解析" * 400
        before_review = AsyncMock()
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.generate(self.data, before_review=before_review)
        self.assertEqual(raised.exception.code, "practice_context_too_large")
        self.generator._complete.assert_awaited_once()
        before_review.assert_not_awaited()

    async def test_complete_source_is_not_replaced_with_chosen_quotes_to_make_it_fit(self):
        self.data["source"]["segments"][1]["text"] = "必须完整保留的旁证材料" * 5000
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.generate(self.data)
        self.assertEqual(raised.exception.code, "practice_context_too_large")
        self.generator._complete.assert_awaited_once()

    async def test_any_failed_review_batch_is_nonretryable_and_never_returns_questions(self):
        for failed_review in range(1, len(_review_plan(self.data, self.generated, self.settings)) + 1):
            review_count = 0

            async def complete(instructions, payload, response_model, **kwargs):
                nonlocal review_count
                if instructions.startswith(GENERATION_INSTRUCTIONS):
                    return self.generated
                review_count += 1
                if review_count == failed_review:
                    raise TimeoutError("private provider diagnostic")
                return _choice_response_for(instructions, payload)

            self.generator._complete = AsyncMock(side_effect=complete)
            with self.subTest(failed_review=failed_review), self.assertRaises(UserVisibleError) as raised:
                await self.generator.generate(self.data)
            self.assertEqual(raised.exception.code, "practice_choice_review_failed")
            self.assertIsNone(_retry_delay_seconds(raised.exception))
            self.assertNotIn("private provider diagnostic", str(raised.exception))
            self.assertEqual(self.generator._complete.await_count, failed_review + 1)

    async def test_cross_batch_review_ids_are_rejected_before_another_call(self):
        review_count = 0

        async def complete(instructions, payload, response_model, **kwargs):
            nonlocal review_count
            if instructions.startswith(GENERATION_INSTRUCTIONS):
                review_count = 0
                return self.generated
            review_count += 1
            result = _choice_response_for(instructions, payload)
            if review_count == 2:
                result["questions"][0]["question_id"] = "q6"
            return result

        self.generator._complete = AsyncMock(side_effect=complete)
        with self.assertRaises(UserVisibleError) as raised:
            await self.generator.generate(self.data)
        self.assertEqual(raised.exception.code, "practice_choice_review_rejected")
        self.assertEqual(self.generator._complete.await_count, 6)

    async def test_before_review_stops_late_cancel_and_does_not_retry_late_query_failure(self):
        for failure in (GenerateCancelledError("cancelled"), JobLeaseLostError("lease lost"), ConnectionError("query failed")):
            before_review = AsyncMock(side_effect=[None, failure])
            self.generator._complete.reset_mock()
            expected = UserVisibleError if isinstance(failure, ConnectionError) else type(failure)
            with self.subTest(failure=type(failure)), self.assertRaises(expected) as raised:
                await self.generator.generate(self.data, before_review=before_review)
            self.assertEqual(self.generator._complete.await_count, 2)
            self.assertIsNone(_retry_delay_seconds(raised.exception))


class PracticeBatchServiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = _grading_data()
        self.settings = _settings_for_budget(_budget_for_grades(self.data, 2))
        patch(LOAD_SETTINGS, return_value=self.settings).start()
        self.addCleanup(patch.stopall)
        self.repository = SimpleNamespace(execution_data=Mock(return_value=self.data), save_result=Mock(), save_questions=Mock())
        self.generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))

        async def complete(instructions, payload, response_model, **kwargs):
            self.repository.save_result.assert_not_called()
            return _response_for(instructions, payload)

        self.generator._complete = AsyncMock(side_effect=complete)
        self.service = PracticeService(self.repository, self.generator)
        self.reporter = Mock()

    async def test_only_complete_result_is_published_after_every_batch_lease_check(self):
        await self.service.grade(object(), self.reporter)
        self.assertEqual(self.repository.execution_data.call_count, 7)
        self.repository.save_result.assert_called_once()
        result = self.repository.save_result.call_args.args[1]
        self.assertEqual(result["score"], 60)
        self.assertEqual(len(result["answers"]), 6)

    async def test_source_change_before_second_batch_prevents_second_model_call_and_publish(self):
        self.repository.execution_data.side_effect = [self.data, self.data, {**self.data, "stale": True}]
        with self.assertRaises(ContentVersionConflictError):
            await self.service.grade(object(), self.reporter)
        self.generator._complete.assert_awaited_once()
        self.repository.save_result.assert_not_called()

    async def test_lease_loss_before_second_batch_prevents_second_model_call_and_publish(self):
        self.repository.execution_data.side_effect = [self.data, self.data, JobLeaseLostError("lease lost")]
        with self.assertRaises(JobLeaseLostError):
            await self.service.grade(object(), self.reporter)
        self.generator._complete.assert_awaited_once()
        self.repository.save_result.assert_not_called()

    async def test_late_provider_error_cannot_publish_or_disclose_partial_reference_answers(self):
        first = _grade_response(_grade_payload(_grade_questions(self.data)[:2]))
        self.generator._complete.side_effect = [first, TimeoutError("SECRET-ANSWER")]
        with self.assertRaises(UserVisibleError) as raised:
            await self.service.grade(object(), self.reporter)
        self.assertNotIn("SECRET-ANSWER", str(raised.exception))
        self.assertIsNone(_retry_delay_seconds(raised.exception))
        self.repository.save_result.assert_not_called()

    async def test_batch_schema_failure_keeps_objective_scores_but_not_partial_short_grades(self):
        objective = {"id": "choice-question", "type": "single_choice", "prompt": "请选择符合原字幕的描述。",
            "reference_answer": "比较实际输出和目标值。", "rubric": [{"id": "point-1", "description": "选项匹配", "points": 10}],
            "citations": [], "max_score": 10, "correct_option_ids": ["A"], "options": [
                {"id": option_id, "text": f"选项{option_id}", "explanation": "完整选项解析"} for option_id in ("A", "B", "C")]}
        self.data["questions"].append(objective)
        self.data["answers"].append({"question_id": objective["id"], "answer": "A"})
        first = _grade_response(_grade_payload(_grade_questions(self.data)[:2]))
        self.generator._complete.side_effect = [first, {"answers": []}]
        await self.service.grade(object(), self.reporter)
        self.repository.save_result.assert_called_once()
        result = self.repository.save_result.call_args.args[1]
        self.assertEqual([answer["score"] for answer in result["answers"]], [None] * 6 + [10])
        self.assertIsNone(result["score"])
        self.assertTrue(result["needs_review"])
        self.assertEqual(self.generator._complete.await_count, 2)

    async def test_generated_questions_publish_once_only_after_all_review_batches(self):
        data = _generation_data()
        generated = _generated_questions(data)
        settings = _settings_for_budget(_budget_for_reviews(data, generated, 2))
        self.repository.execution_data.return_value = data

        async def complete(instructions, payload, response_model, **kwargs):
            self.repository.save_questions.assert_not_called()
            return generated if instructions.startswith(GENERATION_INSTRUCTIONS) else _choice_response_for(instructions, payload)

        self.generator._complete.side_effect = complete
        with patch(LOAD_SETTINGS, return_value=settings):
            await self.service.generate(object(), self.reporter)
        total_calls = len(_review_plan(data, generated, settings)) + 1
        self.assertEqual(self.repository.execution_data.call_count, total_calls)
        self.assertEqual(self.generator._complete.await_count, total_calls)
        self.repository.save_questions.assert_called_once()


class PracticeActualRequestBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_all_structured_format_modes_keep_complete_materials_and_output_settings(self):
        data = _grading_data(1)
        payload = _grade_payload(_grade_questions(data))
        settings = _settings_for_budget(_budget_for_grades(data, 1))
        gateway = LiteLLMCompletionGateway(provider="openai", model="offline-context-test", base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key", completion_fn=Mock(), acompletion_fn=AsyncMock())
        async def complete_text(messages, **kwargs):
            response_format = kwargs.get("response_format") or {}
            if isinstance(response_format, type) or response_format.get("type") == "json_schema":
                raise ValueError("response_format schema is not supported")
            if response_format.get("type") == "json_object":
                raise ValueError("response_format json_object is not supported")
            instructions = next(message["content"] for message in messages if message["role"] == "system")
            sent_payload = json.loads(messages[-1]["content"])
            return json.dumps(_response_for(instructions, sent_payload), ensure_ascii=False)
        gateway.acomplete_text = AsyncMock(side_effect=complete_text)
        with patch(LOAD_SETTINGS, return_value=settings), patch(BUILD_GATEWAY, return_value=gateway), patch("backend.shared.llm.litellm_gateway._lookup_structured_mode", return_value=None):
            result = await ConfiguredPracticeGenerator(Path("D:/event/vsummary")).grade(data)
        self.assertEqual(result["answers"], _grade_response(payload)["answers"])
        independent_payload = _grade_payload(_independent_grade_questions(data))
        self.assertEqual(result["independent_review"], _response_for(INDEPENDENT_GRADING_INSTRUCTIONS, independent_payload))
        self.assertEqual(gateway.acomplete_text.await_count, 6)
        for call in gateway.acomplete_text.call_args_list:
            self.assertIn(payload[GRADE_KEY][0]["student_answer"], json.dumps(call.args[0], ensure_ascii=False))
            if any(message["role"] == "system" and message["content"] == GRADING_INSTRUCTIONS for message in call.args[0]):
                self.assertIn(payload[GRADE_KEY][0]["reference_answer"], json.dumps(call.args[0], ensure_ascii=False))
            else:
                self.assertNotIn(payload[GRADE_KEY][0]["reference_answer"], json.dumps(call.args[0], ensure_ascii=False))
            self.assertNotIn("max_tokens", call.kwargs)
            self.assertLessEqual(_practice_request_tokens(call.args[0], call.kwargs["response_format"]), _practice_input_budget(settings))

    async def test_unexpected_actual_request_growth_is_stopped_without_sending(self):
        settings = _settings_for_budget(20000)

        async def structured(messages, *, request_validator, **kwargs):
            request_validator([*messages, {"role": "user", "content": "额外包装超限" * 20000}], None)
            raise AssertionError("unsafe request passed budget validation")

        gateway = SimpleNamespace(acomplete_structured=AsyncMock(side_effect=structured))
        with patch(LOAD_SETTINGS, return_value=settings), patch(BUILD_GATEWAY, return_value=gateway):
            with self.assertRaises(UserVisibleError) as raised:
                await ConfiguredPracticeGenerator(Path("D:/event/vsummary")).grade(_grading_data(1))
        self.assertEqual(raised.exception.code, "practice_context_too_large")


if __name__ == "__main__":
    unittest.main()
