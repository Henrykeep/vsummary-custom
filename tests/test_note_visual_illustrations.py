from dataclasses import replace
import unittest

from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    _finalize_ai_summary_images,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
)
from backend.video_summary.library.models import (
    AiSummaryVisualEvidenceDTO,
    TranscriptSegmentDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.classroom_notes import build_classroom_notes_structure
from backend.video_summary.library.note_images import (
    IMAGE_CAPTION_MAX_CHARS,
    parse_note_image_markers,
    verified_visual_caption,
)


class NoteVisualIllustrationTests(unittest.TestCase):
    def make_note(self, markdown="# 课程\n\n画面展示上层接口与底层实现的关系。[1]", *,
                  mode="screenshots", limit=10, gap=5, citations=None, evidence=None, degrade=False):
        transcript = VideoTranscriptDTO("course", "lesson", "课程", 120,
            [TranscriptSegmentDTO(10, 20, "讲者解释接口关系。")])
        payload = AiSummaryPayload(markdown=markdown,
            citations=citations if citations is not None else [
                {"citation_id": 1, "source_type": "visual", "timestamp_seconds": 28.642}],
            visual_evidence=evidence if evidence is not None else [
                {"timestamp_seconds": 28.642, "text": "上层接口与底层实现分层展示。"}])
        convert = _to_generated_note_with_degraded_citations if degrade else _to_generated_note
        return convert(payload=payload, transcript=transcript, allowed_timestamps=(28.642, 31.2, 70.5),
            note_visual_mode=mode, note_max_images=limit, note_image_min_gap_seconds=gap)

    def finish(self, note, duration=120):
        return _finalize_ai_summary_images(note=note, duration_seconds=duration)

    def test_missing_image_is_inserted_after_whole_explanation_with_exact_source_time(self):
        original = "# 课程\n\n画面分层展示接口。[1]\n这段解释继续说明层次关系。\n\n## 下一节\n\n原文。"
        note = self.make_note(original)
        result = self.finish(note)
        expected = original.replace("层次关系。", "层次关系。\n\n[[IMG:28.642]] 上层接口与底层实现分层展示。")
        self.assertEqual(result.content, expected)
        self.assertEqual(result.citations, note.citations)
        self.assertEqual(result.visual_evidence, note.visual_evidence)
        self.assertEqual(self.finish(result), result)

    def test_auto_inserted_image_reuses_verified_visual_evidence_as_caption(self):
        note = self.make_note("# 课程\n\n画面分层展示接口。[1]")
        result = self.finish(note)
        self.assertIn("[[IMG:28.642]] 上层接口与底层实现分层展示。", result.content)
        document = build_classroom_notes_structure(title="课程", markdown=result.content)
        self.assertEqual(document["images"][0]["caption"], "上层接口与底层实现分层展示。")

    def test_existing_bare_image_marker_reuses_verified_visual_evidence_as_caption(self):
        note = self.make_note("# 课程\n\n画面分层展示接口。[1]\n\n[[IMG:28.642]]")
        result = self.finish(note)
        self.assertEqual(
            result.content,
            "# 课程\n\n画面分层展示接口。[1]\n\n[[IMG:28.642]] 上层接口与底层实现分层展示。",
        )
        self.assertEqual(result.content.count("[[IMG:"), 1)

    def test_verified_visual_caption_normalizes_and_bounds_text(self):
        note = replace(
            self.make_note(),
            visual_evidence=(
                AiSummaryVisualEvidenceDTO(28.642, "  上层接口\n\t与底层实现   分层展示。 "),
                AiSummaryVisualEvidenceDTO(31.2, "长" * IMAGE_CAPTION_MAX_CHARS + "。" * 20),
            ),
        )
        self.assertEqual(verified_visual_caption(note, 28.642), "上层接口 与底层实现 分层展示。")
        self.assertEqual(verified_visual_caption(note, 30.0), "")
        long_caption = verified_visual_caption(note, 31.2)
        self.assertEqual(len(long_caption), IMAGE_CAPTION_MAX_CHARS)
        self.assertTrue(long_caption.endswith("…"))

    def test_multiple_markers_on_one_line_are_left_uncaptioned(self):
        note = replace(
            self.make_note(
                "# 课程\n\n画面展示与后续。[1][2]",
                citations=[
                    {"citation_id": 1, "source_type": "visual", "timestamp_seconds": 28.642},
                    {"citation_id": 2, "source_type": "visual", "timestamp_seconds": 31.2},
                ],
                evidence=[
                    {"timestamp_seconds": 28.642, "text": "上层接口与底层实现分层展示。"},
                    {"timestamp_seconds": 31.2, "text": "紧邻画面。"},
                ],
                gap=0,
            ),
            content="# 课程\n\n[[IMG:28.642]] [[IMG:31.2]]",
        )
        result = self.finish(note)
        self.assertEqual(
            result.content,
            "# 课程\n\n[[IMG:28.642]] [[IMG:31.2]]",
        )

    def test_mode_and_image_limit_are_respected(self):
        for options in ({"mode": "off"}, {"limit": 0}):
            with self.subTest(options=options):
                note = self.make_note(**options)
                self.assertEqual(self.finish(note), note)

    def test_existing_image_choices_have_priority_and_gap_includes_later_images(self):
        for image, limit, gap in (("28.642", 10, 0), ("30", 10, 5), ("70", 1, 0)):
            with self.subTest(image=image, limit=limit, gap=gap):
                note = self.make_note(f"# 课程\n\n接口关系。[1]\n\n[[IMG:{image}]]", limit=limit, gap=gap)
                result = self.finish(note)
                self.assertEqual([marker.seconds for marker in parse_note_image_markers(result.content)], [float(image)])
                if image == "28.642":
                    self.assertEqual(
                        result.content,
                        note.content.replace("[[IMG:28.642]]", "[[IMG:28.642]] 上层接口与底层实现分层展示。"),
                    )
                else:
                    self.assertEqual(result, note)

    def test_unrelated_visual_evidence_and_transcript_citation_do_not_add_images(self):
        note = self.make_note(citations=[{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 10}])
        self.assertEqual(self.finish(note), note)
        empty_evidence = replace(self.make_note(), visual_evidence=())
        self.assertEqual(self.finish(empty_evidence), empty_evidence)
        mismatched_evidence = replace(self.make_note(), visual_evidence=(AiSummaryVisualEvidenceDTO(31.2, "另一画面"),))
        self.assertEqual(self.finish(mismatched_evidence), mismatched_evidence)

    def test_invalid_visual_citation_cannot_reappear_as_an_image(self):
        note = self.make_note("# 课程\n\n有效转写。[2]\n\n未知画面。[1]", citations=[
            {"citation_id": 1, "source_type": "visual", "timestamp_seconds": 999},
            {"citation_id": 2, "source_type": "transcript", "timestamp_seconds": 10}], degrade=True)
        self.assertEqual([citation.id for citation in note.citations], ["2"])
        self.assertEqual(self.finish(note), note)

    def test_code_math_links_headings_and_tables_are_not_restructured(self):
        bodies = [
            "```text\n[1]\n```", "`arr[1]`", "$x[1]$", r"\[ x[1] \]",
            "[1](https://example.invalid)", "<pre>[1]</pre>", "## 图示 [1]",
            "| 图 |\n| --- |\n| [1] |", "> 图示 [1]", "- 图示 [1]", "1. 图示 [1]",
        ]
        for body in bodies:
            with self.subTest(body=body):
                note = replace(self.make_note(), content="# 课程\n\n" + body + "\n\n普通结论。")
                self.assertEqual(self.finish(note), note)

    def test_repeated_legal_markers_receive_only_one_image(self):
        note = replace(self.make_note(), content="# 课程\n\n第一处 [1]。\n\n第二处 [1]。")
        result = self.finish(note)
        self.assertEqual(
            result.content,
            "# 课程\n\n第一处 [1]。\n\n[[IMG:28.642]] 上层接口与底层实现分层展示。\n\n第二处 [1]。",
        )
        self.assertEqual([marker.seconds for marker in parse_note_image_markers(result.content)], [28.642])

    def test_source_times_limits_and_spacing_are_applied_without_modifying_prose(self):
        text = "# 课程\n\n第一图。[1]\n\n紧邻画面。[2]\n\n后半节图。[3]"
        citations = [{"citation_id": index + 1, "source_type": "visual", "timestamp_seconds": timestamp}
            for index, timestamp in enumerate((28.642, 31.2, 70.5))]
        evidence = [{"timestamp_seconds": timestamp, "text": f"可确认画面{index}"}
            for index, timestamp in enumerate((28.642, 31.2, 70.5))]
        note = self.make_note(text, citations=citations, evidence=evidence, limit=2)
        result = self.finish(note)
        self.assertEqual([marker.seconds for marker in parse_note_image_markers(result.content)], [28.642, 70.5])
        self.assertEqual(
            result.content.replace("\n\n[[IMG:28.642]] 可确认画面0", "").replace("\n\n[[IMG:70.5]] 可确认画面2", ""),
            text,
        )
        result = self.finish(note, duration=20)
        self.assertEqual(result.content, text)

    def test_crlf_and_existing_unavailable_marker_are_preserved(self):
        text = "# 课程\r\n\r\n画面。[1]\r\n\r\n[[IMG:999]]"
        note = self.make_note(text, limit=1)
        result = self.finish(note)
        self.assertEqual(
            result.content,
            text.replace("画面。[1]", "画面。[1]\r\n\r\n[[IMG:28.642]] 上层接口与底层实现分层展示。"),
        )


if __name__ == "__main__":
    unittest.main()
