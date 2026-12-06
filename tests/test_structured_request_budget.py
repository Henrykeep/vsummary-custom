import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel, ValidationError

from backend.core.errors import UserVisibleError
from backend.shared.llm.json_mode import describe_validation_error
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway
from backend.video_summary.generation import SummaryPayload
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer, _request_tokens


class _Answer(BaseModel):
    answer: str


class StructuredRequestBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_sync_async_structured_timeout_is_forwarded_without_output_limit(self):
        gateway = self.gateway()
        gateway.complete_text = Mock(return_value='{"answer":"完整结果"}')
        gateway.acomplete_text = AsyncMock(return_value='{"answer":"完整结果"}')
        gateway.complete_structured([], response_model=_Answer, timeout=420, retries=0)
        await gateway.acomplete_structured([], response_model=_Answer, timeout=420, retries=0)
        for function in (gateway.complete_text, gateway.acomplete_text):
            function.assert_called_once()
            self.assertEqual(function.call_args.kwargs["timeout"], 420)
            self.assertNotIn("max_tokens", function.call_args.kwargs)

    def gateway(self):
        return LiteLLMCompletionGateway(provider="openai", model="offline-budget-test", base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key", completion_fn=Mock(), acompletion_fn=AsyncMock())

    def test_validation_error_does_not_duplicate_the_rejected_content(self):
        sensitive_content = "不应反复复制的课程正文" * 10000
        try:
            _Answer.model_validate({"answer": {"content": sensitive_content}})
        except ValidationError as error:
            diagnostic = describe_validation_error(error)
        self.assertIn("answer", diagnostic)
        self.assertIn("string_type", diagnostic)
        self.assertNotIn("不应反复复制", diagnostic)
        self.assertNotIn('"input"', diagnostic)
        self.assertLess(len(diagnostic), 500)

    async def test_validation_runs_before_every_sync_and_async_retry(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                gateway = self.gateway()
                response = ['{"answer":7}', '{"answer":"完整正确回答"}']
                gateway.complete_text = Mock(side_effect=response)
                gateway.acomplete_text = AsyncMock(side_effect=response)
                validated = []
                def validate_request(messages, response_format):
                    validated.append((messages, response_format))
                if asynchronous:
                    result = await gateway.acomplete_structured([{"role": "user", "content": "完整原文"}], response_model=_Answer, request_validator=validate_request)
                    calls = gateway.acomplete_text.call_args_list
                else:
                    result = gateway.complete_structured([{"role": "user", "content": "完整原文"}], response_model=_Answer, request_validator=validate_request)
                    calls = gateway.complete_text.call_args_list
                self.assertEqual(result.answer, "完整正确回答")
                self.assertEqual(len(validated), 2)
                self.assertIn("校验错误", validated[-1][0][-1]["content"])
                for call, (messages, response_format) in zip(calls, validated, strict=True):
                    self.assertEqual(call.args[0], messages)
                    self.assertEqual(call.kwargs["response_format"], response_format)

    async def test_rejected_retry_never_reaches_provider(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                gateway = self.gateway()
                gateway.complete_text = Mock(return_value="{}")
                gateway.acomplete_text = AsyncMock(return_value="{}")
                request_count = 0
                def validate_request(messages, response_format):
                    nonlocal request_count
                    request_count += 1
                    if request_count == 2:
                        raise UserVisibleError("test_context_exceeded", "修复信息超出窗口")
                with self.assertRaisesRegex(UserVisibleError, "超出窗口"):
                    if asynchronous:
                        await gateway.acomplete_structured([], response_model=_Answer, request_validator=validate_request)
                    else:
                        gateway.complete_structured([], response_model=_Answer, request_validator=validate_request)
                (gateway.acomplete_text if asynchronous else gateway.complete_text).assert_called_once()

    async def test_format_fallback_is_validated_with_its_complete_schema_message(self):
        gateway = self.gateway()
        gateway.acomplete_text = AsyncMock(side_effect=[ValueError("response_format schema is not supported"), '{"answer":"成功"}'])
        validator = Mock()
        with patch("backend.shared.llm.litellm_gateway._lookup_structured_mode", return_value=None):
            result = await gateway.acomplete_structured([{"role": "user", "content": "全部材料"}], response_model=_Answer, request_validator=validator)
        self.assertEqual(result.answer, "成功")
        self.assertEqual(validator.call_count, 2)
        self.assertIs(validator.call_args_list[0].args[1], _Answer)
        self.assertEqual(validator.call_args_list[1].args[1], {"type": "json_object"})
        self.assertIn("JSON Schema", validator.call_args_list[1].args[0][0]["content"])

    async def test_large_rejected_summary_can_still_be_repaired_without_repeating_its_body(self):
        chapter = {"id": "chapter-1", "title": "课程", "start_seconds": 0, "end_seconds": 30,
            "image_timestamp_seconds": 0, "summary": "长中文正文" * 2000, "key_points": ["完整论证"]}
        invalid = {"title": "课程", "one_sentence_summary": "完整内容", "core_problem": "解释原理", "chapters": [chapter, chapter], "key_takeaways": ["反例"]}
        valid = {**invalid, "chapters": [chapter]}
        requests = []

        async def complete(**request):
            requests.append(request)
            payload = invalid if len(requests) == 1 else valid

            async def chunks():
                yield {"choices": [{"delta": {"content": json.dumps(payload, ensure_ascii=False)}, "finish_reason": "stop"}]}

            return chunks()

        gateway = LiteLLMCompletionGateway(provider="openai", model="offline-budget-test", base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key", completion_fn=Mock(), acompletion_fn=complete)
        summarizer = LiteLLMCompletionSummarizer(gateway, context_window_tokens=6000, reserved_output_tokens=1000, direct_summary_threshold_ratio=1)
        prompt = "完整课程材料" * 200
        self.assertLessEqual(_request_tokens(prompt, structured=True), summarizer._input_limit())
        with patch("backend.shared.llm.litellm_gateway._lookup_structured_mode", return_value=None):
            result = await summarizer._complete_document(prompt, None)
        self.assertEqual(result.chapters[0].summary, chapter["summary"])
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(request["stream"] for request in requests))
        retry_messages = requests[1]["messages"]
        self.assertNotIn("长中文正文", json.dumps(retry_messages, ensure_ascii=False))
        self.assertIn(prompt, json.dumps(retry_messages, ensure_ascii=False))
        self.assertNotIn("max_tokens", requests[1])

    def test_summary_validator_counts_messages_and_response_schema(self):
        summarizer = LiteLLMCompletionSummarizer(self.gateway(), context_window_tokens=1000, reserved_output_tokens=300, direct_summary_threshold_ratio=1)
        summarizer._validate_structured_request([{"role": "user", "content": "课程"}], _Answer)
        for response_format in (SummaryPayload, {"type": "json_object"}, None):
            with self.subTest(response_format=response_format):
                with self.assertRaisesRegex(UserVisibleError, "超过模型窗口"):
                    summarizer._validate_structured_request([{"role": "user", "content": "字符" * 5000}], response_format)


if __name__ == "__main__":
    unittest.main()
