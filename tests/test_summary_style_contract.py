from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from backend.video_summary.infrastructure.llm.prompts.notes import NOTE_TEMPLATES, build_ai_note_prompt, build_ai_note_part_prompt
from backend.video_summary.infrastructure.llm.litellm_note_generator import AiSummaryPayload, LiteLLMNoteGenerator, _NoteSource
from backend.video_summary.library.models import VideoAiNoteVisualContextDTO, VideoTranscriptDTO, TranscriptSegmentDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from backend.video_summary.generation.prompts.summary import DOCUMENT_SUMMARY_PROMPT_TEMPLATE, TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE
from backend.video_summary.generation.schemas import SummaryPayload


class SummaryStyleContractTests(unittest.TestCase):
    def test_detailed_handout_teaches_without_assuming_the_video_was_watched(self):
        for prompt in (
            build_ai_note_prompt(title="课程", transcript_text="开头与结尾的教学材料", template="detailed"),
            build_ai_note_part_prompt(title="课程", sources_text="完整分段材料", template="detailed", index=2, total=3),
        ):
            self.assertIn("读者没有看过视频也应能跟上本课的教学过程", prompt)
            self.assertIn("推导保留来源给出的中间步骤", prompt)
            self.assertIn("例子的设定、处理过程、结果", prompt)
            self.assertIn("不能把解释交给一张截图", prompt)
            self.assertIn("不猜图中细节", prompt)
            self.assertIn("不能为了篇幅短而跳过课程后半段", prompt)
        compact = build_ai_note_prompt(title="课程", transcript_text="完整材料", template="minimal")
        self.assertNotIn("课程讲义的学习标准", compact)
        self.assertIn("可以省略展开的推导和次要例子", compact)

    def test_note_output_contract_agrees_with_structured_response_schema(self):
        prompt = build_ai_note_prompt(title="课程", transcript_text="完整材料", template="detailed")
        part_prompt = build_ai_note_part_prompt(title="课程", sources_text="完整材料", template="detailed", index=1, total=2)
        for value in (prompt, part_prompt):
            self.assertIn("最外层只返回 JSON 对象", value)
            self.assertIn("markdown 是字符串数组，按行存储整篇笔记", value)
            self.assertIn("空行用空字符串表示", value)
            self.assertIn("数组不能只有标题", value)
            self.assertNotIn("只输出最终 Markdown 正文", value)
            self.assertNotIn("Markdown 的换行在 JSON 字符串内", value)
        description = AiSummaryPayload.model_json_schema()["properties"]["markdown"]["description"]
        self.assertIn("全部章节正文", description)
        self.assertIn("不得只写标题", description)

    def test_note_prompt_keeps_incomplete_commands_and_generalizations_within_evidence(self):
        prompt = build_ai_note_prompt(title="课程", transcript_text="完整材料", template="detailed")
        part_prompt = build_ai_note_part_prompt(title="课程", sources_text="完整材料", template="tutorial", index=1, total=2)
        for value in (prompt, part_prompt):
            self.assertIn("不得拼接成看似完整、可复制执行的命令或代码", value)
            self.assertIn("用自然语言分步说明已确认的操作与参数", value)
            self.assertIn("讲者的概括", value)
            self.assertIn("本次演示证实的范围", value)
            self.assertIn("未演示的反向组合或其他条件不得写成已证实规则", value)
            self.assertIn("不能靠外部知识自行纠正或补齐", value)

    def test_chapter_schema_and_both_paths_request_explanation_and_actual_parameters(self):
        for prompt in (DOCUMENT_SUMMARY_PROMPT_TEMPLATE, TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE):
            self.assertIn("具体参数及其条件", prompt)
            self.assertIn("验证结果", prompt)
            self.assertNotIn('"summary": "章节小结"', prompt)
        schema = SummaryPayload.model_json_schema()
        self.assertIn("具体参数", schema["$defs"]["SummaryChapterPayload"]["properties"]["key_points"]["description"])

    def test_every_style_reaches_real_model_request_without_losing_source(self):
        transcript = VideoTranscriptDTO("series", "video", "真实课程", 120, [TranscriptSegmentDTO(0, 120, "前提、操作步骤及最后独有的反例")])
        for template, specification in NOTE_TEMPLATES.items():
            with self.subTest(template=template):
                generator = LiteLLMNoteGenerator(Mock())
                workflow = generator._ai_summary_requests(transcript=transcript, summary=None,
                    visual_context=VideoAiNoteVisualContextDTO(frames=[]), template=template,
                    multimodal_enabled=False, note_visual_mode="off", note_max_images=10, note_image_min_gap_seconds=5)
                request = next(workflow)
                prompt = request.messages[0]["content"]
                self.assertIn(specification["instruction"], prompt)
                self.assertIn(transcript.segments[0].text, prompt)
                workflow.close()

    def test_chunked_styles_keep_short_vs_detailed_policy(self):
        compact = build_ai_note_part_prompt(title="课程", template="minimal", sources_text="原文", index=1, total=3)
        detailed = build_ai_note_part_prompt(title="课程", template="detailed", sources_text="原文", index=1, total=3)
        tutorial = build_ai_note_prompt(title="课程", transcript_text="原文", template="tutorial")
        self.assertIn("可以省略展开的推导和次要例子", compact)
        self.assertIn("严格沿用所选风格与详略", compact)
        self.assertIn("可独立复习的讲义", detailed)
        self.assertIn("不设固定字数", detailed)
        self.assertIn("不能据此断言整个视频未执行或未验证", detailed)
        self.assertIn("可执行粒度", tutorial)
        self.assertIn("不填入猜测代码", tutorial)

    def test_large_input_window_does_not_force_detail_into_one_output(self):
        generator = LiteLLMNoteGenerator(Mock(), context_window_tokens=1_000_000, reserved_output_tokens=1000)
        text = "完整教学推导、条件和例子" * 400
        source = _NoteSource("transcript-1", "transcript", 0, 120, text, 1)
        batches = generator._source_batches("课程", "detailed", [source], note_visual_mode="off", note_max_images=10)
        self.assertGreater(len(batches), 1)
        self.assertEqual("".join(item.text for batch in batches for item in batch), text)
        self.assertTrue(all(generator._detail_fits_output((item.text for item in batch), "detailed") for batch in batches))
        self.assertEqual(len(generator._source_batches("课程", "minimal", [source], note_visual_mode="off", note_max_images=10)), 1)

    def test_multimodal_budget_and_toggle_are_read_at_each_generation(self):
        settings = {"enabled": True, "limit": 10}
        transcript = VideoTranscriptDTO("series", "video", "课程", 120, [TranscriptSegmentDTO(0, 120, "正文")])
        workspace = Mock()
        workspace.get_video_transcript.return_value = transcript
        workspace.get_video_source.return_value = SimpleNamespace(source_path=Path("D:/unused-video.mp4"), output_dir=Path("D:/unused-output"))
        pool = Mock(return_value=SimpleNamespace(image_paths=[], timestamps_by_image=[]))
        usecase = GenerateVideoAiSummary(workspace, Mock(), max_visual_input_images=10,
            multimodal_policy=lambda: settings["enabled"], visual_input_limit_policy=lambda: settings["limit"], frame_pool_builder=pool)
        first = usecase._generation_requests("series", "video", template="detailed")
        self.assertEqual(next(first)["template"], "detailed")
        first.close()
        self.assertEqual(pool.call_args.kwargs["max_input_images"], 10)
        settings["limit"] = 20
        second = usecase._generation_requests("series", "video", template="tutorial")
        self.assertEqual(next(second)["template"], "tutorial")
        second.close()
        self.assertEqual(pool.call_args.kwargs["max_input_images"], 20)
        settings["enabled"] = False
        third = usecase._generation_requests("series", "video", template="general")
        self.assertFalse(next(third)["visual_context"].frames)
        third.close()
        self.assertEqual(pool.call_count, 2)


if __name__ == "__main__":
    unittest.main()
