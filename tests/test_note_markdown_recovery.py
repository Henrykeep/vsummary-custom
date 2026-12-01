import re
import unittest
from unittest.mock import AsyncMock, Mock

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
    _NoteSource,
    _note_part_result,
    _require_note_body,
)
from backend.video_summary.library.models import VideoAiNoteVisualContextDTO, VideoTranscriptDTO, TranscriptSegmentDTO


class NoteMarkdownRecoveryTests(unittest.IsolatedAsyncioTestCase):
    def test_flattened_sections_preserve_all_nonwhitespace_and_recover_real_body(self):
        original = "# 配置讲义  ## 前提  必须先确认版本和供电，不能跳过。[1]  ## 操作  - 配置参数甲。  - 验证结果乙。"
        payload = AiSummaryPayload(markdown=original)
        self.assertEqual(payload.markdown, "# 配置讲义\n\n## 前提\n\n必须先确认版本和供电，不能跳过。[1]\n\n## 操作\n\n- 配置参数甲。\n\n- 验证结果乙。")
        self.assertEqual(re.sub(r"\s", "", payload.markdown), re.sub(r"\s", "", original))
        _require_note_body(payload.markdown)

    def test_code_math_and_links_keep_their_internal_whitespace_exactly(self):
        spans = [
            "`value =  12  ## literal`",
            "```python  value =  12  ## literal  ```",
            "$a  +  b  ## math$",
            "$$x  =  y  ## math$$",
            r"\(x  +  y  ## math\)",
            "[链接  ## 保留](https://example.invalid/a_(b) \"标题  两空格\")",
            "<code>value  ## 保留</code>",
        ]
        original = "# 讲义  ## 代码与公式  " + "；".join(spans) + "  ## 验证  完整结论。"
        repaired = AiSummaryPayload(markdown=original).markdown
        self.assertIn("\n\n## 验证\n\n完整结论。", repaired)
        for span in spans:
            self.assertIn(span, repaired)
        self.assertEqual(re.sub(r"\s", "", repaired), re.sub(r"\s", "", original))

    def test_valid_multiline_markdown_is_byte_for_byte_unchanged(self):
        original = "# 标题\n\n正文  硬换行  \n第二行\n\n```python\nif ready:\n    run()\n```\n\n## 下一节\n正文"
        self.assertEqual(AiSummaryPayload(markdown=original).markdown, original)

    def test_heading_markers_inside_protected_content_do_not_trigger_repair(self):
        for original in ("# 标题 `a  ## literal`", "# 标题 $a  ## literal$", "# 标题 [a  ## literal](https://example.invalid)"):
            with self.subTest(original=original):
                self.assertEqual(AiSummaryPayload(markdown=original).markdown, original)

    def test_unclear_title_body_boundary_is_not_guessed_from_character_count(self):
        original = "# " + "原文标题或正文但无法确定分界" * 300
        payload = AiSummaryPayload(markdown=original)
        self.assertEqual(payload.markdown, original)
        with self.assertRaises(UserVisibleError):
            _require_note_body(payload.markdown)

    def test_headings_only_still_fail_after_spacing_repair(self):
        payload = AiSummaryPayload(markdown="# 只有标题  ## 第一节  ## 第二节")
        with self.assertRaises(UserVisibleError):
            _require_note_body(payload.markdown)

    def test_unclosed_code_and_ambiguous_tilde_fences_are_not_rewritten(self):
        for original in ("# 讲义  ## 代码  `unfinished  ## literal", "# 讲义  ## 代码  ~~~python  x=  1  ~~~"):
            with self.subTest(original=original):
                self.assertEqual(AiSummaryPayload(markdown=original).markdown, original)
                with self.assertRaises(UserVisibleError):
                    _require_note_body(original)

    async def test_sync_async_and_long_part_paths_use_repaired_payload_without_regeneration(self):
        raw = "# 讲义  ## 条件  原始正文和参数。[1]  ## 步骤  完整操作与验证。"
        payload = AiSummaryPayload(markdown=raw, citations=[{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 0}])
        transcript = VideoTranscriptDTO("series", "video", "讲义", 30, [TranscriptSegmentDTO(0, 30, "原始正文和参数")])
        arguments = {"transcript": transcript, "summary": None, "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
            "template": "detailed", "multimodal_enabled": False, "note_visual_mode": "off", "note_max_images": 0,
            "note_image_min_gap_seconds": 5}
        gateway = Mock(complete_structured=Mock(return_value=payload), acomplete_structured=AsyncMock(return_value=payload))
        generator = LiteLLMNoteGenerator(gateway)
        synchronous = generator.run_ai_summary(**arguments)
        asynchronous = await generator.arun_ai_summary(**arguments)
        self.assertEqual(synchronous.content, payload.markdown)
        self.assertEqual(asynchronous.content, payload.markdown)
        gateway.complete_structured.assert_called_once()
        gateway.acomplete_structured.assert_awaited_once()
        part_payload = AiSummaryPayload(markdown=raw, citations=[{
            "citation_id": 1, "source_type": "transcript", "source_id": "transcript-1", "timestamp_seconds": 0,
        }])
        part, citations = _note_part_result(part_payload, [_NoteSource("transcript-1", "transcript", 0, 30, "原文", 1)], transcript)
        self.assertEqual(part, payload.markdown)
        self.assertEqual(len(citations), 1)


if __name__ == "__main__":
    unittest.main()
