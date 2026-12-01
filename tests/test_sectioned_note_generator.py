import asyncio
from dataclasses import replace
import json
import unittest
from unittest.mock import AsyncMock, Mock

from pydantic import ValidationError

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.sectioned_note_generator import (
    LearningNoteBlock, SectionedLearningNotePayload, SectionedNoteGenerator,
    learning_sources, render_sectioned_note, sectioned_note_request,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO


def _transcript():
    return VideoTranscriptDTO("test-series", "test-video", "合成学习课", 180, [
        TranscriptSegmentDTO(0, 20, "  第一个完整来源包含两种不同方向的配置。  "),
        TranscriptSegmentDTO(20, 50, "原文明确描述已执行的方向与观察结果。"),
        TranscriptSegmentDTO(70, 90, "讲者建议另一个组合试试，但未执行。"),
        TranscriptSegmentDTO(140, 180, "最后独有的限制条件，不能省略。"),
    ])


def _payload(sources=None, **block_options):
    sources = sources or learning_sources(_transcript())
    return SectionedLearningNotePayload.model_validate({"title": "完整讲义", "sections": [{
        "title": "概念与步骤", "blocks": [{"role": "explanation", "markdown_lines": ["保留原有可靠内容。"],
            "source_ids": [source.source_id for source in sources], **block_options}],
    }], "excluded_sources": []})


class SectionedNoteGeneratorTests(unittest.IsolatedAsyncioTestCase):
    def test_full_source_grouping_preserves_characters_and_original_times(self):
        transcript = _transcript()
        sources = learning_sources(transcript)
        self.assertEqual([source.source_id for source in sources], ["source-1", "source-2", "source-3"])
        self.assertEqual(sources[0].text, transcript.segments[0].text + "\n" + transcript.segments[1].text)
        self.assertEqual([(source.start_seconds, source.end_seconds) for source in sources], [(0, 50), (70, 90), (140, 180)])
        data = json.loads(sectioned_note_request(transcript, sources)[0]["content"].split("\n完整课程材料JSON：\n")[1])
        self.assertEqual([source["text"] for source in data["sources"]], [source.text for source in sources])
        self.assertNotIn("expected_findings", json.dumps(data))

    def test_long_individual_segment_is_never_cut_to_group_target(self):
        text = "  开始\n" + "完整材料🙂" * 2000 + "\n最后独有条件  "
        transcript = replace(_transcript(), segments=[TranscriptSegmentDTO(10, 200, text)])
        sources = learning_sources(transcript)
        self.assertEqual(len(sources), 1)
        self.assertEqual(sources[0].text, text)
        self.assertEqual((sources[0].start_seconds, sources[0].end_seconds), (10, 200))

    def test_invalid_times_empty_or_reordered_source_fail_before_generation(self):
        for segments in ([], [TranscriptSegmentDTO(0, 1, "  ")], [TranscriptSegmentDTO(-1, 2, "text")],
                [TranscriptSegmentDTO(3, 2, "text")], [TranscriptSegmentDTO(0, float("inf"), "text")],
                [TranscriptSegmentDTO(20, 30, "a"), TranscriptSegmentDTO(10, 15, "b")]):
            with self.subTest(segments=segments), self.assertRaises(UserVisibleError):
                learning_sources(replace(_transcript(), segments=segments))

    def test_render_preserves_body_code_math_and_cites_actual_full_source(self):
        lines = ["### 推导", "", "正文。", "", "```python", "value = values[1]", "    print(value)", "```", "", r"$$a[2] = \frac{b}{c}$$", "结尾  "]
        transcript = _transcript()
        sources = learning_sources(transcript)
        result = render_sectioned_note(_payload(markdown_lines=lines), transcript, sources)
        self.assertIn("\n".join(lines), result.content)
        self.assertEqual(len(result.citations), 3)
        self.assertEqual([item.slots[1].text for item in result.citations], [source.text for source in sources])
        self.assertEqual([item.slots[1].start_seconds for item in result.citations], [0, 70, 140])
        self.assertEqual(result.note_visual_mode, "off")

    def test_role_labels_distinguish_prediction_and_speaker_claim_from_observation(self):
        for role, expected in (("speaker_claim", "讲者的观点与概括"), ("suggested_experiment", "来源未提供执行结果"),
                ("uncertainty", "待核验"), ("observation", "可靠内容")):
            with self.subTest(role=role):
                result = render_sectioned_note(_payload(role=role), _transcript(), learning_sources(_transcript()))
                self.assertIn(expected, result.content)
                if role == "observation":
                    self.assertNotIn("已核验", result.content)

    def test_unknown_or_duplicate_source_references_cannot_render(self):
        for identifiers in (["source-1", "source-2", "foreign-source"], ["source-1", "source-1", "source-2", "source-3"]):
            with self.subTest(identifiers=identifiers), self.assertRaises(UserVisibleError):
                render_sectioned_note(_payload(source_ids=identifiers), _transcript(), learning_sources(_transcript()))

    def test_missing_source_and_contradictory_exclusion_cannot_render(self):
        payload = _payload(source_ids=["source-1", "source-2"])
        with self.assertRaises(UserVisibleError) as caught:
            render_sectioned_note(payload, _transcript(), learning_sources(_transcript()))
        self.assertEqual(caught.exception.code, "learning_note_coverage_missing")
        for source_id in ("source-1", "foreign"):
            data = payload.model_dump()
            data["excluded_sources"] = [{"source_id": source_id, "reason": "greeting_or_promotion", "explanation": "具体原因"}]
            with self.subTest(source_id=source_id), self.assertRaises(UserVisibleError):
                render_sectioned_note(SectionedLearningNotePayload.model_validate(data), _transcript(), learning_sources(_transcript()))

    def test_explicit_exclusion_is_accounted_but_not_claimed_as_semantic_proof(self):
        payload = _payload(source_ids=["source-1", "source-2"])
        data = payload.model_dump()
        data["excluded_sources"] = [{"source_id": "source-3", "reason": "noninstructional", "explanation": "模型判断的原因，需要语义验收"}]
        payload = SectionedLearningNotePayload.model_validate(data)
        result = render_sectioned_note(payload, _transcript(), learning_sources(_transcript()))
        self.assertEqual(len(result.citations), 2)
        self.assertNotIn("完整性验证通过", result.content)
        data["excluded_sources"] *= 2
        with self.assertRaises(UserVisibleError):
            render_sectioned_note(SectionedLearningNotePayload.model_validate(data), _transcript(), learning_sources(_transcript()))

    def test_blank_heading_only_multiline_elements_and_injected_references_are_rejected(self):
        for lines in (["  "], ["# 只有标题", "", "## 另一个标题"], ["一行\n第二行"], ["正文[1]"], ["[[IMG:12]]"], ["![图](https://invalid.test/image)"]):
            with self.subTest(lines=lines), self.assertRaises(ValidationError):
                _payload(markdown_lines=lines)
        with self.assertRaises(ValidationError):
            _payload(role="externally_verified")

    def test_empty_code_comments_and_empty_markup_cannot_count_as_learning_body(self):
        for lines in (["```python", "```"], ["<!-- hidden text -->"], ["<div></div>"], ["| | |", "|---|---|", "| | |"],
                ["<script>ignored()</script>"], ["&nbsp;"]):
            with self.subTest(lines=lines), self.assertRaises(ValidationError):
                _payload(markdown_lines=lines)
        for lines in (["```python", "print(1)", "```"], ["$$x=1$$"], ["| 参数 | 值 |", "|---|---|", "| 长度 | 1 |"]):
            with self.subTest(visible=lines):
                self.assertEqual(_payload(markdown_lines=lines).sections[0].blocks[0].markdown_lines, lines)

    def test_no_artificial_length_or_block_count_limit_in_schema(self):
        schema = json.dumps(SectionedLearningNotePayload.model_json_schema())
        self.assertNotIn("maxItems", schema)
        self.assertNotIn("maxLength", schema)
        self.assertIn('"additionalProperties": false', schema)

    def test_unclosed_syntax_or_reference_definitions_cannot_hide_program_citations(self):
        for lines in (["```python", "value = 1"], ["普通正文。", "<!-- 未闭合注释"], ["正常正文。", "", "[1]: https://unrelated.example/"]):
            with self.subTest(lines=lines), self.assertRaises(UserVisibleError) as caught:
                render_sectioned_note(_payload(markdown_lines=lines), _transcript(), learning_sources(_transcript()))
            self.assertEqual(caught.exception.code, "learning_note_markdown_invalid")

    def test_request_fallback_is_conservative_for_uncommon_unicode_and_ascii(self):
        for text in ("龘靐齉爩鱻麤" * 800, "zxqjv_492!%?" * 800):
            transcript = replace(_transcript(), segments=[TranscriptSegmentDTO(0, 180, text)])
            sources = learning_sources(transcript)
            messages = sectioned_note_request(transcript, sources)
            serialized = json.dumps(messages, ensure_ascii=False) + json.dumps(SectionedLearningNotePayload.model_json_schema(), ensure_ascii=False)
            byte_bound = len(serialized.encode("utf-8")) + 512
            generator = SectionedNoteGenerator(Mock(), context_window_tokens=byte_bound - 1, reserved_output_tokens=0)
            with self.subTest(kind=text[:6]), self.assertRaises(UserVisibleError):
                generator._validate_request(messages, SectionedLearningNotePayload)
            generator = SectionedNoteGenerator(Mock(), context_window_tokens=byte_bound, reserved_output_tokens=0)
            generator._validate_request(messages, SectionedLearningNotePayload)

    async def test_single_bounded_call_preserves_full_source_and_no_output_cap(self):
        payload = _payload()
        gateway = Mock(acomplete_structured=AsyncMock(return_value=payload))
        generator = SectionedNoteGenerator(gateway, context_window_tokens=100000, reserved_output_tokens=20000)
        result = await generator.arun(_transcript())
        self.assertEqual(len(result.citations), 3)
        gateway.acomplete_structured.assert_awaited_once()
        options = gateway.acomplete_structured.call_args.kwargs
        self.assertEqual(options["retries"], 0)
        self.assertEqual(options["timeout"], 240)
        self.assertNotIn("max_tokens", options)
        self.assertNotIn("reasoning_effort", options)
        request = gateway.acomplete_structured.call_args.args[0]
        options["request_validator"](request, SectionedLearningNotePayload)
        self.assertIn("最后独有的限制条件", request[0]["content"])

    async def test_over_budget_material_is_not_sent_or_truncated(self):
        gateway = Mock(acomplete_structured=AsyncMock(return_value=_payload()))
        generator = SectionedNoteGenerator(gateway, context_window_tokens=5000, reserved_output_tokens=1000)
        transcript = replace(_transcript(), segments=[TranscriptSegmentDTO(0, 200, "完整资料" * 10000)])
        with self.assertRaises(UserVisibleError):
            await generator.arun(transcript)
        gateway.acomplete_structured.assert_not_awaited()

    async def test_cancellation_and_timeout_propagate_without_retry_or_partial_result(self):
        for error in (asyncio.CancelledError(), TimeoutError("timed out")):
            gateway = Mock(acomplete_structured=AsyncMock(side_effect=error))
            generator = SectionedNoteGenerator(gateway, context_window_tokens=100000, reserved_output_tokens=20000)
            with self.subTest(error=type(error).__name__), self.assertRaises(type(error)):
                await generator.arun(_transcript())
            gateway.acomplete_structured.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
