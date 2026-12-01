import copy
from dataclasses import replace
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.api.dependencies import get_workspace_services
from backend.api.routes.videos import router
from backend.core.citations import CitationReference, CitationSlot, CitationSlotCandidate
from backend.video_summary.library.ai_summary_export import AiSummaryExportError, render_ai_summary_markdown
from backend.video_summary.library.models import VideoAiSummaryDTO


def source(identifier="1", *, slots=None, source_type="transcript"):
    return CitationReference(id=identifier, label="本课来源", source_type=source_type, search_scope="video",
        slots=slots if slots is not None else [CitationSlot(slot=1, target_type="video", start_seconds=12.5,
            end_seconds=15.75, text="这是一段完整原文。")])


def lecture(content="# 详细讲义\n\n完整解释 [1]。\n\n[[IMG:12.5]]", citations=None):
    return VideoAiSummaryDTO(series_id="course", video_id="lesson", title="课程名称", content=content,
        created_at="2026-12-01T12:00:00", updated_at="2026-12-01T12:00:00",
        citations=[source()] if citations is None else citations)


class AiSummaryMarkdownExportTests(unittest.TestCase):
    def test_saved_images_and_full_sources_render_as_standard_markdown_without_mutating_the_lecture(self):
        original = lecture()
        snapshot = copy.deepcopy(original)
        text = render_ai_summary_markdown(original, base_url="http://127.0.0.1:4173/")
        self.assertEqual(original, snapshot)
        self.assertTrue(text.startswith("# 详细讲义\n"))
        self.assertEqual(len(re.findall(r"(?m)^# ", text)), 1)
        self.assertIn("完整解释 [1][vsummary-citation-1]。", text)
        self.assertNotIn("[[IMG:", text)
        self.assertIn("![课程画面 00:12](<http://127.0.0.1:4173/api/videos/course/lesson/frames/12.5.jpg>)", text)
        self.assertIn("[vsummary-citation-1]: <http://127.0.0.1:4173/api/videos/course/lesson/preview#t=12.5,15.75>", text)
        self.assertIn("> 这是一段完整原文。", text)
        self.assertIn("?series=course&video=lesson&tool=overview", text)
        self.assertTrue(text.endswith("\n"))

    def test_repeated_references_share_one_definition_and_duplicate_video_transcript_slots_are_not_repeated(self):
        slot = CitationSlot(slot=1, target_type="video", start_seconds=0, end_seconds=3, text="首句")
        citation = source(slots=[slot, slot.model_copy(update={"slot": 2, "target_type": "transcript"})])
        text = render_ai_summary_markdown(lecture("两个位置 [1]。\n\n又一次 [1]。", [citation]), base_url="https://learning.example/")
        self.assertEqual(text.count("[1][vsummary-citation-1]"), 2)
        self.assertEqual(text.count("[vsummary-citation-1]:"), 1)
        self.assertEqual(text.count("> 首句"), 1)
        self.assertIn("/preview#t=0,3>", text)

    def test_plain_multidimensional_indices_do_not_require_sources_or_turn_into_source_links(self):
        code = "matrix[0][1]、arr[0][1][2]、std::array[0][12]、factory()[0][2]"
        body = code + "。正文 [1][2]。"
        text = render_ai_summary_markdown(lecture(body, [source("1"), source("2")]), base_url="http://localhost/")
        self.assertIn(code + "。正文 [1][vsummary-citation-1][2][vsummary-citation-2]。", text)
        self.assertEqual(text.count("[1][vsummary-citation-1]"), 1)
        self.assertEqual(text.count("[2][vsummary-citation-2]"), 1)
        without_references = render_ai_summary_markdown(lecture(code, []), base_url="http://localhost/")
        self.assertIn(code, without_references)
        self.assertNotIn("## 来源与回看", without_references)

    def test_preserves_fenced_inline_indented_code_math_html_links_and_escaped_literals_exactly(self):
        protected = (
            "````md\r\n# not a title\r\n```c\r\narray[1]; [[IMG:12.5]]\r\n```\r\n````\r\n\r\n"
            "    [1] [[IMG:12.5]]\r\n\r\n"
            "`[1] [[IMG:12.5]]` $x[1] + [[IMG:12.5]]$\r\n"
            "<pre>[1] [[IMG:12.5]]</pre>\r\n"
            "[existing [1]](https://example.test/[1])\r\n"
            "\\[1] \\[[IMG:12.5]] array[1]\r\n"
        )
        body = protected + "\r\n实际来源 [1]。\r\n"
        text = render_ai_summary_markdown(lecture(body), base_url="http://localhost:4173/")
        self.assertIn(protected, text)
        self.assertTrue(text.startswith("# 课程名称\n\n"))
        self.assertEqual(text.count("[1][vsummary-citation-1]"), 1)
        self.assertNotIn("![课程画面", text)

    def test_existing_setext_title_and_user_reference_definitions_are_preserved_without_collisions(self):
        body = "已有标题\n===\n\n[8] 是作者的现有链接。 [1] 是来源。\n\n[8]: https://existing.example/\n[vsummary-citation-1]: https://other.example/\n"
        text = render_ai_summary_markdown(lecture(body), base_url="https://learning.example/")
        self.assertTrue(text.startswith("已有标题\n===\n"))
        self.assertIn("[8]: https://existing.example/", text)
        self.assertIn("[1][vsummary-citation-export-1]", text)
        self.assertIn("[vsummary-citation-1]: https://other.example/", text)

    def test_missing_and_duplicate_declared_references_fail_instead_of_exporting_untraceable_numbers(self):
        for value in [lecture("错误来源 [2]。"), lecture(citations=[source(), source()])]:
            with self.subTest(content=value.content), self.assertRaises(AiSummaryExportError):
                render_ai_summary_markdown(value, base_url="http://localhost/")

    def test_ambiguous_source_keeps_all_candidates_instead_of_linking_to_an_arbitrary_one(self):
        citation = source(slots=[CitationSlot(slot=1, target_type="transcript", text="同一句",
            candidates=[CitationSlotCandidate(start_seconds=20, end_seconds=21, text="候选甲"),
                CitationSlotCandidate(start_seconds=40, end_seconds=41, text="候选乙")])])
        text = render_ai_summary_markdown(lecture("需要核对 [1]。", [citation]), base_url="http://localhost/")
        self.assertIn("[vsummary-citation-1]: <http://localhost/?series=course&video=lesson&tool=overview>", text)
        self.assertIn("候选片段 00:20–00:21", text)
        self.assertIn("候选片段 00:40–00:41", text)
        self.assertIn("> 候选甲", text)
        self.assertIn("> 候选乙", text)
        single = citation.model_copy(deep=True)
        single.slots[0].candidates = single.slots[0].candidates[:1]
        self.assertIn("[vsummary-citation-1]: <http://localhost/?", render_ai_summary_markdown(
            lecture("需要核对 [1]。", [single]), base_url="http://localhost/"))

    def test_source_urls_cannot_replace_local_destinations_and_ids_are_encoded(self):
        citation = source(slots=[CitationSlot(slot=1, target_type="video", series_id="课/程", video_id="片?段",
            start_seconds=3.125, text="<script>bad()</script> [click](https://outside.example)",
            url="https://outside.example/private")])
        text = render_ai_summary_markdown(lecture("解释 [1]。", [citation]), base_url="https://learning.example/root/")
        self.assertIn("https://learning.example/root/api/videos/%E8%AF%BE%2F%E7%A8%8B/%E7%89%87%3F%E6%AE%B5/preview#t=3.125", text)
        self.assertNotIn("https://outside.example/private", text)
        self.assertIn(r"\<script\>bad\(\)\</script\>", text)
        self.assertIn(r"\[click\]\(https://outside.example\)", text)

    def test_unlocated_or_invalid_times_keep_source_text_without_fabricating_a_seek_target(self):
        for start in (None, float("nan"), float("inf"), -1):
            with self.subTest(start=start):
                citation = source(slots=[CitationSlot(slot=1, target_type="transcript", start_seconds=start, text="有内容没有定位")])
                text = render_ai_summary_markdown(lecture("正文 [1]。", [citation]), base_url="http://localhost/")
                self.assertNotIn("/preview#t=", text)
                self.assertIn("未保存时间定位", text)
                self.assertIn("> 有内容没有定位", text)

    def test_images_support_time_formats_and_leave_unrecognized_tokens_unchanged(self):
        body = "[[IMG:01:02.125]]\n\n[[IMG:01:02:03.5]]\n\n[[IMG:bad]]"
        text = render_ai_summary_markdown(lecture(body, []), base_url="http://localhost/")
        self.assertIn("/frames/62.125.jpg>", text)
        self.assertIn("/frames/3723.5.jpg>", text)
        self.assertIn("[[IMG:bad]]", text)

    def test_invalid_origins_are_rejected(self):
        for base in ("javascript:alert(1)", "file:///D:/private", "https://user:secret@example.test/", "https://example.test/?secret=1", "https://example.test/>\n"):
            with self.subTest(base=base), self.assertRaises(AiSummaryExportError):
                render_ai_summary_markdown(lecture(), base_url=base)


class AiSummaryMarkdownExportRouteTests(unittest.TestCase):
    def setUp(self):
        self.summary = lecture()
        self.reader = Mock()
        self.reader.run.return_value = self.summary
        self.library = SimpleNamespace(series=[SimpleNamespace(id="course", videos=[SimpleNamespace(id="lesson")])])
        self.services = SimpleNamespace(list_video_library=SimpleNamespace(run=lambda: self.library), get_video_ai_summary=self.reader)
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_services] = lambda: self.services
        self.client = self.enterContext(TestClient(app, base_url="http://local-learning.test:4173"))
        self.url = "/api/videos/course/lesson/exports/ai-summary.md"

    def test_http_export_uses_current_serving_origin_and_download_headers(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("text/markdown", response.headers["content-type"])
        self.assertIn("attachment", response.headers["content-disposition"])
        self.assertIn("http://local-learning.test:4173/api/videos/course/lesson/frames/12.5.jpg", response.text)
        self.assertIn("/preview#t=12.5,15.75", response.text)
        self.reader.run.assert_called_once_with("course", "lesson")
        self.assertEqual(self.summary.content, lecture().content)

    def test_missing_lecture_or_resource_still_returns_404(self):
        self.reader.run.return_value = None
        self.assertEqual(self.client.get(self.url).status_code, 404)
        self.assertEqual(self.client.get(self.url.replace("/lesson/", "/other/")).status_code, 404)

    def test_invalid_reference_returns_explained_409_without_a_partial_download(self):
        self.reader.run.return_value = replace(self.summary, content="没有保存的来源 [999]。")
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 409)
        self.assertIn("999", response.json()["detail"])
        self.assertNotIn("content-disposition", response.headers)


if __name__ == "__main__":
    unittest.main()
