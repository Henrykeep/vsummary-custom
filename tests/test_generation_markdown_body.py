from dataclasses import replace
import json
import logging
import re
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import KnowledgeCardPayload, LiteLLMKnowledgeCardGenerator
from backend.video_summary.infrastructure.llm.litellm_note_generator import AiSummaryPayload, LiteLLMNoteGenerator, _require_note_body
from backend.video_summary.infrastructure.persistence.job_worker import _failure_code, _public_failure_detail, _retry_delay_seconds
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from backend.video_summary.library.usecases.knowledge_cards import GenerateVideoKnowledgeCards


MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator."
EMPTY_BODIES = (
    "# 讲义\n\n```python\n```",
    "# 讲义\n\n~~~text\n \t\n~~~",
    "讲义\n===",
    "# 讲义\n\n---\n\n* * *",
    "# 讲义\n\n[source]: https://example.test/",
    "# 讲义\n\n| | |\n|---|---|\n| | |",
    "# 讲义\n\n&nbsp;",
)
REAL_BODIES = (
    "# 讲义\n\n```text\n{}\n```",
    "# 讲义\n\n```python\n# 必要的注释示例\n```",
    "# 讲义\n\n```html\n<!-- 原样注释 -->\n<div></div>\n```",
    "标题\n===\n\n完整操作与验证结果。",
    "# 讲义\n\n$$\\infty$$",
    "# 讲义\n\n| 参数 | 值 |\n|---|---|\n| 队列长度 | 1 |",
    "# 讲义\n\n🙂",
)


def _transcript():
    return VideoTranscriptDTO("series", "video", "课程", 60, [TranscriptSegmentDTO(0, 60, "完整来源与验证过程。")])


class _Gateway:
    cache_identity = "markdown-body-integration"

    def __init__(self, body):
        self.body = body
        self.calls = 0

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls += 1
        if response_model is AiSummaryPayload:
            return AiSummaryPayload(markdown=self.body)
        sources = re.findall(r"<source source_id=(\S+) type=transcript>", messages[0]["content"])
        return response_model(cards=[{"title": "完整卡片", "kind": "concept", "summary": "概念摘要",
            "details": self.body, "source_ids": sources}])

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class _ConfiguredNote:
    def __init__(self, generator):
        self.generator = generator

    def run_ai_summary(self, **arguments):
        return self.generator.run_ai_summary(**arguments, multimodal_enabled=False,
            note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)

    async def arun_ai_summary(self, **arguments):
        return await self.generator.arun_ai_summary(**arguments, multimodal_enabled=False,
            note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)


class GenerationMarkdownBodyTests(unittest.IsolatedAsyncioTestCase):
    def test_note_and_card_reject_known_markdown_shells(self):
        for body in EMPTY_BODIES:
            with self.subTest(body=body, kind="note"):
                with self.assertRaises(UserVisibleError) as caught:
                    _require_note_body(body)
                self.assertEqual(caught.exception.code, "ai_note_body_missing")
            with self.subTest(body=body, kind="card"):
                with self.assertRaises(UserVisibleError) as caught:
                    KnowledgeCardPayload(title="概念", kind="concept", summary="概念摘要", details=body,
                        source_ids=["transcript-1"])
                self.assertEqual(caught.exception.code, "knowledge_cards_body_missing")

    def test_real_learning_content_is_not_rewritten_or_rejected(self):
        for body in REAL_BODIES:
            with self.subTest(body=body):
                _require_note_body(body)
                card = KnowledgeCardPayload(title="概念", kind="concept", summary="概念摘要", details=body,
                    source_ids=["transcript-1"])
                self.assertEqual(card.details, body)
                self.assertEqual(AiSummaryPayload(markdown=body).markdown, body)

    async def test_empty_note_never_checkpoints_or_overwrites_in_short_and_long_workflows(self):
        for asynchronous in (False, True):
            for long_note in (False, True):
                with self.subTest(asynchronous=asynchronous, long_note=long_note):
                    transcript = _transcript()
                    if long_note:
                        transcript = replace(transcript, segments=[TranscriptSegmentDTO(0, 30, "完整原文" * 400),
                            TranscriptSegmentDTO(30, 60, "末尾独有的验证" * 400)])
                    gateway = _Gateway(EMPTY_BODIES[0])
                    generator = LiteLLMNoteGenerator(gateway, context_window_tokens=100000,
                        reserved_output_tokens=1000 if long_note else 20000)
                    workspace = Mock()
                    workspace.get_video_transcript.return_value = transcript
                    workspace.get_video_ai_summary.return_value = SimpleNamespace(content="上一版可靠笔记")
                    refresher = Mock()
                    application = GenerateVideoAiSummary(workspace, _ConfiguredNote(generator), refresher,
                        multimodal_enabled=False)
                    with patch(MODULE + "checkpoint_enabled", return_value=True), \
                            patch(MODULE + "load_checkpoint", return_value=None), \
                            patch(MODULE + "store_checkpoint") as store:
                        with self.assertRaises(UserVisibleError) as caught:
                            if asynchronous:
                                await application.arun("series", "video", template="detailed")
                            else:
                                application.run("series", "video", template="detailed")
                    self.assertEqual(caught.exception.code, "ai_note_body_missing")
                    self.assertEqual(gateway.calls, 1)
                    store.assert_not_called()
                    workspace.save_video_ai_summary.assert_not_called()
                    refresher.upsert_video.assert_not_called()
                    self.assertEqual(workspace.get_video_ai_summary.return_value.content, "上一版可靠笔记")

    async def test_empty_card_never_gets_source_links_or_overwrites_previous_cards(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                gateway = _Gateway(EMPTY_BODIES[0])
                workspace = Mock()
                workspace.get_video_summary.return_value = SimpleNamespace(title="课程")
                workspace.get_video_transcript.return_value = _transcript()
                refresher = Mock()
                application = GenerateVideoKnowledgeCards(workspace, LiteLLMKnowledgeCardGenerator(gateway), refresher)
                with self.assertRaises(UserVisibleError) as caught:
                    if asynchronous:
                        await application.arun("series", "video")
                    else:
                        application.run("series", "video")
                self.assertEqual(caught.exception.code, "knowledge_cards_body_missing")
                self.assertEqual(gateway.calls, 1)
                workspace.save_video_knowledge_cards.assert_not_called()
                refresher.upsert_video.assert_not_called()

    async def test_real_gateway_empty_body_failure_is_safe_and_never_regenerates(self):
        private_marker = "PRIVATE_GENERATED_CONTENT_NOT_FOR_LOGS"
        raw = json.dumps({"cards": [{"title": private_marker, "kind": "concept", "summary": private_marker,
            "details": ["# " + private_marker, "", "```python", "```"],
            "source_ids": ["transcript-1-to-1"]}], "excluded_sources": []})
        response = {"choices": [{"message": {"content": raw}, "finish_reason": "stop"}]}
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                completion = Mock(return_value=response)

                async def streamed_completion(**kwargs):
                    async def chunks():
                        yield {"choices": [{"delta": {"content": raw}, "finish_reason": None}]}
                        yield {"choices": [{"delta": {}, "finish_reason": "stop"}]}

                    return chunks()

                acompletion = AsyncMock(side_effect=streamed_completion)
                gateway = LiteLLMCompletionGateway(provider="openai", model="offline-body-guard",
                    base_url="https://invalid.example/v1", api_key="synthetic-not-secret", reasoning_effort="high",
                    completion_fn=completion, acompletion_fn=acompletion)
                workspace = Mock()
                workspace.get_video_summary.return_value = SimpleNamespace(title="课程")
                workspace.get_video_transcript.return_value = _transcript()
                refresher = Mock()
                application = GenerateVideoKnowledgeCards(workspace, LiteLLMKnowledgeCardGenerator(gateway), refresher)
                with self.assertRaises(UserVisibleError) as caught:
                    if asynchronous:
                        await application.arun("series", "video")
                    else:
                        application.run("series", "video")
                self.assertEqual(completion.call_count + acompletion.await_count, 1)
                error = caught.exception
                self.assertEqual(_failure_code(error), "knowledge_cards_body_missing")
                self.assertIsNone(_retry_delay_seconds(error))
                self.assertIn("未覆盖已有卡片", _public_failure_detail(error))
                self.assertNotIn(private_marker, str(error))
                self.assertNotIn(private_marker, logging.Formatter().formatException((type(error), error, error.__traceback__)))
                workspace.save_video_knowledge_cards.assert_not_called()
                refresher.upsert_video.assert_not_called()


if __name__ == "__main__":
    unittest.main()
