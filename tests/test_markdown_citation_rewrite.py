import unittest

from backend.video_summary.library.markdown_citations import numeric_citation_markers, rewrite_numeric_citations, strip_markdown_image_links


class MarkdownCitationRewriteTests(unittest.TestCase):
    def test_changes_only_declared_plain_text_references(self):
        source = "# 课程\n结论[7]；前提[2]；未声明的普通数字[9]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1, 2: 3}), "# 课程\n结论[1]；前提[3]；未声明的普通数字[9]。")
        self.assertEqual([marker.citation_id for marker in numeric_citation_markers(source, {7})], [7])

    def test_preserves_inline_and_fenced_code_including_nested_blocks(self):
        protected = "`arr[7]` 与 ``内部 ` [7]``\n\n```python\narr[7]\n```\n\n> ~~~text\n> [7]\n> ~~~\n\n- ```\n  [7]\n  ```\n\n    values[7]\n"
        source = protected + "\n正文[7]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1}), protected + "\n正文[1]。")

    def test_preserves_unclosed_fences(self):
        source = "正文[7]\n```js\n末尾[7]\n"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1}), "正文[1]\n```js\n末尾[7]\n")

    def test_preserves_math_in_dollar_and_tex_delimiters(self):
        source = r"$A[7]$ 和 $$矩阵[7]$$ 和 \(A[7]\) 和 \[B[7]\]；结论[7]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1}), source.replace("结论[7]。", "结论[1]。"))

    def test_preserves_links_images_definitions_and_autolinks(self):
        protected = "[7](https://example.test/a_(b)) ![7](image.jpg) [正文[7]](https://example.test) <https://example.test/[7]>\n[7][source] [source][] [source]\n\n[source]: https://example.test/[7]\n"
        self.assertEqual(rewrite_numeric_citations(protected + "正文[7]。", {7: 1}), protected + "正文[1]。")

    def test_numeric_reference_definitions_keep_shortcut_links(self):
        source = "正文[7]和[9]。\n\n[7]: /resource\n"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1, 9: 2}), "正文[7]和[2]。\n\n[7]: /resource\n")

    def test_preserves_multiline_link_labels_and_destinations(self):
        protected = "[多行\n标签中的[7]不会改](https://example.test)\n[7]\n(https://example.test)\n"
        self.assertEqual(rewrite_numeric_citations(protected + "结论[7]。", {7: 1}), protected + "结论[1]。")

    def test_preserves_extremely_long_literal_numbers(self):
        literal = "[" + "9" * 5000 + "]"
        self.assertEqual(rewrite_numeric_citations(literal + "引用[7]。", {7: 1}), literal + "引用[1]。")

    def test_handles_large_unmatched_bracket_sequences_without_mutating_them(self):
        source = "[ " * 10000 + "正文[7]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1}), "[ " * 10000 + "正文[1]。")

    def test_preserves_escapes_html_and_index_like_expressions(self):
        protected = r'\[7] \[7\] arr[7] A[7] value_1[7] [7]bytes ![7] [[7]] <code>arr[7]</code> <!-- [7] --> <a data-index="[7]">链接[7]</a>'
        self.assertEqual(rewrite_numeric_citations(protected + "正文[7]。", {7: 1}), protected + "正文[1]。")

    def test_preserves_multidimensional_indices_but_rewrites_adjacent_prose_citations(self):
        code = "matrix[0][1]、arr[0][1][2]、std::array[0][12]、factory()[0][2]、matrix[i + size[0]][12]"
        source = code + "。正文[1][2]，再引用[12]。"
        markers = numeric_citation_markers(source)
        self.assertEqual([marker.citation_id for marker in markers], [1, 2, 12])
        self.assertEqual(rewrite_numeric_citations(source, {1: 7, 2: None, 12: 8}), code + "。正文[7]，再引用[8]。")
        self.assertEqual(numeric_citation_markers(code), [])

    def test_preserves_all_non_marker_characters_and_offsets(self):
        source = "🙂标题\r\n中文[17]。\n\n- 条件[18]\n\t代码[17]\n"
        markers = numeric_citation_markers(source)
        self.assertEqual([source[marker.start:marker.end] for marker in markers], ["[17]", "[18]"])
        self.assertEqual(rewrite_numeric_citations(source, {17: "3.1", 18: None}), "🙂标题\r\n中文[3.1]。\n\n- 条件\n\t代码[17]\n")

    def test_does_not_treat_an_undeclared_literal_as_a_missing_citation(self):
        source = "集合[2]与声明[7]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: None}), "集合[2]与声明。")

    def test_double_backslash_does_not_escape_a_reference(self):
        source = r"正文\\[7]。"
        self.assertEqual(rewrite_numeric_citations(source, {7: 1}), r"正文\\[1]。")

    def test_image_definition_rules_do_not_change_numeric_link_reference_handling(self):
        source = "结论[7]与[9]。\n\n[7]: /resource \"保留标题 (\"\n\n![7]"
        self.assertEqual(strip_markdown_image_links(source), source.removesuffix("![7]"))
        self.assertEqual(rewrite_numeric_citations(source, {7: 1, 9: 2}), source.replace("[9]", "[2]"))

    def test_image_filter_keeps_uncertain_reference_syntax_and_citation_text_exact(self):
        source = "解释这个写法。\n[frame]: placeholder\n\n保留 ![frame] 与来源[9]。"
        self.assertEqual(strip_markdown_image_links(source), source)
        self.assertEqual(rewrite_numeric_citations(source, {9: 1}), source.replace("[9]", "[1]"))


if __name__ == "__main__":
    unittest.main()
