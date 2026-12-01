from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from backend.agent.schemas.chat_stream import ChatCompletionStreamChunk
from backend.agent_graph.evidence.inline_citations import filter_inline_citation_markers, resolve_inline_citations
from backend.agent_graph.runtime.streaming import AgentGraphStreamOrchestrator
from backend.core.citations import CitationReference


PROTECTED = (
    "````md\r\n```c\r\nfloat x = output[0];\r\nvalues[12] = input[1];\r\n[1.2] [e1]\r\n```\r\n````\r\n\r\n"
    "    code[4] [999] [local-3]\r\n\r\n"
    "`input[0] [1.2] [999] [e1]` and ``[2] ` [web-4]``\r\n"
    "$x[3] + [999]$ and $$[1.2] + [2]$$ and \\(x[4]\\)\r\n"
    "<pre>[999] [e1]</pre> <code>[2] [1.2]</code>\r\n"
    "<a href=\"https://example.test/\">[3]</a><!-- [1] [e1] -->\r\n"
    "[existing [999]](https://example.test/[2])\r\n"
    "![image [2]](https://example.test/image.png)\r\n"
    "[existing reference][custom]\r\n\r\n[custom]: https://example.test/[1]\r\n\r\n"
    "\\[999] [[999]] arr[2] obj[1.2] [2]word\r\n"
)


class ChatCitationCodeFidelityTests(unittest.TestCase):
    def test_final_resolution_keeps_all_protected_text_but_resolves_real_evidence(self):
        text = PROTECTED + "\r\n有效证据 [ 1 ]，未知 [999]，内部 [e1] [local-3] [web-4]。"
        result = resolve_inline_citations(text, [{"evidence_id": "actual-one"}])
        self.assertTrue(result.answer_text.startswith(PROTECTED))
        self.assertTrue(result.answer_text.endswith("有效证据 [1]，未知 ，内部   。"))
        self.assertEqual(result.used_citation_ids, ["1"])
        self.assertEqual(result.used_evidence_ids, ["actual-one"])
        self.assertEqual(result.used_source_numbers, [1])

    def test_final_filter_keeps_all_protected_text_but_removes_unknown_prose_references(self):
        text = PROTECTED + "\r\n正文 [ 1 ] [999] [1.2] [2]。"
        self.assertEqual(filter_inline_citation_markers(text, {"1", "1.2"}),
            PROTECTED + "\r\n正文 [1]  [1.2] 。")

    def test_actual_array_subscripts_cannot_become_sources_even_if_the_numbers_are_available(self):
        text = "output[0] 和 values[12]，`[1]`，公式 $x[3]$。正文 [1]。"
        result = resolve_inline_citations(text, [{"evidence_id": "e1"}, {"evidence_id": "e12", "source_number": 12}])
        self.assertEqual(result.answer_text, text)
        self.assertEqual(result.used_citation_ids, ["1"])
        self.assertEqual(filter_inline_citation_markers(text, set()),
            "output[0] 和 values[12]，`[1]`，公式 $x[3]$。正文 。")

    def test_decimal_transcript_anchors_keep_their_actual_mapping_and_unknown_anchors_are_removed(self):
        evidence = [{"evidence_id": "second-evidence", "source_number": 7,
            "segments": [{"anchor_id": "7.2"}, {"anchor_id": "7.3"}]}]
        result = resolve_inline_citations("结论 [7.2][7.3]。重复 [7.2]，未知 [7.4] 和旧整段 [7]。", evidence)
        self.assertEqual(result.answer_text, "结论 [7.2][7.3]。重复 [7.2]，未知  和旧整段 。")
        self.assertEqual(result.used_citation_ids, ["7.2", "7.3"])
        self.assertEqual(result.used_evidence_ids, ["second-evidence"])

    def test_multidimensional_indices_are_preserved_without_exempting_adjacent_prose_citations(self):
        code = "matrix[0][1]、arr[0][1][2]、std::array[0][12]、factory()[0][2]、matrix[i + size[0]][12]"
        evidence = [{"evidence_id": "source-one"}, {"evidence_id": "source-two"}]
        result = resolve_inline_citations(code + "。正文 [1][2][99]。", evidence)
        self.assertEqual(result.answer_text, code + "。正文 [1][2]。")
        self.assertEqual(result.used_citation_ids, ["1", "2"])
        self.assertEqual(result.used_evidence_ids, ["source-one", "source-two"])
        self.assertEqual(filter_inline_citation_markers(code + "。正文 [1][2]。", set()), code + "。正文 。")
        self.assertEqual(resolve_inline_citations(code, evidence).used_citation_ids, [])

    def test_markdown_numeric_definitions_are_preserved_without_reinterpreting_links_as_evidence(self):
        text = "已有链接 [99]；课程来源 [1]。\n\n[99]: https://existing.test/\n"
        result = resolve_inline_citations(text, [{"evidence_id": "e1"}])
        self.assertEqual(result.answer_text, text)
        self.assertEqual(result.used_citation_ids, ["1"])
        self.assertEqual(filter_inline_citation_markers(text, {"1"}), text)

    def test_internal_markers_inside_links_and_code_remain_literal_only_prose_is_cleaned(self):
        text = "`[e1]` [name [local-1]](https://example.test/) values[e2]。正文 [e1]。"
        result = resolve_inline_citations(text, [])
        self.assertEqual(result.answer_text, "`[e1]` [name [local-1]](https://example.test/) values[e2]。正文 。")
        self.assertEqual(result.used_evidence_ids, [])


class ChatFinalAnswerIntegrationTests(unittest.TestCase):
    answer = "接收缓冲：\n```c\nfloat value = output[0];\nvalues[12] = input[1];\n```\n矩阵 matrix[0][1] 和 arr[0][1][2]。依据 [1][99]。"
    expected = "接收缓冲：\n```c\nfloat value = output[0];\nvalues[12] = input[1];\n```\n矩阵 matrix[0][1] 和 arr[0][1][2]。依据 [1]。"

    def build_turn(self, *, context, result, debug_trace):
        return SimpleNamespace(assistant_message=result["assistant_message"], tool_results=[],
            citations=[CitationReference(id="1", label="课程来源", source_type="transcript", search_scope="video")])

    def test_deferred_provider_stream_keeps_code_in_completed_event_and_persisted_turn(self):
        result = {"stream_answer_messages": [], "evidence_items": [{"evidence_id": "source-1"}]}
        recorder = Mock()
        orchestrator = AgentGraphStreamOrchestrator(graph=object(), invoke_graph=lambda **_: result,
            turn_builder=SimpleNamespace(build=self.build_turn), session_recorder=recorder,
            answer_streamer=lambda _: iter(ChatCompletionStreamChunk(delta=self.answer[i:i + 9])
                for i in range(0, len(self.answer), 9)))
        events = list(orchestrator.stream(session_id="topic", user_message="解释代码", context=object(), graph_input={}))
        completed = next(event for event in events if event.type == "answer_completed")
        self.assertEqual(completed.payload["message"], self.expected)
        self.assertEqual(completed.payload["citations"][0]["id"], "1")
        self.assertEqual(recorder.persist_turn.call_args.kwargs["turn_result"].assistant_message, self.expected)
        self.assertEqual(recorder.persist_turn.call_args.kwargs["result"]["used_citation_ids"], ["1"])

    def test_non_deferred_graph_answer_keeps_code_when_final_citation_whitelist_is_applied(self):
        result = {"assistant_message": self.answer, "answer": self.answer}
        graph = SimpleNamespace(stream=lambda *_args, **_kwargs: iter([{
            "type": "task_result", "payload": {"id": "answer", "name": "answer", "result": result}}]))
        recorder = Mock()
        orchestrator = AgentGraphStreamOrchestrator(graph=graph, invoke_graph=lambda **_: result,
            turn_builder=SimpleNamespace(build=self.build_turn), session_recorder=recorder)
        events = list(orchestrator.stream(session_id="topic", user_message="解释代码", context=object(), graph_input={}))
        completed = next(event for event in events if event.type == "answer_completed")
        self.assertEqual(completed.payload["message"], self.expected)
        self.assertEqual(recorder.persist_turn.call_args.kwargs["turn_result"].assistant_message, self.expected)
        recorder.persist_turn.assert_called_once()


if __name__ == "__main__":
    unittest.main()
