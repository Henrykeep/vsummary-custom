import asyncio
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
import socket
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
import uvicorn

from backend.local.http.server import LocalHttpServer, LocalServerStartupError, _local_application, _reserved_http_socket, local_server


ROOT = Path(__file__).resolve().parents[1]


class LocalSocketStartupTests(unittest.TestCase):
    def listener(self):
        listener = Mock()
        listener.getsockname.return_value = ("127.0.0.1", 4173)
        return listener

    def test_occupied_http_port_fails_before_storage_database_or_workers(self):
        listener = self.listener()
        listener.bind.side_effect = OSError("port occupied")
        with patch("backend.local.http.server.socket.socket", return_value=listener), \
                patch("backend.local.http.server._local_application") as application:
            with self.assertRaisesRegex(LocalServerStartupError, "尚未启动数据库或任务处理"):
                with local_server(mysql_home=ROOT / "runtime" / "mysql"):
                    self.fail("must not yield a server")
        application.assert_not_called()
        listener.close.assert_called_once()

    def test_reserved_socket_is_exclusive_on_windows_and_not_listening_early(self):
        listener = self.listener()
        with patch("backend.local.http.server.socket.socket", return_value=listener), \
                patch("backend.local.http.server.sys.platform", "win32"):
            with _reserved_http_socket("127.0.0.1", 4173) as reserved:
                self.assertIs(reserved, listener)
                listener.setsockopt.assert_called_once_with(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                listener.bind.assert_called_once_with(("127.0.0.1", 4173))
                listener.listen.assert_not_called()
        listener.close.assert_called_once()

    def test_composition_failure_releases_reserved_port(self):
        listener = self.listener()
        with patch("backend.local.http.server.socket.socket", return_value=listener), \
                patch("backend.local.http.server._local_application", side_effect=RuntimeError("migration failed")):
            with self.assertRaisesRegex(RuntimeError, "migration failed"):
                with local_server(mysql_home=ROOT / "runtime" / "mysql"):
                    self.fail("must not yield a server")
        listener.close.assert_called_once()

    def test_context_owns_socket_until_server_execution_finishes(self):
        listener = self.listener()
        fake_app = Mock()

        @contextmanager
        def application(**kwargs):
            yield fake_app

        with patch("backend.local.http.server.socket.socket", return_value=listener), \
                patch("backend.local.http.server._local_application", application):
            with local_server(mysql_home=ROOT / "runtime" / "mysql", open_browser=True) as server:
                self.assertIsInstance(server, LocalHttpServer)
                self.assertIs(server.config.app, fake_app)
                self.assertIs(server._listener, listener)
                self.assertTrue(server._open_browser)
                self.assertEqual(server.config.lifespan, "on")
                self.assertEqual(server.config.timeout_graceful_shutdown, 5)
                listener.close.assert_not_called()
        listener.close.assert_called_once()

    def test_database_cleanup_runs_even_when_session_disposal_fails(self):
        manager = Mock(paths=SimpleNamespace(root=ROOT / ".vsummary"))
        sessions = Mock(kw={"bind": Mock()})
        sessions.kw["bind"].dispose.side_effect = RuntimeError("dispose failed")
        with patch("backend.local.storage.prepare_local_storage", return_value=ROOT / ".vsummary"), \
                patch("backend.local.persistence.managed_mysql.ManagedLocalMySql", return_value=manager), \
                patch("backend.video_summary.infrastructure.persistence.database.create_session_factory", return_value=sessions), \
                patch("backend.video_summary.infrastructure.persistence.sql_video_workspace.SqlVideoWorkspace") as workspace, \
                patch("backend.video_summary.infrastructure.persistence.file_blob_store.FileBlobStore"), \
                patch("backend.local.composition.build_local_container"), \
                patch("backend.local.http.app.create_app"):
            workspace.get_local_workspace_id.return_value = "test-workspace"
            with self.assertRaisesRegex(RuntimeError, "dispose failed"):
                with _local_application(mysql_home=ROOT / "runtime" / "mysql", data_root=ROOT / ".vsummary", runtime_root=None):
                    pass
        manager.stop.assert_called_once()


class LocalReadinessTests(unittest.IsolatedAsyncioTestCase):
    def server(self, *, open_browser=True, address="127.0.0.1"):
        listener = Mock()
        listener.getsockname.return_value = (address, 4173)
        server = LocalHttpServer(uvicorn.Config(Mock(), log_config=None), listener, open_browser=open_browser)
        self.listener = listener
        return server

    def health_client(self, response=None, error=None):
        client = AsyncMock()
        client.get.side_effect = error
        client.get.return_value = response or httpx.Response(200, json={"status": "ok"}, request=httpx.Request("GET", "http://127.0.0.1:4173/api/health"))
        context = AsyncMock()
        context.__aenter__.return_value = client
        return context, client

    async def test_browser_opens_only_after_listening_and_successful_health_check(self):
        server = self.server()
        events = []
        context, client = self.health_client()

        async def started(**kwargs):
            events.append("listening")
            server.started = True

        async def health(url):
            events.append("health")
            return httpx.Response(200, json={"status": "ok"}, request=httpx.Request("GET", url))

        client.get.side_effect = health
        with patch.object(uvicorn.Server, "startup", side_effect=started), \
                patch("backend.local.http.server.httpx.AsyncClient", return_value=context) as factory, \
                patch("backend.local.http.server.webbrowser.open", side_effect=lambda url: events.append("browser") or True):
            await server.startup(sockets=[self.listener])
        self.assertEqual(events, ["listening", "health", "browser"])
        factory.assert_called_once_with(timeout=5.0, trust_env=False)
        self.assertFalse(server.should_exit)

    async def test_failed_health_stops_startup_without_opening_browser(self):
        for response, error in (
            (httpx.Response(503, request=httpx.Request("GET", "http://test/api/health")), None),
            (httpx.Response(200, json={"status": "failed"}, request=httpx.Request("GET", "http://test/api/health")), None),
            (None, httpx.ReadTimeout("test timeout")),
        ):
            with self.subTest(error=error, status=response.status_code if response is not None else None):
                server = self.server()
                server.started = True
                context, _ = self.health_client(response, error)
                with patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                        patch("backend.local.http.server.httpx.AsyncClient", return_value=context), \
                        patch("backend.local.http.server.webbrowser.open") as browser:
                    await server.startup(sockets=[self.listener])
                browser.assert_not_called()
                self.assertTrue(server.should_exit)
                with patch.object(uvicorn.Server, "serve", new=AsyncMock()) as serve:
                    with self.assertRaises(LocalServerStartupError):
                        await server.serve()
                    serve.assert_awaited_once_with(sockets=[self.listener])

    async def test_lifespan_failure_does_not_probe_or_open_browser(self):
        server = self.server()
        server.should_exit = True
        with patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                patch("backend.local.http.server.httpx.AsyncClient") as client, \
                patch("backend.local.http.server.webbrowser.open") as browser:
            await server.startup(sockets=[self.listener])
        client.assert_not_called()
        browser.assert_not_called()

    async def test_listener_adoption_failure_closes_listeners_and_started_lifespan(self):
        server = self.server()
        failure = OSError("listener adoption failed")
        listener = Mock(wait_closed=AsyncMock())
        server.servers = [listener]
        server.lifespan = SimpleNamespace(should_exit=False, shutdown=AsyncMock())
        with patch.object(uvicorn.Server, "startup", side_effect=failure), \
                patch("backend.local.http.server.webbrowser.open") as browser:
            with self.assertRaises(OSError) as captured:
                await server.startup(sockets=[self.listener])
        self.assertIs(captured.exception, failure)
        listener.close.assert_called_once()
        listener.wait_closed.assert_awaited_once()
        server.lifespan.shutdown.assert_awaited_once()
        browser.assert_not_called()

    async def test_listener_cleanup_preserves_original_startup_error(self):
        server = self.server()
        failure = OSError("original bind failure")
        server.servers = [Mock(wait_closed=AsyncMock(side_effect=RuntimeError("listener cleanup")))]
        server.lifespan = SimpleNamespace(should_exit=False, shutdown=AsyncMock(side_effect=RuntimeError("worker cleanup")))
        with patch.object(uvicorn.Server, "startup", side_effect=failure):
            with self.assertLogs("uvicorn.error", level="ERROR"):
                with self.assertRaises(OSError) as captured:
                    await server.startup(sockets=[self.listener])
        self.assertIs(captured.exception, failure)
        server.lifespan.shutdown.assert_awaited_once()

    async def test_total_health_timeout_is_reported_as_startup_failure(self):
        server = self.server(open_browser=False)
        server.started = True
        server._check_health = Mock(return_value=object())
        with patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                patch("backend.local.http.server.asyncio.wait_for", new=AsyncMock(side_effect=TimeoutError)) as wait:
            await server.startup(sockets=[self.listener])
        wait.assert_awaited_once_with(server._check_health.return_value, timeout=5.0)
        self.assertTrue(server.should_exit)
        self.assertIsInstance(server._startup_error, LocalServerStartupError)

    async def test_browser_failure_is_not_a_server_failure(self):
        server = self.server()
        server.started = True
        context, _ = self.health_client()
        with patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                patch("backend.local.http.server.httpx.AsyncClient", return_value=context), \
                patch("backend.local.http.server.webbrowser.open", side_effect=OSError("no browser")):
            with self.assertLogs("uvicorn.error", level="WARNING"):
                await server.startup(sockets=[self.listener])
        self.assertFalse(server.should_exit)

    async def test_no_browser_flag_still_checks_health_and_serve_keeps_reserved_socket(self):
        server = self.server(open_browser=False, address="::")
        server.started = True
        context, client = self.health_client()
        with patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                patch("backend.local.http.server.httpx.AsyncClient", return_value=context), \
                patch("backend.local.http.server.webbrowser.open") as browser:
            await server.startup(sockets=[self.listener])
        client.get.assert_awaited_once_with("http://[::1]:4173/api/health")
        browser.assert_not_called()
        with patch.object(uvicorn.Server, "serve", new=AsyncMock()) as serve:
            await server.serve()
        serve.assert_awaited_once_with(sockets=[self.listener])

    async def test_readiness_cancellation_and_unexpected_failure_still_shutdown(self):
        for failure in (asyncio.CancelledError("cancel startup"), RuntimeError("unexpected health failure")):
            with self.subTest(error=type(failure).__name__):
                server = self.server()
                server.started = True

                async def run_startup(**kwargs):
                    await server.startup(**kwargs)

                with patch.object(uvicorn.Server, "serve", side_effect=run_startup), \
                        patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                        patch.object(server, "_check_health", new=AsyncMock(side_effect=failure)), \
                        patch.object(uvicorn.Server, "shutdown", new=AsyncMock()) as shutdown:
                    with self.assertRaises(type(failure)) as captured:
                        await server.serve()
                self.assertIs(captured.exception, failure)
                shutdown.assert_awaited_once_with(sockets=[self.listener])

    async def test_browser_cancellation_still_shutdowns_without_losing_original_error(self):
        server = self.server()
        server.started = True
        failure = asyncio.CancelledError("cancel browser opening")

        async def run_startup(**kwargs):
            await server.startup(**kwargs)

        with patch.object(uvicorn.Server, "serve", side_effect=run_startup), \
                patch.object(uvicorn.Server, "startup", new=AsyncMock()), \
                patch.object(server, "_check_health", new=AsyncMock()), \
                patch("backend.local.http.server.asyncio.to_thread", new=AsyncMock(side_effect=failure)), \
                patch.object(uvicorn.Server, "shutdown", new=AsyncMock(side_effect=RuntimeError("cleanup also failed"))) as shutdown:
            with self.assertLogs("uvicorn.error", level="ERROR"):
                with self.assertRaises(asyncio.CancelledError) as captured:
                    await server.serve()
        self.assertIs(captured.exception, failure)
        shutdown.assert_awaited_once_with(sockets=[self.listener])

    async def test_normal_shutdown_is_not_repeated_when_health_failure_is_reported(self):
        server = self.server()
        server.started = True
        server._startup_error = LocalServerStartupError("unhealthy")

        async def normal_exit(**kwargs):
            await server.shutdown(**kwargs)

        with patch.object(uvicorn.Server, "serve", side_effect=normal_exit), \
                patch.object(uvicorn.Server, "shutdown", new=AsyncMock()) as shutdown:
            with self.assertRaises(LocalServerStartupError):
                await server.serve()
        shutdown.assert_awaited_once_with(sockets=[self.listener])

    async def test_real_uvicorn_lifecycle_uses_reserved_socket_and_cleans_up_without_network(self):
        from fastapi import FastAPI

        events = []

        @asynccontextmanager
        async def lifespan(application):
            events.append("lifespan.start")
            try:
                yield
            finally:
                events.append("lifespan.stop")

        application = FastAPI(lifespan=lifespan)
        listener = Mock()
        listener.getsockname.return_value = ("127.0.0.1", 4173)
        config = uvicorn.Config(application, lifespan="on", http="h11", ws="none", log_config=None, timeout_graceful_shutdown=5)
        server = LocalHttpServer(config, listener)
        accepted = Mock(wait_closed=AsyncMock())
        context, _ = self.health_client()
        loop = asyncio.get_running_loop()
        with patch.object(loop, "create_server", new=AsyncMock(return_value=accepted)) as create_server, \
                patch("backend.local.http.server.httpx.AsyncClient", return_value=context), \
                patch.object(server, "main_loop", new=AsyncMock()) as main_loop:
            await server.serve()
        self.assertEqual(events, ["lifespan.start", "lifespan.stop"])
        self.assertIs(create_server.call_args.kwargs["sock"], listener)
        main_loop.assert_awaited_once()
        accepted.close.assert_called_once()
        accepted.wait_closed.assert_awaited_once()
        listener.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
