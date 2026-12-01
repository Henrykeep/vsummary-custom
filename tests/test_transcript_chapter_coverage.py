from collections import Counter
from copy import deepcopy
import unittest

from backend.video_summary.infrastructure.persistence.sql_video_workspace import _attach_chapter_transcript
from backend.video_summary.library.markdown_exports import render_mixed_overview_markdown
from backend.video_summary.library.transcript_chapters import partition_chapter_transcript


def chapter(identifier, start, end):
    return {"id": identifier, "title": identifier, "start_seconds": start, "end_seconds": end,
        "summary": "章节导读", "key_points": []}


def segment(start, end, text):
    return {"start_seconds": start, "end_seconds": end, "text": text}


class TranscriptChapterCoverageTests(unittest.TestCase):
    def setUp(self):
        self.chapters = [chapter("first", 5, 20), chapter("second", 20, 30), chapter("third", 40, 50)]
        self.segments = [
            segment(0, 7, "前导完整原文"), segment(5, 8, "第一章原文"),
            segment(19, 22, "跨边界完整句子"), segment(20, 24, "边界归第二章"),
            segment(35, 36, "章间遗漏原文"), segment(40, 49, "第三章原文"),
            segment(50, 55, "末尾遗漏原文"),
        ]

    def test_half_open_start_assignment_keeps_cross_boundary_sentence_once(self):
        assigned, unassigned = partition_chapter_transcript(self.chapters, self.segments)
        self.assertEqual(assigned, [self.segments[1:3], [self.segments[3]], [self.segments[5]]])
        self.assertEqual(unassigned, [self.segments[0], self.segments[4], self.segments[6]])
        self.assertEqual(assigned[0][-1]["end_seconds"], 22)

    def test_overlapping_legacy_chapters_do_not_repeat_source(self):
        assigned, unassigned = partition_chapter_transcript([chapter("first", 0, 30), chapter("second", 20, 40)], self.segments)
        self.assertIn(self.segments[3], assigned[0])
        self.assertNotIn(self.segments[3], assigned[1])
        self.assertEqual(Counter(id(item) for group in [*assigned, unassigned] for item in group), Counter(map(id, self.segments)))

    def test_no_chapters_keeps_full_source_separately(self):
        assigned, unassigned = partition_chapter_transcript([], self.segments)
        self.assertEqual(assigned, [])
        self.assertEqual(unassigned, self.segments)

    def test_invalid_ranges_never_swallow_source(self):
        chapters = [None, chapter("boolean", True, 30), chapter("nan", float("nan"), 50),
            chapter("infinite", 0, float("inf")), chapter("inverted", 50, 0)]
        assigned, unassigned = partition_chapter_transcript(chapters, self.segments)
        self.assertTrue(all(not group for group in assigned))
        self.assertEqual(unassigned, self.segments)

    def test_legitimate_duplicate_source_rows_remain_intact(self):
        duplicate_segments = [self.segments[1], dict(self.segments[1]), self.segments[0], dict(self.segments[0])]
        assigned, unassigned = partition_chapter_transcript(self.chapters, duplicate_segments)
        self.assertEqual(len(assigned[0]), 2)
        self.assertEqual(len(unassigned), 2)

    def test_sql_projection_replaces_stale_segment_cache_without_mutation(self):
        summary = {"title": "课程", "chapters": deepcopy(self.chapters), "unassigned_transcript_segments": [segment(99, 100, "过期原文")]}
        summary["chapters"][0]["transcript_segments"] = [segment(5, 6, "过期章原文")]
        before = deepcopy(summary)
        projected = _attach_chapter_transcript(summary, self.segments)
        self.assertEqual(summary, before)
        self.assertEqual(projected["unassigned_transcript_segments"], [self.segments[0], self.segments[4], self.segments[6]])
        self.assertEqual(projected["chapters"][0]["transcript_segments"], self.segments[1:3])

    def test_export_contains_every_source_occurrence_once_and_matches_projection(self):
        summary = {"title": "课程", "chapters": self.chapters}
        exported = render_mixed_overview_markdown(summary, {"segments": self.segments})
        for item in self.segments:
            self.assertEqual(exported.count(item["text"]), 1)
        self.assertIn("## 未分章原文", exported)
        first = exported.split("#### first", 1)[1].split("### Chapter 2", 1)[0]
        second = exported.split("#### second", 1)[1].split("### Chapter 3", 1)[0]
        self.assertIn("跨边界完整句子", first)
        self.assertNotIn("边界归第二章", first)
        self.assertIn("边界归第二章", second)
        self.assertNotIn("跨边界完整句子", second)

    def test_export_without_chapters_still_contains_all_source(self):
        exported = render_mixed_overview_markdown({"title": "课程", "chapters": []}, {"segments": self.segments})
        for item in self.segments:
            self.assertEqual(exported.count(item["text"]), 1)

    def test_export_preserves_original_whitespace_and_repeated_source(self):
        text = "  完整原文\n第二行  "
        exported = render_mixed_overview_markdown({"title": "课程", "chapters": self.chapters},
            {"segments": [segment(6, 8, text), segment(6, 8, text)]})
        self.assertEqual(exported.count(text), 2)

    def test_export_rejects_invalid_unassigned_source_instead_of_silently_ignoring(self):
        for invalid in (None, {"start_seconds": 90, "end_seconds": 92},
                {"start_seconds": "90", "end_seconds": 92, "text": "不能丢弃"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                render_mixed_overview_markdown({"title": "课程", "chapters": self.chapters}, {"segments": [invalid]})


if __name__ == "__main__":
    unittest.main()
