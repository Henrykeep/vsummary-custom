"""Summary requests through the installed LiteLLM/OpenAI stack, without sockets."""

import asyncio
from copy import deepcopy
from dataclasses import replace
import importlib.util
import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import Mock, patch

import httpx

from backend.core.concurrency import bind_request_limiter
from backend.core.errors import UserVisibleError
from backend.local.llm_request_limiter import LocalModelRequestLimiter
from backend.shared.llm.litellm_gateway import (
    LLMOutputTruncatedError,
    LLMStreamIncompleteError,
    LiteLLMCompletionGateway,
    StructuredOutputValidationError,
    check_llm_cancellation,
    clear_structured_mode_cache,
)
from backend.shared.llm.gateway_support import _exception_chain
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.generation.prompts.summary import build_document_prompt, build_transcript_document_prompt
from backend.video_summary.generation.schemas import SummaryPayload
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer


ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
GATEWAY = "backend.shared.llm.litellm_gateway"
PAYLOAD = {
    "title": "完整课程", "one_sentence_summary": "完整步骤及边界。", "core_problem": "如何保留完整证据",
    "chapters": [{"id": "chapter-1", "title": "原理与反例", "start_seconds": 1.25, "end_seconds": 90.5,
        "image_timestamp_seconds": 1.25, "summary": "首行\n\n```python\n    print('完整🙂')\n```\n尾部独有反例",
        "key_points": ["完整参数", "失败时不发布"]}], "key_takeaways": ["保持完整"]}
USAGE = {"prompt_tokens": 21, "completion_tokens": 13, "total_tokens": 34}


def chunk(content=None, *, reasoning=None, finish=None, **delta):
    if content is not None:
        delta["content"] = content
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    return {"id": "offline-response", "object": "chat.completion.chunk", "created": 1,
        "model": "gpt-6-luna", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


class Body(httpx.AsyncByteStream):
    def __init__(self, chunks, *, done=True, block=False, failure=None):
        self.chunks, self.done, self.block, self.failure = chunks, done, block, failure
        self.reached = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        for value in self.chunks:
            data = ("data: " + json.dumps(value, ensure_ascii=False) + "\n\n").encode("utf-8")
            # Exercise the real SDK decoder across both SSE and UTF-8 boundaries.
            for offset in range(0, len(data), 17):
                yield data[offset:offset + 17]
        self.reached.set()
        if self.block:
            await asyncio.Future()
        if self.failure is not None:
            raise self.failure
        if self.done:
            yield b"data: [DONE]\n\n"

    async def aclose(self):
        self.closed = True


class SummaryStructuredStreamTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        # Reuse LiteLLM's bundled tokenizer; never download during an offline test.
        spec = importlib.util.find_spec("litellm")
        tokenizer = Path(spec.origin).parent / "litellm_core_utils" / "tokenizers"
        cls.environment = patch.dict(os.environ, {
            "LITELLM_LOCAL_MODEL_COST_MAP": "True", "TIKTOKEN_CACHE_DIR": str(tokenizer)})
        cls.environment.start()
        cls.addClassCleanup(cls.environment.stop)
        with patch.object(socket.socket, "connect", side_effect=AssertionError("External network forbidden")):
            import litellm
            import openai
        cls.litellm, cls.openai = litellm, openai
        telemetry = patch.object(litellm, "telemetry", False)
        telemetry.start()
        cls.addClassCleanup(telemetry.stop)

    def setUp(self):
        ROOT.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=ROOT, prefix="summary-stream-")
        self.root = Path(self.temporary.name)
        self.addCleanup(self.clean_directory)
        clear_structured_mode_cache()
        self.addCleanup(clear_structured_mode_cache)
        network = patch.object(socket.socket, "connect", side_effect=AssertionError("External network forbidden"))
        network.start()
        self.addCleanup(network.stop)
        self.requests, self.bodies, self.clients = [], [], []
        self.opened = asyncio.Event()
        self.usage = Mock()
        self.source = self.root / "source.bin"
        self.source.write_bytes(b"offline source fingerprint")
        self.video = VideoAsset(self.source, "完整课程", 100)
        self.transcript = Transcript("zh", [TranscriptSegment(1.25, 90.5, "  前提\n完整参数🙂\n尾部独有反例  ")])
        self.handler = self.successful_request

    def clean_directory(self):
        self.assertEqual(self.root.resolve().parent, ROOT.resolve())
        self.temporary.cleanup()

    async def asyncTearDown(self):
        # Check response ownership before closing shared SDK clients as a cleanup fallback.
        try:
            self.assertTrue(all(body.closed for body in self.bodies), "Provider response leaked")
        finally:
            for client in self.clients:
                await client.close()
                self.assertTrue(client.is_closed())

    def summarizer(self, *, context=24000, reserve=2000, threshold=.8):
        def handle(request):
            self.requests.append(json.loads(request.content))
            return self.handler(self.requests[-1])

        http = httpx.AsyncClient(transport=httpx.MockTransport(handle), trust_env=False)
        client = self.openai.AsyncOpenAI(api_key="synthetic-test-key", base_url="https://offline.invalid/v1",
                                       max_retries=0, http_client=http)
        self.clients.append(client)

        async def complete(**kwargs):
            return await self.litellm.acompletion(client=client, **kwargs)

        gateway = LiteLLMCompletionGateway(provider="openai", model="gpt-6-luna", base_url="https://offline.invalid/v1",
            api_key="synthetic-test-key", reasoning_effort="high", acompletion_fn=complete,
            completion_fn=Mock(side_effect=AssertionError("Unexpected sync request")),
            usage_recorder=self.usage, usage_category="generation")
        return LiteLLMCompletionSummarizer(gateway, context_window_tokens=context, reserved_output_tokens=reserve,
            direct_summary_threshold_ratio=threshold, summary_chunk_concurrency=1)

    def stream(self, *, payload=PAYLOAD, finish="stop", done=True, block=False, failure=None, chunks=None):
        if chunks is None:
            raw = json.dumps(payload, ensure_ascii=False)
            chunks = [chunk(reasoning='{"title":"reasoning must not become the answer"}'),
                      chunk(raw[:31]), chunk(raw[31:], finish=finish)]
            if finish == "stop":
                chunks.append({"choices": [], "usage": USAGE})
        body = Body(chunks, done=done, block=block, failure=failure)
        self.bodies.append(body)
        self.opened.set()
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body)

    @staticmethod
    def error(status):
        return httpx.Response(status, json={"error": {"message": "synthetic provider failure", "type": "fixture"}},
                              headers={"retry-after": "120"})

    def successful_request(self, request):
        return self.stream() if request.get("stream") else self.error(524)

    async def run_summary(self, generator, *, job="same-job", cancellation=None):
        with bind_generation_checkpoints(self.root, job):
            return await generator.summarize(self.video, self.transcript, cancellation)

    def assert_no_checkpoint(self):
        self.assertFalse(any(self.root.glob("llm-checkpoints/*/summary.json")))

    async def test_nonstream_timeout_becomes_complete_stream_and_zero_call_checkpoint_reuse(self):
        generator = self.summarizer()
        prompt = build_transcript_document_prompt(self.video, self.transcript)
        with self.assertRaises(self.litellm.APIError) as baseline:
            await generator._gateway.acomplete_structured([{"role": "user", "content": prompt}],
                response_model=SummaryPayload,
                request_validator=generator._validate_structured_request)
        self.assertEqual(baseline.exception.status_code, 524)
        self.assertEqual(len(self.requests), 1)
        self.assert_no_checkpoint()
        result = await self.run_summary(generator)
        self.assertEqual(result.summary_data, PAYLOAD)
        self.assertIn(PAYLOAD["chapters"][0]["summary"], result.markdown)
        sent = deepcopy(self.requests[1])
        self.assertTrue(sent.pop("stream"))
        self.assertEqual(sent.pop("stream_options"), {"include_usage": True})
        self.assertEqual(sent, self.requests[0])
        self.assertIn(self.transcript.segments[0].text, sent["messages"][0]["content"])
        self.assertEqual(sent["model"], "gpt-6-luna")
        self.assertEqual(sent["reasoning_effort"], "high")
        self.assertNotIn("max_tokens", sent)
        self.assertEqual(await self.run_summary(generator), result)
        self.assertEqual(len(self.requests), 2)
        self.usage.record.assert_called_once()
        record = self.usage.record.call_args.args[0]
        self.assertEqual((record.prompt_tokens, record.completion_tokens, record.total_tokens), (21, 13, 34))

    async def test_provider_stop_with_or_without_done_is_accepted(self):
        for done in (False, True):
            with self.subTest(done=done):
                self.handler = lambda request: self.stream(done=done)
                self.assertEqual((await self.run_summary(self.summarizer(), job=f"done-{done}")).summary_data, PAYLOAD)
        self.assertEqual(len(self.requests), 2)

    async def test_missing_provider_stop_never_checkpoints_or_counts_as_admission_success(self):
        for done in (False, True):
            with self.subTest(done=done):
                self.handler = lambda request: self.stream(finish=None, done=done)
                limiter = LocalModelRequestLimiter(self.root / f"limits-{done}", ceiling=lambda: 1,
                    check_cancelled=check_llm_cancellation)
                with bind_request_limiter(limiter), patch(
                    "backend.local.llm_request_limiter._ModelLease.record_success", autospec=True) as success:
                    with self.assertRaises(LLMStreamIncompleteError):
                        await self.run_summary(self.summarizer())
                    success.assert_not_called()
                self.assert_no_checkpoint()
        self.assertEqual(len(self.requests), 2)

    async def test_524_auth_and_rate_limit_preserve_error_and_one_attempt(self):
        for status, exception in ((524, self.litellm.APIError), (401, self.litellm.AuthenticationError), (429, self.litellm.RateLimitError)):
            with self.subTest(status=status):
                self.handler = lambda request: self.error(status)
                count = len(self.requests)
                with self.assertRaises(exception) as caught:
                    await self.run_summary(self.summarizer())
                self.assertEqual(caught.exception.status_code, status)
                self.assertEqual(len(self.requests) - count, 1)
                self.assert_no_checkpoint()

    async def test_length_filter_tools_and_error_are_not_success(self):
        for finish in ("length", "content_filter", "tool_calls", "error"):
            with self.subTest(finish=finish):
                self.handler = lambda request: self.stream(finish=finish)
                count = len(self.requests)
                expected = LLMOutputTruncatedError if finish == "length" else (
                    self.litellm.APIConnectionError if finish == "error" else LLMStreamIncompleteError)
                with self.assertRaises(expected):
                    await self.run_summary(self.summarizer())
                self.assertEqual(len(self.requests) - count, 1)
                self.assert_no_checkpoint()

    async def test_empty_heartbeat_and_reasoning_only_streams_fail(self):
        for chunks in ([], [{"choices": [], "usage": USAGE}], [chunk(reasoning="only reasoning")]):
            with self.subTest(chunks=len(chunks)):
                self.handler = lambda request: self.stream(chunks=chunks)
                with self.assertRaises(LLMStreamIncompleteError):
                    await self.run_summary(self.summarizer())
                self.assert_no_checkpoint()
        self.assertEqual(len(self.requests), 3)

    async def test_schema_repair_preserves_stream_and_fresh_terminal_evidence(self):
        bad = {**PAYLOAD, "chapters": [{**PAYLOAD["chapters"][0], "end_seconds": 0}]}
        self.handler = lambda request: self.stream(payload=bad if len(self.requests) == 1 else PAYLOAD)
        self.assertEqual((await self.run_summary(self.summarizer())).summary_data, PAYLOAD)
        self.assertEqual(len(self.requests), 2)
        self.assertTrue(all(r["stream"] for r in self.requests))
        self.requests.clear()
        self.handler = lambda request: self.stream(payload=bad) if len(self.requests) == 1 else self.stream(finish=None)
        with self.assertRaises(LLMStreamIncompleteError):
            await self.run_summary(self.summarizer(), job="missing-after-repair")
        self.assertEqual(len(self.requests), 2)
        self.assertFalse((self.root / "llm-checkpoints/missing-after-repair/summary.json").exists())

    async def test_invalid_schema_exhausts_three_rounds_without_checkpoint(self):
        self.handler = lambda request: self.stream(payload={"title": "bad", "chapters": [{"id": "x", "title": "x", "start_seconds": 5, "end_seconds": 1}]})
        with self.assertRaises(StructuredOutputValidationError):
            await self.run_summary(self.summarizer())
        self.assertEqual(len(self.requests), 3)
        self.assert_no_checkpoint()

    async def test_cancel_closes_actual_sdk_response_without_retry(self):
        self.handler = lambda request: self.stream(finish=None, done=False, block=True)
        cancellation = GenerationCancellationContext("offline-cancel")
        task = asyncio.create_task(self.run_summary(self.summarizer(), cancellation=cancellation))
        try:
            await asyncio.wait_for(self.opened.wait(), timeout=5)
            await asyncio.wait_for(self.bodies[0].reached.wait(), timeout=5)
            cancellation.request_cancel()
            with self.assertRaises(GenerateCancelledError):
                await asyncio.wait_for(task, timeout=5)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(len(self.requests), 1)
        self.assert_no_checkpoint()

    async def test_request_budget_still_rejects_before_transport(self):
        with self.assertRaises(UserVisibleError):
            await self.run_summary(self.summarizer(context=100, reserve=99))
        self.assertEqual(self.requests, [])
        self.assert_no_checkpoint()

    async def test_stop_followed_by_unread_tail_is_not_success(self):
        self.handler = lambda request: self.stream(chunks=[
            chunk(json.dumps(PAYLOAD)), chunk(finish="stop"), chunk(), chunk(),
            chunk("unexpected content after stop")], done=False)
        with self.assertRaises(LLMStreamIncompleteError):
            await self.run_summary(self.summarizer())
        self.assertEqual(len(self.requests), 1)
        self.assert_no_checkpoint()

    async def test_coalesced_stop_rejects_subsequent_content_reasoning_or_tools(self):
        raw = json.dumps(PAYLOAD)
        for index, (terminal, tail) in enumerate((
            (chunk(raw[:31], finish="stop"), chunk(raw[31:])),
            (chunk(raw, finish="stop"), chunk(reasoning="reasoning after stop")),
            (chunk(raw, finish="stop"), chunk(tool_calls=[{
                "index": 0, "id": "late-call", "type": "function",
                "function": {"name": "unexpected", "arguments": "{}"}}])),
        )):
            with self.subTest(tail=tail):
                self.handler = lambda request: self.stream(chunks=[terminal, tail])
                limiter = LocalModelRequestLimiter(self.root / "tail-limits", ceiling=lambda: 1,
                    check_cancelled=check_llm_cancellation)
                with bind_request_limiter(limiter), patch(
                    "backend.local.llm_request_limiter._ModelLease.record_success", autospec=True) as success:
                    with self.assertRaises(LLMStreamIncompleteError):
                        await self.run_summary(self.summarizer(), job=f"tail-{index}")
                    success.assert_not_called()
                self.assert_no_checkpoint()
        self.assertEqual(len(self.requests), 3)

    async def test_partial_json_and_read_failure_never_checkpoint(self):
        failure = httpx.ReadError("synthetic interrupted wire")
        self.handler = lambda request: self.stream(chunks=[chunk('{"title":')], done=False, failure=failure)
        with self.assertRaises(self.litellm.APIConnectionError) as caught:
            await self.run_summary(self.summarizer())
        self.assertIn(failure, tuple(_exception_chain(caught.exception)))
        self.assertEqual(len(self.requests), 1)
        self.assert_no_checkpoint()

    async def test_stop_then_read_failure_is_not_success(self):
        self.handler = lambda request: self.stream(chunks=[chunk(json.dumps(PAYLOAD)), chunk(finish="stop")],
            done=False, failure=httpx.ReadError("synthetic terminal tail failure"))
        with self.assertRaises(self.litellm.APIConnectionError):
            await self.run_summary(self.summarizer())
        self.assertEqual(len(self.requests), 1)
        self.assert_no_checkpoint()

    async def test_schema_negotiation_stays_streamed_and_validated(self):
        def respond(request):
            if request.get("response_format", {}).get("type") == "json_schema":
                return httpx.Response(400, json={"error": {"message": "response_format json_schema is not supported"}})
            return self.stream()
        self.handler = respond
        generator = self.summarizer()
        with patch.object(generator, "_validate_structured_request", wraps=generator._validate_structured_request) as validate:
            result = await self.run_summary(generator)
        self.assertEqual(result.summary_data, PAYLOAD)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(validate.call_count, 2)
        self.assertEqual(self.requests[-1]["response_format"], {"type": "json_object"})
        self.assertTrue(all(r["stream"] and r["reasoning_effort"] == "high" for r in self.requests))
        self.assertTrue(all(any(self.transcript.segments[0].text in message["content"]
                                for message in request["messages"]) for request in self.requests))

    async def test_late_document_failure_does_not_checkpoint_earlier_document(self):
        self.video = replace(self.video, duration_seconds=300)
        self.transcript = Transcript("zh", [TranscriptSegment(0, 300, "原文" * 500)])
        documents = []
        def respond(request):
            if request.get("response_format") is None:
                return self.text_response("完整小结" * 3000)
            documents.append(request)
            return self.stream() if len(documents) == 1 else self.error(524)
        self.handler = respond
        with self.assertRaises(self.litellm.APIError):
            await self.run_summary(self.summarizer(context=6000, reserve=1000, threshold=.01))
        self.assertEqual(len(documents), 2)
        self.assertEqual(len(self.requests), 3)
        self.assert_no_checkpoint()

    @staticmethod
    def text_response(text):
        return httpx.Response(200, json={"id": "offline", "object": "chat.completion", "created": 1,
            "model": "gpt-6-luna", "choices": [{"index": 0, "message": {"role": "assistant", "content": text},
                "finish_reason": "stop"}], "usage": USAGE})

    async def test_chunk_and_batched_documents_keep_full_inputs_and_stream_only_documents(self):
        self.video = replace(self.video, duration_seconds=300)
        self.transcript = Transcript("zh", [TranscriptSegment(0, 300, "原文" * 1000)])
        for text in ("完整分片小结", "开始\n" + "完整推导及边界🙂" * 1100 + "\n结尾独有反例"):
            with self.subTest(batched=len(text) > 100):
                start = len(self.requests)
                def respond(request):
                    if request.get("response_format") is not None:
                        return self.successful_request(request)
                    return self.text_response(text)
                self.handler = respond
                result = await self.run_summary(self.summarizer(context=6000, reserve=1000, threshold=.01), job=f"batch-{len(text)}")
                calls = self.requests[start:]
                documents = [r for r in calls if r.get("response_format") is not None]
                chunks = [r for r in calls if r.get("response_format") is None]
                self.assertEqual(len(chunks), 1)
                self.assertFalse(chunks[0].get("stream", False))
                self.assertIn(self.transcript.segments[0].text, chunks[0]["messages"][0]["content"])
                self.assertGreaterEqual(len(documents), 2 if len(text) > 100 else 1)
                self.assertTrue(all(r["stream"] and r["stream_options"]["include_usage"] for r in documents))
                if len(text) > 100:
                    pieces = [r["messages"][0]["content"].split("片段总结如下：\n", 1)[1].split("\n", 1)[1] for r in documents]
                    self.assertEqual("".join(pieces), text)
                    self.assertTrue(all("原始字幕范围 0-300 秒" in r["messages"][0]["content"] for r in documents))
                else:
                    self.assertEqual(documents[0]["messages"][0]["content"], build_document_prompt(self.video, self.transcript, [text]))
                self.assertIn("尾部独有反例", result.markdown)


if __name__ == "__main__":
    unittest.main()
