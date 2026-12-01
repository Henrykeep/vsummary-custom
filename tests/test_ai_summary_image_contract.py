import unittest

from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt
from backend.video_summary.library.usecases.ai_notes import constrain_ai_note_image_markers


class AiSummaryImageContractTests(unittest.TestCase):
    def constrain(self, content, enabled=False):
        return constrain_ai_note_image_markers(
            content, duration_seconds=900, enabled=enabled, max_images=10, min_gap_seconds=0,
        )

    def test_disabled_images_do_not_save_fake_markdown_addresses(self):
        content = "DDS 通过 RMW 接口接入。 [4]\n\n![ROS 2 架构示意](此处不插入图片标记)\n\n## QoS\n\n![命令行 QoS 演示](此处不插入图片标记)\n\n查询 `ros2 topic info`。"
        result = self.constrain(content)
        self.assertNotIn("![", result)
        self.assertNotIn("此处不插入图片标记", result)
        self.assertIn("DDS 通过 RMW 接口接入。 [4]", result)
        self.assertIn("查询 `ros2 topic info`。", result)

    def test_enabled_images_keep_materializable_timestamps_only(self):
        content = "正文。\n\n[[IMG:04:50]]\n\n![编造图](screenshots/架构.jpg)\n\n[[IMG:657.34]]"
        result = self.constrain(content, enabled=True)
        self.assertIn("[[IMG:04:50]]", result)
        self.assertIn("[[IMG:657.34]]", result)
        self.assertNotIn("![编造图]", result)

    def test_code_math_escaped_literals_and_normal_links_are_preserved(self):
        examples = [
            "`![示例](image.png)`", "```md\n![示例](image.png)\n```",
            "    ![示例](image.png)\n", r"\![示例](image.png)",
            "$x + ![示例](image.png)$", "[课程说明](https://example.com)",
        ]
        for content in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), content)

    def test_reference_images_and_nested_paths_are_removed_without_removing_prose(self):
        for content in [
            "前文 ![图片](path/with_(parentheses).jpg) 后文",
            "前文 ![图片][frame] 后文\n\n[frame]: image.jpg",
            "前文 ![frame][] 后文\n\n[frame]: image.jpg",
            "前文 ![frame] 后文\n\n[frame]: image.jpg",
        ]:
            with self.subTest(content=content):
                result = self.constrain(content)
                self.assertNotIn("![", result)
                self.assertIn("前文 ", result)
                self.assertIn(" 后文", result)

    def test_prompts_define_image_contract_even_without_visual_context(self):
        disabled = build_ai_note_prompt(title="DDS", transcript_text="正文")
        enabled = build_ai_note_prompt(title="DDS", transcript_text="正文", note_visual_mode="screenshots")
        self.assertIn("不要输出 [[IMG:...]] 标记、Markdown 图片链接", disabled)
        self.assertIn("插图只使用上述时间标记", enabled)

    def test_malformed_images_never_consume_later_paragraphs_or_headings(self):
        examples = [
            "before ![diagram](placeholder\n\n## Core principle\n\nDo not lose this paragraph [1].)\n\nafter",
            "before ![diagram\n\n## Core principle\n\nDo not lose this paragraph [1]](placeholder)\n\nafter",
            "正文 ![解释](this is a description) 后续关键结论 [1]。",
            "正文 ![解释](placeholder\n## 下一节\n关键事实 [1].)\n后文",
        ]
        for content in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), content)

    def test_valid_image_titles_do_not_treat_quoted_parentheses_as_url_delimiters(self):
        for content in [
            '前文 ![图](frame.jpg "title (") 后文 [1]。',
            '前文 ![图](frame.jpg "title )") 后文 [1]。',
            "前文 ![图](<frame.jpg> 'title (') 后文 [1]。",
        ]:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), "前文  后文 [1]。")

    def test_reference_definitions_inside_code_do_not_change_outside_literal_syntax(self):
        examples = [
            "```markdown\n[frame]: image.jpg\n```\n\nExplain the literal syntax ![frame] in this paragraph [1].",
            "~~~markdown\n[frame]: image.jpg\n~~~\n\nExplain ![caption][frame] and keep this fact [1].",
            "    [frame]: image.jpg\n\nExplain ![frame] and keep this fact [1].",
        ]
        for content in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), content)

    def test_multiline_alt_text_never_consumes_a_later_block_without_blank_lines(self):
        examples = [
            "before ![unfinished alt\n## Core principle\nCritical content and source [1]](placeholder)\nafter",
            "before ![unfinished alt\n- Important condition [1]](placeholder)\nafter",
            "before ![unfinished alt\n> Important condition [1]](placeholder)\nafter",
            "before ![uncertain multiline\ncaption](placeholder) after [1].",
        ]
        for content in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), content)

    def test_only_valid_standalone_reference_definitions_affect_image_syntax(self):
        examples = [
            "Explain a Markdown label in ordinary prose.\n[frame]: placeholder\n\nKeep literal ![frame] and citation [1].",
            "Explain a Markdown label in ordinary prose.\n    continuation\n[frame]: placeholder\n\nKeep literal ![frame] and citation [1].",
            "Keep literal ![frame] and citation [1].\n\n[frame]:",
            "Keep literal ![frame] and citation [1].\n\n[frame]: not a valid URL",
            "Keep literal ![frame] and citation [1].\n\n[frame]: image.jpg 'unterminated title",
            "<pre>\n\n[frame]: image.jpg\n\n</pre>\n\nKeep literal ![frame] and citation [1].",
        ]
        for content in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), content)

    def test_valid_reference_blocks_still_remove_images_without_affecting_prose(self):
        examples = [
            ("before ![diagram][frame] after [1].\n\n[frame]: image.jpg", "before  after [1].\n\n[frame]: image.jpg"),
            ("## Heading\n[frame]: image.jpg\n\nbefore ![diagram][frame] after [1].", "## Heading\n[frame]: image.jpg\n\nbefore  after [1]."),
            ("[other]: other.jpg\n[frame]: <frame.jpg> \"title (\"\n\nbefore ![frame] after [1].", "[other]: other.jpg\n[frame]: <frame.jpg> \"title (\"\n\nbefore  after [1]."),
        ]
        for content, expected in examples:
            with self.subTest(content=content):
                self.assertEqual(self.constrain(content), expected)


if __name__ == "__main__":
    unittest.main()
