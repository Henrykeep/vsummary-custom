import asyncio
import base64
from dataclasses import replace
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image
from pydantic import ValidationError

from backend.api.schemas.responses import VideoKnowledgeCardsResponse
from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    ConfiguredKnowledgeCardGenerator,
    KnowledgeCardCollectionPayload,
    KnowledgeCardPayload,
    KnowledgeCardVisualPayload,
    LiteLLMKnowledgeCardGenerator,
    _coverage_error,
    _transcript_sources,
)
from backend.video_summary.library.knowledge_card_sources import knowledge_card_citations, knowledge_card_source_id
from backend.video_summary.library.models import (
    AiSummaryVisualEvidenceDTO, KnowledgeCardDTO, TranscriptSegmentDTO, VideoAiSummaryVisualEvidenceDTO,
    VideoKnowledgeCardsDTO, VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.knowledge_cards import GenerateVideoKnowledgeCards


ROOT = Path(__file__).resolve().parents[1]


class _Gateway:
    def __init__(self):
        self.calls = []
        self.behavior = "valid"
        self.after_call = None

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((messages, response_model))
        content = messages[0]["content"]
        prompt = content[0]["text"] if isinstance(content, list) else content
        if response_model is KnowledgeCardVisualPayload:
            result = response_model(images=[{"image_id": image_id, "facts": f"{image_id}完整步骤和反例", "uncertainty": ""}
                for image_id in re.findall(r"image_id: (image-\d+)", prompt)])
            if self.behavior == "missing-image":
                result.images.pop()
        else:
            sources = re.findall(r"<source source_id=(\S+) type=(\S+)>\n([\s\S]*?)\n</source>", prompt)
            cards = [{"title": source_id if self.behavior != "same-title" else "同一个知识点", "kind": "concept", "summary": "独立核心结论",
                "details": f"### 原理与步骤\n{text}\n\n### 适用边界\n保留原文中的条件和反例。", "source_ids": [source_id],
                "tags": ["课程", "知识"], "keywords": ["原理"]} for source_id, _, text in sources]
            if self.behavior == "missing-source":
                cards = cards[:-1]
            if self.behavior == "unknown-source":
                cards[0]["source_ids"] = ["transcript-9999"]
            if self.behavior == "fake-link":
                cards[0]["details"] += " [伪造](#citation-kc-source-1-000000000000000000000000)"
            excluded = []
            if self.behavior == "used-and-excluded":
                excluded = [{"source_id": sources[0][0], "reason": "模型同时使用又排除的矛盾回执"}]
            if self.behavior == "duplicate-excluded":
                cards = cards[:-1]
                excluded = [{"source_id": sources[-1][0], "reason": "重复排除的回执"}] * 2
            result = response_model(cards=cards, excluded_sources=excluded)
        if self.after_call is not None:
            self.after_call()
        return result

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class KnowledgeCardsQualityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.transcript = VideoTranscriptDTO("series", "video", "完整课程", 300,
            [TranscriptSegmentDTO(0.25, 50, "开头的独特概念和推导"), TranscriptSegmentDTO(50, 150, "中间的具体命令和参数"),
             TranscriptSegmentDTO(150, 300, "末尾的反例和适用边界")])

    def generator(self, gateway, window=10000, reserve=2000):
        return LiteLLMKnowledgeCardGenerator(gateway, context_window_tokens=window, reserved_output_tokens=reserve)

    def arguments(self):
        return dict(title=self.transcript.title, transcript=self.transcript, summary_data={"summary": "摘要故意遗漏末尾事实"})

    async def test_sync_async_read_complete_original_not_summary(self):
        first, second = _Gateway(), _Gateway()
        sync = self.generator(first).run(**self.arguments())
        asynchronous = await self.generator(second).arun(**self.arguments())
        self.assertEqual(sync, asynchronous)
        prompt = first.calls[0][0][0]["content"]
        for segment in self.transcript.segments:
            self.assertIn(segment.text, prompt)
        self.assertNotIn("摘要故意遗漏", prompt)
        self.assertNotIn("80 到 180", prompt)
        self.assertNotIn("3 到 8", prompt)
        self.assertEqual(len(sync), 3)
        for card in sync:
            citations = knowledge_card_citations(card.details, self.transcript)
            self.assertEqual(len(citations), 1)
            self.assertEqual(citations[0].slots[0].video_id, "video")

    async def test_long_segment_is_lossless_and_original_timestamp_is_retained(self):
        original = "  开始\n" + "完整推导English🙂反例 " * 180 + "\n结尾的关键条件  "
        transcript = replace(self.transcript, segments=[TranscriptSegmentDTO(0.25, 300, original)])
        gateway = _Gateway()
        cards = await self.generator(gateway).arun(**{**self.arguments(), "transcript": transcript})
        fragments = [text for messages, _ in gateway.calls for _, text in re.findall(
            r"<source source_id=(\S+) type=transcript>\n([\s\S]*?)\n</source>", messages[0]["content"])]
        self.assertGreater(len(fragments), 1)
        self.assertEqual("".join(fragments), original)
        self.assertEqual(len({card.id for card in cards}), len(cards))
        for card in cards:
            self.assertEqual(knowledge_card_citations(card.details, transcript)[0].slots[0].start_seconds, 0.25)

    async def test_no_fixed_card_count_or_silent_shortening(self):
        transcript = replace(self.transcript, segments=[TranscriptSegmentDTO(index * 61, (index + 1) * 61, f"知识点{index}的原始事实") for index in range(12)])
        gateway = _Gateway()
        cards = await self.generator(gateway, reserve=10000, window=20000).arun(**{**self.arguments(), "transcript": transcript})
        self.assertEqual(len(cards), 12)
        self.assertEqual(len({card.id for card in cards}), 12)
        self.assertEqual(len(cards[0].related_card_ids), len(set(cards[0].related_card_ids)))

    async def test_same_title_batches_merge_without_rewriting_or_dropping_content(self):
        gateway = _Gateway()
        gateway.behavior = "same-title"
        cards = await self.generator(gateway).arun(**self.arguments())
        self.assertEqual(len(cards), 1)
        for segment in self.transcript.segments:
            self.assertIn(segment.text, cards[0].details)
            self.assertIn(segment.text, cards[0].details.split("\n\n**回看依据**：")[0])
        self.assertEqual(cards[0].details.count("**回看依据**："), 1)
        self.assertEqual(len(knowledge_card_citations(cards[0].details, self.transcript)), 3)

    async def test_missing_or_fabricated_sources_fail_closed(self):
        for behavior in ("missing-source", "unknown-source", "fake-link"):
            gateway = _Gateway()
            gateway.behavior = behavior
            with self.subTest(behavior=behavior), self.assertRaises(UserVisibleError):
                await self.generator(gateway).arun(**self.arguments())
            self.assertEqual(len(gateway.calls), 2)

    def test_used_sources_cannot_also_be_excluded(self):
        sources = _transcript_sources(self.transcript)
        payload = KnowledgeCardCollectionPayload(cards=[KnowledgeCardPayload(title="概念", kind="concept",
            summary="核心结论", details="原文知识与适用条件。", source_ids=[source.source_id for source in sources])],
            excluded_sources=[{"source_id": sources[0].source_id, "reason": "已使用但又宣称排除"}])
        self.assertEqual(_coverage_error(payload, sources), "知识卡不能同时使用和排除同一来源")

    def test_duplicate_excluded_source_receipts_are_rejected(self):
        sources = _transcript_sources(self.transcript)
        payload = KnowledgeCardCollectionPayload(cards=[KnowledgeCardPayload(title="概念", kind="concept",
            summary="核心结论", details="原文知识与适用条件。", source_ids=[source.source_id for source in sources[:-1]])],
            excluded_sources=[{"source_id": sources[-1].source_id, "reason": "具体非教学内容原因"}] * 2)
        self.assertEqual(_coverage_error(payload, sources), "知识卡重复排除了同一来源")

    def test_unique_exclusion_and_shared_card_sources_keep_valid_coverage(self):
        sources = _transcript_sources(self.transcript)
        identifiers = [source.source_id for source in sources[:-1]]
        payload = KnowledgeCardCollectionPayload(cards=[KnowledgeCardPayload(title=title, kind="concept",
            summary="核心结论", details="原文支持两个不同的知识点。", source_ids=identifiers) for title in ("概念", "步骤")],
            excluded_sources=[{"source_id": sources[-1].source_id, "reason": "来源只有非教学结束语，具体理由"}])
        self.assertIsNone(_coverage_error(payload, sources))

    async def test_conflicting_or_duplicate_exclusions_never_save_existing_cards(self):
        for behavior in ("used-and-excluded", "duplicate-excluded"):
            gateway = _Gateway()
            gateway.behavior = behavior
            workspace = Mock()
            workspace.get_video_summary.return_value = SimpleNamespace(title=self.transcript.title)
            workspace.get_video_transcript.return_value = self.transcript
            runner = GenerateVideoKnowledgeCards(workspace, self.generator(gateway))
            with self.subTest(behavior=behavior):
                with self.assertRaises(UserVisibleError) as caught:
                    await runner.arun("series", "video")
                self.assertEqual(caught.exception.code, "knowledge_cards_source_coverage_invalid")
                self.assertEqual(len(gateway.calls), 2)
                workspace.save_video_knowledge_cards.assert_not_called()

    async def test_missing_transcript_and_invalid_windows_never_call_model(self):
        for window, reserve, transcript in ((1000, 1000, self.transcript), (500, 100, self.transcript),
                (10000, 2000, replace(self.transcript, segments=[]))):
            gateway = _Gateway()
            with self.subTest(window=window), self.assertRaises(UserVisibleError):
                await self.generator(gateway, window, reserve).arun(**{**self.arguments(), "transcript": transcript})
            self.assertFalse(gateway.calls)

    async def test_cancellation_between_batches_starts_no_more_calls(self):
        gateway = _Gateway()
        gateway.after_call = lambda: asyncio.current_task().cancel()
        with self.assertRaises(asyncio.CancelledError):
            await self.generator(gateway).arun(**self.arguments())
        self.assertEqual(len(gateway.calls), 1)

    async def test_every_unique_visual_image_is_read_once_without_downscaling(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".cache" / "tmp") as temporary:
            paths = []
            for index in range(3):
                path = Path(temporary) / f"frame-{index}.jpg"
                Image.new("RGB", (720, 1280), (index * 50, 10, 10)).save(path)
                paths.append(path)
            gateway = _Gateway()
            await self.generator(gateway, window=14000, reserve=4000).arun(**self.arguments(), visual_frame_paths=[*paths, paths[0]])
            visual = [messages for messages, model in gateway.calls if model is KnowledgeCardVisualPayload]
            self.assertEqual(sum(len([part for part in messages[0]["content"] if part["type"] == "image_url"]) for messages in visual), 3)
            submitted = [base64.b64decode(part["image_url"]["url"].split(",", 1)[1]) for messages in visual
                for part in messages[0]["content"] if part["type"] == "image_url"]
            self.assertEqual(submitted, [path.read_bytes() for path in paths])
            text_calls = [messages[0]["content"] for messages, model in gateway.calls if model is KnowledgeCardCollectionPayload]
            self.assertTrue(all(isinstance(prompt, str) for prompt in text_calls))
            for index in range(1, 4):
                self.assertIn(f"image-{index}完整步骤和反例", "".join(text_calls))
            gateway.behavior = "missing-image"
            with self.assertRaises(UserVisibleError):
                await self.generator(gateway, window=14000, reserve=4000).arun(**self.arguments(), visual_frame_paths=paths)

    async def test_short_fine_mode_combines_original_and_image_in_one_call(self):
        with tempfile.TemporaryDirectory(dir=ROOT / ".cache" / "tmp") as temporary:
            path = Path(temporary) / "frame.jpg"
            Image.new("RGB", (720, 1280)).save(path)
            gateway = _Gateway()
            result = await self.generator(gateway, window=16000, reserve=4000).arun(**self.arguments(), visual_frame_paths=[path])
            self.assertEqual(len(gateway.calls), 1)
            self.assertIs(gateway.calls[0][1], KnowledgeCardCollectionPayload)
            content = gateway.calls[0][0][0]["content"]
            self.assertEqual(sum(part["type"] == "image_url" for part in content), 1)
            for segment in self.transcript.segments:
                self.assertIn(segment.text, content[0]["text"])
            self.assertTrue(any("画面识别依据" in card.details for card in result))

    async def test_evidence_mode_reuses_full_evidence_with_no_visual_call(self):
        gateway = _Gateway()
        evidence = "[12.500s] 完整视觉公式与推导过程"
        cards = await self.generator(gateway).arun(**self.arguments(), visual_evidence_text=evidence)
        self.assertEqual(len(gateway.calls), 1)
        self.assertIs(gateway.calls[0][1], KnowledgeCardCollectionPayload)
        self.assertIn(evidence, gateway.calls[0][0][0]["content"])
        self.assertTrue(any(evidence in card.details for card in cards))

    def test_citations_reject_stale_changed_or_invented_sources(self):
        marker = knowledge_card_source_id(1, self.transcript.segments[0])
        details = f"[依据](#citation-{marker})"
        self.assertEqual(len(knowledge_card_citations(details, self.transcript)), 1)
        changed = replace(self.transcript, segments=[replace(self.transcript.segments[0], text="改变后的原文"), *self.transcript.segments[1:]])
        self.assertEqual(knowledge_card_citations(details, changed), [])
        self.assertEqual(knowledge_card_citations(details.replace("kc-source-1", "kc-source-99"), self.transcript), [])
        self.assertEqual(knowledge_card_citations(details, None), [])
        self.assertEqual(knowledge_card_source_id(1, TranscriptSegmentDTO(0, 1, "text")), knowledge_card_source_id(1, TranscriptSegmentDTO(0.0, 1.0, "text")))

    def test_short_segments_are_grouped_losslessly_and_every_inner_segment_is_fingerprinted(self):
        segments = [TranscriptSegmentDTO(index, index + 1, f"第{index}句完整内容") for index in range(180)]
        transcript = replace(self.transcript, segments=segments)
        sources = _transcript_sources(transcript)
        self.assertEqual(len(sources), 3)
        self.assertEqual("\n".join(source.text for source in sources), "\n".join(segment.text for segment in segments))
        details = f"[依据](#citation-{sources[0].reference_id})"
        citations = knowledge_card_citations(details, transcript)
        self.assertEqual(citations[0].slots[0].start_seconds, 0)
        self.assertEqual(citations[0].slots[0].end_seconds, 60)
        self.assertEqual(citations[0].slots[1].text, "\n".join(segment.text for segment in segments[:60]))
        changed = replace(transcript, segments=[*segments[:20], replace(segments[20], text="改变内部原文"), *segments[21:]])
        self.assertEqual(knowledge_card_citations(details, changed), [])

    def test_unsplit_sources_keep_exact_ids_without_unnecessary_piece_suffix(self):
        sources = _transcript_sources(self.transcript)
        batches = self.generator(_Gateway())._source_batches(self.transcript.title, sources)
        self.assertEqual([source.source_id for batch in batches for source in batch], [source.source_id for source in sources])
        gateway = _Gateway()
        self.generator(gateway).run(**self.arguments())
        self.assertEqual(len(gateway.calls), 1)
        prompt = gateway.calls[0][0][0]["content"]
        self.assertIn("transcript 仅表示口述原文", prompt)
        self.assertIn("禁止标成‘画面事实’", prompt)
        self.assertIn("真实换行", prompt)

    def test_prompt_distinguishes_confirmed_evidence_from_numeric_guesses_and_generalizations(self):
        gateway = _Gateway()
        self.generator(gateway).run(**self.arguments())
        prompt = gateway.calls[0][0][0]["content"]
        self.assertIn("不得凭常识补齐数字", prompt)
        self.assertIn("讲者的概括", prompt)
        self.assertIn("本次演示证实的范围", prompt)
        self.assertIn("保留双方角色、方向、配置和前提", prompt)
        self.assertIn("未演示的反向组合或其他条件不得写成已证实规则", prompt)
        self.assertIn("不得拼接成看似完整、可复制执行的命令或代码", prompt)

    def test_card_line_array_contract_preserves_blank_lines_indentation_code_and_math(self):
        lines = ["### 原理", "", "完整论证与条件。", "", "```python", "    value = source[0]", "", "    return value", "```",
            "", "$$", r"P = 1 - (1-p)^n", "$$", "", "- 验证步骤", "", ""]
        fields = dict(title="知识点", kind="method", summary="核心结论", source_ids=["transcript-1-to-2"])
        payload = KnowledgeCardPayload(**fields, details=lines)
        self.assertEqual(payload.details, "\n".join(lines))
        self.assertEqual(KnowledgeCardPayload(**fields, details=payload.details).details, payload.details)
        schema = KnowledgeCardPayload.model_json_schema()["properties"]["details"]
        self.assertEqual(schema["type"], "array")
        self.assertEqual(schema["items"]["type"], "string")
        self.assertEqual(schema["minItems"], 1)
        self.assertNotIn("minLength", schema)
        self.assertNotIn("maxItems", schema)

    def test_card_line_array_rejects_invalid_items_without_lossy_coercion(self):
        fields = dict(title="知识点", kind="method", summary="核心结论", source_ids=["transcript-1-to-2"])
        for details in ([], ["", " "], ["正文", 12], ["正文", None], ["正文", ["嵌套"]], {"text": "正文"}, None, True, 1):
            with self.subTest(details=details), self.assertRaises(ValidationError):
                KnowledgeCardPayload(**fields, details=details)

    def test_existing_card_storage_contract_and_api_are_backward_compatible(self):
        card = KnowledgeCardDTO("old", "旧卡片", "concept", "摘要", "普通纯文本", [], [], [])
        response = VideoKnowledgeCardsResponse.from_model(VideoKnowledgeCardsDTO("series", "video", "课程", [card]), self.transcript)
        self.assertEqual(response.cards[0].details, "普通纯文本")
        self.assertEqual(response.cards[0].citations, [])

    def test_mode_filter_preserves_text_evidence_or_frames_as_configured(self):
        configured = ConfiguredKnowledgeCardGenerator(ROOT)
        for mode in ("none", "evidence", "frames"):
            settings = SimpleNamespace(generation=SimpleNamespace(cards_visual_input=mode))
            with patch("backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator.load_effective_settings", return_value=settings):
                arguments = configured._arguments(**self.arguments(), visual_evidence_text="真实画面证据", visual_frame_paths=[Path("D:/frame.jpg")])
            self.assertEqual(arguments["visual_evidence_text"], "真实画面证据" if mode == "evidence" else "")
            self.assertEqual(arguments["visual_frame_paths"], [Path("D:/frame.jpg")] if mode == "frames" else None)
            self.assertIs(arguments["transcript"], self.transcript)
        with patch("backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator.load_effective_settings", side_effect=AssertionError("Settings re-read")):
            arguments = configured._arguments(**self.arguments(), visual_frame_paths=[Path("D:/frame.jpg")], visual_mode="frames")
        self.assertEqual(arguments["visual_frame_paths"], [Path("D:/frame.jpg")])

    def test_usecase_passes_full_transcript_not_summary_and_does_not_overwrite_on_failure(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="课程", summary={"summary": "short"})
        workspace.get_video_transcript.return_value = self.transcript
        workspace.get_video_ai_summary_visual_evidence.return_value = VideoAiSummaryVisualEvidenceDTO("series", "video", [AiSummaryVisualEvidenceDTO(20, "画面事实")])
        generator = Mock()
        generator.run.return_value = [KnowledgeCardDTO("test", "测试", "concept", "简介", "详情", [], [], [])]
        GenerateVideoKnowledgeCards(workspace, generator, visual_input="evidence").run("series", "video")
        self.assertIs(generator.run.call_args.kwargs["transcript"], self.transcript)
        self.assertNotIn("summary_data", generator.run.call_args.kwargs)
        self.assertIn("[20.000s]", generator.run.call_args.kwargs["visual_evidence_text"])
        workspace.save_video_knowledge_cards.reset_mock()
        workspace.get_video_transcript.return_value = None
        with self.assertRaises(UserVisibleError):
            GenerateVideoKnowledgeCards(workspace, generator).run("series", "video")
        workspace.save_video_knowledge_cards.assert_not_called()

    def test_fine_mode_uses_the_selected_pool_size_and_never_silently_omits_frames(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="课程", summary={})
        workspace.get_video_transcript.return_value = self.transcript
        workspace.get_video_ai_summary_visual_evidence.return_value = None
        workspace.get_video_source.return_value = SimpleNamespace(source_path=Path("D:/video.mp4"), output_dir=Path("D:/course"))
        paths = [Path(f"D:/grid-{index}.jpg") for index in range(20)]
        builder = Mock(return_value=SimpleNamespace(image_paths=paths))
        generator = Mock()
        GenerateVideoKnowledgeCards(workspace, generator, visual_input="frames", max_visual_input_images=20, frame_pool_builder=builder).run("series", "video")
        self.assertEqual(builder.call_args.kwargs["max_input_images"], 20)
        self.assertEqual(generator.run.call_args.kwargs["visual_frame_paths"], paths)
        builder.return_value = SimpleNamespace(image_paths=[])
        with self.assertRaises(UserVisibleError):
            GenerateVideoKnowledgeCards(workspace, generator, visual_input="frames", max_visual_input_images=20, frame_pool_builder=builder).run("series", "video")

    def test_standard_mode_without_saved_evidence_preserves_existing_cards(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="课程", summary={})
        workspace.get_video_transcript.return_value = self.transcript
        generator = Mock()
        for evidence in (None, VideoAiSummaryVisualEvidenceDTO("series", "video", []),
                VideoAiSummaryVisualEvidenceDTO("series", "video", [AiSummaryVisualEvidenceDTO(20, " ")])):
            workspace.get_video_ai_summary_visual_evidence.return_value = evidence
            with self.subTest(evidence=evidence), self.assertRaisesRegex(UserVisibleError, "标准模式需要已保存的画面证据"):
                GenerateVideoKnowledgeCards(workspace, generator, visual_input="evidence").run("series", "video")
        generator.run.assert_not_called()
        workspace.save_video_knowledge_cards.assert_not_called()

    def test_usecase_reads_visual_policy_for_each_run_and_retains_that_snapshot(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="课程", summary={})
        workspace.get_video_transcript.return_value = self.transcript
        workspace.get_video_ai_summary_visual_evidence.return_value = None
        workspace.get_video_source.return_value = SimpleNamespace(source_path=Path("D:/video.mp4"), output_dir=Path("D:/course"))
        settings = {"mode": "none", "limit": 10}
        policy = Mock(side_effect=lambda: (settings["mode"], settings["limit"]))
        paths = [Path("D:/frame.jpg")]
        def build(**kwargs):
            self.assertEqual(kwargs["max_input_images"], 20)
            settings["mode"] = "none"
            return SimpleNamespace(image_paths=paths)
        builder = Mock(side_effect=build)
        generator = Mock()
        usecase = GenerateVideoKnowledgeCards(workspace, generator, visual_settings_policy=policy, frame_pool_builder=builder)
        usecase.run("series", "video")
        self.assertEqual(generator.run.call_args.kwargs["visual_mode"], "none")
        builder.assert_not_called()
        settings.update(mode="frames", limit=20)
        usecase.run("series", "video")
        self.assertEqual(generator.run.call_args.kwargs["visual_mode"], "frames")
        self.assertEqual(generator.run.call_args.kwargs["visual_frame_paths"], paths)
        self.assertEqual(policy.call_count, 2)


if __name__ == "__main__":
    unittest.main()
