import unittest

from backend.video_summary.library.markdown_body import has_markdown_body


class MarkdownBodyTests(unittest.TestCase):
    def test_blank_text_and_entity_only_whitespace_have_no_body(self):
        for content in ("", " \t\r\n", "&nbsp;", "&#160;\n&#xA0;", "&ensp; &emsp;", "# 标题\n\n&nbsp;"):
            with self.subTest(content=content):
                self.assertFalse(has_markdown_body(content))

    def test_atx_setext_and_separator_only_documents_have_no_body(self):
        for content in ("# 标题", "## 标题\n\n### 另一个标题", "标题\n===", "标题\n---", "第一行\n第二行\n===",
                "# 标题\n\n---\n\n* * *\n\n___", "   ### 标题\r\n\r\n   - - -", "###\n\n~~~\n~~~"):
            with self.subTest(content=content):
                self.assertFalse(has_markdown_body(content))

    def test_empty_fenced_code_does_not_count_its_language_or_fences(self):
        for content in ("```python\n```", "~~~text\n \t\n~~~", "````html\n\n````", "# 标题\n\n```python", "~~~"):
            with self.subTest(content=content):
                self.assertFalse(has_markdown_body(content))

    def test_reference_definitions_without_visible_body_are_rejected(self):
        for content in ("[source]: https://example.test/", '[source]: <https://example.test/> "title"',
                "[one]: /relative/path\n[two]: https://example.test/ 'label'", "# 标题\n\n[1]: https://example.test/"):
            with self.subTest(content=content):
                self.assertFalse(has_markdown_body(content))

    def test_only_structurally_empty_tables_are_rejected(self):
        for content in ("| | |\n|---|---|", "| | |\n| :--- | ---: |\n| | |", "# 标题\n\n| | |\n|---|---|\n| &nbsp; | &#160; |"):
            with self.subTest(content=content):
                self.assertFalse(has_markdown_body(content))

    def test_nonempty_fenced_and_indented_code_is_preserved_literally(self):
        for content in ("```text\n{}\n```", "```python\n# explanatory comment\n```", "```html\n<!-- literal example -->\n<div></div>\n```",
                "```text\nTitle\n===\n---\n```", "~~~text\n```\n~~~", "```text\n&nbsp;\n```", "```text\n🙂\n```",
                "    # code comment", "\t{}", "    [source]: literal", "```text\nnot yet closed"):
            with self.subTest(content=content):
                self.assertTrue(has_markdown_body(content))

    def test_prose_math_emoji_and_nonletter_symbols_count_as_body(self):
        for content in ("实际步骤与验证结果。", "# 标题\n\n实际正文。", "标题\n===\n\n实际正文。", "标题\n---\n\n实际正文。",
                "第一行\n第二行\n===\n\n完整正文。", "#标题", "---\n\n### 标题\n\n🙂", r"$$\infty$$", "$$\nx=1\n$$",
                "{}", "∞", "→", "✅", "&#x1F642;", "&lt;", "`<!-- literal -->`", "| 参数 | 值 |\n|---|---|\n| 长度 | 1 |",
                "| | |\n|---|---|\n| {} | 🙂 |", "| 参数 | 值 |\n|---|---|", "A | B", "[来源](https://example.test/)"):
            with self.subTest(content=content):
                self.assertTrue(has_markdown_body(content))

    def test_html_and_footnotes_are_kept_conservatively(self):
        for content in ("<!-- literal text in current renderer -->", "<div></div>", "\\<!-- escaped literal -->",
                "[^note]: 可能的脚注内容", "[^note]\n\n[^note]: 实际推导与条件。", "正文[^note]\n\n[^note]: 条件。",
                "[source]:\n  https://example.test/", "[source]: not a valid destination with spaces"):
            with self.subTest(content=content):
                self.assertTrue(has_markdown_body(content))

    def test_setext_detection_never_crosses_other_markdown_blocks(self):
        for content in ("- actual list item\n---", "> actual quotation\n---", "1. actual step\n---",
                "正文\n- list item\n---", "正文\n> quotation\n---", "正文\n    code\n===",
                "$$\nx=1\n$$\n---", "正文\n$$\nx=1\n$$\n---", "\\[\nx=1\n\\]\n---",
                "<!-- literal text -->\n---", "<div>literal text</div>\n---", "[^note]: footnote text\n---",
                "| 参数 | 数值 |\n|---|---|\n| 长度 | 1 |\n---"):
            with self.subTest(content=content):
                self.assertTrue(has_markdown_body(content))

    def test_valid_body_survives_adjacent_empty_blocks_without_rewriting(self):
        content = "\r\n# 标题\r\n\r\n```python\r\n```\r\n\r\n实际正文。  \r\n\r\n[link]: https://example.test/\r\n"
        original = content
        self.assertTrue(has_markdown_body(content))
        self.assertEqual(content, original)

    def test_tables_without_outer_pipes_are_not_consumed_as_setext_headings(self):
        for table in ("参数 | 值\n--- | ---\n长度 | 1", "参数 | 值 |\n--- | --- |\n长度 | 1 |"):
            for separator in ("---", "==="):
                with self.subTest(table=table, separator=separator):
                    self.assertTrue(has_markdown_body(table + "\n" + separator))

    def test_incomplete_entities_and_uncertain_reference_labels_remain_visible(self):
        for content in ("&nbsp", "&#160", "&#x20", "[ ]: /url", "[\t]: /url", r"[\]: /url", r"[label\]]: /url"):
            with self.subTest(content=content):
                self.assertTrue(has_markdown_body(content))

    def test_unicode_line_separators_are_not_markdown_block_boundaries(self):
        for separator in ("\u2028", "\u2029", "\x85"):
            with self.subTest(separator=repr(separator)):
                self.assertTrue(has_markdown_body("实际正文" + separator + "---"))


if __name__ == "__main__":
    unittest.main()
