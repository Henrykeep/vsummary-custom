from dataclasses import replace
import re
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryPayload,
    LiteLLMNoteGenerator,
    _NoteSource,
    _note_checkpoint_payload,
    _note_from_checkpoint,
    _note_part_result,
    _merge_note_parts,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
)
from backend.video_summary.library.markdown_citations import numeric_citation_markers
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoAiNoteVisualContextDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator."
MESSAGE = "返回的来源定位均无法校验，未覆盖原有笔记"


def _transcript():
    return VideoTranscriptDTO("series", "video", "完整课程", 60, [TranscriptSegmentDTO(10, 20, "真实来源内容。")])


def _citation(**changes):
    return {"citation_id": 1, "source_type": "transcript", "source_id": "transcript-1", "timestamp_seconds": 10, **changes}


def _options():
    return dict(transcript=_transcript(), allowed_timestamps=(), note_visual_mode="off", note_max_images=0,
        note_image_min_gap_seconds=5)


class _Gateway:
    cache_identity = "note-citation-integrity-test"

    def __init__(self, kind="transcript", invalid_at=1):
        self.kind = kind
        self.invalid_at = invalid_at
        self.calls = []

    def complete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append(messages)
        source = re.search(r"<source source_id=(\S+) source_type=transcript start=(\S+) end=", messages[0]["content"])
        citation = _citation(source_id=source[1], timestamp_seconds=float(source[2])) if source else _citation()
        if len(self.calls) == self.invalid_at:
            citation.update(source_id="missing-source", timestamp_seconds=999, source_type=self.kind)
        return AiSummaryPayload(markdown=["# 完整课程", "专业结论 [1]"], citations=[citation])

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)


class _ConfiguredGenerator:
    def __init__(self, generator):
        self.generator = generator

    def run_ai_summary(self, **arguments):
        return self.generator.run_ai_summary(**arguments, multimodal_enabled=False,
            note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)

    async def arun_ai_summary(self, **arguments):
        return await self.generator.arun_ai_summary(**arguments, multimodal_enabled=False,
            note_visual_mode="off", note_max_images=0, note_image_min_gap_seconds=5)


class NoteCitationIntegrityTests(unittest.TestCase):
    def assert_unverified(self, callback):
        with self.assertRaises(UserVisibleError) as caught:
            callback()
        self.assertEqual(caught.exception.code, "ai_note_citations_unverified")
        self.assertIn(MESSAGE, str(caught.exception))

    def test_long_part_rejects_explicit_citations_when_none_can_be_verified(self):
        sources = [_NoteSource("transcript-1", "transcript", 10, 20, "真实来源内容。", 1)]
        cases = {
            "missing_source": ("专业结论 [1]", [_citation(source_id=None)]),
            "foreign_source": ("专业结论 [1]", [_citation(source_id="transcript-999")]),
            "wrong_type": ("专业结论 [1]", [_citation(source_type="visual")]),
            "wrong_timestamp": ("专业结论 [1]", [_citation(timestamp_seconds=11)]),
            "nonfinite_timestamp": ("专业结论 [1]", [_citation(timestamp_seconds=float("nan"))]),
            "nonpositive_id": ("专业结论 [0]", [_citation(citation_id=0)]),
            "missing_marker": ("专业结论", [_citation()]),
            "duplicate_declaration": ("专业结论 [1]", [_citation(), _citation()]),
        }
        for kind, (markdown, citations) in cases.items():
            with self.subTest(kind=kind):
                payload = AiSummaryPayload(markdown=markdown, citations=citations)
                self.assert_unverified(lambda: _note_part_result(payload, sources, _transcript()))

    def test_short_visual_prefilter_cannot_silently_drop_every_declared_reference(self):
        for evidence in ([], [{"timestamp_seconds": 999, "text": "无法定位的画面描述"}]):
            with self.subTest(evidence=evidence):
                payload = AiSummaryPayload(markdown="图中显示结论 [1]", visual_evidence=evidence,
                    citations=[_citation(source_type="visual", timestamp_seconds=999)])
                self.assert_unverified(lambda: _to_generated_note(payload=payload, **_options()))

    def test_short_degradation_rejects_total_citation_loss(self):
        cases = {
            "wrong_timestamp": ("专业结论 [1]", [_citation(timestamp_seconds=999)]),
            "negative_timestamp": ("专业结论 [1]", [_citation(timestamp_seconds=-1)]),
            "nonfinite_timestamp": ("专业结论 [1]", [_citation(timestamp_seconds=float("nan"))]),
            "unverified_visual": ("图中显示结论 [1]", [_citation(source_type="visual")]),
            "nonpositive_id": ("专业结论 [0]", [_citation(citation_id=0)]),
            "missing_marker": ("专业结论", [_citation()]),
            "duplicate_declaration": ("专业结论 [1]", [_citation(), _citation()]),
        }
        for kind, (markdown, citations) in cases.items():
            with self.subTest(kind=kind):
                payload = AiSummaryPayload(markdown=markdown, citations=citations)
                self.assert_unverified(lambda: _to_generated_note_with_degraded_citations(payload=payload, **_options()))

    def test_genuinely_uncited_content_and_literal_markdown_remain_compatible(self):
        markdown = "# 合法正文\n独立说明。`字面数字 [1]`\n`arr[1]`\n$A[1]$\n[1](https://example.invalid)\n```text\n[1]\n```"
        payload = AiSummaryPayload(markdown=markdown)
        sources = [_NoteSource("transcript-1", "transcript", 10, 20, "真实来源内容。", 1)]
        part, citations = _note_part_result(payload, sources, _transcript())
        self.assertEqual(part, markdown)
        self.assertEqual(citations, [])
        for convert in (_to_generated_note, _to_generated_note_with_degraded_citations):
            with self.subTest(convert=convert.__name__):
                note = convert(payload=payload, **_options())
                self.assertEqual(note.content, markdown)
                self.assertEqual(note.citations, ())
                self.assertEqual(_note_from_checkpoint(_note_checkpoint_payload(note)), note)

    def test_partially_valid_citations_keep_existing_cleanup_behavior(self):
        markdown = "有效结论 [1]，另一结论 [2]。\n`arr[2]` $A[2]$ [2](https://example.invalid)\n`字面数字 [3]`"
        expected = markdown.replace("另一结论 [2]", "另一结论 ")
        payload = AiSummaryPayload(markdown=markdown, citations=[_citation(),
            _citation(citation_id=2, source_id="foreign-source", timestamp_seconds=999)])
        sources = [_NoteSource("transcript-1", "transcript", 10, 20, "真实来源内容。", 1)]
        part, citations = _note_part_result(payload, sources, _transcript())
        self.assertEqual(part, expected)
        self.assertEqual([citation.id for citation in citations], ["1"])
        note = _to_generated_note_with_degraded_citations(payload=payload, **_options())
        self.assertEqual(note.content, expected)
        self.assertEqual([citation.id for citation in note.citations], ["1"])

    def test_merge_rejects_undeclared_markers_and_keeps_protected_literals(self):
        sources = [_NoteSource("transcript-1", "transcript", 10, 20, "真实来源内容。", 1)]
        cited_markdown = (
            "# 第一段\n有效结论 [1]。\n"
            "残留 [220]。\n"
            "`arr[220]`\n"
            "$A[221]$\n"
            "[222](https://example.invalid)\n"
            "```text\n[223]\n```"
        )
        with self.assertRaises(UserVisibleError) as caught:
            _note_part_result(
                AiSummaryPayload(markdown=cited_markdown, citations=[_citation()]),
                sources,
                _transcript(),
            )
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

        literal_part = "# 第二段\n没有验证引用，`字面数字 [220]` 保留。"
        merged = _merge_note_parts(
            "课程",
            [(literal_part, [])],
            [],
            [],
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=5,
        )
        self.assertIn("`字面数字 [220]` 保留", merged.content)
        self.assertEqual(merged.citations, ())
        self.assertEqual(numeric_citation_markers(merged.content), [])

        with self.assertRaises(UserVisibleError) as caught:
            _merge_note_parts(
                "课程",
                [("# 第三段\n残留 [220]", [])],
                [],
                [],
                note_visual_mode="off",
                note_max_images=0,
                note_image_min_gap_seconds=5,
            )
        self.assertEqual(caught.exception.code, "ai_note_citations_undeclared")

    def test_short_visual_cleanup_retains_valid_transcript_reference(self):
        payload = AiSummaryPayload(markdown="有效结论 [1]，画面描述 [2]。", citations=[_citation(),
            _citation(citation_id=2, source_type="visual")])
        note = _to_generated_note(payload=payload, **_options())
        self.assertEqual(note.content, "有效结论 [1]，画面描述 。")
        self.assertEqual([citation.id for citation in note.citations], ["1"])


class NoteCitationPublicationTests(unittest.IsolatedAsyncioTestCase):
    async def test_invalid_citations_never_publish_and_only_prior_valid_steps_are_cached(self):
        for asynchronous in (False, True):
            for scenario in ("short_transcript", "short_visual", "long_first", "long_after_valid"):
                with self.subTest(asynchronous=asynchronous, scenario=scenario):
                    long_note = scenario.startswith("long")
                    gateway = _Gateway(kind="visual" if scenario == "short_visual" else "transcript",
                        invalid_at=2 if scenario == "long_after_valid" else 1)
                    generator = LiteLLMNoteGenerator(gateway, context_window_tokens=100000,
                        reserved_output_tokens=1000 if long_note else 20000)
                    transcript = _transcript()
                    if long_note:
                        transcript = replace(transcript, segments=[TranscriptSegmentDTO(10, 30, "完整原文" * 400),
                            TranscriptSegmentDTO(30, 60, "后续原文" * 400)])
                    previous = SimpleNamespace(title="上一版", content="保留原有笔记", citations=["previous"])
                    workspace = Mock()
                    workspace.get_video_transcript.return_value = transcript
                    workspace.get_video_ai_summary.return_value = previous
                    refresher = Mock()
                    application = GenerateVideoAiSummary(workspace, _ConfiguredGenerator(generator), refresher,
                        multimodal_enabled=False)
                    with patch(MODULE + "checkpoint_enabled", return_value=True), \
                            patch(MODULE + "load_checkpoint", return_value=None) as load, \
                            patch(MODULE + "store_checkpoint") as store:
                        with self.assertRaises(UserVisibleError) as caught:
                            if asynchronous:
                                await application.arun("series", "video", template="detailed")
                            else:
                                application.run("series", "video", template="detailed")
                    self.assertEqual(caught.exception.code, "ai_note_citations_unverified")
                    self.assertIn(MESSAGE, str(caught.exception))
                    self.assertEqual(len(gateway.calls), gateway.invalid_at)
                    if asynchronous:
                        load.assert_called_once()
                    if asynchronous and scenario == "long_after_valid":
                        store.assert_called_once()
                        operation, identity, partial = store.call_args.args
                        loaded_operation, loaded_identities = load.call_args.args
                        self.assertEqual(loaded_operation, operation)
                        self.assertIsInstance(loaded_identities, tuple)
                        self.assertEqual(loaded_identities[0], identity)
                        self.assertEqual(operation, "ai-summary")
                        self.assertEqual(partial["checkpoint_kind"], "ai-summary-steps")
                        self.assertNotIn("content", partial)
                        self.assertEqual(len(partial["steps"]), 1)
                        accepted = AiSummaryPayload.model_validate(partial["steps"][0]["response"])
                        self.assertEqual(len(accepted.citations), 1)
                        self.assertEqual(accepted.citations[0].source_id, "transcript-1-piece-1")
                        self.assertEqual(accepted.citations[0].timestamp_seconds, 10)
                    else:
                        store.assert_not_called()
                    workspace.save_video_ai_summary.assert_not_called()
                    workspace.update_video_ai_summary.assert_not_called()
                    refresher.upsert_video.assert_not_called()
                    self.assertEqual(previous.content, "保留原有笔记")


if __name__ == "__main__":
    unittest.main()
