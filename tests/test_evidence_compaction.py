from copy import deepcopy
import json
from types import SimpleNamespace
import unittest

from backend.agent_graph.evidence.citations import build_citations_from_graph_result
from backend.agent_graph.evidence.transcript_anchors import number_evidence_items_for_citations
from backend.agent_graph.query.video_answer_synthesizer import AnswerSynthesisProgram
from backend.agent_graph.runtime.evidence_compaction import compact_transcript_evidence
from backend.agent_graph.runtime.nodes import _search_series_queries, _search_video_transcript, build_video_context_node


def segment(number, text=None):
    return {"start_seconds": number * 10, "end_seconds": number * 10 + 9,
            "text": text or (f"片段{number}独立知识点、前提条件、操作步骤、例子和边界。" * 60)}


def hit(identifier, segments, **overrides):
    text = " ".join(item["text"] for item in segments)
    return {"doc_id": f"doc-{identifier}", "evidence_id": f"e{identifier}",
            "series_id": "series", "video_id": "video", "title": "课程",
            "source_type": "transcript_chunk", "source_family": "transcript", "transcript_version": "snapshot-v1",
            "score": 0.9, "start_seconds": min(item["start_seconds"] for item in segments),
            "end_seconds": max(item["end_seconds"] for item in segments),
            "text": text, "snippet": text, "segments": segments,
            "best_match": {"start_seconds": segments[0]["start_seconds"], "end_seconds": segments[0]["end_seconds"],
                           "text": f"原始独有检索文字{identifier}"}, **overrides}


class EvidenceCompactionTests(unittest.TestCase):
    def test_union_preserves_all_segments_metadata_and_best_matches(self):
        original = [hit(1, [segment(1), segment(2)]), hit(2, [segment(2), segment(3)])]
        unchanged = deepcopy(original)
        result = compact_transcript_evidence(original)
        self.assertEqual(original, unchanged)
        self.assertEqual(len(result), 1)
        merged = result[0]
        self.assertEqual(merged["segments"], [segment(1), segment(2), segment(3)])
        self.assertEqual(merged["start_seconds"], 10)
        self.assertEqual(merged["end_seconds"], 39)
        for source, before in zip(merged["merged_evidence"], original, strict=True):
            restored = [merged["segments"][index] for index in source["segment_indices"]]
            self.assertEqual(restored, before["segments"])
            self.assertEqual(" ".join(item["text"] for item in restored), before["text"])
            self.assertEqual(source["best_match"], before["best_match"])
            self.assertEqual(source["doc_id"], before["doc_id"])
        self.assertLess(len(json.dumps(result, ensure_ascii=False)), len(json.dumps(original, ensure_ascii=False)))

    def test_same_time_different_text_and_repetitions_are_preserved(self):
        duplicate = segment(2)
        variant = segment(2, "同一时间的另一种独立表述" * 60)
        original = [hit(1, [segment(1), duplicate, deepcopy(duplicate)]), hit(2, [duplicate, variant, segment(3)])]
        merged = compact_transcript_evidence(original)[0]
        self.assertEqual(merged["segments"].count(duplicate), 2)
        self.assertIn(variant, merged["segments"])
        for source, before in zip(merged["merged_evidence"], original, strict=True):
            self.assertEqual([merged["segments"][index] for index in source["segment_indices"]], before["segments"])

    def test_bridge_merges_transitive_overlaps_without_reordering_other_hits(self):
        original = [hit(1, [segment(1), segment(2)]), {"source_type": "web_search", "text": "独立网络资料"},
                    hit(2, [segment(4), segment(5)]), hit(3, [segment(2), segment(3), segment(4)])]
        result = compact_transcript_evidence(original)
        self.assertEqual(len(result), 2)
        self.assertEqual(result[1], original[1])
        self.assertEqual(result[0]["segments"], [segment(number) for number in range(1, 6)])

    def test_different_source_version_video_or_unverified_content_is_unchanged(self):
        base = hit(1, [segment(1), segment(2)])
        cases = [{"video_id": "other"}, {"series_id": "other"}, {"transcript_version": "snapshot-v2"},
                 {"source_type": "transcript_full"}, {"source_family": "web"}, {"transcript_version": None},
                 {"text": "独立摘要不可删除"}, {"snippet": "单独的独有文字"}, {"segments": []},
                 {"source_number": 2}, {"start_seconds": float("nan")}, {"best_match": None}]
        for overrides in cases:
            candidate = {**hit(2, [segment(2), segment(3)]), **overrides}
            original = [base, candidate]
            with self.subTest(overrides=overrides):
                result = compact_transcript_evidence(original)
                self.assertEqual(len(result), 2)
                self.assertIs(result[0], base)
                self.assertIs(result[1], candidate)
        disjoint = [base, hit(2, [segment(5), segment(6)])]
        self.assertEqual(compact_transcript_evidence(disjoint), disjoint)

    def test_time_overlap_alone_does_not_prove_segment_overlap(self):
        original = [hit(1, [segment(1), segment(2)]), hit(2, [segment(2, "不同内容"), segment(3)])]
        self.assertEqual(compact_transcript_evidence(original), original)

    def test_compaction_is_idempotent_and_keeps_already_anchored_items(self):
        original = [hit(1, [segment(1), segment(2)]), hit(2, [segment(2), segment(3)])]
        result = compact_transcript_evidence(original)
        self.assertEqual(compact_transcript_evidence(result), result)
        anchored = number_evidence_items_for_citations(original)
        self.assertEqual(compact_transcript_evidence(anchored), anchored)

    def test_citation_targets_still_include_every_unique_original_segment(self):
        original = [hit(1, [segment(1), segment(2)]), hit(2, [segment(2), segment(3)])]
        evidence = compact_transcript_evidence(original)
        citations = build_citations_from_graph_result({"evidence_items": evidence})
        actual = {(citation.slots[1].video_id, citation.slots[1].start_seconds, citation.slots[1].end_seconds, citation.slots[1].text)
                  for citation in citations}
        expected = {("video", item["start_seconds"], item["end_seconds"], item["text"])
                    for original_hit in original for item in original_hit["segments"]}
        self.assertEqual(actual, expected)
        numbered = number_evidence_items_for_citations(evidence)
        self.assertEqual([item["anchor_id"] for item in numbered[0]["segments"]], ["1.1", "1.2", "1.3"])

    def test_nodes_keep_retrieval_limits_and_merge_only_selected_hits(self):
        calls = []
        original = [hit(1, [segment(1), segment(2)]), hit(2, [segment(2), segment(3)]), hit(3, [segment(8)])]

        def search(**arguments):
            calls.append(arguments)
            return {"hits": original[:arguments["max_hits"]]}

        service = SimpleNamespace(search=search, default_max_hits=lambda: 2)
        video = _search_video_transcript(retrieval_service=service, state={"series_id": "series", "video_id": "video"}, query="查询")
        series = _search_series_queries(retrieval_service=service, series_id="series", queries=["查询", "子查询"], max_hits=2)
        self.assertEqual(len(video), 1)
        self.assertEqual(len(series), 1)
        self.assertTrue(all(call["max_hits"] == 2 and call["expand_context"] for call in calls))
        self.assertNotIn(segment(8), video[0]["segments"])

    def test_full_transcript_path_still_precedes_retrieval(self):
        transcript = SimpleNamespace(series_id="series", video_id="video", title="课程",
            segments=[SimpleNamespace(start_seconds=1, end_seconds=2, text="完整原文，尾部仍保留")])
        workspace = SimpleNamespace(get_video_summary=lambda *args: None, get_video_transcript=lambda *args: transcript)
        node = build_video_context_node(workspace=workspace, retrieval_service=None, context_window_tokens=100000, reserved_output_tokens=20000)
        result = node({"series_id": "series", "video_id": "video", "user_message": "总结"})
        self.assertEqual(result["video_context_mode"], "full_transcript")
        self.assertIn("尾部仍保留", result["retrieval_results"][0]["text"])

    def test_dual_api_parameters_do_not_duplicate_gateway_evidence(self):
        captured = []
        gateway = SimpleNamespace(create_structured_completion=lambda messages, **kwargs:
                                  captured.extend(messages) or SimpleNamespace(answer="有效回答"))
        program = AnswerSynthesisProgram(gateway=gateway)
        evidence = [{"text": "unique_evidence_marker"}]
        program.run(user_message="问题", retrieval_results=evidence, evidence_items=evidence)
        self.assertEqual(captured[-1].content.count("unique_evidence_marker"), 1)
        messages = program.build_text_messages(user_message="问题", retrieval_results=evidence, evidence_items=evidence)
        self.assertEqual(messages[-1].content.count("unique_evidence_marker"), 1)

    def test_expanded_version_fingerprints_the_whole_transcript(self):
        from backend.video_summary.infrastructure.rag.agent_memory.retrieval import _expand_transcript_hit

        segments = [SimpleNamespace(start_seconds=1, end_seconds=2, text="当前片段"),
                    SimpleNamespace(start_seconds=300, end_seconds=301, text="不在当前窗口的尾段")]
        workspace = SimpleNamespace(get_video_transcript=lambda *args: SimpleNamespace(segments=segments))
        arguments = {"workspace": workspace, "series_id": "series", "video_id": "video",
                     "hit": {"start_seconds": 1, "end_seconds": 2, "text": "当前片段"}, "context_window_seconds": 10}
        first = _expand_transcript_hit(**arguments)
        self.assertEqual(_expand_transcript_hit(**arguments)["transcript_version"], first["transcript_version"])
        segments[1].text = "修改了尾段"
        changed = _expand_transcript_hit(**arguments)
        self.assertEqual(changed["segments"], first["segments"])
        self.assertNotEqual(changed["transcript_version"], first["transcript_version"])


if __name__ == "__main__":
    unittest.main()
