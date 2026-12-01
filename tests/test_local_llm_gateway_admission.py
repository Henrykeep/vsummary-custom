import asyncio
import json
import time
from pathlib import Path
from queue import Queue
from tempfile import TemporaryDirectory
from threading import Event, Thread, enumerate as enumerate_threads
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import BaseModel

from backend.core.concurrency import RequestLimitTimeout, bind_request_limiter
from backend.local.llm_request_limiter import LocalModelRequestLimiter
from backend.shared.llm.litellm_gateway import (
    LLMRequestCancelled,
    LLMStreamIncompleteError,
    LiteLLMCompletionGateway,
    bind_llm_cancellation,
    capture_llm_progress,
    check_llm_cancellation,
)


class _Answer(BaseModel):
    answer: str


class _ProviderError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.response = SimpleNamespace(status_code=status, headers={})


class _StubbornSyncStream:
    def __init__(self):
        self.blocker = Event()
        self.entered = Event()
        self.closed = Event()
        self._step = 0

    def __iter__(self):
        return self

    def __next__(self):
        if self._step == 0:
            self._step = 1
            return {"choices": [{"delta": {"content": "第一段"}, "finish_reason": None}]}
        self.entered.set()
        self.blocker.wait(5)
        raise StopIteration

    def close(self):
        self.closed.set()
        # A real HTTP stream stops the blocked socket read when it is closed.
        self.blocker.set()


class LocalGatewayAdmissionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.clock = 1000.0
        self.limiter = LocalModelRequestLimiter(Path(temporary.name), ceiling=lambda: 3,
            check_cancelled=check_llm_cancellation, acquisition_timeout=2.5,
            poll_seconds=.005, clock=lambda: self.clock)
        self.events = []
        self.waiting = asyncio.Event()
        self.requests = []
        self.usage = Mock()

    def record_progress(self, event, fields):
        self.events.append((event, fields))
        if event == "llm_queue_wait":
            self.waiting.set()

    def gateway(self, complete, *, sync=None, model="admission-test", usage_recorder=None):
        return LiteLLMCompletionGateway(provider="openai", model=model,
            base_url="https://invalid.example/v1", api_key="isolated-test-key",
            completion_fn=sync or Mock(side_effect=AssertionError("unexpected sync request")),
            acompletion_fn=complete, usage_recorder=usage_recorder,
            usage_category="generation" if usage_recorder is not None else None)

    def model_request(self, gateway):
        return self.limiter.for_llm_request({"model": gateway._model, "api_key": gateway._api_key,
            "api_base": gateway._base_url, "custom_llm_provider": gateway._provider})

    def warm_two_slots(self, model):
        for _ in range(4):
            slot = model.try_acquire("llm")
            self.assertIsNotNone(slot)
            slot.record_success()
            slot.release()

    async def request(self, gateway, *, timeout=1):
        with bind_request_limiter(self.limiter), capture_llm_progress(self.record_progress):
            return await gateway.acomplete_structured([], response_model=_Answer, stream=True, retries=0, timeout=timeout)

    async def completed_stream(self, text="完整讲义"):
        yield {"choices": [{"delta": {"content": json.dumps({"answer": text})}, "finish_reason": "stop"}]}

    async def complete(self, **options):
        self.requests.append(options)
        return self.completed_stream()

    async def test_queue_wait_does_not_consume_transport_timeout(self):
        gateway = self.gateway(self.complete)
        busy = self.model_request(gateway).try_acquire("llm")
        pending = asyncio.create_task(self.request(gateway, timeout=.05))
        try:
            await asyncio.wait_for(self.waiting.wait(), timeout=1)
            await asyncio.sleep(.10)
            self.assertFalse(pending.done())
            self.assertEqual(self.requests, [])
        finally:
            busy.release()
        self.assertEqual((await asyncio.wait_for(pending, 1)).answer, "完整讲义")
        self.assertEqual([name for name, _ in self.events], ["llm_queue_wait", "llm_queue_ready"])
        self.assertEqual(self.events[0][1]["call_id"], self.events[1][1]["call_id"])
        self.assertEqual(self.requests[0]["timeout"], .05)

    async def test_concurrency_limit_requeues_after_the_old_sibling_leaves(self):
        async def complete(**options):
            self.requests.append(options)
            if len(self.requests) == 1:
                raise _ProviderError(429, "Concurrent requests limit exceeded")
            return self.completed_stream()

        gateway = self.gateway(complete)
        model = self.model_request(gateway)
        self.warm_two_slots(model)
        busy = model.try_acquire("llm")
        pending = asyncio.create_task(self.request(gateway))
        try:
            await asyncio.wait_for(self.waiting.wait(), 1)
            self.clock += 200
            self.assertIsNone(model.try_acquire("llm"))
            self.assertEqual(len(self.requests), 1)
        finally:
            busy.release()
        self.assertEqual((await asyncio.wait_for(pending, 1)).answer, "完整讲义")
        self.assertEqual(len(self.requests), 2)
        self.assertTrue(all(item["stream"] and item["max_retries"] == item["num_retries"] == 0 for item in self.requests))
        self.assertEqual([name for name, _ in self.events], ["llm_queue_wait", "llm_queue_ready"])

    async def test_524_does_not_downgrade_model_limit_or_replay_partial_stream(self):
        error = _ProviderError(524, "Gateway timed out while waiting for another request")

        async def partial():
            yield {"choices": [{"delta": {"content": '{"answer":"片段'}, "finish_reason": None}]}
            raise error

        async def complete(**options):
            self.requests.append(options)
            return partial()

        gateway = self.gateway(complete)
        model = self.model_request(gateway)
        self.warm_two_slots(model)
        with self.assertRaises(_ProviderError) as caught:
            await self.request(gateway)
        self.assertIs(caught.exception, error)
        self.assertEqual(len(self.requests), 1)
        self.assertIsNone(model.try_acquire("llm"))
        self.clock += 200
        first = model.try_acquire("llm")
        self.assertIsNotNone(first)
        try:
            second = model.try_acquire("llm")
            self.assertIsNotNone(second)
            second.release()
        finally:
            first.release()

    async def test_usage_only_heartbeat_does_not_block_safe_stream_reconnection(self):
        error = _ProviderError(524, "Gateway timed out after a usage heartbeat")

        async def complete(**options):
            self.requests.append(options)
            if len(self.requests) == 1:
                async def heartbeat_then_fail():
                    yield {"choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 0, "total_tokens": 1}}
                    raise error
                return heartbeat_then_fail()
            return self.completed_stream("重接成功")

        def advance_cooldown(event, _fields):
            if event == "llm_queue_wait":
                self.clock += 200

        with bind_request_limiter(self.limiter), capture_llm_progress(advance_cooldown):
            result = await self.gateway(complete, usage_recorder=self.usage).acomplete_structured(
                [], response_model=_Answer, stream=True, retries=0, timeout=1,
            )
        self.assertEqual(result.answer, "重接成功")
        self.assertEqual(len(self.requests), 2)
        self.usage.record.assert_called_once()
        record = self.usage.record.call_args.args[0]
        self.assertEqual((record.prompt_tokens, record.completion_tokens, record.total_tokens), (1, 0, 1))

    async def test_readmission_starts_a_fresh_first_chunk_budget(self):
        error = _ProviderError(524, "first stream had no content")

        async def complete(**options):
            self.requests.append(options)
            if len(self.requests) == 1:
                async def slow_failure():
                    await asyncio.sleep(.06)
                    if False:
                        yield {}
                    raise error
                return slow_failure()

            async def delayed_success():
                await asyncio.sleep(.06)
                yield {"choices": [{"delta": {"content": json.dumps({"answer": "second attempt"})},
                    "finish_reason": "stop"}]}
            return delayed_success()

        gateway = self.gateway(complete)
        model = self.model_request(gateway)
        held_readmission = []
        queue_was_held = False

        def hold_requeued_readmission(event, _fields):
            nonlocal queue_was_held
            if event != "llm_queue_wait" or queue_was_held:
                return
            queue_was_held = True
            self.clock += 200
            lease = model.try_acquire("llm")
            self.assertIsNotNone(lease)
            held_readmission.append(lease)
            # Deliberately keep the local queue occupied for longer than the
            # original first-chunk budget. Queue time must be invisible to the
            # provider watchdog, and the re-admitted request gets a fresh budget.
            asyncio.get_running_loop().call_later(0.16, lease.release)

        with bind_request_limiter(self.limiter), capture_llm_progress(hold_requeued_readmission):
            result = await gateway.acomplete_structured(
                [], response_model=_Answer, stream=True, retries=0,
                timeout=1, first_chunk_timeout=.1,
            )
        self.assertTrue(queue_was_held, "the deterministic queue wait was not exercised")
        self.assertEqual(len(held_readmission), 1)
        self.assertEqual(result.answer, "second attempt")
        self.assertEqual(len(self.requests), 2)

    async def test_stream_open_failures_share_the_retry_wait_budget_across_readmission(self):
        errors = []
        for _ in range(3):
            error = _ProviderError(524, "Gateway timed out before opening the stream")
            error.response.headers = {"retry-after": "60"}
            errors.append(error)

        async def failing_stream():
            if False:
                yield {}
            raise errors[min(len(self.requests) - 1, len(errors) - 1)]

        async def complete(**options):
            self.requests.append(options)
            return failing_stream()

        gateway = self.gateway(complete)

        def advance_cooldown(event, fields):
            if event == "llm_queue_wait":
                self.clock += 200

        with bind_request_limiter(self.limiter), capture_llm_progress(advance_cooldown):
            with self.assertRaises(_ProviderError) as caught:
                await gateway.acomplete_structured(
                    [],
                    response_model=_Answer,
                    stream=True,
                    retries=0,
                    timeout=1,
                )

        self.assertIs(caught.exception, errors[1])
        self.assertEqual(len(self.requests), 2)

    async def test_technical_task_cancellation_emits_interruption_not_user_cancel(self):
        gateway = self.gateway(self.complete)
        model = self.model_request(gateway)
        busy = model.try_acquire("llm")
        pending = asyncio.create_task(self.request(gateway))
        try:
            await asyncio.wait_for(self.waiting.wait(), 1)
            pending.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending
            self.assertIsNone(model.try_acquire("llm"))
        finally:
            busy.release()
        self.assertEqual(self.requests, [])
        self.assertEqual([name for name, _ in self.events], ["llm_queue_wait", "llm_queue_interrupted"])
        self.assertEqual(self.events[0][1]["call_id"], self.events[1][1]["call_id"])

    async def test_explicit_cancellation_keeps_user_cancel_event(self):
        cancelled = Event()
        gateway = self.gateway(self.complete)
        model = self.model_request(gateway)
        busy = model.try_acquire("llm")
        with bind_llm_cancellation(cancelled):
            pending = asyncio.create_task(self.request(gateway))
            try:
                await asyncio.wait_for(self.waiting.wait(), 1)
                cancelled.set()
                with self.assertRaises(LLMRequestCancelled):
                    await asyncio.wait_for(pending, 1)
            finally:
                busy.release()
        self.assertEqual(self.requests, [])
        self.assertEqual([name for name, _ in self.events], ["llm_queue_wait", "llm_queue_cancelled"])
        self.assertEqual(self.events[0][1]["call_id"], self.events[1][1]["call_id"])

    async def test_cancelling_a_blocked_sync_read_releases_the_model_slot(self):
        cancelled = Event()
        stream = _StubbornSyncStream()
        gateway = self.gateway(
            AsyncMock(side_effect=AssertionError("async request is forbidden")),
            sync=Mock(return_value=stream),
        )
        model = self.model_request(gateway)
        self.warm_two_slots(model)
        held = [model.try_acquire("llm")]
        self.assertTrue(all(held))
        outcomes: Queue = Queue()
        consumer = None
        try:
            with bind_request_limiter(self.limiter), bind_llm_cancellation(cancelled):
                iterator = gateway.stream_text([{"role": "user", "content": "完整课程材料"}])
                self.assertEqual(next(iterator), "第一段")

                def consume():
                    try:
                        outcomes.put(("value", next(iterator)))
                    except BaseException as error:
                        outcomes.put(("error", error))

                consumer = Thread(target=consume, daemon=True)
                consumer.start()
                self.assertTrue(stream.entered.wait(1))
                cancelled.set()
                consumer.join(1)
                self.assertFalse(consumer.is_alive())
                self.assertTrue(
                    stream.closed.wait(1),
                    "cancel did not close the blocked provider stream",
                )
                deadline = time.monotonic() + 1
                while time.monotonic() < deadline and any(
                    thread.name.startswith("llm-stream-") and thread.is_alive()
                    for thread in enumerate_threads()
                ):
                    time.sleep(0.01)
                self.assertFalse(
                    any(
                        thread.name.startswith("llm-stream-") and thread.is_alive()
                        for thread in enumerate_threads()
                    ),
                    "provider reader thread remained alive after cancellation",
                )
                kind, value = outcomes.get_nowait()
                self.assertEqual(kind, "error")
                self.assertIsInstance(value, LLMRequestCancelled)

                released = model.try_acquire("llm")
                self.assertIsNotNone(released)
                released.release()
        finally:
            stream.blocker.set()
            if consumer is not None:
                consumer.join(1)
            for lease in held:
                if lease is not None:
                    lease.release()
        self.assertTrue(stream.closed.is_set())

    async def test_invalid_or_incomplete_structured_output_never_counts_as_admission_success(self):
        async def invalid_stop():
            yield {"choices": [{"delta": {"content": "{}"}, "finish_reason": "stop"}]}

        async def missing_stop():
            yield {"choices": [{"delta": {"content": '{"answer":"missing stop"}'}, "finish_reason": None}]}

        responses = [invalid_stop(), self.completed_stream("repaired")]

        async def repairing_complete(**options):
            self.requests.append(options)
            return responses.pop(0)

        with bind_request_limiter(self.limiter), capture_llm_progress(self.record_progress), \
                patch("backend.local.llm_request_limiter._ModelLease.record_success", autospec=True) as success:
            repaired = await self.gateway(repairing_complete).acomplete_structured(
                [], response_model=_Answer, stream=True, retries=1, timeout=1,
            )
        self.assertEqual(repaired.answer, "repaired")
        self.assertEqual(success.call_count, 1)

        async def missing_complete(**options):
            self.requests.append(options)
            return missing_stop()

        with bind_request_limiter(self.limiter), capture_llm_progress(self.record_progress), \
                patch("backend.local.llm_request_limiter._ModelLease.record_success", autospec=True) as success:
            with self.assertRaises(LLMStreamIncompleteError):
                await self.gateway(missing_complete).acomplete_structured(
                    [], response_model=_Answer, stream=True, retries=1, timeout=1,
                )
        self.assertEqual(success.call_count, 0)

    async def test_invalid_nonstream_structured_output_never_counts_as_admission_success(self):
        invalid = {
            "choices": [{"message": {"content": "{}"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 0, "total_tokens": 1},
        }
        valid = {
            "choices": [{"message": {"content": '{"answer":"repaired"}'}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        }
        sync_complete = Mock(side_effect=[invalid, valid])
        async_complete = AsyncMock(side_effect=[invalid, valid])
        gateway = self.gateway(async_complete, sync=sync_complete)

        with bind_request_limiter(self.limiter), patch(
            "backend.local.llm_request_limiter._ModelLease.record_success",
            autospec=True,
        ) as success:
            self.assertEqual(
                gateway.complete_structured([], response_model=_Answer, retries=1).answer,
                "repaired",
            )
            self.assertEqual(
                (await gateway.acomplete_structured([], response_model=_Answer, retries=1)).answer,
                "repaired",
            )

        self.assertEqual(success.call_count, 2)

    def test_retry_wait_budget_survives_admission_readmission(self):
        errors = []
        for _ in range(3):
            error = _ProviderError(524, "gateway timeout")
            error.response.headers = {"retry-after": "60"}
            errors.append(error)
        complete = Mock(side_effect=errors)
        gateway = self.gateway(self.complete, sync=complete)

        def advance_cooldown(event, fields):
            if event == "llm_queue_wait":
                self.clock += 200

        with bind_request_limiter(self.limiter), capture_llm_progress(advance_cooldown):
            with self.assertRaises(_ProviderError) as caught:
                gateway.complete_text([])

        self.assertIs(caught.exception, errors[1])
        self.assertEqual(complete.call_count, 2)

    async def test_queue_deadline_reports_requeue_instead_of_user_cancellation(self):
        limiter = LocalModelRequestLimiter(
            Path(self.limiter.root) / "requeue",
            ceiling=lambda: 1,
            check_cancelled=check_llm_cancellation,
            acquisition_timeout=0.01,
            poll_seconds=0.005,
            clock=lambda: self.clock,
        )
        gateway = self.gateway(self.complete)
        busy = limiter.for_llm_request({
            "model": gateway._model,
            "api_key": gateway._api_key,
            "api_base": gateway._base_url,
            "custom_llm_provider": gateway._provider,
        }).try_acquire("llm")
        try:
            with bind_request_limiter(limiter), capture_llm_progress(self.record_progress):
                with self.assertRaises(RequestLimitTimeout):
                    await gateway.acomplete_structured(
                        [],
                        response_model=_Answer,
                        stream=True,
                        retries=0,
                        timeout=1,
                    )
        finally:
            busy.release()
        self.assertEqual([name for name, _ in self.events], [
            "llm_queue_wait",
            "llm_queue_requeued",
        ])
        self.assertEqual(self.requests, [])

    def test_sync_rate_limit_spends_at_most_three_attempts_and_preserves_provider_error(self):
        errors = [_ProviderError(429, "Concurrent requests limit exceeded") for _ in range(3)]
        complete = Mock(side_effect=errors)
        gateway = self.gateway(self.complete, sync=complete)

        def advance_cooldown(event, fields):
            if event == "llm_queue_wait":
                self.clock += 200

        with bind_request_limiter(self.limiter), capture_llm_progress(advance_cooldown):
            with self.assertRaises(_ProviderError) as caught:
                gateway.complete_text([])
        self.assertIs(caught.exception, errors[-1])
        self.assertEqual(complete.call_count, 3)


if __name__ == "__main__":
    unittest.main()
