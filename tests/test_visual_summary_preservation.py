from copy import deepcopy
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.video_summary.domain.models import SummaryDocument, Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.schemas import MultimodalSummaryPayload
from backend.video_summary.generation.visuals import ExtractedChapterFrame
from backend.video_summary.infrastructure.llm.litellm_visual_summary_enricher import LiteLLMVisualSummaryEnricher


class VisualSummaryPreservationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.video = VideoAsset(Path("offline-not-read.mp4"), "完整课程", 60)
        self.transcript = Transcript("zh", [TranscriptSegment(0, 30, "原始条件与步骤"), TranscriptSegment(30, 60, "边界与验证")])
        self.data = {
            "title": "原课程标题", "one_sentence_summary": "原一句话总结", "core_problem": "原核心问题",
            "key_takeaways": ["原关键结论一", "原关键结论二"],
            "chapters": [
                {"id": "one", "title": "条件与步骤", "start_seconds": 0, "end_seconds": 30,
                 "summary": "完整条件：必须先检查供电。\n\n完整步骤：按顺序配置甲、乙、丙。\n\n验证：检查结果，失败时回退。",
                 "key_points": ["不能省略的参数与边界", "否定条件：禁止直接启动"],
                 "image_timestamp_seconds": 12, "image_filename": "one.jpg", "extra_metadata": {"preserve": True}},
                {"id": "two", "title": "边界与验证", "start_seconds": 30, "end_seconds": 60,
                 "summary": "第二章没有新截图，也不能丢失原文或插图。", "key_points": ["第二章要点"],
                 "image_timestamp_seconds": 42, "image_filename": "two.jpg"},
            ],
        }
        self.draft = SummaryDocument("原 Markdown", deepcopy(self.data), {"nodes": ["原思维导图"]})
        self.frame = ExtractedChapterFrame("one", 12, "one.jpg", Path("offline-not-read.jpg"))

    def payload(self, *, legacy_summary=None, facts=None):
        return MultimodalSummaryPayload.model_validate({
            **({"summary": legacy_summary} if legacy_summary is not None else {}),
            "visual_evidence": {"frames": facts if facts is not None else [{
                "chapter_id": "one", "timestamp_seconds": 12, "image_filename": "one.jpg",
                "text": "画面具体配置为 gain=4；验证窗口显示误差为零。",
            }]},
        })

    async def enrich(self, payload, frames=None):
        gateway = Mock(acomplete_structured=AsyncMock(return_value=payload))
        with patch("backend.video_summary.infrastructure.llm.litellm_visual_summary_enricher.build_multimodal_user_content",
                side_effect=lambda *, text, image_paths: [{"type": "text", "text": text}]):
            result = await LiteLLMVisualSummaryEnricher(gateway).enrich(
                video=self.video, transcript=self.transcript, draft=self.draft,
                frames=[self.frame] if frames is None else frames,
            )
        return result, gateway

    async def test_legacy_model_rewrite_cannot_erase_original_body_points_or_metadata(self):
        shortened = deepcopy(self.data)
        shortened.update(title="被模型改名", one_sentence_summary="缩写", core_problem="无", key_takeaways=[])
        for chapter in shortened["chapters"]:
            chapter["summary"] = "一句提纲"
            chapter["key_points"] = []
        (document, evidence), _ = await self.enrich(self.payload(legacy_summary=shortened))
        self.assertEqual(self.draft.summary_data, self.data)
        for key in ("title", "one_sentence_summary", "core_problem", "key_takeaways"):
            self.assertEqual(document.summary_data[key], self.data[key])
        first = document.summary_data["chapters"][0]
        self.assertTrue(first["summary"].startswith(self.data["chapters"][0]["summary"]))
        self.assertIn("gain=4", first["summary"])
        self.assertIn("画面补充（00:12）", first["summary"])
        self.assertEqual(first["key_points"], self.data["chapters"][0]["key_points"])
        self.assertEqual(first["extra_metadata"], {"preserve": True})
        self.assertEqual(document.mindmap_data, self.draft.mindmap_data)
        self.assertEqual(len(evidence.frames), 1)

    async def test_incremental_response_does_not_require_or_request_full_summary_rewrite(self):
        payload = self.payload()
        self.assertIsNone(payload.summary)
        (document, _), gateway = await self.enrich(payload)
        prompt = gateway.acomplete_structured.call_args.args[0][0]["content"][0]["text"]
        self.assertIn("不要重写或缩写总结草稿", prompt)
        self.assertIn("不返回 summary", prompt)
        self.assertIn(self.data["chapters"][0]["summary"].splitlines()[0], document.markdown)
        self.assertIn("gain=4", document.markdown)

    async def test_no_new_visual_facts_returns_original_document_unchanged(self):
        (document, evidence), _ = await self.enrich(self.payload(legacy_summary={"title": "错误替代", "chapters": []}, facts=[]))
        self.assertIs(document, self.draft)
        self.assertEqual(evidence.frames, [])

    async def test_missing_frames_skip_model_call(self):
        (document, evidence), gateway = await self.enrich(self.payload(), frames=[])
        gateway.acomplete_structured.assert_not_awaited()
        self.assertIs(document, self.draft)
        self.assertEqual(evidence.frames, [])

    async def test_unrelated_chapter_keeps_existing_screenshot_and_all_original_fields(self):
        (document, _), _ = await self.enrich(self.payload())
        self.assertEqual(document.summary_data["chapters"][1], self.data["chapters"][1])

    async def test_unknown_image_or_invalid_timestamp_never_modifies_draft(self):
        for change in ({"image_filename": "unknown.jpg"}, {"timestamp_seconds": 13}, {"chapter_id": "two"}):
            fact = {"chapter_id": "one", "timestamp_seconds": 12, "image_filename": "one.jpg", "text": "事实", **change}
            with self.subTest(change=change), self.assertRaises(ValueError):
                await self.enrich(self.payload(facts=[fact]))
            self.assertEqual(self.draft.summary_data, self.data)


if __name__ == "__main__":
    unittest.main()
