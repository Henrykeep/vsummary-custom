"""Stable import surface for the LiteLLM gateway.

The implementation still lives in :mod:`backend.shared.llm.litellm_gateway`.
This module only re-exports the same objects, so callers can depend on a path
that will survive the upcoming physical split without creating a second copy
of the gateway, its error types, or its context variables.
"""

from backend.shared.llm.litellm_gateway import (
    LLMFirstChunkTimeoutError,
    LLMFirstContentTimeoutError,
    LLMOutputTruncatedError,
    LLMRequestCancelled,
    LLMStreamIncompleteError,
    LiteLLMCompletionGateway,
    StructuredOutputValidationError,
    bind_llm_cancellation,
    capture_llm_progress,
    check_llm_cancellation,
    clear_structured_mode_cache,
)

__all__ = [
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
]
