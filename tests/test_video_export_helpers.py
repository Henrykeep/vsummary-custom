import unittest
from urllib.parse import quote

from backend.api.routes.videos import (
    _build_mindmap_task_id,
    _build_series_task_id,
    _build_task_id,
    _content_disposition_attachment,
    _export_filename,
    _safe_filename_part,
    _video_export_filename,
)


class VideoExportHelperTests(unittest.TestCase):
    """Freeze the pure naming/header helpers before splitting routes/videos.py."""

    def test_safe_filename_part_keeps_only_ascii_word_characters(self):
        self.assertEqual(_safe_filename_part("  BV1xx411c7mD  "), "BV1xx411c7mD")
        self.assertEqual(_safe_filename_part("a b/c\\d"), "a-b-c-d")
        self.assertEqual(_safe_filename_part("   "), "video")
        # All-hyphen input collapses to the fallback; the id would be lost.
        self.assertEqual(_safe_filename_part("---"), "video")

    def test_safe_filename_part_preserves_current_non_ascii_behavior(self):
        # Route ids are ASCII today. Non-ASCII characters survive here but are
        # dropped from the ASCII fallback branch of the download header.
        self.assertEqual(_safe_filename_part("中文视频"), "中文视频")

    def test_export_filenames_use_the_sanitized_video_id(self):
        self.assertEqual(_export_filename(" BV1xx411c7mD ", "summary"), "BV1xx411c7mD-summary.md")
        self.assertEqual(_export_filename("a/b", "transcript", ".txt"), "a-b-transcript.txt")
        self.assertEqual(_video_export_filename(" BV1xx411c7mD ", ".mp4"), "BV1xx411c7mD.mp4")

    def test_content_disposition_carries_ascii_and_utf8_filenames(self):
        header = _content_disposition_attachment("视频-summary.md")
        self.assertTrue(header.startswith('attachment; filename="'))
        self.assertIn('filename*=UTF-8\'\'', header)
        self.assertTrue(header.endswith(quote("视频-summary.md", safe="")))
        self.assertEqual(
            _content_disposition_attachment("plain.md"),
            'attachment; filename="plain.md"; filename*=UTF-8\'\'plain.md',
        )

    def test_content_disposition_escapes_quotes_and_falls_back_for_non_ascii(self):
        header = _content_disposition_attachment('a"b.md')
        self.assertIn(r'filename="a\"b.md"', header)
        self.assertIn(r'filename="a\\b.md"', _content_disposition_attachment("a\\b.md"))
        self.assertIn('filename=".md"', _content_disposition_attachment("纯中文.md"))
        self.assertIn(quote("纯中文.md", safe=""), _content_disposition_attachment("纯中文.md"))

    def test_task_ids_keep_their_existing_delimiters(self):
        self.assertEqual(_build_task_id("series-1", "video-1"), "series-1/video-1")
        self.assertEqual(_build_series_task_id("series-1"), "series/series-1")
        self.assertEqual(_build_mindmap_task_id("series-1", "video-1"), "mindmap|series-1|video-1")


if __name__ == "__main__":
    unittest.main()
