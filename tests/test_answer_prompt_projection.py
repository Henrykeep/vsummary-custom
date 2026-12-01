import json
import unittest

from backend.agent_graph.evidence.inline_citations import resolve_inline_citations
from backend.agent_graph.evidence.prompt_projection import build_prompt_evidence, dump_prompt_json
from backend.agent_graph.evidence.transcript_anchors import number_evidence_items_for_citations
from backend.agent_graph.query.video_answer_synthesizer import AnswerSynthesisProgram


def _transcript_evidence():
    segments = [
        {
            "start_seconds": 10,
            "end_seconds": 19,
            "text": "第一段包含完整知识点、条件、步骤和例子。" * 20,
        },
        {
            "start_seconds": 20,
            "end_seconds": 29,
            "text": "第二段补充边界条件、反例和验证方式。" * 20,
        },
        {
            "start_seconds": 30,
            "end_seconds": 39,
            "text": "第三段给出结论、适用范围和操作建议。" * 20,
        },
    ]
    text = "\n".join(segment["text"] for segment in segments)
    return {
        "evidence_id": "e2",
        "series_id": "series",
        "video_id": "video",
        "title": "课程",
        "source_type": "transcript_full",
        "source_family": "transcript",
        "text": text,
        "snippet": text,
        "segments": segments,
    }


class AnswerPromptProjectionTests(unittest.TestCase):
    def test_projection_keeps_each_segment_once_without_mutating_state(self):
        evidence = number_evidence_items_for_citations([_transcript_evidence()])
        original = json.loads(json.dumps(evidence, ensure_ascii=False))
        projected = build_prompt_evidence(evidence)

        self.assertEqual(evidence, original)
        self.assertNotIn("segments", projected[0])
        self.assertNotIn("snippet", projected[0])
        self.assertEqual(projected[0]["segment_count"], 3)
        for marker in ("[1.1]", "[1.2]", "[1.3]"):
            self.assertEqual(projected[0]["text"].count(marker), 1)
        source_segments = evidence[0]["segments"]
        for segment in source_segments:
            self.assertEqual(projected[0]["text"].count(segment["text"]), 1)

        before = len(json.dumps(evidence, ensure_ascii=False, indent=2))
        after = len(dump_prompt_json(projected))
        self.assertLess(after, before * 0.5)

    def test_anchor_resolution_still_uses_complete_state_evidence(self):
        evidence = number_evidence_items_for_citations([_transcript_evidence()])
        resolution = resolve_inline_citations("结论。[1.2]", evidence)

        self.assertEqual(resolution.used_evidence_ids, ["e2"])
        self.assertEqual(resolution.used_citation_ids, ["1.2"])
        self.assertIn("[1.2]", resolution.answer_text)

    def test_video_answer_prompt_serializes_one_canonical_transcript_copy(self):
        gateway = object()
        program = AnswerSynthesisProgram(gateway=gateway)
        messages = program._build_messages(
            user_message="细化",
            memory_messages=[],
            evidence_items=[_transcript_evidence()],
            meta_state={},
            text_only=True,
        )

        content = messages[-1].content
        self.assertNotIn('"segments"', content)
        self.assertNotIn('"snippet"', content)
        self.assertIn("[1.1]", content)
        self.assertIn("[1.3]", content)
        source_segments = number_evidence_items_for_citations([_transcript_evidence()])[0]["segments"]
        for segment in source_segments:
            self.assertEqual(content.count(segment["text"]), 1)


if __name__ == "__main__":
    unittest.main()
