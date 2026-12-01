import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI

from backend.local.http.app import create_app


class LocalAppLifespanTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.events = []
        self.job = SimpleNamespace(start=Mock(side_effect=lambda: self.events.append("job.start")),
                                   stop=Mock(side_effect=lambda: self.events.append("job.stop")))
        self.outbox = SimpleNamespace(start=Mock(side_effect=lambda: self.events.append("outbox.start")),
                                      stop=Mock(side_effect=lambda: self.events.append("outbox.stop")))
        self.container = SimpleNamespace(job_worker=self.job, outbox_worker=self.outbox, root_dir=None)
        self.application = FastAPI()
        with patch("backend.local.http.app.create_common_app", return_value=self.application), patch("backend.local.http.app.install_mcp_http_endpoint"):
            create_app(self.container)

    def _failure(self, event, error):
        def fail():
            self.events.append(event)
            raise error
        return fail

    def _core(self, *, startup_error=None, shutdown_error=None):
        @asynccontextmanager
        async def lifespan(application):
            self.assertIs(application, self.application)
            self.events.append("core.start")
            try:
                if startup_error is not None:
                    raise startup_error
                yield
            finally:
                self.events.append("core.stop")
                if shutdown_error is not None:
                    raise shutdown_error
        return lifespan

    async def test_normal_start_and_reverse_cleanup_include_core(self):
        with patch("backend.local.http.app.core_lifespan", new=self._core()):
            async with self.application.router.lifespan_context(self.application):
                self.events.append("served")
        self.assertEqual(self.events, ["core.start", "job.start", "outbox.start", "served", "outbox.stop", "job.stop", "core.stop"])

    async def test_first_worker_partial_start_is_stopped_without_starting_later_workers(self):
        failure = RuntimeError("job partially started")
        self.job.start.side_effect = self._failure("job.start", failure)
        with patch("backend.local.http.app.core_lifespan", new=self._core()), self.assertRaises(RuntimeError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.fail("startup should fail")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events, ["core.start", "job.start", "job.stop", "core.stop"])
        self.outbox.start.assert_not_called()
        self.outbox.stop.assert_not_called()

    async def test_second_worker_partial_start_stops_both_and_preserves_original_failure(self):
        failure = RuntimeError("outbox partially started")
        self.outbox.start.side_effect = self._failure("outbox.start", failure)
        self.outbox.stop.side_effect = self._failure("outbox.stop", OSError("outbox cleanup failed"))
        self.job.stop.side_effect = self._failure("job.stop", OSError("job cleanup failed"))
        with patch("backend.local.http.app.core_lifespan", new=self._core()), self.assertLogs("backend.local.http.app", level="ERROR"), self.assertRaises(RuntimeError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.fail("startup should fail")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events, ["core.start", "job.start", "outbox.start", "outbox.stop", "job.stop", "core.stop"])

    async def test_core_start_failure_runs_core_cleanup_without_starting_workers(self):
        failure = RuntimeError("core startup failed")
        with patch("backend.local.http.app.core_lifespan", new=self._core(startup_error=failure)), self.assertRaises(RuntimeError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.fail("startup should fail")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events, ["core.start", "core.stop"])
        self.job.start.assert_not_called()
        self.outbox.start.assert_not_called()

    async def test_first_cleanup_failure_does_not_skip_other_worker_or_core(self):
        failure = OSError("outbox cleanup failed")
        self.outbox.stop.side_effect = self._failure("outbox.stop", failure)
        self.job.stop.side_effect = self._failure("job.stop", OSError("job cleanup failed"))
        with patch("backend.local.http.app.core_lifespan", new=self._core()), self.assertLogs("backend.local.http.app", level="ERROR"), self.assertRaises(OSError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.events.append("served")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events, ["core.start", "job.start", "outbox.start", "served", "outbox.stop", "job.stop", "core.stop"])

    async def test_core_shutdown_failure_propagates_after_both_workers_stop(self):
        failure = RuntimeError("core shutdown failed")
        with patch("backend.local.http.app.core_lifespan", new=self._core(shutdown_error=failure)), self.assertRaises(RuntimeError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.events.append("served")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events[-3:], ["outbox.stop", "job.stop", "core.stop"])

    async def test_startup_error_is_preserved_when_core_cleanup_also_fails(self):
        failure = RuntimeError("outbox partially started")
        self.outbox.start.side_effect = self._failure("outbox.start", failure)
        with patch("backend.local.http.app.core_lifespan", new=self._core(shutdown_error=OSError("core cleanup failed"))), self.assertLogs("backend.local.http.app", level="ERROR"), self.assertRaises(RuntimeError) as raised:
            async with self.application.router.lifespan_context(self.application):
                self.fail("startup should fail")
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events[-3:], ["outbox.stop", "job.stop", "core.stop"])

    async def test_cancellation_still_cleans_up_and_is_not_replaced_by_stop_failure(self):
        failure = asyncio.CancelledError("stop requested")
        self.outbox.stop.side_effect = self._failure("outbox.stop", OSError("outbox cleanup failed"))
        with patch("backend.local.http.app.core_lifespan", new=self._core()), self.assertLogs("backend.local.http.app", level="ERROR"), self.assertRaises(asyncio.CancelledError) as raised:
            async with self.application.router.lifespan_context(self.application):
                raise failure
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.events[-3:], ["outbox.stop", "job.stop", "core.stop"])


if __name__ == "__main__":
    unittest.main()
