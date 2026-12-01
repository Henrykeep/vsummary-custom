import unittest

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    _NoteSource,
    _demote_note_headings,
    _note_part_result,
    _prepare_note_part_for_merge,
    _require_verified_citations,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
)
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoTranscriptDTO,
)


class NoteMergeIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.source = _NoteSource(
            "transcript-1",
            "transcript",
            0,
            10,
            "完整原文",
            1,
        )
        self.transcript = VideoTranscriptDTO(
            "series",
            "video",
            "课程",
            10,
            [TranscriptSegmentDTO(0, 10, "完整原文")],
        )

    def test_heading_rewrite_preserves_nested_fences_html_math_and_crlf(self):
        markdown = (
            "# 真实主题\r\n"
            "\r\n"
            "````markdown\r\n"
            "```text\r\n"
            "## 代码内标题\r\n"
            "```\r\n"
            "````\r\n"
            "\r\n"
            "    ## 缩进代码标题\r\n"
            "\r\n"
            "<pre>\r\n"
            "## HTML 代码标题\r\n"
            "</pre>\r\n"
            "\r\n"
            "$$\r\n"
            "## 数学字面标题\r\n"
            "$$\r\n"
            "\r\n"
            "## 章节\r\n"
            "\r\n"
            "### 子节\r\n"
        )
        expected = markdown.replace("# 真实主题\r\n", "## 真实主题\r\n", 1).replace(
            "## 章节\r\n",
            "### 章节\r\n",
            1,
        ).replace("### 子节\r\n", "#### 子节\r\n", 1)

        self.assertEqual(_demote_note_headings(markdown), expected)

    def test_internal_processing_titles_are_removed_without_changing_siblings(self):
        body = (
            "\r\n"
            "## 模型转换\r\n"
            "\r\n"
            "### 操作步骤\r\n"
            "\r\n"
            "#### 风险边界\r\n"
            "\r\n"
            "## 板端验证\r\n"
            "\r\n"
            "### 运行结果\r\n"
        )
        for title in (
            "# Part 2/7",
            "# Part 2 of 7",
            "# Batch 2",
            "# 第 2/7 批",
            "# 第2批",
            "# 材料第 2/7 部分",
        ):
            with self.subTest(title=title):
                self.assertEqual(_demote_note_headings(title + body), body.lstrip("\r\n"))

    def test_processing_prefix_keeps_a_real_theme_but_plain_themes_remain_headings(self):
        markdown = (
            "# Part 1: STM32 模型转换\r\n"
            "\r\n"
            "## 子节\r\n"
        )
        self.assertEqual(
            _demote_note_headings(markdown),
            "## STM32 模型转换\r\n\r\n### 子节\r\n",
        )
        self.assertEqual(
            _demote_note_headings("# Part segmentation\r\n\r\n正文"),
            "## Part segmentation\r\n\r\n正文",
        )

    def test_plain_or_undeclared_citations_are_rejected(self):
        markdown = "# 主题\r\n\r\n正文结论 [7]。"
        payload = AiSummaryPayload(markdown=markdown, citations=[])

        with self.assertRaises(UserVisibleError) as caught:
            _note_part_result(payload, [self.source], self.transcript)
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

        with self.assertRaises(UserVisibleError) as caught:
            _prepare_note_part_for_merge(markdown, [])
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

        with self.assertRaises(UserVisibleError) as caught:
            _require_verified_citations([], [], markdown=markdown)
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

    def test_declared_citation_does_not_allow_another_orphan_number(self):
        markdown = "# 主题\r\n\r\n已声明 [1]\r\n\r\n孤立 [2]"
        payload = AiSummaryPayload(
            markdown=markdown,
            citations=[
                {
                    "citation_id": 1,
                    "source_id": self.source.source_id,
                    "source_type": "transcript",
                    "timestamp_seconds": 0,
                }
            ],
        )

        with self.assertRaises(UserVisibleError) as caught:
            _note_part_result(payload, [self.source], self.transcript)
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

    def test_code_math_links_html_and_ordered_lists_remain_literal(self):
        markdown = (
            "# 主题\r\n"
            "\r\n"
            "1. 第一项\r\n"
            "2. 第二项\r\n"
            "\r\n"
            "`arr[7]`、$A[7]$、[来源[7]](https://example.test/[7])\r\n"
            "\r\n"
            "```python\r\n"
            "values[7]\r\n"
            "```\r\n"
            "\r\n"
            "    indices[7]\r\n"
            "\r\n"
            "<code>arr[7]</code>\r\n"
            "\r\n"
            "正文没有引用角标。\r\n"
        )

        self.assertEqual(_prepare_note_part_for_merge(markdown, []), markdown)
        result, citations = _note_part_result(
            AiSummaryPayload(markdown=markdown, citations=[]),
            [self.source],
            self.transcript,
        )
        self.assertEqual(result, markdown)
        self.assertEqual(citations, [])

    def test_short_paths_reject_orphans_without_breaking_citation_degradation(self):
        options = {
            "transcript": self.transcript,
            "allowed_timestamps": (),
            "note_visual_mode": "off",
            "note_max_images": 0,
            "note_image_min_gap_seconds": 5,
        }
        orphan = AiSummaryPayload(
            markdown="# 主题\r\n\r\n正文结论 [2]。",
            citations=[],
        )
        for convert in (
            _to_generated_note,
            _to_generated_note_with_degraded_citations,
        ):
            with self.subTest(convert=convert.__name__):
                with self.assertRaises(UserVisibleError) as caught:
                    convert(payload=orphan, **options)
                self.assertEqual(
                    caught.exception.code,
                    "ai_note_citations_undeclared",
                )

        partial = AiSummaryPayload(
            markdown="# 主题\r\n\r\n有效 [1]\r\n\r\n无效 [2]\r\n\r\n`[2]`",
            citations=[
                {
                    "citation_id": 1,
                    "source_id": self.source.source_id,
                    "source_type": "transcript",
                    "timestamp_seconds": 0,
                },
                {
                    "citation_id": 2,
                    "source_id": self.source.source_id,
                    "source_type": "transcript",
                    "timestamp_seconds": 999,
                },
            ],
        )
        degraded = _to_generated_note_with_degraded_citations(
            payload=partial,
            **options,
        )
        self.assertEqual(
            degraded.content,
            "# 主题\r\n\r\n有效 [1]\r\n\r\n无效 \r\n\r\n`[2]`",
        )
        self.assertEqual([citation.id for citation in degraded.citations], ["1"])

        total_loss = AiSummaryPayload(
            markdown="# 主题\r\n\r\n无效 [1]",
            citations=[
                {
                    "citation_id": 1,
                    "source_id": self.source.source_id,
                    "source_type": "transcript",
                    "timestamp_seconds": 999,
                }
            ],
        )
        with self.assertRaises(UserVisibleError) as caught:
            _to_generated_note_with_degraded_citations(
                payload=total_loss,
                **options,
            )
        self.assertEqual(caught.exception.code, "ai_note_citations_unverified")


if __name__ == "__main__":
    unittest.main()
