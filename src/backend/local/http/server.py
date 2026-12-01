"""Local server entry point and managed-MySQL composition."""

from __future__ import annotations

import argparse
import asyncio
import logging
import socket
import sys
import webbrowser
from contextlib import contextmanager
from pathlib import Path

import httpx
import uvicorn

from backend.local.persistence.managed_mysql import ManagedLocalMySqlPathError


LOGGER = logging.getLogger("uvicorn.error")


class LocalServerStartupError(RuntimeError):
    """The local HTTP endpoint cannot safely become ready."""


class LocalHttpServer(uvicorn.Server):
    def __init__(self, config: uvicorn.Config, listener: socket.socket, *, open_browser: bool = False):
        super().__init__(config)
        self._listener = listener
        self._open_browser = open_browser
        self._startup_error: LocalServerStartupError | None = None
        self._shutdown_attempted = False
        address, port, *_ = listener.getsockname()
        address = "127.0.0.1" if address == "0.0.0.0" else "::1" if address == "::" else address
        self.url = f"http://{'[' + address + ']' if ':' in address else address}:{port}"

    async def serve(self, sockets: list[socket.socket] | None = None) -> None:
        selected_sockets = [self._listener] if sockets is None else sockets
        try:
            await super().serve(sockets=selected_sockets)
        except BaseException:
            if self.started and not self._shutdown_attempted:
                try:
                    await self.shutdown(sockets=selected_sockets)
                except BaseException:
                    LOGGER.exception("HTTP 服务退出时清理失败，保留最初的启动或取消错误")
            raise
        if self._startup_error is not None:
            raise self._startup_error

    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        self._shutdown_attempted = True
        await super().shutdown(sockets=sockets)

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        try:
            await super().startup(sockets=sockets)
        except BaseException:
            for server in getattr(self, "servers", []):
                server.close()
            for server in getattr(self, "servers", []):
                try:
                    await server.wait_closed()
                except Exception:
                    LOGGER.exception("无法完整关闭启动中的 HTTP 监听器")
            lifespan = getattr(self, "lifespan", None)
            if lifespan is not None and not lifespan.should_exit:
                try:
                    await lifespan.shutdown()
                except Exception:
                    LOGGER.exception("启动失败后的应用清理发生错误")
            raise
        if not self.started or self.should_exit:
            return
        try:
            await asyncio.wait_for(self._check_health(), timeout=5.0)
        except (httpx.HTTPError, TimeoutError, ValueError, AttributeError) as error:
            self._startup_error = LocalServerStartupError(
                "API 已绑定端口但健康检查未通过；正在停止本次启动，请查看应用与 MySQL 日志。"
            )
            self._startup_error.__cause__ = error
            self.should_exit = True
            return
        LOGGER.info("cookie ready at %s (Press CTRL+C to quit)", self.url)
        if self._open_browser:
            try:
                opened = await asyncio.to_thread(webbrowser.open, self.url)
                if not opened:
                    LOGGER.warning("无法自动打开浏览器，请手动访问 %s", self.url)
            except Exception:
                LOGGER.warning("无法自动打开浏览器，请手动访问 %s", self.url)

    async def _check_health(self) -> None:
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            response = await client.get(f"{self.url}/api/health")
            response.raise_for_status()
            if response.json().get("status") != "ok":
                raise ValueError("health endpoint did not report readiness")


@contextmanager
def _reserved_http_socket(host: str, port: int):
    listener = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET, socket.SOCK_STREAM)
    try:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind((host, port))
        except OSError as error:
            raise LocalServerStartupError(
                f"无法绑定 HTTP 地址 {host}:{port}（端口被占用、地址无效或权限不足）；"
                "尚未启动数据库或任务处理。请检查现有服务，不会自动终止其它进程。"
            ) from error
        yield listener
    finally:
        listener.close()


def configure_event_loop_policy() -> None:
    if sys.platform != "win32":
        return
    selector_policy = getattr(asyncio, "WindowsSelectorEventLoopPolicy", None)
    if selector_policy is not None:
        asyncio.set_event_loop_policy(selector_policy())


def _exit_for_mysql_path_error(error: Exception) -> None:
    raise SystemExit(f"启动失败：{error}") from None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument("--managed-mysql-home", type=Path, default=None)
    parser.add_argument("--managed-data-root", type=Path, default=None)
    parser.add_argument("--runtime-root", type=Path, help="Directory containing .env, config/settings.toml and runtime caches.")
    parser.add_argument("--open-browser", action="store_true", help="Open the browser only after the local health check succeeds.")
    args = parser.parse_args()

    configure_event_loop_policy()
    if args.managed_mysql_home is None:
        raise RuntimeError("Local server requires --managed-mysql-home.")

    try:
        with local_server(
            mysql_home=args.managed_mysql_home,
            data_root=args.managed_data_root,
            runtime_root=args.runtime_root,
            host=args.host,
            port=args.port,
            open_browser=args.open_browser,
        ) as server:
            server.run()
    except ManagedLocalMySqlPathError as error:
        _exit_for_mysql_path_error(error)
    except LocalServerStartupError as error:
        raise SystemExit(f"启动失败：{error}") from None


@contextmanager
def local_server(*, mysql_home: Path, data_root: Path | None = None,
                 runtime_root: Path | None = None, host: str = "127.0.0.1", port: int = 8001,
                 open_browser: bool = False):
    """Own the Local runtime lifecycle shared by the CLI and E2E runners."""
    with _reserved_http_socket(host, port) as listener:
        with _local_application(mysql_home=mysql_home, data_root=data_root, runtime_root=runtime_root) as application:
            yield LocalHttpServer(
                uvicorn.Config(application, host=host, port=port, lifespan="on", timeout_graceful_shutdown=5),
                listener, open_browser=open_browser,
            )


@contextmanager
def _local_application(*, mysql_home: Path, data_root: Path | None, runtime_root: Path | None):
    repository_root = _repository_root()
    root_dir = repository_root
    if runtime_root is not None:
        root_dir = runtime_root.resolve(strict=True)
        if not (root_dir / "config/settings.toml").is_file():
            raise FileNotFoundError(f"Runtime settings are missing: {root_dir / 'config/settings.toml'}")
        if data_root is None:
            data_root = root_dir / "data/local"

    from backend.local.storage import prepare_local_storage

    data_root = prepare_local_storage(root_dir, data_root)
    from backend.local.composition import build_local_container
    from backend.local.http.app import create_app
    from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
    from backend.local.persistence.local_workspace_bootstrap import ensure_local_workspace_before_migration
    from backend.video_summary.infrastructure.persistence.control_plane_repository import SqlControlPlaneRepository
    from backend.video_summary.infrastructure.persistence.database import create_session_factory
    from backend.local.persistence.managed_mysql import ManagedLocalMySql
    from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
    managed_mysql = ManagedLocalMySql(mysql_home=mysql_home, data_root=data_root)
    sessions = None
    try:
        database_options = managed_mysql.start_and_migrate(
            before_migrate=lambda options: ensure_local_workspace_before_migration(
                create_session_factory(options)
            )
        )
        data_root = managed_mysql.paths.root
        sessions = create_session_factory(database_options)
        workspace_id = SqlVideoWorkspace.get_local_workspace_id(sessions)
        if workspace_id is None:
            workspace_id = SqlControlPlaneRepository(sessions).create_workspace(
                owner_scope_id="local-installation",
                title="VSummary",
            )
        blob_store = FileBlobStore(data_root / "blobs")
        workspace = SqlVideoWorkspace(
            session_factory=sessions,
            blob_store=blob_store,
            cache_root=data_root / "cache",
            workspace_id=workspace_id,
        )
        container = build_local_container(root_dir, workspace=workspace)
        yield create_app(container, frontend_root=repository_root)
    finally:
        try:
            if sessions is not None:
                sessions.kw["bind"].dispose()
        finally:
            managed_mysql.stop()


def _repository_root() -> Path:
    return Path(__file__).resolve().parents[4]


if __name__ == "__main__":
    main()
