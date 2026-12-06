import unittest
from unittest.mock import AsyncMock, patch

from backend.video_summary.practice.question_quality import (
    explicit_premise_reason,
    source_meta_reason,
    validate_learner_facing_questions,
)
from backend.video_summary.practice.contracts import GeneratedPractice
from tests.test_practice_question_types import (
    _generation_payload, _source_data,
    ConfiguredPracticeGenerator, PracticeService, SimpleNamespace, Path,
    UserVisibleError, _is_retryable, _retry_delay_seconds,
)


class LearnerFacingQuestionQualityTests(unittest.TestCase):
    def test_negated_span_is_not_treated_as_an_explicit_premise(self):
        prompt = "已知 a 是非零实数。不要假定 a 为正数：从 a·x > a 是否总能得到 x > 1？"
        self.assertIn("否定或取消", explicit_premise_reason("a 为正数", prompt))
        self.assertIsNone(explicit_premise_reason("a 是非零实数", prompt))
        self.assertIn("逐字摘自", explicit_premise_reason("a 为负数", prompt))

    def test_cancelled_or_negated_premise_variants_are_rejected(self):
        cases = (
            ("不能假设 x = 2，请分析一般情况。", "x = 2"),
            ("请勿把 y = 3 当作已知条件。", "y = 3"),
            ("题干给出 z = 4 并不成立。", "z = 4"),
            ("不要求 w > 0 即可讨论。", "w > 0"),
        )
        for prompt, assumption in cases:
            with self.subTest(prompt=prompt):
                self.assertTrue(explicit_premise_reason(assumption, prompt))

    def test_explicit_premise_is_still_accepted(self):
        prompt = "已知 a 是非零实数。当 a 为正数时，从 a·x > a 能得到什么？"
        self.assertIsNone(explicit_premise_reason("a 为正数", prompt))

    def test_rejects_source_meta_instructions_in_public_question_text(self):
        prompts = [
            "结合字幕提出的思路，说明团队如何共享成果。",
            "依据字幕评价这一判断，并解释它与 ROS 的关系。",
            "根据视频讲解，分析节点通信。",
            "从原字幕中的说明出发，比较两种控制方式。",
            "评价这段字幕是否清晰。",
        ]
        data = _source_data()
        for prompt in prompts:
            payload = _generation_payload(data)
            payload["questions"][0]["prompt"] = prompt
            with self.subTest(prompt=prompt), self.assertRaisesRegex(ValueError, "不要要求学习者"):
                validate_learner_facing_questions(GeneratedPractice.model_validate(payload).questions)

    def test_subtitles_as_technical_subject_matter_are_not_rejected(self):
        for prompt in ("如何调整字幕时间轴，使对白与画面同步？", "为什么字幕文件需要记录每条文本的起止时间？"):
            with self.subTest(prompt=prompt):
                self.assertIsNone(source_meta_reason(prompt))

    def test_invalid_generation_is_retried_once_then_rejected_without_reviews(self):
        data = _source_data()
        payload = _generation_payload(data)
        payload["questions"][0]["prompt"] = "结合字幕提出的思路，说明闭环控制。"
        service = PracticeService(SimpleNamespace(execution_data=lambda claim: data), None)
        generator = ConfiguredPracticeGenerator(Path("D:/event/vsummary"))
        service.generator = generator
        with patch.object(generator, "_complete", new=AsyncMock(return_value=payload)) as complete:
            import asyncio
            with self.assertRaises(UserVisibleError) as raised:
                asyncio.run(service.generate(object(), SimpleNamespace(update=lambda *args: None,
                    raise_if_cancelled=lambda: None)))
        self.assertEqual(raised.exception.code, "practice_invalid_questions")
        self.assertFalse(_is_retryable(raised.exception))
        self.assertIsNone(_retry_delay_seconds(raised.exception))
        self.assertEqual(complete.await_count, 2)

    def test_independent_review_retains_learner_facing_quality_requirements(self):
        from backend.video_summary.infrastructure.llm.practice_generator import (
            CHOICE_REVIEW_INSTRUCTIONS, GENERATION_INSTRUCTIONS, SHORT_ANSWER_REVIEW_INSTRUCTIONS,
        )
        for prompt in (GENERATION_INSTRUCTIONS, CHOICE_REVIEW_INSTRUCTIONS, SHORT_ANSWER_REVIEW_INSTRUCTIONS):
            with self.subTest(prompt=prompt[:20]):
                self.assertIn("元话语", prompt)
                self.assertIn("自包含", prompt)


class PracticeAssessmentStateTests(unittest.TestCase):
    def test_empty_zero_invalid_and_stale_have_distinct_states(self):
        from backend.video_summary.practice.service import review_result, validate_grades
        from tests.test_practice_question_types import _execution_data

        data = _execution_data()
        data["answers"][0]["answer"] = ""
        data["answers"][1]["answer"] = ""
        data["answers"][2]["answer"] = "A"
        result = validate_grades({"answers": []}, data)
        self.assertEqual([answer["assessment_status"] for answer in result["answers"]],
            ["unanswered", "unanswered", "graded"])
        self.assertIsNone(result["score"])
        self.assertFalse(result["needs_review"])

        data["answers"][0]["answer"] = "A"
        result = review_result(data, "评阅失败")
        self.assertEqual([answer["assessment_status"] for answer in result["answers"]],
            ["graded", "unanswered", "graded"])
        self.assertIsNone(result["score"])

        data["answers"][1]["answer"] = "有效回答"
        data["answers"][0]["answer"] = "A,B"
        result = review_result(data, "无法核验")
        self.assertEqual(result["answers"][0]["assessment_status"], "needs_review")
        self.assertEqual(result["answers"][1]["assessment_status"], "needs_review")
        self.assertIsNone(result["score"])

        data["stale"] = True
        result = review_result(data, "课程已更新")
        self.assertTrue(result["needs_review"])
        self.assertEqual(result["answers"][1]["assessment_status"], "needs_review")
        self.assertIsNone(result["score"])
