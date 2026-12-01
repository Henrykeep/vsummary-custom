from dataclasses import replace
import json
from pathlib import Path
import unittest

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import _build_json_mode_messages, _build_prompt_fallback_messages
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation import SummaryPayload
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.prompts.summary import (
    build_chunk_prompt,
    build_document_prompt,
    build_transcript_document_prompt,
    chunk_segments,
    split_text_to_fit,
)
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm.litellm_summarizer import (
    LiteLLMCompletionSummarizer,
    _estimate_tokens,
    _merge_summary_payloads,
    _request_tokens,
    _should_use_direct_summary,
)


class _Gateway:
    def __init__(self, text_factory=None):
        self.text_requests = []
        self.document_requests = []
        self.text_results = []
        self.documents = []
        self.text_factory = text_factory or (lambda index: f"第{index}片独有反例与完整步骤")
        self.after_document = None
        self.document_failure = None
        self.summarizer = None

    async def acomplete_text(self, messages, **kwargs):
        prompt = messages[0]["content"]
        if _request_tokens(prompt, structured=False) > self.summarizer._input_limit():
            raise AssertionError("Simulated model received an oversized text request")
        self.text_requests.append(prompt)
        result = self.text_factory(len(self.text_requests))
        self.text_results.append(result)
        return result

    async def acomplete_structured(self, messages, **kwargs):
        prompt = messages[0]["content"]
        if _request_tokens(prompt, structured=True) > self.summarizer._input_limit():
            raise AssertionError("Simulated model received an oversized structured request")
        if "max_tokens" in kwargs:
            raise AssertionError("Input planning must not reduce the configured output reserve")
        self.document_requests.append(prompt)
        index = len(self.document_requests)
        if self.document_failure is not None and index == 2:
            raise self.document_failure
        result = _document(index)
        self.documents.append(result)
        if self.after_document is not None:
            self.after_document()
        return result


def _document(index, *, start=0, end=30):
    return SummaryPayload.model_validate({
        "title": f"分批标题{index}",
        "one_sentence_summary": f"完整速览{index}",
        "core_problem": f"完整问题{index}",
        "chapters": [{
            "id": "chapter-1", "title": f"章节{index}", "start_seconds": start,
            "end_seconds": end, "image_timestamp_seconds": start,
            "summary": f"完整正文{index}\n\n公式、前提、反例和边界{index}",
            "key_points": [f"完整要点{index}", f"不应去重的重复说明{index}"],
        }],
        "key_takeaways": [f"结论{index}"],
    })


class SummaryChunkBudgetTests(unittest.TestCase):
    def test_single_oversized_segment_preserves_text_and_original_times(self):
        text = "  首行\n" + "中英mixed🙂公式\\alpha  " * 100 + "\n末尾独有反例  "
        original = TranscriptSegment(1.25, 90.5, text)
        chunks = chunk_segments([original], max_chars=200)
        fragments = [segment for chunk in chunks for segment in chunk]
        self.assertGreater(len(chunks), 1)
        self.assertEqual("".join(segment.text for segment in fragments), text)
        self.assertTrue(all((segment.start_seconds, segment.end_seconds) == (1.25, 90.5) for segment in fragments))
        self.assertTrue(all(sum(len(segment.text) + 32 for segment in chunk) <= 200 for chunk in chunks))

    def test_complete_prompt_callback_splits_long_segment_and_keeps_order(self):
        video = VideoAsset(Path("D:/unused.mp4"), "很长的标题" * 20, 90)
        segments = [TranscriptSegment(0, 30, "首段"), TranscriptSegment(30, 60, "完整原文🙂" * 500), TranscriptSegment(60, 90, "末尾")]
        fits = lambda candidate: _request_tokens(build_chunk_prompt(video, candidate, 1), structured=False) <= 1000
        chunks = chunk_segments(segments, max_chars=None, fits=fits)
        self.assertTrue(all(fits(chunk) for chunk in chunks))
        self.assertEqual("".join(segment.text for chunk in chunks for segment in chunk), "".join(segment.text for segment in segments))
        self.assertEqual(segments[1].text, "完整原文🙂" * 500)

    def test_character_and_prompt_boundary_are_inclusive(self):
        segment = TranscriptSegment(0, 1, "汉字🙂")
        self.assertEqual(chunk_segments([segment], max_chars=len(segment.text) + 32), [[segment]])
        self.assertEqual(split_text_to_fit("甲乙丙丁", lambda value: len(value) <= 4), ["甲乙丙丁"])
        self.assertEqual(split_text_to_fit("甲乙丙丁戊", lambda value: len(value) <= 4), ["甲乙丙丁", "戊"])

    def test_impossible_budget_raises_without_dropping_text(self):
        with self.assertRaises(ValueError):
            chunk_segments([TranscriptSegment(0, 1, "内容")], max_chars=32)
        with self.assertRaises(ValueError):
            split_text_to_fit("完整内容", lambda value: False)

    def test_structured_request_budget_includes_schema_and_wrappers(self):
        prompt = "材料正文"
        self.assertGreater(_request_tokens(prompt, structured=True), _request_tokens(prompt, structured=False))
        self.assertGreater(_request_tokens(prompt, structured=False), _estimate_tokens(prompt))
        video = VideoAsset(Path("D:/unused.mp4"), "课程", 30)
        transcript = Transcript("zh", [TranscriptSegment(0, 30, "原文")])
        direct_prompt = build_transcript_document_prompt(video, transcript)
        context = int((_request_tokens(direct_prompt, structured=False) + 10) / 0.85)
        self.assertFalse(_should_use_direct_summary(
            video=video, transcript=transcript, context_window_tokens=context, reserved_output_tokens=0,
            direct_summary_threshold_ratio=1, max_visual_frames=0,
        ))

    def test_estimate_covers_both_schema_fallback_message_envelopes(self):
        prompt = "原文\n公式：\\alpha，以及字符串 \"quoted\""
        for builder in (_build_json_mode_messages, _build_prompt_fallback_messages):
            messages = builder(messages=[{"role": "user", "content": prompt}], response_model=SummaryPayload, validation_error=None)
            self.assertGreaterEqual(_request_tokens(prompt, structured=True), _estimate_tokens(json.dumps(messages, ensure_ascii=False)))


class SummaryContextBudgetTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.video = VideoAsset(Path("D:/unused-no-file-access.mp4"), "完整课程", 300)

    def summarizer(self, gateway, *, context=6000, reserve=1000, threshold=0.8):
        summarizer = LiteLLMCompletionSummarizer(
            gateway, context_window_tokens=context, reserved_output_tokens=reserve,
            direct_summary_threshold_ratio=threshold, summary_chunk_concurrency=2,
        )
        gateway.summarizer = summarizer
        return summarizer

    async def test_fitting_direct_request_keeps_whole_input_and_existing_response(self):
        gateway = _Gateway()
        summarizer = self.summarizer(gateway)
        transcript = Transcript("zh", [TranscriptSegment(0, 30, "前提、过程、例子与反例。")])
        document = await summarizer._summarize_uncached(self.video, transcript)
        self.assertFalse(gateway.text_requests)
        self.assertEqual(gateway.document_requests, [build_transcript_document_prompt(self.video, transcript)])
        self.assertEqual(document.summary_data, gateway.documents[0].model_dump())

    async def test_long_original_segment_is_fully_sent_with_source_times(self):
        gateway = _Gateway()
        summarizer = self.summarizer(gateway)
        original = "首部\n" + "汉字English🙂" * 4000 + "\n末尾独有反例"
        transcript = Transcript("zh", [TranscriptSegment(0, 300, original)])
        await summarizer._summarize_uncached(self.video, transcript)
        pieces = []
        for prompt in gateway.text_requests:
            body = prompt.split("转写如下：\n", 1)[1]
            self.assertTrue(body.startswith("[00:00-05:00] "))
            pieces.append(body.removeprefix("[00:00-05:00] "))
        self.assertGreater(len(pieces), 1)
        self.assertEqual("".join(pieces), original)
        self.assertEqual(transcript.segments[0].text, original)

    async def test_fitting_combine_uses_unchanged_single_document_prompt(self):
        gateway = _Gateway()
        summarizer = self.summarizer(gateway, threshold=0.01)
        transcript = Transcript("zh", [TranscriptSegment(0, 300, "完整原文" * 2000)])
        document = await summarizer._summarize_uncached(self.video, transcript)
        self.assertGreater(len(gateway.text_requests), 1)
        self.assertEqual(gateway.document_requests, [build_document_prompt(self.video, transcript, gateway.text_results)])
        self.assertEqual(document.summary_data, gateway.documents[0].model_dump())

    async def test_oversized_combine_preserves_every_summary_fragment_and_output(self):
        gateway = _Gateway(lambda index: f"开始{index}\n" + "完整推导及边界🙂" * 1100 + f"\n结尾独有反例{index}")
        summarizer = self.summarizer(gateway, threshold=0.01)
        transcript = Transcript("zh", [TranscriptSegment(0, 300, "原文" * 1000)])
        document = await summarizer._summarize_uncached(self.video, transcript)
        self.assertGreater(len(gateway.document_requests), 1)
        summary_fragments = []
        for prompt in gateway.document_requests:
            body = prompt.split("片段总结如下：\n", 1)[1]
            self.assertIn("原始字幕范围 0-300 秒", body)
            summary_fragments.append(body.split("\n", 1)[1])
        self.assertEqual("".join(summary_fragments), gateway.text_results[0])
        self.assertEqual(len(document.summary_data["chapters"]), 1)
        for payload in gateway.documents:
            chapter = payload.chapters[0]
            merged = document.summary_data["chapters"][0]
            self.assertIn(chapter.summary, merged["summary"])
            self.assertTrue(all(point in merged["key_points"] for point in chapter.key_points))
            self.assertIn(payload.one_sentence_summary, document.summary_data["one_sentence_summary"])
            self.assertIn(payload.core_problem, document.summary_data["core_problem"])
            self.assertTrue(all(point in document.summary_data["key_takeaways"] for point in payload.key_takeaways))
        SummaryPayload.model_validate(document.summary_data)

    async def test_many_chunk_outputs_are_batched_without_skipping_or_repeating(self):
        gateway = _Gateway(lambda index: f"完整小结{index}:" + "独有条件" * 450 + f"结尾{index}")
        summarizer = self.summarizer(gateway, threshold=0.01)
        transcript = Transcript("zh", [TranscriptSegment(index * 30, (index + 1) * 30, "原文" * 1000) for index in range(10)])
        document = await summarizer._summarize_uncached(self.video, transcript)
        self.assertGreater(len(gateway.text_requests), 1)
        self.assertGreater(len(gateway.document_requests), 1)
        all_requests = "\n".join(gateway.document_requests)
        for summary in gateway.text_results:
            self.assertEqual(all_requests.count(summary), 1)
        self.assertEqual(document.summary_data["key_takeaways"], [payload.key_takeaways[0] for payload in gateway.documents])

    def test_exact_complete_request_budget_is_accepted(self):
        gateway = _Gateway()
        prompt = "完整正文🙂" * 50
        required = _request_tokens(prompt, structured=True)
        context = (required * 100 + 84) // 85
        summarizer = self.summarizer(gateway, context=context, reserve=0)
        self.assertEqual(summarizer._input_limit(), required)
        summarizer._ensure_fits(prompt, structured=True)
        with self.assertRaises(UserVisibleError):
            summarizer._ensure_fits(prompt + "增", structured=True)

    async def test_invalid_window_or_oversized_templates_fail_before_any_request(self):
        for context, reserve, title in ((1000, 1000, "课程"), (1000, -1, "课程"), (1000, 500, "标题" * 10000)):
            with self.subTest(context=context, reserve=reserve):
                gateway = _Gateway()
                summarizer = self.summarizer(gateway, context=context, reserve=reserve)
                with self.assertRaises(UserVisibleError):
                    await summarizer._summarize_uncached(replace(self.video, title=title), Transcript("zh", [TranscriptSegment(0, 30, "正文")]))
                self.assertFalse(gateway.text_requests)
                self.assertFalse(gateway.document_requests)

    async def test_chunk_batch_preflight_rejects_late_oversize_before_first_request(self):
        gateway = _Gateway()
        summarizer = self.summarizer(gateway)
        chunks = [(1, [TranscriptSegment(0, 30, "短")]), (2, [TranscriptSegment(30, 60, "长" * 20000)])]
        with self.assertRaises(UserVisibleError):
            await summarizer._summarize_chunks(self.video, chunks, None)
        self.assertFalse(gateway.text_requests)

    async def test_cancellation_between_document_batches_stops_remaining_calls(self):
        gateway = _Gateway(lambda index: "完整小结" * 3000)
        cancellation = GenerationCancellationContext("mock-only")
        gateway.after_document = cancellation.request_cancel
        summarizer = self.summarizer(gateway, threshold=0.01)
        transcript = Transcript("zh", [TranscriptSegment(0, 300, "原文" * 500)])
        with self.assertRaises(GenerateCancelledError):
            await summarizer._summarize_uncached(self.video, transcript, cancellation)
        self.assertEqual(len(gateway.document_requests), 1)

    async def test_failed_document_batch_stops_remaining_calls(self):
        gateway = _Gateway(lambda index: "完整小结" * 3000)
        failure = TimeoutError("simulated failure")
        gateway.document_failure = failure
        summarizer = self.summarizer(gateway, threshold=0.01)
        transcript = Transcript("zh", [TranscriptSegment(0, 300, "原文" * 500)])
        with self.assertRaises(TimeoutError) as caught:
            await summarizer._summarize_uncached(self.video, transcript)
        self.assertIs(caught.exception, failure)
        self.assertEqual(len(gateway.document_requests), 2)

    async def test_empty_transcript_does_not_call_model(self):
        gateway = _Gateway()
        summarizer = self.summarizer(gateway)
        with self.assertRaises(UserVisibleError):
            await summarizer._summarize_uncached(self.video, Transcript("zh", []))
        self.assertFalse(gateway.text_requests)
        self.assertFalse(gateway.document_requests)


class SummaryMergeTests(unittest.TestCase):
    def test_nonoverlapping_chapters_get_global_ids_without_losing_fields(self):
        documents = [_document(1, start=0, end=20), _document(2, start=20, end=40)]
        before = [payload.model_dump() for payload in documents]
        result = _merge_summary_payloads("整篇课程", documents)
        self.assertEqual(result.title, "整篇课程")
        self.assertEqual([chapter.id for chapter in result.chapters], ["part-1-chapter-1", "part-2-chapter-1"])
        self.assertEqual([chapter.summary for chapter in result.chapters], [payload.chapters[0].summary for payload in documents])
        self.assertEqual([payload.model_dump() for payload in documents], before)

    def test_overlapping_ranges_merge_transitively_without_inventing_timestamps(self):
        documents = [_document(1, start=20, end=40), _document(2, start=0, end=30), _document(3, start=35, end=60)]
        before = [payload.model_dump() for payload in documents]
        result = _merge_summary_payloads("整篇课程", documents)
        self.assertEqual(len(result.chapters), 1)
        chapter = result.chapters[0]
        self.assertEqual((chapter.start_seconds, chapter.end_seconds), (0, 60))
        self.assertEqual(chapter.image_timestamp_seconds, 0)
        self.assertEqual(len(chapter.key_points), 6)
        for payload in documents:
            self.assertIn(payload.chapters[0].summary, chapter.summary)
            self.assertIn(payload.chapters[0].title, chapter.summary)
        self.assertEqual([payload.model_dump() for payload in documents], before)

    def test_many_overlapping_titles_fit_storage_and_remain_complete_in_body(self):
        documents = [_document(index) for index in range(1, 31)]
        for index, payload in enumerate(documents, start=1):
            payload.chapters[0].title = f"第{index}章" + "完整标题" * 14
        result = _merge_summary_payloads("课程", documents)
        self.assertEqual(len(result.chapters), 1)
        self.assertEqual(result.chapters[0].title, documents[0].chapters[0].title)
        self.assertTrue(all(len(chapter.title) <= 1024 for chapter in result.chapters))
        for payload in documents:
            self.assertIn(payload.chapters[0].title, result.chapters[0].summary)
            self.assertIn(payload.chapters[0].summary, result.chapters[0].summary)
            self.assertTrue(all(point in result.chapters[0].key_points for point in payload.chapters[0].key_points))

    def test_oversized_original_display_titles_are_preserved_in_full_body(self):
        documents = [_document(1, start=0, end=20), _document(2, start=20, end=40)]
        original_title = "超长原始章名" * 300
        documents[0].chapters[0].title = original_title
        video_title = "完整视频标题" * 300
        result = _merge_summary_payloads(video_title, documents)
        self.assertLessEqual(len(result.title), 1024)
        self.assertTrue(all(len(chapter.title) <= 1024 for chapter in result.chapters))
        self.assertIn(original_title, result.chapters[0].summary)
        self.assertIn(documents[0].chapters[0].summary, result.chapters[0].summary)
        self.assertIn(video_title, result.core_problem)
        self.assertEqual(result.chapters[1].summary, documents[1].chapters[0].summary)


if __name__ == "__main__":
    unittest.main()
