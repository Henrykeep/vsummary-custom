import asyncio
from dataclasses import replace
from pathlib import Path
import re
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.application_builders import build_video_summary_application
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    ConfiguredNoteGenerator,
    LiteLLMNoteGenerator,
    _note_from_checkpoint,
    _validated_note_from_checkpoint,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoAiNoteVisualContextDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


class ReviewReceipt(BaseModel):
    accepted: bool


def _arguments(template="detailed"):
    return {
        "transcript": VideoTranscriptDTO("series", "video", "完整课程", 60,
            [TranscriptSegmentDTO(0, 30, "原始步骤"), TranscriptSegmentDTO(30, 60, "实际验收结果")]),
        "summary": None,
        "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
        "template": template,
        "multimodal_enabled": False,
        "note_visual_mode": "off",
        "note_max_images": 0,
        "note_image_min_gap_seconds": 5,
    }


class _Gateway:
    cache_identity = "isolated-note-review-test"

    def __init__(self):
        self.calls = []
        self.options = []
        self.after_call = None

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((messages, response_model))
        self.options.append(kwargs)
        if response_model is AiSummaryPayload:
            source = re.search(r"<source source_id=(\S+) source_type=transcript start=(\S+) end=", messages[0]["content"])
            citation = {"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 0}
            if source:
                citation.update(source_id=source[1], timestamp_seconds=float(source[2]))
            result = AiSummaryPayload(markdown=["# 完整课程", "", "原有步骤。[1]"], citations=[citation])
        else:
            result = ReviewReceipt(accepted=True)
        if self.after_call:
            self.after_call(len(self.calls))
        return result

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class _Reviewer:
    def __init__(self, failure=False, oversized=False):
        self.failure = failure
        self.oversized = oversized
        self.inputs = []

    def review_requests(self, **arguments):
        self.inputs.append(arguments)
        request = SimpleNamespace(messages=[{"role": "user", "content": "完整复核材料" * (100000 if self.oversized else 1)}],
            response_model=ReviewReceipt)
        received = yield request
        if self.failure:
            raise UserVisibleError("ai_note_quality_unresolved", "仍有实质漏项，未发布。")
        if not received.accepted:
            raise AssertionError("review receipt was not forwarded")
        return replace(arguments["note"], content=arguments["note"].content + "\n\n补齐实际验收结果。")


class NoteQualityIntegrationTests(unittest.IsolatedAsyncioTestCase):
    def assert_checkpoint_identity(self, call, *, operation, identity):
        called_operation, called_identities = call.args
        self.assertEqual(called_operation, operation)
        self.assertIsInstance(called_identities, tuple)
        self.assertEqual(called_identities[0], identity)

    def assert_resumable_draft(self, partial):
        self.assertEqual(partial["checkpoint_kind"], "ai-summary-steps")
        self.assertNotIn("content", partial)
        self.assertEqual(len(partial["steps"]), 1)
        draft = AiSummaryPayload.model_validate(partial["steps"][0]["response"])
        self.assertEqual(draft.markdown, "# 完整课程\n\n原有步骤。[1]")
        self.assertEqual(len(draft.citations), 1)
        self.assertEqual(draft.citations[0].timestamp_seconds, 0)

    async def test_sync_async_share_review_flow_and_only_return_reviewed_body(self):
        for asynchronous in (False, True):
            gateway = _Gateway()
            reviewer = _Reviewer()
            generator = LiteLLMNoteGenerator(gateway, review_enabled=True)
            with self.subTest(asynchronous=asynchronous), patch(
                    "backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=reviewer):
                result = await generator.arun_ai_summary(**_arguments()) if asynchronous else generator.run_ai_summary(**_arguments())
            self.assertEqual([item[1] for item in gateway.calls], [AiSummaryPayload, ReviewReceipt])
            self.assertEqual(result.content, "# 完整课程\n\n原有步骤。[1]\n\n补齐实际验收结果。")
            self.assertEqual(result.citations, reviewer.inputs[0]["note"].citations)
            self.assertEqual(reviewer.inputs[0]["transcript"], _arguments()["transcript"])
            self.assertEqual(gateway.options[-1]["timeout"], 420)
            self.assertEqual(gateway.options[-1]["retries"], 0)
            self.assertNotIn("max_tokens", gateway.options[-1])

    async def test_review_timeout_never_retries_or_saves_draft(self):
        for asynchronous in (False, True):
            gateway = _Gateway()
            generator = LiteLLMNoteGenerator(gateway, review_enabled=True)
            original = gateway.complete_structured
            def complete(messages, **kwargs):
                if kwargs["response_model"] is ReviewReceipt:
                    raise TimeoutError("isolated timeout")
                return original(messages, **kwargs)
            gateway.complete_structured = complete
            prefix = "backend.video_summary.infrastructure.llm.litellm_note_generator."
            with self.subTest(asynchronous=asynchronous), patch(prefix + "NoteQualityReviewer", return_value=_Reviewer()), \
                    patch(prefix + "store_checkpoint") as store:
                with self.assertRaises(UserVisibleError) as caught:
                    if asynchronous:
                        await generator.arun_ai_summary(**_arguments())
                    else:
                        generator.run_ai_summary(**_arguments())
            self.assertEqual(caught.exception.code, "ai_note_review_timeout")
            store.assert_not_called()

    async def test_full_information_styles_review_but_explicit_brief_and_personal_styles_do_not(self):
        for style in ("general", "detailed", "tutorial", "academic", "minimal", "life_journal", "meeting_minutes", "task_oriented"):
            gateway = _Gateway()
            reviewer = _Reviewer()
            with self.subTest(style=style), patch(
                    "backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=reviewer):
                await LiteLLMNoteGenerator(gateway, review_enabled=True).arun_ai_summary(**_arguments(style))
            self.assertEqual(len(gateway.calls), 2 if style in {"general", "detailed", "tutorial", "academic"} else 1)

    async def test_quality_failure_reuses_only_the_draft_step_and_never_publishes_it(self):
        gateway = _Gateway()
        generator = LiteLLMNoteGenerator(gateway, review_enabled=True)
        workspace = Mock()
        workspace.get_video_transcript.return_value = _arguments()["transcript"]

        async def generate(**arguments):
            return await generator.arun_ai_summary(**arguments, multimodal_enabled=False,
                note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)

        configured = Mock(arun_ai_summary=AsyncMock(side_effect=generate))
        refresher = Mock()
        application = GenerateVideoAiSummary(workspace, configured, refresher, multimodal_enabled=False)
        prefix = "backend.video_summary.infrastructure.llm.litellm_note_generator."
        with patch(prefix + "NoteQualityReviewer", return_value=_Reviewer(failure=True)), \
                patch(prefix + "checkpoint_enabled", return_value=True), patch(prefix + "load_checkpoint", return_value=None) as load, \
                patch(prefix + "store_checkpoint") as store:
            with self.assertRaises(UserVisibleError) as caught:
                await application.arun("series", "video", template="detailed")
            self.assertEqual(caught.exception.code, "ai_note_quality_unresolved")
            store.assert_called_once()
            operation, identity, partial = store.call_args.args
            self.assertEqual(operation, "ai-summary")
            self.assertEqual(identity, generator._checkpoint_identity(_arguments()))
            self.assert_resumable_draft(partial)
            load.return_value = partial
            with self.assertRaises(UserVisibleError) as retried:
                await application.arun("series", "video", template="detailed")
            self.assertEqual(retried.exception.code, "ai_note_quality_unresolved")
            self.assert_checkpoint_identity(load.call_args, operation=operation, identity=identity)
            store.assert_called_once()
        self.assertEqual([item[1] for item in gateway.calls], [AiSummaryPayload, ReviewReceipt, ReviewReceipt])
        workspace.save_video_ai_summary.assert_not_called()
        workspace.update_video_ai_summary.assert_not_called()
        refresher.upsert_video.assert_not_called()

    async def test_cancellation_before_review_request_never_publishes_or_caches_draft(self):
        gateway = _Gateway()
        gateway.after_call = lambda count: asyncio.current_task().cancel() if count == 1 else None
        generator = LiteLLMNoteGenerator(gateway, review_enabled=True)
        prefix = "backend.video_summary.infrastructure.llm.litellm_note_generator."
        with patch(prefix + "NoteQualityReviewer", return_value=_Reviewer()), \
                patch(prefix + "checkpoint_enabled", return_value=True), patch(prefix + "load_checkpoint", return_value=None), \
                patch(prefix + "store_checkpoint") as store:
            task = asyncio.create_task(generator.arun_ai_summary(**_arguments()))
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual(len(gateway.calls), 1)
        store.assert_not_called()

    async def test_review_request_also_passes_existing_full_context_validator(self):
        gateway = _Gateway()
        generator = LiteLLMNoteGenerator(gateway, context_window_tokens=12000, reserved_output_tokens=2000, review_enabled=True)
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=_Reviewer(oversized=True)):
            with self.assertRaises(UserVisibleError) as caught:
                await generator.arun_ai_summary(**_arguments())
        self.assertEqual(caught.exception.code, "ai_note_context_too_small")
        self.assertEqual(len(gateway.calls), 1)

    async def test_checkpoint_stores_draft_step_before_reviewed_final_and_separates_review_flags(self):
        gateway = _Gateway()
        generator = LiteLLMNoteGenerator(gateway, review_enabled=True)
        unreviewed = LiteLLMNoteGenerator(gateway, review_enabled=False)
        arguments = _arguments()
        reviewed_identity = generator._checkpoint_identity(arguments)
        unreviewed_identity = unreviewed._checkpoint_identity(arguments)
        self.assertIsNotNone(reviewed_identity)
        self.assertIsNotNone(unreviewed_identity)
        self.assertNotEqual(reviewed_identity, unreviewed_identity)
        prefix = "backend.video_summary.infrastructure.llm.litellm_note_generator."
        with patch(prefix + "NoteQualityReviewer", return_value=_Reviewer()), \
                patch(prefix + "checkpoint_enabled", return_value=True), patch(prefix + "load_checkpoint", return_value=None) as load, \
                patch(prefix + "store_checkpoint") as store:
            result = await generator.arun_ai_summary(**arguments)
            self.assertEqual(store.call_count, 2)
            draft, final = [stored.args for stored in store.call_args_list]
            self.assertEqual(draft[:2], ("ai-summary", reviewed_identity))
            self.assertEqual(final[:2], ("ai-summary", reviewed_identity))
            self.assert_resumable_draft(draft[2])
            self.assertEqual(_note_from_checkpoint(final[2]), result)
            load.return_value = final[2]
            self.assertEqual(await generator.arun_ai_summary(**arguments), result)
            self.assert_checkpoint_identity(load.call_args, operation="ai-summary", identity=reviewed_identity)
            self.assertEqual(store.call_count, 3)
            migrated = store.call_args_list[-1].args
            self.assertEqual(migrated[:2], ("ai-summary", reviewed_identity))
            self.assertEqual(_note_from_checkpoint(migrated[2]), result)
        self.assertEqual([item[1] for item in gateway.calls], [AiSummaryPayload, ReviewReceipt])
        self.assertIn("补齐实际验收结果", result.content)

    def test_cached_note_keeps_protected_literals_but_rejects_undeclared_prose_citations(self):
        protected_content = (
            "# 完整课程\n\n"
            "独立说明。\n\n"
            "`字面数字 [1]`\n\n"
            "`arr[1]` $A[1]$ [1](https://example.invalid)\n\n"
            "```c\nint x = arr[1]; /* [1] */\n```"
        )
        payload = {
            "content": protected_content,
            "note_visual_mode": "off",
            "note_max_images": 0,
            "note_image_min_gap_seconds": 5,
            "visual_evidence": [],
            "citations": [],
        }
        restored = _validated_note_from_checkpoint(payload, _arguments())
        self.assertEqual(restored.content, protected_content)
        self.assertEqual(restored.citations, ())

        payload["content"] = "# 完整课程\n\n普通正文中的未声明角标 [1] 不能被缓存绕过。"
        with self.assertRaisesRegex(ValueError, "undeclared citation marker"):
            _validated_note_from_checkpoint(payload, _arguments())

    async def test_disabled_visual_context_is_not_reintroduced_by_reviewer(self):
        arguments = _arguments()
        arguments["visual_context"] = VideoAiNoteVisualContextDTO(frames=[], evidence_text="旧视觉上下文")
        reviewer = _Reviewer()
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=reviewer):
            await LiteLLMNoteGenerator(_Gateway(), review_enabled=True).arun_ai_summary(**arguments)
        self.assertEqual(reviewer.inputs[0]["additional_evidence"], "")

    async def test_enabled_saved_visual_evidence_is_kept_for_review(self):
        arguments = _arguments()
        arguments["visual_context"] = VideoAiNoteVisualContextDTO(frames=[], evidence_text="已保存的可靠画面事实")
        arguments["multimodal_enabled"] = True
        reviewer = _Reviewer()
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=reviewer):
            await LiteLLMNoteGenerator(_Gateway(), review_enabled=True).arun_ai_summary(**arguments)
        self.assertEqual(reviewer.inputs[0]["additional_evidence"], "已保存的可靠画面事实")

    async def test_long_draft_parts_are_merged_before_full_source_review(self):
        arguments = _arguments()
        segments = [TranscriptSegmentDTO(index * 10, (index + 1) * 10, f"独有来源{index}" + "完整参数与验证" * 120)
            for index in range(4)]
        arguments["transcript"] = replace(arguments["transcript"], segments=segments)
        gateway = _Gateway()
        reviewer = _Reviewer()
        with patch("backend.video_summary.infrastructure.llm.litellm_note_generator.NoteQualityReviewer", return_value=reviewer):
            await LiteLLMNoteGenerator(gateway, context_window_tokens=8000, reserved_output_tokens=1000,
                review_enabled=True).arun_ai_summary(**arguments)
        self.assertGreater(len([call for call in gateway.calls if call[1] is AiSummaryPayload]), 1)
        self.assertEqual(len(reviewer.inputs), 1)
        self.assertEqual(reviewer.inputs[0]["transcript"].segments, segments)
        self.assertIs(gateway.calls[-1][1], ReviewReceipt)

    def test_configured_production_generator_keeps_experimental_review_disabled_with_unchanged_context_budget(self):
        root = Path(__file__).resolve().parents[1]
        settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=12000, reserved_output_tokens=2345))
        prefix = "backend.video_summary.infrastructure.llm.litellm_note_generator."
        with patch(prefix + "ensure_settings_file"), patch(prefix + "Path.read_text", return_value="isolated-settings"), \
                patch(prefix + "load_effective_settings", return_value=settings), \
                patch(prefix + "build_litellm_completion_gateway", return_value=_Gateway()):
            generator = ConfiguredNoteGenerator(root)._get_generator()
        self.assertFalse(generator._review_enabled)
        self.assertTrue(generator._review_thin_notes)
        self.assertEqual(generator._context_window_tokens, 12000)
        self.assertEqual(generator._reserved_output_tokens, 2345)

    def test_import_pipeline_keeps_experimental_review_disabled_without_changing_provider_or_context(self):
        root = Path(__file__).resolve().parents[1]
        gateway = _Gateway()
        settings = SimpleNamespace(
            agent_context=SimpleNamespace(window_tokens=12000, reserved_output_tokens=2345),
            asr=SimpleNamespace(transcript_enhancement_enabled=False),
            generation=SimpleNamespace(max_visual_input_images=20, ai_summary_multimodal_enabled=True,
                note_visual_mode="off", note_max_images=30, note_image_min_gap_seconds=5, chapter_visual_mode="off"))
        runtime = SimpleNamespace(gateway=gateway, transcriber=Mock(), summarizer=Mock())
        prefix = "backend.video_summary.infrastructure.application_builders."
        with patch(prefix + "load_effective_settings", return_value=settings), \
                patch(prefix + "build_video_summary_runtime", return_value=runtime), \
                patch(prefix + "TemporaryGenerationArtifactStore"), patch(prefix + "FfmpegMediaProcessor"), \
                patch(prefix + "ConcurrentAiSummaryRunner") as runner, patch(prefix + "GenerateVideoSummary"):
            build_video_summary_application(root / "config/settings.toml", root)
        generator = runner.call_args.kwargs["generator"]
        self.assertFalse(generator._review_enabled)
        self.assertTrue(generator._review_thin_notes)
        self.assertIs(generator._gateway, gateway)
        self.assertEqual(generator._context_window_tokens, 12000)
        self.assertEqual(generator._reserved_output_tokens, 2345)


if __name__ == "__main__":
    unittest.main()
