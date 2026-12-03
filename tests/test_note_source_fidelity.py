import re
import unittest
from unittest.mock import patch

from backend.video_summary.infrastructure.llm.litellm_note_generator import AiSummaryPayload, LiteLLMNoteGenerator
from backend.video_summary.infrastructure.llm.prompts.notes import NOTE_TEMPLATES, build_ai_note_prompt
from backend.video_summary.library.models import VideoAiNoteVisualContextDTO, VideoTranscriptDTO, TranscriptSegmentDTO


_SOURCE_PATTERN = re.compile(
    r"<source source_id=(\S+) source_type=transcript start=(\S+) end=(\S+)>\n([\s\S]*?)\n</source>"
)


class _Gateway:
    cache_identity = None

    def __init__(self):
        self.prompts = []

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.prompts.append(messages[0]["content"])
        return AiSummaryPayload(markdown=["# 离线笔记", "材料对应的完整正文。"])

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


def _arguments(segments, template):
    return {
        "transcript": VideoTranscriptDTO("series", "video", "原文保真", 60, segments),
        "summary": None,
        "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
        "template": template,
        "multimodal_enabled": False,
        "note_visual_mode": "off",
        "note_max_images": 0,
        "note_image_min_gap_seconds": 5,
    }


def _transcript_block(prompt):
    return prompt.split("视频转写（格式：时间 - 内容）：\n---\n", 1)[1].split("\n---", 1)[0]


def _short_segments():
    texts = [
        "if ready:",
        "    run()\r\n    verify()\r\n",
        " \t\r\n",
        "else:",
        "\tstop()\r\n\r\n",
        "\r\n    trailing()  \t\r\n\r\n",
    ]
    return [TranscriptSegmentDTO(index * 5, (index + 1) * 5, text) for index, text in enumerate(texts)]


def _long_segments():
    original = (
        "\r\n    when_ready()\r\n\tverify_result()\r\n"
        + 'if ready:\r\n    run("独有示例🙂")\r\nelse:\r\n    stop()\r\n\r\n' * 180
        + "    final_result()  \t\r\n\r\n"
    )
    return [
        TranscriptSegmentDTO(0, 10, " \t\r\n"),
        TranscriptSegmentDTO(10, 50, original),
        TranscriptSegmentDTO(50, 60, "\r\n\t "),
    ]


class NoteSourceFidelityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        log_patch = patch("backend.video_summary.infrastructure.llm.litellm_note_generator.log_llm_event")
        log_patch.start()
        self.addCleanup(log_patch.stop)
        support_log_patch = patch(
            "backend.video_summary.infrastructure.llm.note_support.log_llm_event"
        )
        support_log_patch.start()
        self.addCleanup(support_log_patch.stop)

    def _assert_short_sources(self, gateway, segments):
        self.assertEqual(len(gateway.prompts), 1)
        self.assertNotIn("<source", gateway.prompts[0])
        expected = "\n".join(
            f"[{segment.start_seconds:.3f}-{segment.end_seconds:.3f}] {segment.text}"
            for segment in segments if segment.text.strip()
        )
        self.assertEqual(_transcript_block(gateway.prompts[0]), expected)
        self.assertNotIn("[10.000-15.000]", gateway.prompts[0])

    def _assert_long_sources(self, gateway, segments):
        self.assertGreater(len(gateway.prompts), 1)
        sources = [source for prompt in gateway.prompts for source in _SOURCE_PATTERN.findall(prompt)]
        self.assertEqual("".join(source[3] for source in sources), segments[1].text)
        self.assertEqual(
            [source[0] for source in sources],
            [f"transcript-2-piece-{index}" for index in range(1, len(sources) + 1)],
        )
        self.assertTrue(all((source[1], source[2]) == ("10.000", "50.000") for source in sources))
        self.assertTrue(all(_SOURCE_PATTERN.search(prompt) for prompt in gateway.prompts))

    def test_sync_short_preserves_every_source_character_for_all_templates(self):
        segments = _short_segments()
        for template in NOTE_TEMPLATES:
            with self.subTest(template=template):
                gateway = _Gateway()
                generator = LiteLLMNoteGenerator(gateway, context_window_tokens=100000, reserved_output_tokens=20000)
                generator.run_ai_summary(**_arguments(segments, template))
                self._assert_short_sources(gateway, segments)

    async def test_async_short_preserves_every_source_character_for_all_templates(self):
        segments = _short_segments()
        for template in NOTE_TEMPLATES:
            with self.subTest(template=template):
                gateway = _Gateway()
                generator = LiteLLMNoteGenerator(gateway, context_window_tokens=100000, reserved_output_tokens=20000)
                await generator.arun_ai_summary(**_arguments(segments, template))
                self._assert_short_sources(gateway, segments)

    def test_sync_long_preserves_every_source_character_and_time_for_all_templates(self):
        segments = _long_segments()
        for template in NOTE_TEMPLATES:
            with self.subTest(template=template):
                gateway = _Gateway()
                generator = LiteLLMNoteGenerator(gateway, context_window_tokens=6000, reserved_output_tokens=1000)
                generator.run_ai_summary(**_arguments(segments, template))
                self._assert_long_sources(gateway, segments)

    async def test_async_long_preserves_every_source_character_and_time_for_all_templates(self):
        segments = _long_segments()
        for template in NOTE_TEMPLATES:
            with self.subTest(template=template):
                gateway = _Gateway()
                generator = LiteLLMNoteGenerator(gateway, context_window_tokens=6000, reserved_output_tokens=1000)
                await generator.arun_ai_summary(**_arguments(segments, template))
                self._assert_long_sources(gateway, segments)

    def test_prompt_builder_preserves_leading_and_trailing_source_whitespace_for_all_templates(self):
        original = " \t\r\n[0.000-5.000] if ready:\r\n    run()  \t\r\n\r\n"
        for template in NOTE_TEMPLATES:
            with self.subTest(template=template):
                prompt = build_ai_note_prompt(title="原文保真", transcript_text=original, template=template)
                self.assertEqual(_transcript_block(prompt), original)


if __name__ == "__main__":
    unittest.main()
