"""The new gateway import path must re-export, never duplicate, the implementation."""

import unittest

import backend.shared.llm as llm
from backend.shared.llm import gateway_api, litellm_gateway


SHARED_NAMES = (
    "LLMFirstChunkTimeoutError",
    "LLMFirstContentTimeoutError",
    "LLMOutputTruncatedError",
    "LLMRequestCancelled",
    "LLMStreamIncompleteError",
    "LiteLLMCompletionGateway",
    "StructuredOutputValidationError",
    "bind_llm_cancellation",
    "capture_llm_progress",
    "check_llm_cancellation",
    "clear_structured_mode_cache",
)


class GatewayFacadeTests(unittest.TestCase):
    def test_facade_reexports_the_same_objects(self):
        for name in SHARED_NAMES:
            with self.subTest(name=name):
                self.assertIs(getattr(gateway_api, name), getattr(litellm_gateway, name))

    def test_package_and_facade_resolve_to_the_same_gateway_class(self):
        self.assertIs(llm.LiteLLMCompletionGateway, litellm_gateway.LiteLLMCompletionGateway)
        self.assertEqual(
            litellm_gateway.LiteLLMCompletionGateway.__module__,
            "backend.shared.llm.litellm_gateway",
        )

    def test_facade_binding_uses_the_single_context_variable(self):
        with gateway_api.capture_llm_progress(lambda kind, payload: None):
            # The implementation module must observe the binding set through
            # the facade; a duplicated ContextVar would leave this None.
            self.assertIsNotNone(litellm_gateway._PROGRESS_SINK.get())


if __name__ == "__main__":
    unittest.main()
