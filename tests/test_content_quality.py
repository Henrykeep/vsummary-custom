import unittest
from types import SimpleNamespace

from backend.agent.context.budget import estimate_tokens
from backend.core.errors import UserVisibleError
from backend.video_summary.generation import FlatMindmapPayload
from backend.video_summary.generation.prompts.summary import CHUNK_SUMMARY_PROMPT_TEMPLATE, TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE
from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt
from backend.video_summary.infrastructure.llm.prompts.knowledge_cards import KNOWLEDGE_CARD_PROMPT_TEMPLATE
from backend.video_summary.infrastructure.llm.litellm_mindmap_generator import (
    LiteLLMMindmapGenerator, build_mindmap_prompt, _split_complete_text,
)
from backend.video_summary.library.usecases.mindmap_generation import GenerateVideoMindmapFromLibrary


class _Gateway:
    def __init__(self):
        self.calls = []

    async def acomplete_structured(self, messages, **kwargs):
        self.calls.append(messages)
        return FlatMindmapPayload.model_validate({"nodes": [
            {"id": "root", "parent_id": None, "title": "主题", "summary": f"完整步骤{len(self.calls)}",
             "start_seconds": 0, "end_seconds": 1},
        ]})


class ContentQualityTests(unittest.IsolatedAsyncioTestCase):
    def test_prompt_keeps_video_tail_beyond_previous_3000_limit(self):
        transcript = "前段" * 3000 + "末尾关键反例与失败条件"
        prompt = build_mindmap_prompt(title="课程", duration_seconds=100, summary_data={}, transcript_text=transcript)
        self.assertIn(transcript, prompt)

    def test_complete_chunking_preserves_every_character(self):
        text = "第一节\n" + "超长单行🙂" * 500 + "\n最后一个关键条件\n"
        parts = _split_complete_text(text, 150)
        self.assertEqual("".join(parts), text)
        self.assertTrue(all(estimate_tokens(part) <= 150 for part in parts))

    def test_detailed_and_minimal_remain_distinct_without_guessing_terms(self):
        detailed = build_ai_note_prompt(title="课程", transcript_text="原文", template="detailed")
        minimal = build_ai_note_prompt(title="课程", transcript_text="原文", template="minimal")
        self.assertIn("反例和适用边界", detailed)
        self.assertIn("快速回顾", minimal)
        self.assertIn("保持紧凑", minimal)
        self.assertIn("待核验", detailed)
        self.assertNotIn("术语听不准就用最可能", detailed)
        self.assertNotIn("3 到 6 条要点", CHUNK_SUMMARY_PROMPT_TEMPLATE)
        self.assertIn("不因结论条数省略知识点", TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE)

    def test_detail_requires_learning_structure_not_mechanical_expansion(self):
        detailed = build_ai_note_prompt(title="课程", transcript_text="完整的操作和观察结果", template="detailed")
        self.assertIn("多个可独立学习的概念或策略分段解释", detailed)
        self.assertIn("操作按先后顺序列出", detailed)
        self.assertIn("详细不等于逐句复述", detailed)
        self.assertIn("同一问题不反复提醒", detailed)
        self.assertIn("details 用段落或小标题区分原理、操作与验证", KNOWLEDGE_CARD_PROMPT_TEMPLATE)
        self.assertIn("详细不等于逐句复述", KNOWLEDGE_CARD_PROMPT_TEMPLATE)

    def test_notes_and_cards_separate_suggested_experiments_from_observed_results(self):
        prompt = build_ai_note_prompt(title="课程", transcript_text="讲者建议改一个配置试试，但没有展示运行。", template="detailed")
        for value in (prompt, KNOWLEDGE_CARD_PROMPT_TEMPLATE):
            with self.subTest(kind="note" if value is prompt else "card"):
                self.assertIn("讲者建议与预测", value)
                self.assertIn("来源未提供执行结果", value)
                self.assertIn("只有建议或预测、且完整来源没有后续执行结果时", value)
                self.assertIn("若后文确有执行，按真实对象、条件与输出记录", value)
                self.assertIn("不能仅凭‘可以试试’判定未执行", value)
                self.assertIn("未明确改哪一端或哪个对象", value)
                self.assertIn("不能擅自补成确定操作对象", value)
                self.assertIn("启动、停止、修改、重新执行", value)
                self.assertIn("本方法实际观察到的输出或警告", value)
                self.assertIn("另一项实验", value)

    async def test_full_context_that_fits_is_not_shortened(self):
        gateway = _Gateway()
        generator = LiteLLMMindmapGenerator(gateway)
        transcript = "完整推导" * 2500 + "结尾条件"
        await generator.generate(title="课程", duration_seconds=100, summary_data={}, transcript_text=transcript)
        self.assertEqual(len(gateway.calls), 1)
        self.assertIn(transcript, gateway.calls[0][0]["content"])

    async def test_oversized_material_is_partitioned_without_losing_tail_or_outputs(self):
        gateway = _Gateway()
        generator = LiteLLMMindmapGenerator(gateway, context_window_tokens=5000, reserved_output_tokens=1000)
        transcript = "[0-1] 前提推导例子\n" * 2500 + "[98-99] 末尾独有的反例"
        result = await generator.generate(title="课程", duration_seconds=100, summary_data={}, transcript_text=transcript, max_depth=2)
        self.assertGreater(len(gateway.calls), 1)
        self.assertIn("末尾独有的反例", "".join(call[0]["content"] for call in gateway.calls))
        self.assertEqual(len(result["children"]), len(gateway.calls))
        self.assertEqual(len({child["id"] for child in result["children"]}), len(gateway.calls))
        self.assertTrue(all(generator._request_tokens(call[0]["content"], []) <= generator._input_limit() for call in gateway.calls))
        for index, child in enumerate(result["children"], start=1):
            self.assertEqual(child["summary"], f"完整步骤{index}")

    async def test_invalid_window_fails_before_model_request(self):
        gateway = _Gateway()
        generator = LiteLLMMindmapGenerator(gateway, context_window_tokens=1000, reserved_output_tokens=1000)
        with self.assertRaises(UserVisibleError):
            await generator.generate(title="课程", duration_seconds=100, summary_data={})
        self.assertFalse(gateway.calls)

    async def test_library_passes_real_transcript_times(self):
        captured = {}

        class Generator:
            async def run(self, **kwargs):
                captured.update(kwargs)

        workspace = SimpleNamespace(
            get_video_summary=lambda *args: SimpleNamespace(summary={}),
            get_video_transcript=lambda *args: SimpleNamespace(segments=[SimpleNamespace(start_seconds=81.25, end_seconds=85.5, text="末尾知识点")]),
            get_video_mindmap=lambda *args: {},
        )
        await GenerateVideoMindmapFromLibrary(workspace, Generator()).run("series", "video")
        self.assertEqual(captured["transcript_text"], "[81.250-85.500] 末尾知识点")


if __name__ == "__main__":
    unittest.main()
