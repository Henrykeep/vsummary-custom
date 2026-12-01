"""End-to-end coverage for the opt-in thin detailed-note review gate."""

from dataclasses import replace
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel

import backend.video_summary.infrastructure.llm.litellm_note_generator as note_module
from backend.core.citations import CitationReference
from backend.core.errors import UserVisibleError
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
    _note_is_obviously_thin,
)
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"
TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"


class ReviewReceipt(BaseModel):
    accepted: bool


def _transcript(characters=2_600):
    first = characters // 2
    second = characters - first
    return VideoTranscriptDTO(
        "series",
        "video",
        "完整课程",
        300,
        [
            TranscriptSegmentDTO(0, 150, "课" * first),
            TranscriptSegmentDTO(150, 300, "尾" * second),
        ],
    )


def _arguments(*, template="detailed", transcript=None):
    return {
        "transcript": transcript or _transcript(),
        "summary": None,
        "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
        "template": template,
        "multimodal_enabled": False,
        "note_visual_mode": "off",
        "note_max_images": 0,
        "note_image_min_gap_seconds": 5,
    }


class _Gateway:
    cache_identity = "isolated-thin-note-review"

    def __init__(self, draft):
        self.draft = draft
        self.calls = []
        self.options = []

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((messages, response_model))
        self.options.append(kwargs)
        if response_model is AiSummaryPayload:
            return AiSummaryPayload(markdown=self.draft, citations=[])
        return ReviewReceipt(accepted=True)

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class _Reviewer:
    def __init__(self, *, suffix="", failure=False):
        self.suffix = suffix
        self.failure = failure
        self.inputs = []

    def review_requests(self, **arguments):
        self.inputs.append(arguments)
        request = SimpleNamespace(
            messages=[{"role": "user", "content": "完整来源复核材料"}],
            response_model=ReviewReceipt,
        )
        received = yield request
        if not received.accepted:
            raise AssertionError("review receipt was not forwarded")
        if self.failure:
            raise UserVisibleError(
                "ai_note_quality_unresolved",
                "复核失败，未发布。",
            )
        content = arguments["note"].content + self.suffix
        return replace(arguments["note"], content=content)


class NoteThinReviewTests(unittest.IsolatedAsyncioTestCase):
    async def test_long_detailed_outline_triggers_one_bounded_review_then_returns_completion(self):
        transcript = _transcript()
        arguments = _arguments(transcript=transcript)
        gateway = _Gateway("# 主题\n\n只有一条短提纲。")
        reviewer = _Reviewer(suffix="\n\n" + "补齐完整教学解释与验证结果。" * 40)
        generator = LiteLLMNoteGenerator(
            gateway,
            context_window_tokens=100_000,
            reserved_output_tokens=2_000,
            review_thin_notes=True,
        )

        with patch(f"{NOTE_MODULE}.NoteQualityReviewer", return_value=reviewer):
            result = await generator.arun_ai_summary(**arguments)

        models = [model for _messages, model in gateway.calls]
        self.assertTrue(models)
        self.assertEqual(models[-1], ReviewReceipt)
        self.assertEqual(models.count(ReviewReceipt), 1)
        self.assertTrue(
            all(model in {AiSummaryPayload, ReviewReceipt} for model in models)
        )
        self.assertEqual(len(reviewer.inputs), 1)
        self.assertEqual(reviewer.inputs[0]["transcript"], transcript)
        self.assertGreaterEqual(
            sum(len(segment.text) for segment in reviewer.inputs[0]["transcript"].segments),
            2_000,
        )
        self.assertEqual(gateway.options[-1]["timeout"], 420)
        self.assertEqual(gateway.options[-1]["retries"], 0)
        self.assertIn("补齐完整教学解释与验证结果", result.content)

    async def test_normal_detailed_minimal_short_source_and_disabled_flag_skip_review(self):
        cases = (
            (
                "normal-detailed",
                "detailed",
                _transcript(),
                "# 主题\n\n" + "完整解释、操作步骤、验证结果和适用边界。" * 20,
                True,
            ),
            (
                "minimal",
                "minimal",
                _transcript(),
                "# 主题\n\n短摘要。",
                True,
            ),
            (
                "short-source",
                "detailed",
                VideoTranscriptDTO(
                    "series",
                    "video",
                    "短课程",
                    30,
                    [TranscriptSegmentDTO(0, 30, "课" * 1_999)],
                ),
                "# 主题\n\n短正文。",
                True,
            ),
            (
                "disabled-flag",
                "detailed",
                _transcript(),
                "# 主题\n\n短正文。",
                False,
            ),
        )
        for name, template, transcript, draft, enabled in cases:
            with self.subTest(name=name), patch(f"{NOTE_MODULE}.NoteQualityReviewer") as reviewer_class:
                gateway = _Gateway(draft)
                generator = LiteLLMNoteGenerator(
                    gateway,
                    review_thin_notes=enabled,
                )
                await generator.arun_ai_summary(
                    **_arguments(template=template, transcript=transcript)
                )
                reviewer_class.assert_not_called()
                self.assertEqual(
                    [model for _messages, model in gateway.calls],
                    [AiSummaryPayload],
                )

    async def test_review_that_remains_thin_raises_without_publish(self):
        arguments = _arguments()
        gateway = _Gateway("# 主题\n\n仍然只有短提纲。")
        generator = LiteLLMNoteGenerator(gateway, review_thin_notes=True)
        workspace = Mock()
        workspace.get_video_transcript.return_value = arguments["transcript"]

        async def generate(**call_arguments):
            return await generator.arun_ai_summary(
                **call_arguments,
                multimodal_enabled=False,
                note_visual_mode="off",
                note_max_images=0,
                note_image_min_gap_seconds=5,
            )

        configured = Mock(arun_ai_summary=AsyncMock(side_effect=generate))
        refresher = Mock()
        application = GenerateVideoAiSummary(
            workspace,
            configured,
            refresher,
            multimodal_enabled=False,
        )

        with patch(
            f"{NOTE_MODULE}.NoteQualityReviewer",
            return_value=_Reviewer(),
        ):
            with self.assertRaises(UserVisibleError) as caught:
                await application.arun("series", "video", template="detailed")

        self.assertEqual(caught.exception.code, "ai_note_detail_incomplete")
        self.assertEqual(
            [model for _messages, model in gateway.calls],
            [AiSummaryPayload, ReviewReceipt],
        )
        workspace.save_video_ai_summary.assert_not_called()
        workspace.update_video_ai_summary.assert_not_called()
        refresher.upsert_video.assert_not_called()

    async def test_review_failure_reuses_draft_checkpoint_without_second_draft_request(self):
        arguments = _arguments()
        gateway = _Gateway("# 主题\n\n先保留短提纲。")
        generator = LiteLLMNoteGenerator(gateway, review_thin_notes=True)
        first_review = _Reviewer(failure=True)
        second_review = _Reviewer(
            suffix="\n\n" + "从已保存草稿补齐教学细节与实际结果。" * 40
        )
        TEST_ROOT.mkdir(parents=True, exist_ok=True)

        with tempfile.TemporaryDirectory(
            dir=TEST_ROOT,
            prefix="thin-note-review-",
        ) as temporary:
            with bind_generation_checkpoints(Path(temporary), "thin-review-resume"):
                with patch(
                    f"{NOTE_MODULE}.NoteQualityReviewer",
                    side_effect=[first_review, second_review],
                ):
                    with self.assertRaises(UserVisibleError) as caught:
                        await generator.arun_ai_summary(**arguments)
                    result = await generator.arun_ai_summary(**arguments)

        self.assertEqual(caught.exception.code, "ai_note_quality_unresolved")
        self.assertEqual(
            [model for _messages, model in gateway.calls],
            [AiSummaryPayload, ReviewReceipt, ReviewReceipt],
        )
        self.assertEqual(
            sum(model is AiSummaryPayload for _messages, model in gateway.calls),
            1,
        )
        self.assertEqual(len(first_review.inputs), 1)
        self.assertEqual(len(second_review.inputs), 1)
        self.assertIn("从已保存草稿补齐教学细节", result.content)

    def test_note_count_ignores_citations_images_and_generated_uncertainty(self):
        transcript = _transcript(2_000)
        citation = CitationReference(
            id="1",
            label="课程",
            source_type="transcript",
            search_scope="transcript",
            slots=[],
        )
        metadata = (
            "\n\n" + "[1]" * 500
            + "\n\n" + "[[IMG:101.822]]" * 100
            + "\n\n## 无法读取的画面\n\n" + "该图片文字无法确认。" * 200
            + "\n\n## 画面中未确认的细节\n\n" + "UART 参数无法辨认。" * 200
        )

        thin = GeneratedVideoAiNoteDTO(
            content="# 主题\n\n短正文。" + metadata,
            note_visual_mode="screenshots",
            note_max_images=30,
            note_image_min_gap_seconds=5,
            visual_evidence=(),
            citations=(citation,),
        )
        complete = replace(
            thin,
            content="# 主题\n\n" + "课" * 600,
        )

        self.assertTrue(_note_is_obviously_thin(thin, transcript))
        self.assertFalse(_note_is_obviously_thin(complete, transcript))

    def test_policy_flag_changes_checkpoint_identity(self):
        gateway = _Gateway("# 主题")
        arguments = _arguments()
        default = LiteLLMNoteGenerator(gateway)
        disabled = LiteLLMNoteGenerator(gateway, review_thin_notes=False)
        enabled = LiteLLMNoteGenerator(gateway, review_thin_notes=True)

        self.assertFalse(default._review_thin_notes)
        self.assertEqual(
            default._checkpoint_identity(arguments),
            disabled._checkpoint_identity(arguments),
        )
        disabled_identity = disabled._checkpoint_identity(arguments)
        enabled_identity = enabled._checkpoint_identity(arguments)

        self.assertIsNotNone(disabled_identity)
        self.assertIsNotNone(enabled_identity)
        self.assertNotEqual(disabled_identity, enabled_identity)

    def test_only_disabled_policy_retains_keyless_r26_checkpoint_identity(self):
        gateway = _Gateway("# 主题")
        arguments = _arguments()
        compatible = (
            note_module.R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT,
            note_module.R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT,
        )
        with patch.object(
            note_module,
            "NOTE_CHECKPOINT_SEMANTIC_VERSION",
            note_module.R27_R26_COMPATIBLE_SEMANTIC_VERSION,
        ), patch.object(
            note_module,
            "checkpoint_identity",
            wraps=note_module.checkpoint_identity,
        ) as digest:
            disabled = LiteLLMNoteGenerator(gateway, review_thin_notes=False)
            disabled._semantic_implementation_snapshot = compatible
            disabled_identities = disabled._checkpoint_identities(arguments)
            disabled_payloads = [dict(call.args[0]) for call in digest.call_args_list]

            digest.reset_mock()
            enabled = LiteLLMNoteGenerator(gateway, review_thin_notes=True)
            enabled._semantic_implementation_snapshot = compatible
            enabled_identities = enabled._checkpoint_identities(arguments)
            enabled_payloads = [dict(call.args[0]) for call in digest.call_args_list]

        self.assertEqual(len(disabled_identities), 2)
        self.assertIs(disabled_payloads[0]["review_thin_notes"], False)
        self.assertNotIn("review_thin_notes", disabled_payloads[1])
        self.assertEqual(len(enabled_identities), 1)
        self.assertEqual(len(enabled_payloads), 1)
        self.assertIs(enabled_payloads[0]["review_thin_notes"], True)


if __name__ == "__main__":
    unittest.main()
