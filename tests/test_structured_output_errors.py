import json
import logging
import traceback
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel, ConfigDict, field_validator
from pydantic_core import PydanticCustomError

from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway, StructuredOutputValidationError
from backend.shared.observability import JsonLineFormatter
from backend.video_summary.infrastructure.persistence.job_worker import _classified_error, _failure_code, _retry_delay_seconds


PRIVATE_INPUT = "private-model-output-value"
PRIVATE_KEY = "private-generated-extra-key"
PRIVATE_MESSAGE = "private-custom-validator-message"
PRIVATE_CREDENTIAL = "private-test-api-key"
PRIVATE_CUSTOM_TYPE = "private-custom-error-type"


class _Answer(BaseModel):
    answer: str


class _PrivateAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: str

    @field_validator("answer")
    @classmethod
    def validate_answer(cls, value):
        if value == PRIVATE_INPUT:
            raise ValueError(f"{PRIVATE_MESSAGE}: {value}")
        if value == PRIVATE_CUSTOM_TYPE:
            raise PydanticCustomError(PRIVATE_CUSTOM_TYPE, PRIVATE_MESSAGE, {"private_context": PRIVATE_INPUT})
        return value


def _response(raw):
    return {"choices": [{"finish_reason": "stop", "message": {"content": raw}}]}


class StructuredOutputErrorTests(unittest.IsolatedAsyncioTestCase):
    def _gateway(self):
        return LiteLLMCompletionGateway(provider="openai", model="offline-test", base_url="https://invalid.example/v1",
            api_key="test-not-a-real-key", completion_fn=Mock(), acompletion_fn=AsyncMock())

    async def test_only_received_invalid_json_or_schema_becomes_typed_output_error(self):
        for raw in ("not json", "{}"):
            with self.subTest(raw=raw):
                gateway = self._gateway()
                gateway.complete_text = Mock(return_value=raw)
                gateway.acomplete_text = AsyncMock(return_value=raw)
                with self.assertRaises(StructuredOutputValidationError) as synchronous:
                    gateway.complete_structured([], response_model=_Answer, retries=0)
                with self.assertRaises(StructuredOutputValidationError) as asynchronous:
                    await gateway.acomplete_structured([], response_model=_Answer, retries=0)
                self.assertIsInstance(synchronous.exception.__cause__, ValueError)
                self.assertIsInstance(asynchronous.exception.__cause__, ValueError)
                gateway.complete_text.assert_called_once()
                gateway.acomplete_text.assert_awaited_once()

    async def test_transport_and_configuration_value_errors_keep_their_identity(self):
        for failure in (ValueError("configuration rejected"), TimeoutError("transport timed out")):
            with self.subTest(error=type(failure).__name__):
                gateway = self._gateway()
                gateway.complete_text = Mock(side_effect=failure)
                gateway.acomplete_text = AsyncMock(side_effect=failure)
                with self.assertRaises(type(failure)) as synchronous:
                    gateway.complete_structured([], response_model=_Answer, retries=2)
                with self.assertRaises(type(failure)) as asynchronous:
                    await gateway.acomplete_structured([], response_model=_Answer, retries=2)
                self.assertIs(synchronous.exception, failure)
                self.assertIs(asynchronous.exception, failure)
                self.assertNotIsInstance(asynchronous.exception, StructuredOutputValidationError)
                gateway.complete_text.assert_called_once()
                gateway.acomplete_text.assert_awaited_once()

    async def test_non_validation_parser_failure_is_not_reclassified(self):
        gateway = self._gateway()
        gateway.complete_text = Mock(return_value='{"answer":"valid"}')
        gateway.acomplete_text = AsyncMock(return_value='{"answer":"valid"}')
        failure = OSError("dependency unavailable")
        with patch("backend.shared.llm.litellm_gateway.validate_json_response", side_effect=failure):
            with self.assertRaises(OSError) as synchronous:
                gateway.complete_structured([], response_model=_Answer, retries=2)
            with self.assertRaises(OSError) as asynchronous:
                await gateway.acomplete_structured([], response_model=_Answer, retries=2)
        self.assertIs(synchronous.exception, failure)
        self.assertIs(asynchronous.exception, failure)
        gateway.complete_text.assert_called_once()
        gateway.acomplete_text.assert_awaited_once()

    async def test_exhausted_validation_keeps_private_data_out_of_errors_tracebacks_and_logs(self):
        cases = (
            (json.dumps({"answer": "valid", PRIVATE_KEY: PRIVATE_INPUT}), PRIVATE_KEY),
            (json.dumps({"answer": PRIVATE_INPUT}), PRIVATE_MESSAGE),
            (json.dumps({"answer": PRIVATE_CUSTOM_TYPE}), PRIVATE_CUSTOM_TYPE),
            (json.dumps({"answer": {"content": PRIVATE_INPUT}}), "string_type"),
            (PRIVATE_INPUT + " not json", "未找到可解析"),
        )
        for asynchronous in (False, True):
            for raw, repair_context in cases:
                with self.subTest(asynchronous=asynchronous, repair_context=repair_context):
                    completion = AsyncMock(return_value=_response(raw)) if asynchronous else Mock(return_value=_response(raw))
                    gateway = LiteLLMCompletionGateway(provider="openai", model="offline-sensitive-test",
                        base_url="https://invalid.example/v1", api_key=PRIVATE_CREDENTIAL,
                        completion_fn=Mock() if asynchronous else completion,
                        acompletion_fn=completion if asynchronous else AsyncMock())
                    with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                        with self.assertRaises(StructuredOutputValidationError) as raised:
                            if asynchronous:
                                await gateway.acomplete_structured([{"role": "user", "content": "完整课程材料"}],
                                    response_model=_PrivateAnswer, retries=1)
                            else:
                                gateway.complete_structured([{"role": "user", "content": "完整课程材料"}],
                                    response_model=_PrivateAnswer, retries=1)
                    error = raised.exception
                    self.assertEqual(completion.call_count, 2)
                    repair_messages = completion.call_args_list[1].kwargs["messages"]
                    self.assertIn(repair_context, repair_messages[-1]["content"])
                    self.assertEqual(repair_messages[0]["content"], "完整课程材料")
                    record = logging.LogRecord("backend.test", logging.ERROR, __file__, 1,
                        "structured request failed", (), (type(error), error, error.__traceback__))
                    visible = "\n".join((str(error), repr(error),
                        "".join(traceback.format_exception(error)), JsonLineFormatter().format(record), str(log.call_args_list)))
                    for private in (PRIVATE_INPUT, PRIVATE_KEY, PRIVATE_MESSAGE, PRIVATE_CREDENTIAL, PRIVATE_CUSTOM_TYPE):
                        self.assertNotIn(private, visible)
                    self.assertNotIn("原始输出", visible)
                    self.assertNotIn("input_value", visible)
                    self.assertIs(type(error.__cause__), ValueError)
                    self.assertIsNone(error.__context__)
                    self.assertIsNone(error.__cause__.__cause__)
                    self.assertIsNone(error.__cause__.__context__)
                    self.assertIs(_classified_error(error), error)
                    self.assertEqual(_failure_code(error), "llm_output_invalid")
                    self.assertFalse(error.retryable)
                    self.assertIsNone(_retry_delay_seconds(error))
                    failures = [entry.kwargs for entry in log.call_args_list if entry.args[0] == "structured_validation_failed"]
                    self.assertEqual(len(failures), 2)
                    self.assertEqual([entry["action"] for entry in failures], ["regenerate", "fail"])
                    self.assertTrue(all(entry["error_count"] == 1 and "fields" not in entry for entry in failures))

    async def test_private_validation_context_can_still_repair_with_the_original_call_budget(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                replies = [_response(json.dumps({"answer": PRIVATE_INPUT})), _response('{"answer":"完整可靠回答"}')]
                completion = AsyncMock(side_effect=replies) if asynchronous else Mock(side_effect=replies)
                gateway = LiteLLMCompletionGateway(provider="openai", model="offline-sensitive-test",
                    base_url="https://invalid.example/v1", api_key=PRIVATE_CREDENTIAL,
                    completion_fn=Mock() if asynchronous else completion,
                    acompletion_fn=completion if asynchronous else AsyncMock())
                with patch("backend.shared.llm.litellm_gateway.log_llm_event") as log:
                    if asynchronous:
                        result = await gateway.acomplete_structured([{"role": "user", "content": "完整课程材料"}],
                            response_model=_PrivateAnswer, retries=1)
                    else:
                        result = gateway.complete_structured([{"role": "user", "content": "完整课程材料"}],
                            response_model=_PrivateAnswer, retries=1)
                self.assertEqual(result.answer, "完整可靠回答")
                self.assertEqual(completion.call_count, 2)
                self.assertIn(PRIVATE_MESSAGE, completion.call_args_list[1].kwargs["messages"][-1]["content"])
                self.assertIn(PRIVATE_INPUT, completion.call_args_list[1].kwargs["messages"][-1]["content"])
                self.assertEqual(completion.call_args_list[1].kwargs["messages"][0]["content"], "完整课程材料")
                for private in (PRIVATE_INPUT, PRIVATE_KEY, PRIVATE_MESSAGE, PRIVATE_CREDENTIAL, PRIVATE_CUSTOM_TYPE):
                    self.assertNotIn(private, str(log.call_args_list))


if __name__ == "__main__":
    unittest.main()
