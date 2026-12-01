import unittest
from unittest.mock import Mock

from backend.agent_graph.prompts.query import build_answer_detail_level_prompt
from backend.agent_graph.query.models import SeriesAnswerPayload, SeriesQueryUnderstanding
from backend.agent_graph.query.series_answer_synthesizer import SeriesAnswerSynthesizer
from backend.agent_graph.query.video_answer_synthesizer import AnswerSynthesisProgram, VideoAnswerPayload


QUESTION = "请解释电流环参数整定的条件、过程和验证方法。"
EVIDENCE = [{
    "evidence_id": "e1", "series_id": "course", "video_id": "lesson",
    "source_type": "summary", "source_family": "summary", "title": "参数整定",
    "text": "先确认采样周期；整定后检查阶跃响应，关注超调、稳定时间和饱和边界。",
}]


class ChatAnswerDetailTests(unittest.TestCase):
    def test_long_detail_is_question_driven_complete_and_grounded_instead_of_course_outline(self):
        prompt = build_answer_detail_level_prompt("long")
        for required in ("具体问题", "前提条件", "推导过程", "操作步骤", "验证方式", "适用边界", "关键限定", "例子", "不编造", "简单问题无需凑篇幅"):
            self.assertIn(required, prompt)
        self.assertIn("不要强行加入学习目标或课程路线介绍", prompt)
        self.assertNotIn("要说明每个主题的学习目标", prompt)

    def test_video_stream_and_structured_calls_receive_the_same_full_detail_contract(self):
        gateway = Mock()
        gateway.create_structured_completion.return_value = VideoAnswerPayload(answer="完整回答")
        program = AnswerSynthesisProgram(gateway=gateway, answer_detail_level="long")
        streamed = program.build_text_messages(user_message=QUESTION, evidence_items=EVIDENCE)
        self.assertEqual(program.run(user_message=QUESTION, evidence_items=EVIDENCE), "完整回答")
        structured = gateway.create_structured_completion.call_args.args[0]
        self._assert_messages(streamed)
        self._assert_messages(structured)

    def test_series_stream_and_structured_calls_receive_the_same_full_detail_contract(self):
        gateway = Mock()
        gateway.create_structured_completion.return_value = SeriesAnswerPayload(answer="完整回答")
        program = SeriesAnswerSynthesizer(gateway=gateway, answer_detail_level="long")
        understanding = SeriesQueryUnderstanding(normalized_query=QUESTION, filters={"series_id": "course"})
        arguments = {"user_message": QUESTION, "evidence_items": EVIDENCE, "query_understanding": understanding}
        streamed = program.build_text_messages(**arguments)
        program.run(**arguments)
        structured = gateway.create_structured_completion.call_args.args[0]
        self._assert_messages(streamed)
        self._assert_messages(structured)

    def test_unknown_detail_level_preserves_medium_fallback(self):
        self.assertEqual(build_answer_detail_level_prompt("unexpected"), build_answer_detail_level_prompt("medium"))
        self.assertNotEqual(build_answer_detail_level_prompt("short"), build_answer_detail_level_prompt("long"))

    def _assert_messages(self, messages):
        self.assertIn(build_answer_detail_level_prompt("long"), messages[0].content)
        self.assertIn("通用知识补充必须和课程资料区分清楚", messages[0].content)
        self.assertIn(QUESTION, messages[-1].content)
        self.assertIn(EVIDENCE[0]["text"], messages[-1].content)
        self.assertIn("answer_detail_level:\nlong", messages[-1].content)


if __name__ == "__main__":
    unittest.main()
