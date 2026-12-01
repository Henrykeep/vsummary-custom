import asyncio
import json
from queue import Queue
from threading import Event, Thread
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel, ConfigDict

from backend.core.errors import UserVisibleError
from backend.shared.llm.litellm_gateway import (
    LLMFirstChunkTimeoutError, LLMFirstContentTimeoutError, LLMOutputTruncatedError,
    LLMRequestCancelled, LLMStreamIncompleteError,
    LiteLLMCompletionGateway, StructuredOutputValidationError,
    bind_llm_cancellation, clear_structured_mode_cache,
)
from backend.video_summary.infrastructure.persistence.job_worker import _retry_delay_seconds


MODULE = "backend.shared.llm.litellm_gateway"
PRIVATE = "private-model-content-and-api-key"


class _Answer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: str


def _chunk(content=None, *, reasoning=None, finish=None, **delta):
    if content is not None:
        delta["content"] = content
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


class _Stream:
    def __init__(self, chunks, *, failure=None, wait=None, reached=None, on_read=None):
        self.chunks = iter(chunks)
        self.failure = failure
        self.wait = wait
        self.reached = reached
        self.on_read = on_read
        self.closed = False
        self.read_count = 0

    def __aiter__(self):
        return self

    async def __anext__(self):
        self.read_count += 1
        if self.on_read is not None:
            self.on_read(self.read_count)
        try:
            return next(self.chunks)
        except StopIteration:
            if self.reached is not None:
                self.reached.set()
            if self.wait is not None:
                await self.wait.wait()
            if self.failure is not None:
                raise self.failure
            raise StopAsyncIteration

    async def aclose(self):
        self.closed = True


class _TimedHeartbeatStream:
    def __init__(self, heartbeat, *, delay, initial=()):
        self.heartbeat = heartbeat
        self.delay = delay
        self.initial = iter(initial)
        self.initial_exhausted = False
        self.closed = False

    def __aiter__(self):
        return self

    async def __anext__(self):
        if not self.initial_exhausted:
            try:
                return next(self.initial)
            except StopIteration:
                self.initial_exhausted = True
        await asyncio.sleep(self.delay)
        return self.heartbeat

    async def aclose(self):
        self.closed = True


class _SyncStream:
    def __init__(self, chunks, *, wait=None, reached=None):
        self.chunks = iter(chunks)
        self.wait = wait
        self.reached = reached
        self.closed = False

    def __iter__(self):
        return self

    def __next__(self):
        try:
            return next(self.chunks)
        except StopIteration:
            if self.reached is not None:
                self.reached.set()
            if self.wait is not None:
                self.wait.wait(0.2)
            raise

    def close(self):
        self.closed = True


class StructuredStreamOutputTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        clear_structured_mode_cache()
        self.addCleanup(clear_structured_mode_cache)
        self.requests = []
        self.streams = []
        self.usage = Mock()

    def gateway(self, streams):
        replies = iter(streams)

        async def complete(**kwargs):
            self.requests.append(kwargs)
            reply = next(replies)
            if isinstance(reply, BaseException):
                raise reply
            if isinstance(reply, _Stream):
                self.streams.append(reply)
            return reply

        return LiteLLMCompletionGateway(provider="openai", model="offline-structured-stream",
            base_url="https://invalid.example/v1", api_key=PRIVATE, reasoning_effort="high",
            completion_fn=Mock(side_effect=AssertionError("sync request is forbidden")),
            acompletion_fn=complete, usage_recorder=self.usage, usage_category="generation")

    async def run_stream(self, gateway, **kwargs):
        return await gateway.acomplete_structured([{"role": "user", "content": "完整课程材料"}],
            response_model=_Answer, stream=True, **kwargs)

    async def test_opt_in_only_default_nonstream_remains_unchanged(self):
        gateway = self.gateway([{"choices": [{"message": {"content": '{"answer":"原默认"}'}, "finish_reason": None}]}])
        result = await gateway.acomplete_structured([], response_model=_Answer, retries=0)
        self.assertEqual(result.answer, "原默认")
        self.assertNotIn("stream", self.requests[0])
        self.assertNotIn("timeout", self.requests[0])
        self.assertNotIn("stream_options", self.requests[0])

    async def test_reasoning_json_never_enters_content_and_usage_is_recorded_once(self):
        answer = "完整正文\n代码缩进\n    print('🧭')\n" * 100
        raw = json.dumps({"answer": answer}, ensure_ascii=False)
        stream = _Stream([_chunk(reasoning=json.dumps({"answer": PRIVATE})), _chunk(raw[:7]),
            _chunk(raw[7:30]), _chunk([{"type": "text", "text": raw[30:]}], finish="stop"),
            {"choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30}}])
        gateway = self.gateway([stream])
        with patch(f"{MODULE}.log_llm_event") as log:
            result = await self.run_stream(gateway)
        self.assertEqual(result.answer, answer)
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        request = self.requests[0]
        self.assertTrue(request["stream"])
        self.assertEqual(request["stream_options"], {"include_usage": True})
        self.assertEqual(request["timeout"], 600)
        self.assertEqual(request["reasoning_effort"], "high")
        self.assertNotIn("max_tokens", request)
        self.assertIs(request["response_format"], _Answer)
        self.usage.record.assert_called_once()
        record = self.usage.record.call_args.args[0]
        self.assertEqual((record.prompt_tokens, record.completion_tokens, record.total_tokens), (10, 20, 30))
        names = [entry.args[0] for entry in log.call_args_list]
        self.assertIn("llm_first_reasoning", names)
        self.assertIn("llm_first_content", names)
        self.assertIn("llm_stream_completed", names)
        self.assertNotIn(PRIVATE, str(log.call_args_list))
        self.assertNotIn("完整正文", str(log.call_args_list))
        completed = [entry.kwargs for entry in log.call_args_list if entry.args[0] == "llm_stream_completed"][0]
        self.assertLessEqual(completed["first_reasoning_ms"], completed["first_content_ms"])
        self.assertEqual(
            completed["reasoning_to_content_ms"],
            completed["first_content_ms"] - completed["first_reasoning_ms"],
        )

    async def test_stream_phase_callback_is_content_free_and_reported_once(self):
        raw = json.dumps({"answer": "完整正文"}, ensure_ascii=False)
        stream = _Stream([
            _chunk(reasoning=json.dumps({"answer": PRIVATE})),
            _chunk(reasoning="重复 reasoning 不再通知"),
            _chunk(raw[:8]),
            _chunk(raw[8:], finish="stop"),
        ])
        phases = []
        result = await self.run_stream(
            self.gateway([stream]),
            stream_phase_callback=phases.append,
        )

        self.assertEqual(result.answer, "完整正文")
        self.assertEqual(phases, ["first_reasoning", "first_content"])
        self.assertFalse(any(PRIVATE in str(phase) for phase in phases))

    async def test_stream_phase_callback_cannot_change_timeouts_or_response(self):
        stream = _Stream([
            _chunk(reasoning="reasoning without content"),
        ], wait=asyncio.Event())
        phases = []
        with self.assertRaises(LLMFirstContentTimeoutError):
            await asyncio.wait_for(
                self.run_stream(
                    self.gateway([stream]),
                    timeout=2,
                    first_chunk_timeout=1,
                    first_content_timeout=0.05,
                    stream_phase_callback=phases.append,
                ),
                1,
            )
        self.assertEqual(phases, ["first_reasoning"])

        def broken_observer(_phase):
            raise RuntimeError(PRIVATE)

        raw = json.dumps({"answer": "正常正文"}, ensure_ascii=False)
        valid_stream = _Stream([_chunk(raw, finish="stop")])
        with patch(f"{MODULE}.log_llm_event") as log:
            result = await self.run_stream(
                self.gateway([valid_stream]),
                stream_phase_callback=broken_observer,
            )
        self.assertEqual(result.answer, "正常正文")
        failed = [
            entry.kwargs
            for entry in log.call_args_list
            if entry.args[0] == "llm_stream_phase_callback_failed"
        ]
        self.assertEqual(len(failed), 1)
        self.assertEqual(failed[0]["phase"], "first_content")
        self.assertNotIn(PRIVATE, str(log.call_args_list))

    async def test_explicit_stop_is_not_returned_until_stream_eof_and_usage_tail(self):
        reached, release = asyncio.Event(), asyncio.Event()
        stream = _Stream([_chunk('{"answer":"完整正文"}', finish="stop")], reached=reached, wait=release)
        task = asyncio.create_task(self.run_stream(self.gateway([stream])))
        try:
            await asyncio.wait_for(reached.wait(), 2)
            self.assertFalse(task.done())
            release.set()
            self.assertEqual((await asyncio.wait_for(task, 2)).answer, "完整正文")
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(stream.closed)

    async def test_missing_unknown_and_non_stop_finish_never_repair_or_fallback(self):
        for reason in (None, "unknown", "content_filter", "tool_calls", "function_call", "private-unknown-status"):
            with self.subTest(reason=reason):
                self.requests.clear()
                stream = _Stream([_chunk('{"answer":"valid JSON is not sufficient"}', finish=reason)])
                with patch(f"{MODULE}.validate_json_response") as validate:
                    with self.assertRaises(LLMStreamIncompleteError) as caught:
                        await self.run_stream(self.gateway([stream]), retries=2)
                self.assertEqual(caught.exception.code, "llm_stream_incomplete")
                if reason is None:
                    # A clean EOF without any terminal marker is transport
                    # truncation. It is safe to requeue because no partial
                    # result was published.
                    self.assertTrue(caught.exception.retryable)
                    self.assertIsNotNone(_retry_delay_seconds(caught.exception))
                else:
                    # Explicit rejection/filter/tool/unknown terminal states are
                    # deterministic and must fail without repeating the call.
                    self.assertFalse(caught.exception.retryable)
                    self.assertIsNone(_retry_delay_seconds(caught.exception))
                self.assertEqual(len(self.requests), 1)
                self.assertTrue(stream.closed)
                validate.assert_not_called()

    async def test_length_finish_is_truncation_even_when_json_is_complete(self):
        for reason in ("length", "max_tokens", "max_output_tokens", "model_length"):
            with self.subTest(reason=reason):
                self.requests.clear()
                stream = _Stream([_chunk('{"answer":"complete JSON"}', finish=reason)])
                with self.assertRaises(LLMOutputTruncatedError):
                    await self.run_stream(self.gateway([stream]), retries=2)
                self.assertEqual(len(self.requests), 1)
                self.assertTrue(stream.closed)

    async def test_tool_arguments_are_rejected_instead_of_overriding_message_content(self):
        for delta in (
            {"tool_calls": [{"function": {"arguments": '{"answer":"tool output"}'}}]},
            {"function_call": {"arguments": '{"answer":"tool output"}'}},
        ):
            with self.subTest(delta=delta):
                self.requests.clear()
                stream = _Stream([_chunk('{"answer":"message"}', finish="stop", **delta)])
                with self.assertRaises(LLMStreamIncompleteError):
                    await self.run_stream(self.gateway([stream]))
                self.assertTrue(stream.closed)
                self.assertEqual(len(self.requests), 1)

    async def test_content_after_stop_is_not_appended_or_parsed(self):
        stream = _Stream([_chunk('{"answer":"one"}', finish="stop"), _chunk('{"answer":"two"}', finish="stop")])
        with self.assertRaises(LLMStreamIncompleteError):
            await self.run_stream(self.gateway([stream]))
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)

    async def test_disconnect_after_partial_or_complete_json_is_never_parsed_or_repaired(self):
        for finish in (None, "stop"):
            with self.subTest(finish=finish):
                self.requests.clear()
                failure = ConnectionError("stream response_format interrupted " + PRIVATE)
                stream = _Stream([_chunk('{"answer":"complete JSON"}', finish=finish)], failure=failure)
                with patch(f"{MODULE}.validate_json_response") as validate:
                    with self.assertRaises(ConnectionError) as caught:
                        await self.run_stream(self.gateway([stream]), retries=2)
                self.assertIs(caught.exception, failure)
                self.assertEqual(len(self.requests), 1)
                self.assertTrue(stream.closed)
                validate.assert_not_called()

    async def test_format_negotiation_before_first_chunk_keeps_stream_and_validator(self):
        stream = _Stream([_chunk('{"answer":"compatible"}', finish="stop")])
        gateway = self.gateway([ValueError("response_format schema is not supported"),
            ValueError("json_object is not supported"), stream])
        validator = Mock()
        result = await self.run_stream(gateway, request_validator=validator, retries=0)
        self.assertEqual(result.answer, "compatible")
        self.assertEqual(len(self.requests), 3)
        self.assertEqual(validator.call_count, 3)
        self.assertEqual([request["response_format"] for request in self.requests], [_Answer, {"type": "json_object"}, None])
        self.assertTrue(all(request["stream"] for request in self.requests))
        for request, call in zip(self.requests, validator.call_args_list, strict=True):
            self.assertEqual(request["messages"], call.args[0])
            self.assertEqual(request["response_format"], call.args[1])
        self.assertIn("JSON Schema", self.requests[-1]["messages"][0]["content"])

    async def test_schema_repair_has_new_buffer_same_budget_and_no_nonstream_fallback(self):
        streams = [_Stream([_chunk('{"answer":12}', finish="stop")]),
            _Stream([_chunk('{"answer":"repaired"}', finish="stop")])]
        validator = Mock()
        result = await self.run_stream(self.gateway(streams), request_validator=validator, retries=1)
        self.assertEqual(result.answer, "repaired")
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(validator.call_count, 2)
        self.assertIn("校验错误", self.requests[-1]["messages"][-1]["content"])
        self.assertTrue(all(request["stream"] for request in self.requests))
        self.assertTrue(all(stream.closed for stream in streams))

    async def test_exhausted_invalid_or_empty_stream_retains_typed_safe_error(self):
        for content in (PRIVATE + " not JSON", ""):
            with self.subTest(content=content):
                self.requests.clear()
                streams = [_Stream([_chunk(content, finish="stop")]) for _ in range(2)]
                with patch(f"{MODULE}.log_llm_event") as log:
                    with self.assertRaises(StructuredOutputValidationError) as caught:
                        await self.run_stream(self.gateway(streams), retries=1)
                self.assertNotIn(PRIVATE, str(caught.exception))
                self.assertNotIn(PRIVATE, str(log.call_args_list))
                self.assertEqual(len(self.requests), 2)
                self.assertTrue(all(request["stream"] for request in self.requests))

    async def test_validator_can_reject_repair_before_next_provider_request(self):
        validator = Mock(side_effect=[None, UserVisibleError("context_exceeded", "完整修复消息超窗")])
        stream = _Stream([_chunk("{}", finish="stop")])
        with self.assertRaises(UserVisibleError) as caught:
            await self.run_stream(self.gateway([stream]), request_validator=validator)
        self.assertEqual(caught.exception.code, "context_exceeded")
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(stream.closed)

    async def test_wall_deadline_covers_stream_wait_and_closes_without_repair(self):
        reached = asyncio.Event()
        stream = _Stream([_chunk(reasoning="not stored")], reached=reached, wait=asyncio.Event())
        gateway = self.gateway([stream])
        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(self.run_stream(gateway, timeout=0.1), 2)
        self.assertTrue(reached.is_set())
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0]["timeout"], 0.1)

    async def test_first_chunk_deadline_aborts_a_connected_but_silent_stream(self):
        reached = asyncio.Event()
        stream = _Stream([], reached=reached, wait=asyncio.Event())
        gateway = self.gateway([stream])
        with patch(f"{MODULE}.validate_json_response") as validate:
            with self.assertRaises(LLMFirstChunkTimeoutError):
                await asyncio.wait_for(
                    self.run_stream(
                        gateway,
                        timeout=2,
                        first_chunk_timeout=0.05,
                    ),
                    1,
                )
        self.assertTrue(reached.is_set())
        self.assertTrue(stream.closed)
        validate.assert_not_called()

    async def test_reasoning_then_no_content_has_its_own_deadline(self):
        reached = asyncio.Event()
        stream = _Stream(
            [_chunk(reasoning="provider is reasoning but has not answered")],
            reached=reached,
            wait=asyncio.Event(),
        )
        gateway = self.gateway([stream])
        with patch(f"{MODULE}.validate_json_response") as validate, \
                patch(f"{MODULE}.log_llm_event") as log:
            with self.assertRaises(LLMFirstContentTimeoutError):
                await asyncio.wait_for(
                    self.run_stream(
                        gateway,
                        timeout=2,
                        first_chunk_timeout=1,
                        first_content_timeout=0.05,
                    ),
                    1,
                )
        self.assertTrue(reached.is_set())
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        validate.assert_not_called()
        timeout_event = [
            entry.kwargs for entry in log.call_args_list
            if entry.args[0] == "llm_first_content_timeout"
        ]
        self.assertEqual(len(timeout_event), 1)
        self.assertTrue(timeout_event[0]["has_reasoning"])
        self.assertEqual(timeout_event[0]["first_content_timeout"], 0.05)

    async def test_repeated_reasoning_or_heartbeats_do_not_extend_content_deadline(self):
        stream = _TimedHeartbeatStream(
            _chunk(reasoning="more reasoning"),
            delay=0.02,
            initial=(_chunk(reasoning="initial reasoning"),),
        )
        gateway = self.gateway([stream])
        started = asyncio.get_running_loop().time()
        with patch(f"{MODULE}.validate_json_response") as validate:
            with self.assertRaises(LLMFirstContentTimeoutError):
                await asyncio.wait_for(
                    self.run_stream(
                        gateway,
                        timeout=2,
                        first_chunk_timeout=1,
                        first_content_timeout=0.08,
                    ),
                    1,
                )
        self.assertLess(asyncio.get_running_loop().time() - started, 0.5)
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        validate.assert_not_called()

    async def test_usage_and_empty_heartbeats_do_not_disable_first_chunk_watchdog(self):
        heartbeats = (
            [{"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 0, "total_tokens": 1}}],
            [{"choices": []}],
            [{"choices": [{"index": 0, "delta": {}, "finish_reason": None}]}],
            [_chunk(" ")],
            [_chunk(reasoning="   ")],
        )
        for chunks in heartbeats:
            with self.subTest(chunks=chunks):
                self.requests.clear()
                self.usage.reset_mock()
                reached = asyncio.Event()
                stream = _Stream(chunks, reached=reached, wait=asyncio.Event())
                gateway = self.gateway([stream])
                phases = []
                with patch(f"{MODULE}.validate_json_response") as validate:
                    with self.assertRaises(LLMFirstChunkTimeoutError):
                        await asyncio.wait_for(
                            self.run_stream(
                                gateway,
                                timeout=2,
                                first_chunk_timeout=0.05,
                                stream_phase_callback=phases.append,
                            ),
                            1,
                        )
                self.assertTrue(reached.is_set())
                self.assertTrue(stream.closed)
                self.assertEqual(len(self.requests), 1)
                self.assertEqual(phases, [])
                validate.assert_not_called()

    async def test_repeated_empty_heartbeats_cannot_extend_first_chunk_deadline(self):
        stream = _TimedHeartbeatStream(
            {"choices": [], "usage": {
                "prompt_tokens": 1,
                "completion_tokens": 0,
                "total_tokens": 1,
            }},
            delay=0.02,
        )
        gateway = self.gateway([stream])
        with patch(f"{MODULE}.validate_json_response") as validate:
            with self.assertRaises(LLMFirstChunkTimeoutError):
                await asyncio.wait_for(
                    self.run_stream(
                        gateway,
                        timeout=2,
                        first_chunk_timeout=0.08,
                    ),
                    1,
                )
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        validate.assert_not_called()

    async def test_provider_read_timeout_is_preserved_before_or_after_content(self):
        cases = (
            ("before_first_chunk", (), "llm_first_chunk_timeout"),
            (
                "after_reasoning_without_content",
                (_chunk(reasoning="private reasoning"),),
                "llm_first_content_timeout",
            ),
            (
                "after_partial_content",
                (_chunk('{"answer":"partial"}'),),
                None,
            ),
        )
        for name, chunks, forbidden_event in cases:
            with self.subTest(name=name):
                self.requests.clear()
                failure = TimeoutError(f"provider read timed out: {name}")
                stream = _Stream(list(chunks), failure=failure)
                with patch(f"{MODULE}.log_llm_event") as log:
                    with self.assertRaises(TimeoutError) as caught:
                        await self.run_stream(self.gateway([stream]))
                self.assertIs(caught.exception, failure)
                self.assertIsNotNone(_retry_delay_seconds(caught.exception))
                self.assertTrue(stream.closed)
                self.assertEqual(len(self.requests), 1)
                if forbidden_event is not None:
                    event_names = [entry.args[0] for entry in log.call_args_list]
                    self.assertNotIn(forbidden_event, event_names)

    async def test_task_cancellation_closes_slow_stream_without_json_validation(self):
        reached = asyncio.Event()
        stream = _Stream([_chunk('{"answer":"partial"}')], reached=reached, wait=asyncio.Event())
        with patch(f"{MODULE}.validate_json_response") as validate:
            task = asyncio.create_task(self.run_stream(self.gateway([stream])))
            try:
                await asyncio.wait_for(reached.wait(), 2)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 2)
            finally:
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)
        validate.assert_not_called()

    async def test_bound_cancel_before_request_and_between_chunks_never_repairs(self):
        cancelled = Event()
        cancelled.set()
        gateway = self.gateway([])
        with bind_llm_cancellation(cancelled), self.assertRaises(LLMRequestCancelled):
            await self.run_stream(gateway)
        self.assertEqual(self.requests, [])
        cancelled.clear()
        stream = _Stream([_chunk("{}", finish="stop")], on_read=lambda count: cancelled.set() if count == 2 else None)
        with bind_llm_cancellation(cancelled), self.assertRaises(LLMRequestCancelled):
            await self.run_stream(self.gateway([stream]))
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)

    async def test_bound_cancel_interrupts_a_blocked_read_after_first_chunk(self):
        cancelled = Event()
        reached = asyncio.Event()
        stream = _Stream([_chunk('{"answer":"partial"}')], reached=reached, wait=asyncio.Event())
        with bind_llm_cancellation(cancelled):
            task = asyncio.create_task(self.run_stream(self.gateway([stream]), timeout=2))
            try:
                await asyncio.wait_for(reached.wait(), 1)
                started = asyncio.get_running_loop().time()
                cancelled.set()
                with self.assertRaises(LLMRequestCancelled):
                    await asyncio.wait_for(task, 1)
                self.assertLess(asyncio.get_running_loop().time() - started, 0.5)
            finally:
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertTrue(stream.closed)
        self.assertEqual(len(self.requests), 1)

    def test_bound_cancel_interrupts_blocked_sync_read_after_first_chunk(self):
        cancelled = Event()
        stream = _SyncStream([_chunk("partial")], wait=Event())
        completion = Mock(return_value=stream)
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="offline-sync-cancel",
            base_url="https://invalid.example/v1",
            api_key=PRIVATE,
            completion_fn=completion,
            acompletion_fn=Mock(side_effect=AssertionError("async request is forbidden")),
        )
        outcomes = Queue()
        with bind_llm_cancellation(cancelled):
            iterator = gateway.stream_text([{"role": "user", "content": "完整课程材料"}])
            self.assertEqual(next(iterator), "partial")

            def consume():
                try:
                    outcomes.put(("value", next(iterator)))
                except BaseException as error:
                    outcomes.put(("error", error))

            worker = Thread(target=consume, daemon=True)
            worker.start()
            worker.join(0.04)
            self.assertTrue(worker.is_alive())
            cancelled.set()
            worker.join(1)
        self.assertFalse(worker.is_alive())
        kind, value = outcomes.get_nowait()
        self.assertEqual(kind, "error")
        self.assertIsInstance(value, LLMRequestCancelled)

    async def test_usage_once_on_protocol_failure_and_record_failure_does_not_mask_cancel(self):
        usage = {"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}}
        stream = _Stream([usage, _chunk('{"answer":"unused"}', finish="content_filter")])
        with self.assertRaises(LLMStreamIncompleteError):
            await self.run_stream(self.gateway([stream]))
        self.usage.record.assert_called_once()
        self.usage.record.reset_mock()
        self.usage.record.side_effect = OSError("ledger unavailable")
        reached = asyncio.Event()
        stream = _Stream([usage], reached=reached, wait=asyncio.Event())
        task = asyncio.create_task(self.run_stream(self.gateway([stream])))
        try:
            await asyncio.wait_for(reached.wait(), 2)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, 2)
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.usage.record.assert_called_once()
        self.assertTrue(stream.closed)

    async def test_cancel_requested_at_terminal_usage_prevents_validation_and_repair(self):
        usage = {"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}}
        stream = _Stream([_chunk("{}", finish="stop"), usage])
        gateway = self.gateway([stream])
        self.usage.record.side_effect = lambda _record: asyncio.current_task().cancel()
        with patch(f"{MODULE}.validate_json_response") as validate:
            task = asyncio.create_task(self.run_stream(gateway, retries=2))
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, 2)
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(stream.closed)
        validate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
