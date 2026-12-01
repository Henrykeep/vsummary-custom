import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from backend.core.concurrency import (
    FileRequestLimiter, RequestReadmissionRequired, async_request_slot, bind_request_admission,
    bind_request_limiter, limited_async_completion, limited_completion,
    report_request_feedback, request_attempt_offset, request_slot,
)
from backend.local.llm_request_limiter import LocalModelRequestLimiter
from backend.shared.llm.litellm_gateway import (
    LLMRequestCancelled, bind_llm_cancellation, check_llm_cancellation,
)


REQUEST = dict(custom_llm_provider="openai", api_base="https://private.example/v1",
               api_key="private-secret", model="example-model", messages=[])


class LocalLimitFixture:
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.now = 1000.0
        self.ceiling = 3
        self.limiter = LocalModelRequestLimiter(self.root, ceiling=lambda: self.ceiling,
            check_cancelled=check_llm_cancellation, clock=lambda: self.now,
            poll_seconds=0.005)

    def request(self, **changes):
        return self.limiter.for_llm_request({**REQUEST, **changes})

    def state(self, request=None):
        return json.loads((request or self.request()).state_path.read_text())

    def successes(self, count):
        for _ in range(count):
            with bind_request_limiter(self.limiter):
                limited_completion(lambda **kwargs: "okay")(**REQUEST)


class LocalModelLimitTests(LocalLimitFixture, unittest.TestCase):
    def test_new_model_probes_one_then_ramps_with_success_up_to_configured_ceiling(self):
        self.successes(3)
        self.assertEqual(self.state()["limit"], 1)
        self.successes(1)
        self.assertEqual(self.state()["limit"], 2)
        self.successes(8)
        self.assertEqual(self.state()["limit"], 3)
        self.ceiling = 2
        self.successes(1)
        self.assertEqual(self.state()["limit"], 2)
        self.ceiling = 4
        self.successes(7)
        self.assertEqual(self.state()["limit"], 4)

    def test_model_endpoint_credential_isolation_and_restart_do_not_store_secrets(self):
        self.successes(4)
        original = self.request()
        roots = {original.root}
        for difference in ({"model": "other"}, {"api_key": "different-secret"},
                           {"api_base": "https://another.example/v1"}, {"custom_llm_provider": "other"}):
            request = self.request(**difference)
            roots.add(request.root)
            lock = request.try_acquire("llm")
            self.assertEqual(self.state(request)["limit"], 1)
            lock.release()
        self.assertEqual(len(roots), 5)
        restored = LocalModelRequestLimiter(self.root, ceiling=lambda: 3,
            check_cancelled=check_llm_cancellation, clock=lambda: self.now)
        self.assertEqual(restored.for_llm_request(REQUEST).root, original.root)
        self.assertEqual(self.state(original)["limit"], 2)
        for path in self.root.rglob("*"):
            self.assertNotIn("secret", path.name)
            if path.suffix == ".json":
                payload = path.read_text()
                self.assertNotIn("private.example", payload)
                self.assertNotIn("private-secret", payload)
                self.assertNotIn("example-model", payload)

    def test_concurrency_downgrade_counts_old_slots_and_old_success_does_not_raise_limit(self):
        self.successes(8)
        request = self.request()
        slots = [request.try_acquire("llm") for _ in range(3)]
        self.assertTrue(all(slots))
        self.assertTrue(slots[0].feedback("concurrency"))
        self.assertEqual(self.state()["limit"], 1)
        self.now += 16
        for slot in slots[:2]:
            slot.record_success()
            slot.release()
            self.assertIsNone(request.try_acquire("llm"))
        slots[2].record_success()
        slots[2].release()
        self.assertEqual(self.state()["success_streak"], 0)
        new = request.try_acquire("llm")
        self.assertIsNotNone(new)
        new.release()

    def test_rpm_tpm_and_transient_feedback_back_off_without_false_concurrency_diagnosis(self):
        self.successes(4)
        request = self.request()
        for kind in ("rpm", "tpm", "quota", "rate_limit", "transient"):
            slot = request.try_acquire("llm")
            self.assertTrue(slot.feedback(kind, float("nan")))
            slot.record_success()
            slot.release()
            self.assertEqual(self.state()["limit"], 2)
            self.assertEqual(self.state()["success_streak"], 0)
            self.assertIsNone(request.try_acquire("llm"))
            self.now += 121

    def test_untrusted_retry_after_is_finite_capped_and_invalid_state_fails_closed(self):
        request = self.request()
        slot = request.try_acquire("llm")
        slot.feedback("concurrency", 10**20)
        slot.release()
        self.assertEqual(self.state()["cooldown_until"], self.now + 120)
        request.state_path.write_text('{"version":1,"limit":1000000000,"cooldown_until":NaN}')
        self.assertIsNone(request.try_acquire("llm"))
        state = self.state()
        self.assertEqual(state["limit"], 1)
        self.assertEqual(state["success_streak"], 0)
        self.now += 3
        slot = request.try_acquire("llm")
        self.assertIsNotNone(slot)
        slot.release()

    def test_feedback_scoped_and_unrelated_resources_remain_unlimited(self):
        self.assertFalse(report_request_feedback("concurrency"))
        with bind_request_limiter(self.limiter):
            with request_slot("jobs"), request_slot("asr"), request_slot("embedding"):
                with request_slot("llm", request=REQUEST):
                    self.assertTrue(report_request_feedback("transient"))
            self.assertFalse(report_request_feedback("concurrency"))
        self.assertEqual(self.state()["limit"], 1)

    def test_optional_feedback_disk_failure_does_not_change_provider_outcome(self):
        self.successes(1)
        request = self.request()
        provider_error = RuntimeError("provider failure")

        def transport_failure(**kwargs):
            self.assertFalse(report_request_feedback("concurrency"))
            raise provider_error

        with bind_request_limiter(self.limiter), patch.object(self.limiter, "for_llm_request", return_value=request), \
             patch.object(request, "_write", side_effect=OSError("private disk details")), \
             self.assertLogs("backend.local.llm_request_limiter", level="WARNING") as messages:
            self.assertEqual(limited_completion(lambda **kwargs: "completed")(**REQUEST), "completed")
            with self.assertRaises(RuntimeError) as raised:
                limited_completion(transport_failure)(**REQUEST)
        self.assertIs(raised.exception, provider_error)
        self.assertEqual(len(messages.output), 2)
        self.assertNotIn("private disk details", " ".join(messages.output))
        self.assertEqual(self.state()["success_streak"], 1)
        self.assertIsNotNone(lease := request.try_acquire("llm"))
        lease.release()

    def test_sync_queue_cancelled_before_transport_without_releasing_another_request(self):
        request = self.request()
        occupied = request.try_acquire("llm")
        cancelled, waiting = Event(), Event()
        transport = Mock()

        def queued():
            with bind_request_limiter(self.limiter), bind_llm_cancellation(cancelled):
                waiting.set()
                return limited_completion(transport)(**REQUEST)

        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(queued)
            self.assertTrue(waiting.wait(1))
            cancelled.set()
            with self.assertRaises(LLMRequestCancelled):
                future.result(timeout=1)
        transport.assert_not_called()
        self.assertIsNone(request.try_acquire("llm"))
        occupied.release()
        next_slot = request.try_acquire("llm")
        self.assertIsNotNone(next_slot)
        next_slot.release()

    def test_cloud_default_and_explicit_existing_file_limiter_do_not_learn(self):
        transport = Mock(return_value="okay")
        self.assertEqual(limited_completion(transport)(**REQUEST), "okay")
        fixed = FileRequestLimiter(self.root / "cloud-fixed", {"llm": 2})
        with bind_request_limiter(fixed), request_slot("llm", request=REQUEST):
            self.assertFalse(report_request_feedback("concurrency"))
        self.assertEqual(fixed.limits, {"llm": 2})

    def test_sync_readmission_reuses_existing_attempt_budget(self):
        offsets = []
        terminal = RuntimeError("last provider failure")

        def transport(**kwargs):
            offset = request_attempt_offset()
            offsets.append(offset)
            self.assertTrue(report_request_feedback("concurrency"))
            if offset == 0:
                raise RequestReadmissionRequired(RuntimeError("limit"), consumed_attempts=2)
            raise RequestReadmissionRequired(terminal, consumed_attempts=3)

        with bind_request_limiter(self.limiter), bind_request_admission(
            lambda: None, on_wait=lambda: setattr(self, "now", self.now + 16),
        ), self.assertRaises(RuntimeError) as raised:
            limited_completion(transport)(**REQUEST)
        self.assertIs(raised.exception, terminal)
        self.assertEqual(offsets, [0, 2])
        self.assertEqual(request_attempt_offset(), 0)
        self.assertEqual(self.state()["success_streak"], 0)

    def test_sync_stream_is_not_replayed_after_a_chunk(self):
        transport_error = RuntimeError("stream ended early")
        calls = []

        def transport(**kwargs):
            calls.append(request_attempt_offset())

            def chunks():
                yield "first"
                raise RequestReadmissionRequired(transport_error, consumed_attempts=1)

            return chunks()

        with bind_request_limiter(self.limiter):
            stream = limited_completion(transport)(**REQUEST, stream=True)
            self.assertEqual(next(stream), "first")
            with self.assertRaises(RuntimeError) as raised:
                next(stream)
        self.assertIs(raised.exception, transport_error)
        self.assertEqual(calls, [0])
        self.assertIsNotNone(lease := self.request().try_acquire("llm"))
        lease.release()


class LocalAsyncModelLimitTests(LocalLimitFixture, unittest.IsolatedAsyncioTestCase):
    async def test_two_requests_share_one_slot_and_different_model_is_independent(self):
        entered, finish = asyncio.Event(), asyncio.Event()
        active, peak = 0, 0
        order = []

        async def transport(**kwargs):
            nonlocal active, peak
            active += 1
            peak = max(active, peak)
            order.append(kwargs["model"])
            entered.set()
            await finish.wait()
            active -= 1
            return "okay"

        invoke = limited_async_completion(transport)
        with bind_request_limiter(self.limiter):
            first = asyncio.create_task(invoke(**REQUEST))
            await asyncio.wait_for(entered.wait(), 1)
            second = asyncio.create_task(invoke(**REQUEST))
            await asyncio.sleep(0.02)
            self.assertEqual(len(order), 1)
            finish.set()
            await asyncio.gather(first, second)
            self.assertEqual(peak, 1)
            finish.clear()
            entered.clear()
            first = asyncio.create_task(invoke(**REQUEST))
            await asyncio.wait_for(entered.wait(), 1)
            other = asyncio.create_task(invoke(**{**REQUEST, "model": "other"}))
            await asyncio.sleep(0.02)
            self.assertEqual(peak, 2)
            finish.set()
            await asyncio.gather(first, other)

    async def test_stream_holds_shared_slot_until_eof_and_admission_callback_excludes_wait(self):
        observed, release = asyncio.Event(), asyncio.Event()
        events = []

        async def transport(**kwargs):
            if not kwargs.get("stream"):
                events.append("plain")
                return "okay"

            async def chunks():
                try:
                    yield {"choices": [{"delta": {"content": "one"}}]}
                    observed.set()
                    await release.wait()
                    yield {"choices": [{"delta": {"content": "two"}}]}
                finally:
                    events.append("closed")
            return chunks()

        async def consume():
            stream = await limited_async_completion(transport)(**REQUEST, stream=True)
            async for _ in stream:
                pass

        async def plain():
            with bind_request_admission(lambda: events.append("admitted")):
                return await limited_async_completion(transport)(**REQUEST)

        with bind_request_limiter(self.limiter):
            current = asyncio.create_task(consume())
            await asyncio.wait_for(observed.wait(), 1)
            queued = asyncio.create_task(plain())
            await asyncio.sleep(0.02)
            self.assertEqual(events, [])
            release.set()
            await asyncio.gather(current, queued)
        self.assertEqual(events, ["closed", "admitted", "plain"])
        self.assertEqual(self.state()["success_streak"], 2)

    async def test_stream_readmission_releases_rejected_slot_and_waits_for_others_to_drain(self):
        self.successes(4)
        oldest = self.request().try_acquire("llm")
        waiting = asyncio.Event()
        events = []
        attempts = []

        async def transport(**kwargs):
            offset = request_attempt_offset()
            attempts.append(offset)
            if offset == 0:
                self.assertTrue(report_request_feedback("concurrency"))
                raise RequestReadmissionRequired(RuntimeError("over capacity"), consumed_attempts=1)

            async def chunks():
                yield "result"

            return chunks()

        def on_wait():
            events.append("wait")
            waiting.set()

        async def consume():
            with bind_request_admission(lambda: events.append("admitted"), on_wait=on_wait,
                                        on_released=lambda: events.append("released")):
                stream = await limited_async_completion(transport)(**REQUEST, stream=True)
                return [chunk async for chunk in stream]

        with bind_request_limiter(self.limiter):
            task = asyncio.create_task(consume())
            try:
                await asyncio.wait_for(waiting.wait(), 1)
                self.assertEqual(events, ["admitted", "released", "wait"])
                self.now += 16
                await asyncio.sleep(0.02)
                self.assertEqual(attempts, [0])
            finally:
                oldest.release()
            self.assertEqual(await asyncio.wait_for(task, 1), ["result"])
        self.assertEqual(attempts, [0, 1])
        self.assertEqual(events, ["admitted", "released", "wait", "admitted", "released"])
        self.assertEqual(self.state()["limit"], 1)
        self.assertEqual(self.state()["success_streak"], 1)

    async def test_async_stream_is_not_replayed_after_a_chunk(self):
        transport_error = RuntimeError("stream ended early")
        calls = []

        async def transport(**kwargs):
            calls.append(request_attempt_offset())

            async def chunks():
                yield "first"
                raise RequestReadmissionRequired(transport_error, consumed_attempts=1)

            return chunks()

        with bind_request_limiter(self.limiter):
            stream = await limited_async_completion(transport)(**REQUEST, stream=True)
            self.assertEqual(await anext(stream), "first")
            with self.assertRaises(RuntimeError) as raised:
                await anext(stream)
        self.assertIs(raised.exception, transport_error)
        self.assertEqual(calls, [0])
        self.assertIsNotNone(lease := self.request().try_acquire("llm"))
        lease.release()

    async def test_cancel_waiter_does_not_send_and_cancelling_active_stream_releases_slot(self):
        opened, forever = asyncio.Event(), asyncio.Event()
        calls = []
        closed = Event()

        async def transport(**kwargs):
            calls.append(kwargs.get("stream", False))
            if not kwargs.get("stream"):
                return "okay"

            async def chunks():
                try:
                    opened.set()
                    await forever.wait()
                    yield {}
                finally:
                    closed.set()
            return chunks()

        async def consume():
            stream = await limited_async_completion(transport)(**REQUEST, stream=True)
            async for _ in stream:
                pass

        with bind_request_limiter(self.limiter):
            active = asyncio.create_task(consume())
            await asyncio.wait_for(opened.wait(), 1)
            waiter = asyncio.create_task(limited_async_completion(transport)(**REQUEST))
            await asyncio.sleep(0.02)
            waiter.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await waiter
            self.assertEqual(calls, [True])
            active.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await active
            self.assertTrue(closed.is_set())
            self.assertEqual(self.state()["success_streak"], 0)
            self.assertEqual(await limited_async_completion(transport)(**REQUEST), "okay")
            self.assertEqual(calls, [True, False])

    async def test_sync_and_async_callers_use_same_model_slots(self):
        entered, release = Event(), Event()
        second_called = Mock()

        def sync_call():
            with bind_request_limiter(self.limiter):
                def transport(**kwargs):
                    entered.set()
                    self.assertTrue(release.wait(2))
                    return "okay"
                return limited_completion(transport)(**REQUEST)

        async def async_transport(**kwargs):
            second_called()
            return "okay"

        first = asyncio.create_task(asyncio.to_thread(sync_call))
        self.assertTrue(await asyncio.to_thread(entered.wait, 1))
        try:
            with bind_request_limiter(self.limiter):
                second = asyncio.create_task(limited_async_completion(async_transport)(**REQUEST))
                await asyncio.sleep(0.02)
                second_called.assert_not_called()
                release.set()
                await asyncio.gather(first, second)
            second_called.assert_called_once()
        finally:
            release.set()
            await first


class LocalLimiterCompositionTests(unittest.TestCase):
    def test_local_factory_injects_policy_with_live_config_ceiling_and_non_c_storage(self):
        from backend.local.composition import build_local_container
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            workspace = SimpleNamespace(workspace_id="test-local", cache_root=root / "cache")
            services = SimpleNamespace(workspace_id="test-local")
            configured = SimpleNamespace(generation=SimpleNamespace(summary_chunk_concurrency=3))
            with patch("backend.api.di.bootstrap.build_api_container", return_value=(object(), services)) as build, \
                 patch("backend.video_summary.infrastructure.config.settings.load_settings", return_value=configured):
                build_local_container(root, workspace=workspace)
                limiter = build.call_args.kwargs["request_limiter"]
                self.assertIsInstance(limiter, LocalModelRequestLimiter)
                self.assertEqual(limiter.root, workspace.cache_root / "model-request-limits-v1")
                self.assertEqual(limiter.for_llm_request(REQUEST).ceiling, 3)
                configured.generation.summary_chunk_concurrency = 5
                self.assertEqual(limiter.for_llm_request(REQUEST).ceiling, 5)


if __name__ == "__main__":
    unittest.main()
