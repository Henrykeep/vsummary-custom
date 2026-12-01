import json
import re
import unittest
from unittest.mock import AsyncMock, Mock

from openai.lib._pydantic import to_strict_json_schema
from pydantic import ValidationError

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway, _build_structured_request_modes
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
    _NoteSource,
    _note_part_result,
    _require_note_body,
)
from backend.video_summary.infrastructure.llm.note_generation_progress import bind_note_generation_progress
from backend.video_summary.library.models import VideoAiNoteVisualContextDTO, VideoTranscriptDTO, TranscriptSegmentDTO


def _lines():
    return ["# 完整讲义", "", "## 条件与验证", "参数只适用于当前场景。[1]", "", "```python",
        r'path = r"D:\tools\project"', 'if path:', r'    print("准确保留 \"引号\" 和反斜杠")', "```", "",
        r"$$\frac{a}{b} = \sqrt{x}$$", "", "> 讲者原话，不能改写。", "保留 Markdown 硬换行  ", "最后独有的反例。"]


def _payload(lines=None, *, source_id=None):
    return {"markdown": _lines() if lines is None else lines, "visual_evidence": [], "citations": [
        {"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 0, "source_id": source_id},
    ]}


def _response(payload):
    return {"choices": [{"message": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}]}


async def _stream_response(payload):
    content = json.dumps(payload, ensure_ascii=False)
    for start in range(0, len(content), 37):
        yield {"choices": [{"delta": {"content": content[start:start + 37]}, "finish_reason": None}]}
    yield {"choices": [{"delta": {}, "finish_reason": "stop"}]}


def _arguments(text="完整源材料与独有反例"):
    return {"transcript": VideoTranscriptDTO("series", "video", "课程", 30, [TranscriptSegmentDTO(0, 30, text)]),
        "summary": None, "visual_context": VideoAiNoteVisualContextDTO(frames=[]), "template": "detailed",
        "multimodal_enabled": False, "note_visual_mode": "off", "note_max_images": 0, "note_image_min_gap_seconds": 5}


def _gateway(completion, acompletion):
    return LiteLLMCompletionGateway(provider="openai", model="offline-note-lines", base_url="https://invalid.example/v1",
        api_key="not-a-real-key", reasoning_effort="high", completion_fn=completion, acompletion_fn=acompletion)


class NoteLineEncodingTests(unittest.IsolatedAsyncioTestCase):
    def test_wire_schema_forces_lines_while_internal_and_serialized_markdown_stay_strings(self):
        for schema in (AiSummaryPayload.model_json_schema(), to_strict_json_schema(AiSummaryPayload)):
            markdown = schema["properties"]["markdown"]
            self.assertEqual(markdown["type"], "array")
            self.assertEqual(markdown["items"], {"type": "string"})
            self.assertEqual(markdown["minItems"], 1)
            self.assertNotIn("minLength", markdown)
            self.assertNotIn("maxItems", markdown)
            self.assertNotIn("maxLength", markdown)
            self.assertNotIn("anyOf", markdown)
            self.assertIn("citations", schema["properties"])
            self.assertIn("visual_evidence", schema["properties"])
        payload = AiSummaryPayload.model_validate(_payload())
        self.assertIsInstance(payload.markdown, str)
        self.assertIsInstance(payload.model_dump()["markdown"], str)
        self.assertIsInstance(json.loads(payload.model_dump_json())["markdown"], str)
        self.assertEqual(AiSummaryPayload.model_json_schema(mode="serialization")["properties"]["markdown"]["type"], "string")

    def test_join_preserves_empty_lines_indentation_math_quotes_backslashes_and_citations(self):
        lines = ["", *_lines(), "", ""]
        payload = AiSummaryPayload.model_validate(_payload(lines))
        self.assertEqual(payload.markdown, "\n".join(lines))
        self.assertEqual(payload.markdown.split("\n"), lines)
        self.assertEqual(payload.citations[0].timestamp_seconds, 0)
        self.assertEqual(payload.citations[0].citation_id, 1)
        self.assertEqual(AiSummaryPayload.model_validate_json(json.dumps(_payload(lines))).markdown, payload.markdown)

    def test_existing_multiline_string_and_embedded_newlines_are_not_reencoded_or_trimmed(self):
        original = "\n" + "\n".join(_lines()) + "\n\n"
        self.assertEqual(AiSummaryPayload(markdown=original).markdown, original)
        self.assertEqual(AiSummaryPayload(markdown=["# 标题", "", "第一段\n第二段"]).markdown, "# 标题\n\n第一段\n第二段")

    def test_invalid_line_collections_and_blank_content_are_rejected_without_coercion(self):
        for value in ([], [""], [" ", "\t"], ["正文", 1], ["正文", None], ["正文", ["嵌套"]],
                [b"bytes"], None, 1, {"line": "正文"}, ("# 标题", "正文"), b"bytes", ""):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                AiSummaryPayload(markdown=value)

    def test_heading_only_lines_still_fail_body_guard(self):
        for lines in (["# 标题"], ["# 标题", "", "## 空章节"]):
            with self.subTest(lines=lines):
                payload = AiSummaryPayload(markdown=lines)
                with self.assertRaises(UserVisibleError) as caught:
                    _require_note_body(payload.markdown)
                self.assertEqual(caught.exception.code, "ai_note_body_missing")

    def test_large_line_array_has_no_content_or_line_count_truncation(self):
        lines = ["# 全部内容", ""] + [f"第 {index} 个独立知识点与条件。" for index in range(6000)]
        self.assertEqual(AiSummaryPayload(markdown=lines).markdown, "\n".join(lines))

    def test_every_structured_mode_keeps_full_source_and_array_contract(self):
        source = "最初前提\n中间完整材料\n最后独有的反例"
        modes = _build_structured_request_modes(cache_key="note-lines-test", messages=[{"role": "user", "content": source}],
            response_model=AiSummaryPayload, validation_error=None)
        for mode_name, messages, response_format in modes:
            with self.subTest(mode=mode_name):
                self.assertIn({"role": "user", "content": source}, messages)
                if isinstance(response_format, type):
                    schema = response_format.model_json_schema()
                else:
                    content = messages[0]["content"]
                    schema = json.loads(content[content.index("{"):])
                self.assertEqual(schema["properties"]["markdown"]["type"], "array")

    async def test_sync_and_async_note_paths_decode_lines_once_without_regeneration_or_quality_change(self):
        completion = Mock(return_value=_response(_payload()))
        acompletion = AsyncMock(return_value=_stream_response(_payload()))
        generator = LiteLLMNoteGenerator(_gateway(completion, acompletion))
        arguments = _arguments()
        synchronous = generator.run_ai_summary(**arguments)
        asynchronous = await generator.arun_ai_summary(**arguments)
        expected = "\n".join(_lines())
        self.assertEqual(synchronous.content, expected)
        self.assertEqual(asynchronous.content, expected)
        self.assertEqual(synchronous.citations[0].slots[1].text, arguments["transcript"].segments[0].text)
        completion.assert_called_once()
        acompletion.assert_awaited_once()
        self.assertNotIn("stream", completion.call_args.kwargs)
        self.assertTrue(acompletion.call_args.kwargs["stream"])
        for call in (completion.call_args, acompletion.call_args):
            self.assertEqual(call.kwargs["reasoning_effort"], "high")
            self.assertNotIn("max_tokens", call.kwargs)
            self.assertIn(arguments["transcript"].segments[0].text, call.kwargs["messages"][0]["content"])
            self.assertEqual(call.kwargs["response_format"].model_json_schema()["properties"]["markdown"]["type"], "array")

    async def test_long_part_workflow_keeps_all_source_and_decodes_each_part_with_its_citation(self):
        original = "  开始\n" + "完整推导English🙂独有反例 " * 700 + "\n结束  "
        messages_seen = []
        progress_events = []
        def respond(**kwargs):
            prompt = kwargs["messages"][0]["content"]
            messages_seen.append(prompt)
            sources = re.findall(r"<source source_id=(\S+) source_type=transcript start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>", prompt)
            self.assertTrue(sources)
            self.assertEqual(kwargs["reasoning_effort"], "high")
            self.assertNotIn("max_tokens", kwargs)
            payload = _payload(source_id=sources[0][0])
            return _stream_response(payload) if kwargs.get("stream") else _response(payload)
        generator = LiteLLMNoteGenerator(_gateway(Mock(side_effect=respond), AsyncMock(side_effect=respond)),
            context_window_tokens=6000, reserved_output_tokens=1000)
        with bind_note_generation_progress(
            lambda stage, detail, progress: progress_events.append(
                (stage, detail, progress)
            )
        ):
            result = await generator.arun_ai_summary(**_arguments(original))
        recovered = []
        for prompt in messages_seen:
            self.assertIn("markdown 为字符串行数组", prompt)
            recovered.extend(re.findall(r"<source source_id=\S+ source_type=transcript start=\S+ end=\S+>\n([\s\S]*?)\n</source>", prompt))
        self.assertGreater(len(messages_seen), 1)
        self.assertEqual("".join(recovered), original)
        self.assertEqual(len(result.citations), len(messages_seen))
        self.assertEqual(result.content.count('    print("准确保留'), len(messages_seen))
        self.assertEqual(result.content.count(r"$$\frac{a}{b} = \sqrt{x}$$"), len(messages_seen))
        self.assertNotIn(
            "understand_frames",
            {stage for stage, _detail, _progress in progress_events},
        )
        self.assertEqual(progress_events[0][0], "generate_ai_summary")
        self.assertEqual(progress_events[0][2], 0.0)
        self.assertRegex(
            progress_events[0][1],
            rf"正在编写第 1/{len(messages_seen)} 部分讲义；已完成 0/{len(messages_seen)} 部分。",
        )
        self.assertEqual(progress_events[-1][0], "generate_ai_summary")
        self.assertEqual(progress_events[-1][2], 100.0)
        generation_progress = [
            event[2]
            for event in progress_events
            if event[0] == "generate_ai_summary"
        ]
        self.assertEqual(generation_progress, sorted(generation_progress))
        self.assertEqual(
            set(generation_progress),
            {
                index / len(messages_seen) * 100.0
                for index in range(len(messages_seen) + 1)
            },
        )

    def test_long_part_adapter_keeps_exact_markdown_except_existing_citation_contract(self):
        payload = AiSummaryPayload.model_validate(_payload(source_id="transcript-1"))
        transcript = _arguments()["transcript"]
        markdown, citations = _note_part_result(payload,
            [_NoteSource("transcript-1", "transcript", 0, 30, transcript.segments[0].text, 1)], transcript)
        self.assertEqual(markdown, "\n".join(_lines()))
        self.assertEqual(len(citations), 1)


if __name__ == "__main__":
    unittest.main()
