import asyncio
import base64
from dataclasses import replace
from io import BytesIO
import json
import math
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image
from pydantic import ValidationError

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload, AiNoteVisualPayload, LiteLLMNoteGenerator, _image_token_estimate,
    _note_request_tokens, _to_generated_note, _frame_times, _NoteSource, _note_part_result,
    ConfiguredNoteGenerator, _merge_note_parts,
    MODEL_INPUT_MAX_IMAGES_PER_REQUEST, MODEL_INPUT_MAX_ESTIMATED_TOKENS_PER_REQUEST,
    MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST, MODEL_INPUT_MAX_BASE64_BYTES_PER_REQUEST,
    MODEL_INPUT_MAX_SERIALIZED_BYTES_PER_REQUEST, _note_request_serialized_bytes,
)
from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt, build_ai_note_visual_prompt
from backend.video_summary.library.models import VideoTranscriptDTO, TranscriptSegmentDTO, VideoAiNoteVisualContextDTO, VideoVisualInputFrameDTO
from backend.video_summary.library.usecases.ai_summary import _build_frame_pool_context
from backend.video_summary.library.note_images import parse_note_image_markers
from backend.video_summary.library.usecases.ai_notes import constrain_ai_note_image_markers


ROOT = Path(__file__).resolve().parents[1]


def _visual_request_metrics(messages):
    urls = [part["image_url"]["url"] for part in messages[0]["content"] if part.get("type") == "image_url"]
    encoded = [url.split(",", 1)[1] for url in urls]
    decoded = [base64.b64decode(value, validate=True) for value in encoded]
    return SimpleNamespace(
        images=len(urls),
        jpeg_bytes=sum(len(value) for value in decoded),
        base64_bytes=sum(len(value.encode("ascii")) for value in encoded),
        serialized_bytes=_note_request_serialized_bytes(messages, AiNoteVisualPayload),
        decoded=decoded,
    )


def _image_dimension_token_estimate(size):
    width, height = size
    return max(
        4096,
        math.ceil(width / 32) * math.ceil(height / 32) * 2,
        85 + 170 * math.ceil(width / 512) * math.ceil(height / 512),
    )


class _Gateway:
    cache_identity = None

    def __init__(self):
        self.calls = []
        self.visual_behavior = "facts"
        self.after_call = None
        self.failure_at = None
        self.include_images = False

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((messages, response_model))
        if self.failure_at == len(self.calls):
            raise TimeoutError("simulated model failure")
        content = messages[0]["content"]
        prompt = content[0]["text"] if isinstance(content, list) else content
        if response_model is AiNoteVisualPayload:
            images = []
            for image_id, times in re.findall(r"(image-\d+): 允许时间 ([\d., ]+)", prompt):
                timestamp = float(times.split(",")[0])
                images.append({"image_id": image_id, "facts": [] if self.visual_behavior == "empty" else [
                    {"timestamp_seconds": timestamp + (0.5 if self.visual_behavior == "bad-time" else 0), "text": f"该图独有完整公式和反例 {image_id}"}],
                    "uncertainty": (
                        "该图片文字无法确认"
                        if self.visual_behavior == "empty"
                        else "部分通用小字无法确认"
                        if self.visual_behavior == "facts-with-uncertainty"
                        else ""
                    )})
            if self.visual_behavior == "missing":
                images.pop()
            result = AiNoteVisualPayload.model_validate({"images": images})
        else:
            sources = re.findall(r"<source source_id=(\S+) source_type=(\S+) start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", prompt)
            eligible = [source for source in sources if source[1] in {"transcript", "visual"}]
            if eligible:
                source = eligible[0]
                result = AiSummaryPayload(markdown=f"# 本片标题\n完整保留片段{len(self.calls)}\n反例和推导 [7]\n`字面数字 [2]`\n`arr[7]` $A[7]$\n```python\nx=arr[7]\n```",
                    citations=[{"citation_id": 7, "source_id": source[0], "source_type": source[1], "timestamp_seconds": float(source[2])}])
                if self.include_images:
                    result.markdown += f"\n[[IMG:{source[2]}]]"
            else:
                result = AiSummaryPayload(markdown="# 原单次标题\n完整正文 [1]", citations=[{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 0}])
        if self.after_call is not None:
            self.after_call()
        return result

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class _NoteTestSetup:
    def setUp(self):
        self.transcript = VideoTranscriptDTO("series", "video", "完整课程", 300, [TranscriptSegmentDTO(0, 300, "原始内容")])
        self.arguments = dict(transcript=self.transcript, summary=None, visual_context=VideoAiNoteVisualContextDTO(frames=[]),
            template="detailed", multimodal_enabled=False, note_visual_mode="off", note_max_images=10, note_image_min_gap_seconds=5)

    def generator(self, gateway, window=6000, reserve=1000):
        return LiteLLMNoteGenerator(gateway, context_window_tokens=window, reserved_output_tokens=reserve)


class NoteContextBudgetTests(_NoteTestSetup, unittest.IsolatedAsyncioTestCase):
    def test_unsplit_source_batches_preserve_exact_ids_for_every_source_type(self):
        sources = [
            _NoteSource("transcript-1", "transcript", 0, 10, "  首段原文\n末行  ", 1),
            _NoteSource("image-1-fact-1", "visual", 5, 5, "画面事实", 2),
            _NoteSource("reference-1", "reference", 0, 0, "已有参考大纲", 3),
            _NoteSource("prior-visual-context", "reference", 0, 0, "历史视觉核验记录", 4),
        ]
        batches = self.generator(_Gateway(), window=100000, reserve=20000)._source_batches(
            self.transcript.title, "detailed", sources, note_visual_mode="off", note_max_images=0)
        self.assertEqual([source for batch in batches for source in batch], sources)

    def test_only_truly_split_sources_gain_piece_ids_without_losing_tail_or_times(self):
        original = "  起始\n" + "完整推导English🙂反例\n" * 180 + "\n最后条件保留  \t"
        sources = [
            _NoteSource("transcript-1", "transcript", 0, 10, "短前文", 1),
            _NoteSource("transcript-2", "transcript", 10, 280, original, 2),
            _NoteSource("transcript-3", "transcript", 280, 300, "短尾文  ", 3),
        ]
        batches = self.generator(_Gateway())._source_batches(
            self.transcript.title, "detailed", sources, note_visual_mode="off", note_max_images=0)
        flattened = [source for batch in batches for source in batch]
        pieces = flattened[1:-1]
        self.assertEqual(flattened[0], sources[0])
        self.assertEqual(flattened[-1], sources[-1])
        self.assertGreater(len(pieces), 1)
        self.assertEqual([source.source_id for source in pieces], [f"transcript-2-piece-{index}" for index in range(1, len(pieces) + 1)])
        self.assertEqual("".join(source.text for source in pieces), original)
        self.assertTrue(all((source.start, source.end, source.order) == (10, 280, 2) for source in pieces))
        payload = AiSummaryPayload(markdown=["# 本片", "精确分片 [1]", "原ID不能代替分片 [2]", "其他分片不能代替 [3]"],
            citations=[{"citation_id": index, "source_id": source_id, "source_type": "transcript", "timestamp_seconds": 10}
                for index, source_id in enumerate((pieces[0].source_id, sources[1].source_id, pieces[1].source_id), 1)])
        markdown, citations = _note_part_result(payload, [pieces[0]], self.transcript)
        self.assertEqual([citation.id for citation in citations], ["1"])
        self.assertEqual(citations[0].slots[1].text, pieces[0].text)
        self.assertNotIn("[2]", markdown)
        self.assertNotIn("[3]", markdown)

    def test_unsplit_same_timestamp_citations_use_exact_ids_without_suffix_aliases(self):
        sources = [
            _NoteSource("transcript-1", "transcript", 10, 20, "同时间第一条原文", 1),
            _NoteSource("transcript-2", "transcript", 10, 20, "同时间第二条原文", 2),
            _NoteSource("image-1-fact-1", "visual", 10, 10, "同时间画面事实", 3),
        ]
        batches = self.generator(_Gateway(), window=100000, reserve=20000)._source_batches(
            self.transcript.title, "detailed", sources, note_visual_mode="off", note_max_images=0)
        payload = AiSummaryPayload(markdown=["# 本片", "第一条 [1]", "第二条 [2]", "画面 [3]", "错误后缀 [4]", "不存在的来源 [5]"],
            citations=[{"citation_id": index, "source_id": source.source_id, "source_type": source.source_type, "timestamp_seconds": 10}
                for index, source in enumerate(sources, 1)] + [
                {"citation_id": 4, "source_id": "transcript-1-piece-1", "source_type": "transcript", "timestamp_seconds": 10},
                {"citation_id": 5, "source_id": "transcript-999", "source_type": "transcript", "timestamp_seconds": 10},
            ])
        markdown, citations = _note_part_result(payload, batches[0], self.transcript)
        self.assertEqual([citation.slots[0].text for citation in citations], [source.text for source in sources])
        self.assertEqual([citation.id for citation in citations], ["1", "2", "3"])
        self.assertNotIn("[4]", markdown)
        self.assertNotIn("[5]", markdown)

    async def test_long_workflow_keeps_unsplit_ids_and_complete_source_tail(self):
        gateway = _Gateway()
        segments = [TranscriptSegmentDTO(index * 20, (index + 1) * 20,
            f"独立来源{index + 1}\n" + "完整操作步骤与反例" * 15 + "\n末尾条件  ") for index in range(12)]
        result = await self.generator(gateway, window=8000, reserve=1200).arun_ai_summary(**{**self.arguments,
            "transcript": replace(self.transcript, segments=segments)})
        seen = [source for messages, model in gateway.calls for source in re.findall(
            r"<source source_id=(\S+) source_type=transcript start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", messages[0]["content"])]
        self.assertGreater(len(gateway.calls), 1)
        self.assertEqual([source[0] for source in seen], [f"transcript-{index}" for index in range(1, 13)])
        self.assertEqual([source[3] for source in seen], [segment.text for segment in segments])
        self.assertEqual(len(result.citations), len(gateway.calls))

    async def test_short_input_keeps_single_original_request_and_output(self):
        gateway = _Gateway()
        result = await self.generator(gateway).arun_ai_summary(**self.arguments)
        self.assertEqual(len(gateway.calls), 1)
        prompt = gateway.calls[0][0][0]["content"]
        self.assertIn("[0.000-300.000] 原始内容", prompt)
        self.assertNotIn("<source", prompt)
        self.assertEqual(result.content, "# 原单次标题\n完整正文 [1]")
        self.assertEqual(result.citations[0].slots[1].text, "原始内容")

    async def test_long_single_subtitle_keeps_all_characters_and_original_times(self):
        gateway = _Gateway()
        original = "  开始\n" + "完整推导English🙂反例 " * 2200 + "\n最后条件  "
        arguments = {**self.arguments, "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, original)])}
        result = await self.generator(gateway).arun_ai_summary(**arguments)
        parts = []
        for messages, model in gateway.calls:
            self.assertIs(model, AiSummaryPayload)
            prompt = messages[0]["content"]
            sources = re.findall(r"<source source_id=(\S+) source_type=transcript start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", prompt)
            for source_id, start, end, text in sources:
                self.assertEqual((start, end), ("0.000", "300.000"))
                parts.append(text)
        self.assertGreater(len(parts), 1)
        self.assertEqual("".join(parts), original)
        self.assertEqual(len(result.citations), len(gateway.calls))
        ids = {citation.id for citation in result.citations}
        reserved_literals = {2, 7}
        expected_ids = {
            str(identifier)
            for identifier in range(1, len(gateway.calls) + len(reserved_literals) + 1)
            if identifier not in reserved_literals
        }
        self.assertEqual(
            ids,
            expected_ids,
        )
        self.assertEqual(result.content.count("`字面数字 [2]`"), len(gateway.calls))
        self.assertEqual(result.content.count("`arr[7]` $A[7]$"), len(gateway.calls))
        self.assertEqual(result.content.count("x=arr[7]"), len(gateway.calls))
        self.assertEqual([citation.slots[1].text for citation in result.citations], parts)

    async def test_same_timestamp_distinct_subtitles_use_source_ids_not_nearest_match(self):
        gateway = _Gateway()
        segments = [TranscriptSegmentDTO(0, 300, f"独立源{index}" + "知识点" * 1800) for index in range(3)]
        result = await self.generator(gateway).arun_ai_summary(**{**self.arguments, "transcript": replace(self.transcript, segments=segments)})
        quotes = "".join(citation.slots[1].text for citation in result.citations)
        self.assertIn("独立源0", quotes)
        self.assertIn("独立源1", quotes)
        self.assertIn("独立源2", quotes)

    async def test_invalid_window_or_huge_instruction_fails_without_calls(self):
        for window, reserve, title in ((1000, 1000, "课程"), (3000, 1000, "标题" * 3000)):
            gateway = _Gateway()
            with self.subTest(window=window), self.assertRaises(UserVisibleError):
                await self.generator(gateway, window, reserve).arun_ai_summary(**{**self.arguments, "transcript": replace(self.transcript, title=title)})
            self.assertFalse(gateway.calls)

    async def test_cancel_between_parts_does_not_start_or_publish_later_parts(self):
        gateway = _Gateway()
        gateway.after_call = lambda: asyncio.current_task().cancel()
        arguments = {**self.arguments, "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "全部字幕" * 5000)])}
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.store_checkpoint") as store:
            task = asyncio.create_task(self.generator(gateway).arun_ai_summary(**arguments))
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(len(gateway.calls), 1)
        store.assert_not_called()

    def test_sync_and_async_share_same_long_request_workflow(self):
        gateway = _Gateway()
        result = self.generator(gateway).run_ai_summary(**{**self.arguments, "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "全文" * 5000)])})
        self.assertGreater(len(gateway.calls), 1)
        self.assertIn("完整保留片段", result.content)

    def test_short_citation_cleanup_does_not_rewrite_code_math_links_or_protected_literals(self):
        markdown = "# 标题\n事实 [7]\n`未声明 [2]`\n`arr[7]` $A[7]$\n[7](https://example.invalid)\n```python\nx=arr[7]\n```"
        payload = AiSummaryPayload(markdown=markdown, citations=[{"citation_id": 7, "source_type": "transcript", "timestamp_seconds": 0}])
        note = _to_generated_note(payload=payload, transcript=self.transcript, allowed_timestamps=(), note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)
        self.assertEqual(note.content, markdown)
        self.assertEqual(note.citations[0].id, "7")

    def test_runtime_validator_checks_retry_messages_without_billing_or_base64_token_count(self):
        generator = self.generator(_Gateway())
        with self.assertRaises(UserVisibleError):
            generator._request_validator(())([{"role": "user", "content": "超长修复" * 4000}], AiSummaryPayload)
        messages = [{"role": "user", "content": [{"type": "text", "text": "image"}, {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + "A" * 1000000}}]}]
        tokens = _note_request_tokens(messages, AiSummaryPayload, (4096,))
        self.assertLess(tokens, 6000)

    async def test_later_failure_returns_no_partial_document_or_checkpoint(self):
        gateway = _Gateway()
        gateway.failure_at = 2
        arguments = {**self.arguments, "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "全文" * 5000)])}
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.store_checkpoint") as store:
            with self.assertRaises(TimeoutError):
                await self.generator(gateway).arun_ai_summary(**arguments)
        self.assertEqual(len(gateway.calls), 2)
        store.assert_not_called()

    async def test_disabled_multimodal_does_not_read_or_leak_any_visual_context(self):
        gateway = _Gateway()
        frame = VideoVisualInputFrameDTO("visual-frame-pool", 0, "not-read.jpg", Path("D:/not-read.jpg"))
        context = VideoAiNoteVisualContextDTO(frames=[frame], evidence_text="不该进入纯文字请求的画面", evidence_timestamps=(0,))
        arguments = {**self.arguments, "visual_context": context,
            "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "全文" * 5000)])}
        result = await self.generator(gateway).arun_ai_summary(**arguments)
        self.assertTrue(all(model is AiSummaryPayload for messages, model in gateway.calls))
        self.assertNotIn(context.evidence_text, "\n".join(messages[0]["content"] for messages, model in gateway.calls))
        self.assertFalse(result.visual_evidence)

    def test_part_visual_source_id_resolves_precise_text_and_bad_sources_are_removed(self):
        sources = [_NoteSource("image-1-fact-1", "visual", 10.25, 10.25, "第一条画面事实", 1),
            _NoteSource("image-1-fact-2", "visual", 10.25, 10.25, "同帧第二条独立事实", 2)]
        payload = AiSummaryPayload(markdown="# 本片\n有效证据 [3]\n跨片捏造 [4]\n普通数字 `[8]`",
            citations=[{"citation_id": 3, "source_id": "image-1-fact-2", "source_type": "visual", "timestamp_seconds": 10.25},
                {"citation_id": 4, "source_id": "other-batch-source", "source_type": "visual", "timestamp_seconds": 10.25}])
        markdown, citations = _note_part_result(payload, sources, self.transcript)
        self.assertIn("[3]", markdown)
        self.assertNotIn("[4]", markdown)
        self.assertIn("`[8]`", markdown)
        self.assertEqual(citations[0].slots[0].text, sources[1].text)
        with self.assertRaises(UserVisibleError) as caught:
            _note_part_result(
                payload.model_copy(update={"markdown": payload.markdown.replace("`[8]`", "[8]")}),
                sources,
                self.transcript,
            )
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

    def test_checkpoint_identity_includes_window_and_full_frame_mapping(self):
        gateway = _Gateway()
        gateway.cache_identity = "fake-model"
        generator = self.generator(gateway)
        first = generator._checkpoint_identity(self.arguments)
        generator._context_window_tokens = 8000
        self.assertNotEqual(first, generator._checkpoint_identity(self.arguments))
        frame = VideoVisualInputFrameDTO("visual-frame-pool", 0, "fake.jpg", Path("D:/fake.jpg"), (0, 10))
        arguments = {**self.arguments, "visual_context": VideoAiNoteVisualContextDTO(frames=[frame])}
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.file_digest", return_value="fake-digest"):
            before = generator._checkpoint_identity(arguments)
            arguments["visual_context"] = replace(arguments["visual_context"], frames=[replace(frame, evidence_timestamps=(0, 20))])
            self.assertNotEqual(before, generator._checkpoint_identity(arguments))

    def test_configured_generator_passes_effective_context_settings(self):
        settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=12000, reserved_output_tokens=2345))
        configured = ConfiguredNoteGenerator(ROOT)
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.ensure_settings_file"), \
                patch("backend.video_summary.infrastructure.llm.litellm_note_generator.Path.read_text", return_value="mock-settings"), \
                patch("backend.video_summary.infrastructure.llm.litellm_note_generator.load_effective_settings", return_value=settings), \
                patch("backend.video_summary.infrastructure.llm.litellm_note_generator.build_litellm_completion_gateway", return_value=_Gateway()):
            generator = configured._get_generator()
        self.assertEqual(generator._context_window_tokens, 12000)
        self.assertEqual(generator._reserved_output_tokens, 2345)

    def test_part_only_keeps_real_source_screenshot_times(self):
        source = _NoteSource("transcript-1", "transcript", 10, 20, "原文", 1)
        payload = AiSummaryPayload(markdown="# 标题\n[[IMG:10]]\n[[IMG:11]]\n[[IMG:999]]")
        markdown, _ = _note_part_result(payload, [source], self.transcript)
        self.assertIn("[[IMG:10]]", markdown)
        self.assertNotIn("[[IMG:11]]", markdown)
        self.assertNotIn("[[IMG:999]]", markdown)

    def test_merge_reserves_literal_ids_and_preserves_natural_part_title(self):
        source = _NoteSource("transcript-1", "transcript", 10, 20, "原文", 1)
        payload = AiSummaryPayload(markdown="# 完整本部分标题\n真实来源 [9]",
            citations=[{"citation_id": 9, "source_id": source.source_id, "source_type": "transcript", "timestamp_seconds": 10}])
        part = _note_part_result(payload, [source], self.transcript)
        result = _merge_note_parts("原始标题 [1]", [part], [], ["画面标签 [2]"], note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)
        self.assertEqual(result.citations[0].id, "3")
        self.assertIn("原始标题 [1]", result.content)
        self.assertIn("画面标签 [2]", result.content)
        self.assertIn("## 完整本部分标题", result.content)
        self.assertNotIn("材料第", result.content)
        self.assertIn("真实来源 [3]", result.content)

    def test_merged_parts_have_one_natural_heading_tree_without_processing_labels(self):
        source = _NoteSource("transcript-1", "transcript", 10, 20, "原文", 1)
        first = _note_part_result(
            AiSummaryPayload(markdown="# 训练与模型\n\n## 1. 线性拟合\n正文一"),
            [source],
            self.transcript,
        )
        second = _note_part_result(
            AiSummaryPayload(markdown="# 部署与验证\n\n## 2. 板端运行\n正文二"),
            [source],
            self.transcript,
        )
        result = _merge_note_parts(
            "原始标题",
            [first, second],
            [],
            [],
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=5,
        )
        self.assertEqual(
            [line for line in result.content.splitlines() if line.startswith("#")],
            [
                "# 原始标题",
                "## 训练与模型",
                "### 1. 线性拟合",
                "## 部署与验证",
                "### 2. 板端运行",
            ],
        )
        self.assertNotIn("材料第", result.content)

    def test_internal_part_title_is_removed_and_next_natural_heading_becomes_section(self):
        source = _NoteSource("transcript-1", "transcript", 10, 20, "原文", 1)
        payload = AiSummaryPayload(
            markdown=(
                "# 材料第 2/7 部分\n\n"
                "## 模型转换\n\n"
                "### 操作步骤\n\n"
                "```bash\n# 这不是标题\n```"
            )
        )
        part = _note_part_result(payload, [source], self.transcript)
        result = _merge_note_parts(
            "原始标题",
            [part],
            [],
            [],
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=5,
        )
        self.assertNotIn("材料第", result.content)
        self.assertIn("## 模型转换", result.content)
        self.assertIn("### 操作步骤", result.content)
        self.assertIn("# 这不是标题", result.content)

    def test_large_literal_numeric_bracket_never_crashes_global_merge(self):
        literal = "[" + "9" * 6000 + "]"
        result = _merge_note_parts("课程", [(literal, [])], [], [], note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)
        self.assertIn(literal, result.content)

    def test_whitespace_payload_and_heading_only_parts_cannot_be_published(self):
        with self.assertRaises(ValidationError):
            AiSummaryPayload(markdown=" \n\t ")
        payload = AiSummaryPayload(markdown="# 只有标题\n\n## 只有空章节")
        with self.assertRaises(UserVisibleError):
            _note_part_result(payload, [_NoteSource("t1", "transcript", 0, 1, "原文", 1)], self.transcript)

    async def test_empty_long_part_failure_does_not_checkpoint_or_continue(self):
        gateway = _Gateway()
        async def empty_part(messages, **kwargs):
            gateway.calls.append((messages, kwargs["response_model"]))
            return AiSummaryPayload(markdown="# 只有标题")
        gateway.acomplete_structured = empty_part
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.store_checkpoint") as store:
            with self.assertRaises(UserVisibleError):
                await self.generator(gateway).arun_ai_summary(**{**self.arguments,
                    "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "全文" * 5000)])})
        self.assertEqual(len(gateway.calls), 1)
        store.assert_not_called()

    async def test_heading_only_short_note_and_removed_images_cannot_be_published(self):
        for content in ("# 只有标题", "# 图片不能代替正文\n\n[[IMG:10]]"):
            with self.subTest(content=content):
                gateway = _Gateway()
                async def heading_only(messages, **kwargs):
                    gateway.calls.append((messages, kwargs["response_model"]))
                    return AiSummaryPayload(markdown=content)
                gateway.acomplete_structured = heading_only
                arguments = {**self.arguments, "note_visual_mode": "off",
                    "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 30, "完整原文")])}
                with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.store_checkpoint") as store:
                    with self.assertRaises(UserVisibleError):
                        await self.generator(gateway, window=100000).arun_ai_summary(**arguments)
                self.assertEqual(len(gateway.calls), 1)
                store.assert_not_called()

    def test_image_markers_in_code_math_links_are_not_filtered_or_materialized(self):
        protected = "`[[IMG:10]]`\n```text\n[[IMG:11]]\n```\n$[[IMG:12]]$\n[label](https://example.invalid/[[IMG:13]])"
        markdown = protected + "\n[[IMG:10]]\n[[IMG:11]]"
        markers = parse_note_image_markers(markdown)
        self.assertEqual([marker.seconds for marker in markers], [10, 11])
        self.assertEqual(constrain_ai_note_image_markers(protected, duration_seconds=300, enabled=False, max_images=0, min_gap_seconds=5), protected)
        payload = AiSummaryPayload(markdown=markdown)
        result, _ = _note_part_result(payload, [_NoteSource("t1", "transcript", 10, 20, "原文", 1)], self.transcript)
        self.assertTrue(result.startswith(protected))
        self.assertEqual([marker.seconds for marker in parse_note_image_markers(result)], [10])

    async def test_long_note_keeps_screenshot_preference_and_global_quota(self):
        gateway = _Gateway()
        gateway.include_images = True
        arguments = {**self.arguments, "note_visual_mode": "screenshots", "note_max_images": 1,
            "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(index * 30, (index + 1) * 30, "原文" * 2000) for index in range(4)])}
        result = await self.generator(gateway, window=8000, reserve=1200).arun_ai_summary(**arguments)
        self.assertEqual(result.content.count("[[IMG:"), 1)
        for messages, model in gateway.calls:
            self.assertIn("自动配图已启用", messages[0]["content"])
            self.assertNotIn("自动配图未启用", messages[0]["content"])


class NoteVisualBudgetTests(_NoteTestSetup, unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        super().setUp()
        temp = ROOT / ".cache" / "test-temp"
        temp.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temp, prefix="note-images-")
        self.addCleanup(self.directory.cleanup)
        self.frames = []
        for index in range(3):
            path = Path(self.directory.name) / f"grid-{index}.jpg"
            Image.new("RGB", (960, 540), "white").save(path)
            self.frames.append(VideoVisualInputFrameDTO("visual-frame-pool", index * 100, path.name, path, (index * 100, index * 100 + 10, index * 100 + 20)))
        self.context = VideoAiNoteVisualContextDTO(frames=self.frames,
            evidence_timestamps=tuple(time for frame in self.frames for time in frame.evidence_timestamps))

    async def test_every_image_is_read_once_with_own_timestamps_then_all_facts_are_sent(self):
        gateway = _Gateway()
        arguments = {**self.arguments, "multimodal_enabled": True, "visual_context": self.context,
            "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "原始推导" * 3000)])}
        result = await self.generator(gateway, window=8000).arun_ai_summary(**arguments)
        image_calls = [messages for messages, model in gateway.calls if model is AiNoteVisualPayload]
        self.assertEqual(len(image_calls), 3)
        self.assertEqual([_visual_request_metrics(messages).images for messages in image_calls], [1, 1, 1])
        self.assertEqual(sum(len(messages[0]["content"]) - 1 for messages in image_calls), 3)
        for messages in image_calls:
            metrics = _visual_request_metrics(messages)
            self.assertLessEqual(metrics.images, MODEL_INPUT_MAX_IMAGES_PER_REQUEST)
            self.assertLessEqual(metrics.jpeg_bytes, MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST)
            self.assertLessEqual(metrics.base64_bytes, MODEL_INPUT_MAX_BASE64_BYTES_PER_REQUEST)
            self.assertLessEqual(metrics.serialized_bytes, MODEL_INPUT_MAX_SERIALIZED_BYTES_PER_REQUEST)
        for index, messages in enumerate(image_calls):
            prompt = messages[0]["content"][0]["text"]
            self.assertIn(f"image-{index + 1}:", prompt)
            for other in range(3):
                if other != index:
                    self.assertNotIn(f"image-{other + 1}:", prompt)
        text_prompts = "\n".join(messages[0]["content"] for messages, model in gateway.calls if model is AiSummaryPayload)
        for index in range(3):
            self.assertIn(f"该图独有完整公式和反例 image-{index + 1}", text_prompts)
        self.assertEqual(len(result.visual_evidence), 3)

    async def test_missing_image_coverage_or_wrong_image_time_is_not_published(self):
        for behavior in ("missing", "bad-time"):
            gateway = _Gateway()
            gateway.visual_behavior = behavior
            with self.subTest(behavior=behavior), self.assertRaises(UserVisibleError):
                await self.generator(gateway, window=8000).arun_ai_summary(**{**self.arguments, "multimodal_enabled": True, "visual_context": self.context})
            self.assertTrue(all(model is AiNoteVisualPayload for messages, model in gateway.calls))

    async def test_unreadable_image_is_explicitly_reported_not_fake_evidence(self):
        gateway = _Gateway()
        gateway.visual_behavior = "empty"
        result = await self.generator(gateway, window=8000).arun_ai_summary(**{**self.arguments, "multimodal_enabled": True, "visual_context": self.context})
        self.assertFalse(result.visual_evidence)
        self.assertIn("无法读取的画面", result.content)
        self.assertNotIn("画面识别待核验", result.content)
        for index in range(3):
            self.assertIn(f"image-{index + 1}：该图片文字无法确认", result.content)

    async def test_generic_uncertainty_is_not_repeated_after_supported_facts(self):
        gateway = _Gateway()
        gateway.visual_behavior = "facts-with-uncertainty"
        result = await self.generator(gateway, window=8000).arun_ai_summary(
            **{**self.arguments, "multimodal_enabled": True, "visual_context": self.context}
        )
        self.assertTrue(result.visual_evidence)
        self.assertNotIn("无法读取的画面", result.content)
        self.assertNotIn("部分通用小字无法确认", result.content)

    async def test_specific_visual_gap_survives_with_facts_and_reaches_body_as_reference(self):
        gateway = _Gateway()
        original = gateway.complete_structured
        gap = "UART4 的波特率数值无法辨认，不能据此给出串口配置。"

        def reply(messages, **kwargs):
            payload = original(messages, **kwargs)
            if kwargs["response_model"] is AiNoteVisualPayload:
                for image in payload.images:
                    image.uncertainty = gap
            return payload

        gateway.complete_structured = reply
        result = await self.generator(gateway, window=8000).arun_ai_summary(
            **{**self.arguments, "multimodal_enabled": True, "visual_context": self.context}
        )
        prompts = "\n".join(
            messages[0]["content"] for messages, model in gateway.calls
            if model is AiSummaryPayload
        )
        self.assertIn('source_type=reference', prompts)
        self.assertIn(gap, prompts)
        self.assertIn("不是已确认事实", prompts)
        self.assertIn("画面中未确认的细节", result.content)
        self.assertIn(gap, result.content)
        self.assertEqual(len(result.visual_evidence), 3)
        self.assertFalse(any(gap in evidence.text for evidence in result.visual_evidence))
        self.assertFalse(any(gap in slot.text for citation in result.citations for slot in citation.slots))

    async def test_tiny_image_budget_or_unknown_grid_mapping_fails_before_any_model_call(self):
        for window, context in ((4000, self.context), (8000, replace(self.context, frames=[replace(frame, evidence_timestamps=()) for frame in self.frames]))):
            gateway = _Gateway()
            with self.subTest(window=window), self.assertRaises(UserVisibleError):
                await self.generator(gateway, window=window).arun_ai_summary(**{**self.arguments, "multimodal_enabled": True, "visual_context": context})
            self.assertFalse(gateway.calls)

    def test_grid_context_retains_mapping_and_single_saved_frame_can_use_own_time(self):
        context = _build_frame_pool_context(SimpleNamespace(source_path=Path("D:/not-read"), output_dir=Path("D:/not-created")),
            VideoAiNoteVisualContextDTO(frames=[]), 3, lambda **kwargs: SimpleNamespace(image_paths=[frame.image_path for frame in self.frames], timestamps_by_image=[list(frame.evidence_timestamps) for frame in self.frames]))
        self.assertEqual([frame.evidence_timestamps for frame in context.frames], [frame.evidence_timestamps for frame in self.frames])
        saved = replace(self.frames[0], chapter_id="saved-frame", evidence_timestamps=(), timestamp_seconds=12.25)
        self.assertEqual(_frame_times(saved), (12.25,))

    def test_larger_real_dimensions_increase_conservative_image_budget(self):
        large = Path(self.directory.name) / "large.jpg"
        Image.new("RGB", (4096, 4096), "white").save(large)
        self.assertGreater(_image_token_estimate(large), _image_token_estimate(self.frames[0].image_path))

    async def test_short_multimodal_request_is_still_visually_batched(self):
        gateway = _Gateway()
        result = await self.generator(gateway, window=100000).arun_ai_summary(**{**self.arguments,
            "multimodal_enabled": True, "visual_context": self.context})
        visual_calls = [messages for messages, model in gateway.calls if model is AiNoteVisualPayload]
        text_calls = [messages for messages, model in gateway.calls if model is AiSummaryPayload]
        self.assertEqual(len(visual_calls), 2)
        self.assertEqual(len(text_calls), 1)
        self.assertEqual(sum(_visual_request_metrics(messages).images for messages in visual_calls), 3)
        self.assertTrue(all(_visual_request_metrics(messages).images <= 2 for messages in visual_calls))
        self.assertIn("完整保留片段", result.content)
        self.assertEqual(len(result.visual_evidence), 3)

    async def test_twenty_original_4k_grids_keep_180_times_in_byte_bounded_requests(self):
        large_dir = Path(self.directory.name) / "large-grids"
        large_dir.mkdir()
        frames = []
        for index in range(20):
            path = large_dir / f"grid-{index + 1:02d}.jpg"
            Image.new("RGB", (3840, 2244), (20 + index * 3, 80, 120)).save(path, quality=90)
            timestamps = tuple(index * 90 + step * 10.125 for step in range(9))
            frames.append(VideoVisualInputFrameDTO(
                "visual-frame-pool", timestamps[4], path.name, path, timestamps,
            ))
        context = VideoAiNoteVisualContextDTO(
            frames=frames,
            evidence_timestamps=tuple(time for frame in frames for time in frame.evidence_timestamps),
        )
        gateway = _Gateway()
        arguments = {
            **self.arguments,
            "transcript": replace(self.transcript, duration_seconds=1800),
            "multimodal_enabled": True,
            "visual_context": context,
        }
        result = await self.generator(gateway, window=100000, reserve=1000).arun_ai_summary(**arguments)
        visual_messages = [messages for messages, model in gateway.calls if model is AiNoteVisualPayload]
        self.assertGreaterEqual(len(visual_messages), 10)
        self.assertLessEqual(len(visual_messages), 20)
        self.assertTrue(all(_visual_request_metrics(messages).images <= 2 for messages in visual_messages))
        self.assertTrue(all(
            _visual_request_metrics(messages).jpeg_bytes <= MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST
            and _visual_request_metrics(messages).base64_bytes <= MODEL_INPUT_MAX_BASE64_BYTES_PER_REQUEST
            and _visual_request_metrics(messages).serialized_bytes <= MODEL_INPUT_MAX_SERIALIZED_BYTES_PER_REQUEST
            for messages in visual_messages
        ))
        all_timestamps = []
        for messages in visual_messages:
            metrics = _visual_request_metrics(messages)
            estimates = []
            for data in metrics.decoded:
                with Image.open(BytesIO(data)) as image:
                    self.assertEqual(image.format, "JPEG")
                    self.assertEqual(image.size, (2560, 1496))
                estimates.append(_image_dimension_token_estimate(image.size))
            total_tokens = _note_request_tokens(messages, AiNoteVisualPayload, tuple(estimates))
            self.assertLessEqual(total_tokens, MODEL_INPUT_MAX_ESTIMATED_TOKENS_PER_REQUEST)
            for catalog in re.findall(r"允许时间 ([\d., ]+)", messages[0]["content"][0]["text"]):
                all_timestamps.extend(float(value.strip()) for value in catalog.split(",") if value.strip())
        self.assertEqual(len(all_timestamps), 180)
        self.assertEqual(len(set(all_timestamps)), 180)
        self.assertEqual(len(result.visual_evidence), 20)

    async def test_single_image_over_hard_byte_budget_fails_without_cropping_or_model_call(self):
        gateway = _Gateway()
        context = replace(self.context, frames=[self.frames[0]])
        with patch(
            "backend.video_summary.infrastructure.llm.litellm_note_generator.MODEL_INPUT_MAX_JPEG_BYTES_PER_REQUEST",
            1,
        ):
            with self.assertRaises(UserVisibleError) as caught:
                await self.generator(gateway, window=100000).arun_ai_summary(**{
                    **self.arguments,
                    "multimodal_enabled": True,
                    "visual_context": context,
                })
        self.assertEqual(caught.exception.code, "ai_note_image_request_too_large")
        self.assertFalse(gateway.calls)

    def test_visual_prompts_never_claim_a_grid_is_complete_frame_coverage(self):
        original_prompt = build_ai_note_prompt(
            title=self.transcript.title,
            transcript_text="原始内容",
            template="detailed",
            visual_context=self.context,
            note_visual_mode="off",
            note_max_images=0,
        )
        visual_prompt = build_ai_note_visual_prompt(
            title=self.transcript.title,
            images=[("image-1", self.frames[0].evidence_timestamps)],
        )
        for prompt in (original_prompt, visual_prompt):
            self.assertNotIn("保证完整覆盖", prompt)
            self.assertNotIn("每个画面均已读取", prompt)
        self.assertIn("不代表完整视频", original_prompt)
        self.assertIn("不输出逐 tile 状态", visual_prompt)

    async def test_complete_large_visual_evidence_is_partitioned_not_cropped(self):
        gateway = _Gateway()
        original_complete = gateway.complete_structured
        fact = "首个画面公式\n" + "完整视觉前提反例 " * 1500 + "\n末尾画面限制"

        def complete(messages, **kwargs):
            result = original_complete(messages, **kwargs)
            if kwargs["response_model"] is AiNoteVisualPayload:
                result.images[0].facts[0].text = fact
            return result

        gateway.complete_structured = complete
        context = replace(self.context, frames=[self.frames[0]])
        result = await self.generator(gateway, window=8000).arun_ai_summary(**{**self.arguments,
            "multimodal_enabled": True, "visual_context": context,
            "transcript": replace(self.transcript, segments=[TranscriptSegmentDTO(0, 300, "原文" * 4000)])})
        fragments = []
        for messages, model in gateway.calls:
            if model is AiSummaryPayload:
                fragments.extend(re.findall(r"<source source_id=\S+ source_type=visual start=\S+ end=\S+>\n([\s\S]*?)\n</source>", messages[0]["content"]))
        self.assertEqual("".join(fragments), fact)
        self.assertEqual(result.visual_evidence[0].text, fact)


if __name__ == "__main__":
    unittest.main()
