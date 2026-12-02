"""Windows / macOS 私有 MySQL 的受管运行时。

本模块不依赖系统服务：MySQL 二进制来自发布包或 macOS Homebrew，数据与凭据始终位于用户
数据目录。首次启动会初始化 data directory、创建仅限 loopback 的应用账号、
执行 schema migration；后续启动使用平台凭据存储中的应用账号连接。
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import socket
import subprocess
import sys
import time
import ctypes
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Callable, Final, Iterator

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

from sqlalchemy import Connection, text
from backend.shared.subprocess_flags import no_window_flags

from backend.shared.filesystem import atomic_write_text
from backend.video_summary.infrastructure.persistence.database import (
    DatabaseDriverError,
    DatabaseOptions,
    create_database_engine,
)
from backend.local.persistence.local_credentials import (
    LocalCredentialError,
    load_local_mysql_password,
    save_local_mysql_password,
)
from backend.video_summary.infrastructure.persistence.migrate import upgrade_to_head


LOCAL_DATABASE_NAME: Final = "vsummary"
LOCAL_DATABASE_USER: Final = "vsummary_app"
RUNTIME_STATE_FILE: Final = "runtime.json"
CREDENTIAL_FILE: Final = "vsummary_app.keychain" if sys.platform == "darwin" else "vsummary_app.dpapi"
STARTUP_TIMEOUT_SECONDS: Final = 30.0
DATABASE_PROBE_TIMEOUT_SECONDS: Final = 2
RUNTIME_STATE_VERSION: Final = 1
LOGGER = logging.getLogger(__name__)


class ManagedLocalMySqlError(RuntimeError):
    """受管 MySQL 不能安全初始化、启动或连接。"""


class ManagedLocalMySqlPathError(ManagedLocalMySqlError):
    """内置 MySQL 无法安全处理当前安装或数据路径。"""


@dataclass(frozen=True)
class ManagedLocalMySqlPaths:
    """本地数据库数据根目录的稳定布局。"""

    root: Path

    @property
    def data_dir(self) -> Path:
        return self.root / "mysql" / "data"

    @property
    def logs_dir(self) -> Path:
        return self.root / "mysql" / "logs"

    @property
    def run_dir(self) -> Path:
        return self.root / "mysql" / "run"

    @property
    def credential_path(self) -> Path:
        return self.root / "mysql" / CREDENTIAL_FILE

    @property
    def runtime_state_path(self) -> Path:
        return self.root / "mysql" / RUNTIME_STATE_FILE

    @property
    def error_log_path(self) -> Path:
        return self.logs_dir / "mysqld.err"

    @property
    def pid_path(self) -> Path:
        return self.run_dir / "mysqld.pid"

    @property
    def bootstrap_sql_path(self) -> Path:
        return self.run_dir / "bootstrap.sql"


class ManagedLocalMySql:
    """管理 VSummary 私有 MySQL 实例的生命周期。"""

    def __init__(self, *, mysql_home: Path, data_root: Path | None = None) -> None:
        self._mysql_home = mysql_home
        self._paths = ManagedLocalMySqlPaths(data_root or _default_data_root())
        self._process: subprocess.Popen[str] | None = None
        self._owns_server = False
        self._active_options: DatabaseOptions | None = None
        self._instance_lock_handle = None
        self._socket_directory: tempfile.TemporaryDirectory | None = None

    @property
    def paths(self) -> ManagedLocalMySqlPaths:
        return self._paths

    def start_and_migrate(self, *, before_migrate: Callable[[DatabaseOptions], None] | None = None) -> DatabaseOptions:
        """确保 MySQL 运行并升级 Schema，返回应用使用的连接参数。"""

        self._require_database_driver()
        self._validate_runtime_binary()
        self._validate_mysql_paths()
        self._ensure_directories()
        self._acquire_instance_lock()
        try:
            state = self._read_runtime_state()
            database_ready = False
            if state is None:
                if self._is_initialized():
                    options = self._recover_runtime_state()
                    self._bootstrap_application_account(options)
                    database_ready = True
                else:
                    options = self._bootstrap_new_instance()
                    database_ready = True
            else:
                options = self._options_from_state(state)
                options, changed_port = self._start_existing_instance(options)
            if not database_ready:
                self._wait_for_database(options)
            if state is not None and changed_port:
                self._write_runtime_state(options.parsed_url.port or 0)
            if before_migrate is not None:
                before_migrate(options)
            upgrade_to_head(options)
        except Exception as error:
            self.stop()
            raise ManagedLocalMySqlError(f"Managed MySQL startup or schema migration failed: {error}") from error
        return options

    @staticmethod
    def _require_database_driver() -> None:
        try:
            # create_database_engine performs the canonical driver check.
            create_database_engine(
                DatabaseOptions(url="mysql+pymysql://driver-check:driver-check@127.0.0.1:1/driver_check")
            ).dispose()
        except DatabaseDriverError as error:
            raise ManagedLocalMySqlError(str(error)) from error

    def stop(self) -> None:
        """使用 MySQL 协议关闭实际 server 子进程，再清理启动父进程。"""

        try:
            if self._owns_server and self._active_options is not None:
                try:
                    try:
                        server_pid = self._read_server_pid()
                    except ManagedLocalMySqlError:
                        server_pid = None
                    self._shutdown_server(self._active_options)
                    self._wait_for_port_to_close(self._active_options.parsed_url.port)
                    self._wait_for_server_exit(server_pid)
                except Exception:
                    LOGGER.warning("Managed MySQL protocol shutdown failed; attempting owned-process cleanup.")
        finally:
            try:
                if self._owns_server and self._process is not None and self._process.poll() is None:
                    try:
                        self._process.terminate()
                        self._process.wait(timeout=5)
                    except (OSError, subprocess.TimeoutExpired):
                        self._process.kill()
                        self._process.wait(timeout=5)
            except Exception:
                LOGGER.warning("Managed MySQL owned process could not be stopped during cleanup.")
            finally:
                self._process = None
                self._owns_server = False
                self._active_options = None
                try:
                    self._release_instance_lock()
                except Exception:
                    LOGGER.warning("Managed MySQL instance-lock cleanup failed.")
                finally:
                    socket_directory = self._socket_directory
                    self._socket_directory = None
                    if socket_directory is not None:
                        try:
                            socket_directory.cleanup()
                        except Exception:
                            LOGGER.warning("Managed MySQL temporary socket-directory cleanup failed.")

    def _bootstrap_new_instance(self) -> DatabaseOptions:
        port = _select_loopback_port()
        password = _new_password()
        options = DatabaseOptions(
            url=f"mysql+pymysql://{LOCAL_DATABASE_USER}:{password}@127.0.0.1:{port}/{LOCAL_DATABASE_NAME}"
        )
        # Credential access can be denied (for example by a locked Keychain).
        # Keep the database uninitialized so the next launch can retry safely.
        save_local_mysql_password(self._paths.credential_path, password)
        self._initialize_data_directory()
        self._bootstrap_application_account(options)
        return options

    def _bootstrap_application_account(self, options: DatabaseOptions) -> None:
        password = options.parsed_url.password
        port = options.parsed_url.port
        if password is None or port is None:
            raise ManagedLocalMySqlError("Managed MySQL bootstrap requires complete connection options.")
        self._write_bootstrap_sql(password)
        self._active_options = options
        try:
            self._start_server(port=port, init_file=self._paths.bootstrap_sql_path)
            self._wait_for_database(options)
        finally:
            self._paths.bootstrap_sql_path.unlink(missing_ok=True)
        self._write_runtime_state(port)

    def _recover_runtime_state(self) -> DatabaseOptions:
        """为已初始化、但丢失运行元数据的本地实例重建连接状态。

        `runtime.json` 缺失意味着上一次初始化可能在创建应用账号前中断。调用方必须
        使用返回的连接参数重新执行 bootstrap SQL，并且仅在连接验证成功后写入状态。
        """

        try:
            password = load_local_mysql_password(self._paths.credential_path)
        except LocalCredentialError as error:
            raise ManagedLocalMySqlError(
                "Managed MySQL data exists but its runtime state and credentials are unavailable. Restore a backup."
            ) from error
        port = _select_loopback_port()
        return DatabaseOptions(
            url=f"mysql+pymysql://{LOCAL_DATABASE_USER}:{password}@127.0.0.1:{port}/{LOCAL_DATABASE_NAME}"
        )

    def _start_existing_instance(self, options: DatabaseOptions) -> tuple[DatabaseOptions, bool]:
        port = options.parsed_url.port
        if port is not None and _is_loopback_port_open(port):
            try:
                with self._connect_to_managed_server(options):
                    pass
            except Exception:
                pass
            else:
                self._active_options = options
                return options, False
        new_port = _select_loopback_port()
        password = options.parsed_url.password
        if password is None:
            raise ManagedLocalMySqlError("Managed MySQL runtime state is missing credentials.")
        restarted = DatabaseOptions(
            url=f"mysql+pymysql://{LOCAL_DATABASE_USER}:{password}@127.0.0.1:{new_port}/{LOCAL_DATABASE_NAME}"
        )
        self._active_options = restarted
        self._start_server(port=new_port, init_file=None)
        return restarted, True

    def _start_server(self, *, port: int, init_file: Path | None) -> None:
        if self._process is not None and self._process.poll() is None:
            return
        arguments = [
            f"--basedir={self._mysql_home}",
            f"--datadir={self._paths.data_dir}",
            f"--port={port}",
            "--bind-address=127.0.0.1",
            "--mysqlx=0",
            "--skip-name-resolve",
            f"--lc-messages-dir={self._mysql_home / 'share'}",
            f"--log-error={self._paths.error_log_path}",
            f"--pid-file={self._paths.pid_path}",
        ]
        if sys.platform == "darwin":
            # macOS Unix sockets have short path limits. Keep a private socket
            # directory independent of the (possibly long) workspace path.
            self._socket_directory = tempfile.TemporaryDirectory(prefix="vsummary-mysql-", dir="/tmp")
            arguments = ["--no-defaults", *arguments,
                         f"--socket={self._socket_directory.name}/mysql.sock"]
        if init_file is not None:
            arguments.append(f"--init-file={init_file}")
        try:
            self._process = subprocess.Popen(
                [str(self._mysqld_path()), *arguments],
                cwd=str(self._mysql_home),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                text=True,
                creationflags=no_window_flags(),
            )
            self._owns_server = True
        except OSError as error:
            raise ManagedLocalMySqlError("Managed MySQL process could not be started.") from error

    def _wait_for_database(self, options: DatabaseOptions) -> None:
        deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            try:
                with self._connect_to_managed_server(options):
                    pass
                return
            except Exception as error:
                last_error = error
                time.sleep(0.25)
        error_tail = self._read_error_log_tail()
        raise ManagedLocalMySqlError(
            f"Managed MySQL did not become healthy within {STARTUP_TIMEOUT_SECONDS:.0f} seconds. {error_tail}"
        ) from last_error

    @contextmanager
    def _connect_to_managed_server(self, options: DatabaseOptions) -> Iterator[Connection]:
        """以有限 I/O 超时验证数据目录，探针设置不影响正常业务或长迁移。"""

        probe_url = options.parsed_url.update_query_dict(
            {
                "connect_timeout": str(DATABASE_PROBE_TIMEOUT_SECONDS),
                "read_timeout": str(DATABASE_PROBE_TIMEOUT_SECONDS),
                "write_timeout": str(DATABASE_PROBE_TIMEOUT_SECONDS),
            }
        )
        probe_options = replace(options, url=probe_url.render_as_string(hide_password=False))
        engine = create_database_engine(probe_options)
        try:
            with engine.connect() as connection:
                data_directory = connection.execute(text("SELECT @@datadir")).scalar_one()
                if not isinstance(data_directory, str) or not Path(data_directory).is_absolute():
                    raise ManagedLocalMySqlError("Managed MySQL returned an invalid data directory.")
                actual_directory = os.path.normcase(str(Path(data_directory).resolve()))
                expected_directory = os.path.normcase(str(self._paths.data_dir.resolve()))
                if actual_directory != expected_directory:
                    raise ManagedLocalMySqlError("MySQL listener does not belong to this cookie data directory.")
                yield connection
        finally:
            engine.dispose()

    def _shutdown_server(self, options: DatabaseOptions) -> None:
        """只在同一条已验证身份的连接上关闭数据库，避免端口被复用时误关。"""

        with self._connect_to_managed_server(options) as connection:
            try:
                connection.execute(text("SHUTDOWN"))
            finally:
                connection.invalidate()

    @staticmethod
    def _wait_for_port_to_close(port: int | None) -> None:
        if port is None:
            raise ManagedLocalMySqlError("Managed MySQL shutdown requires a port.")
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.25)
                if probe.connect_ex(("127.0.0.1", port)) != 0:
                    return
            time.sleep(0.1)
        raise ManagedLocalMySqlError("Managed MySQL did not stop listening before the shutdown timeout.")

    def _read_server_pid(self) -> int | None:
        if not self._paths.pid_path.is_file():
            return None
        try:
            value = self._paths.pid_path.read_text(encoding="ascii").strip()
            pid = int(value)
        except (OSError, ValueError) as error:
            raise ManagedLocalMySqlError("Managed MySQL pid file is invalid.") from error
        if pid < 1:
            raise ManagedLocalMySqlError("Managed MySQL pid file contains an invalid process ID.")
        return pid

    def _wait_for_server_exit(self, pid: int | None) -> None:
        if pid is None:
            return
        if sys.platform == "darwin" and self._process is not None and self._process.pid == pid:
            # Reap our Unix child: kill(pid, 0) also succeeds for zombies and
            # would otherwise consume the entire shutdown timeout.
            try:
                self._process.wait(timeout=15.0)
            except subprocess.TimeoutExpired as error:
                raise ManagedLocalMySqlError("Managed MySQL server process did not exit before the shutdown timeout.") from error
            return
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            if not _process_is_running(pid):
                return
            time.sleep(0.1)
        raise ManagedLocalMySqlError("Managed MySQL server process did not exit before the shutdown timeout.")

    def _initialize_data_directory(self) -> None:
        completed = subprocess.run(
            [
                str(self._mysqld_path()),
                *(["--no-defaults"] if sys.platform == "darwin" else []),
                f"--basedir={self._mysql_home}",
                f"--datadir={self._paths.data_dir}",
                "--initialize-insecure",
            ],
            cwd=str(self._mysql_home),
            capture_output=True,
            text=True,
            check=False,
            creationflags=no_window_flags(),
        )
        if completed.returncode != 0 or not (self._paths.data_dir / "auto.cnf").is_file():
            raise ManagedLocalMySqlError("Managed MySQL data directory initialization failed.")

    def _write_bootstrap_sql(self, password: str) -> None:
        if "'" in password:
            raise ManagedLocalMySqlError("Generated MySQL password contains unsupported quoting characters.")
        sql = "\n".join(
            [
                f"CREATE DATABASE IF NOT EXISTS {LOCAL_DATABASE_NAME} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;",
                f"CREATE USER IF NOT EXISTS '{LOCAL_DATABASE_USER}'@'127.0.0.1' IDENTIFIED BY '{password}';",
                f"ALTER USER '{LOCAL_DATABASE_USER}'@'127.0.0.1' IDENTIFIED BY '{password}';",
                f"GRANT ALL PRIVILEGES ON {LOCAL_DATABASE_NAME}.* TO '{LOCAL_DATABASE_USER}'@'127.0.0.1';",
                f"GRANT SHUTDOWN ON *.* TO '{LOCAL_DATABASE_USER}'@'127.0.0.1';",
                "FLUSH PRIVILEGES;",
            ]
        )
        atomic_write_text(self._paths.bootstrap_sql_path, sql + "\n")
        if sys.platform == "darwin":
            self._paths.bootstrap_sql_path.chmod(0o600)

    def _options_from_state(self, state: dict[str, object]) -> DatabaseOptions:
        port = state.get("port")
        if not isinstance(port, int) or not 1 <= port <= 65535:
            raise ManagedLocalMySqlError("Managed MySQL runtime state contains an invalid port.")
        try:
            password = load_local_mysql_password(self._paths.credential_path)
        except LocalCredentialError as error:
            raise ManagedLocalMySqlError("Managed MySQL credentials cannot be read.") from error
        return DatabaseOptions(
            url=f"mysql+pymysql://{LOCAL_DATABASE_USER}:{password}@127.0.0.1:{port}/{LOCAL_DATABASE_NAME}"
        )

    def _read_runtime_state(self) -> dict[str, object] | None:
        if not self._paths.runtime_state_path.is_file():
            return None
        try:
            payload = json.loads(self._paths.runtime_state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise ManagedLocalMySqlError("Managed MySQL runtime state is unreadable.") from error
        if not isinstance(payload, dict):
            raise ManagedLocalMySqlError("Managed MySQL runtime state must be an object.")
        return payload

    def _write_runtime_state(self, port: int) -> None:
        atomic_write_text(
            self._paths.runtime_state_path,
            json.dumps(
                {
                    "version": RUNTIME_STATE_VERSION,
                    "port": port,
                    "database": LOCAL_DATABASE_NAME,
                    "user": LOCAL_DATABASE_USER,
                },
                indent=2,
            )
            + "\n",
        )

    def _ensure_directories(self) -> None:
        if sys.platform == "darwin":
            self._paths.root.mkdir(parents=True, exist_ok=True, mode=0o700)
            self._paths.root.chmod(0o700)
        for directory in (self._paths.data_dir, self._paths.logs_dir, self._paths.run_dir):
            directory.mkdir(parents=True, exist_ok=True)

    def _acquire_instance_lock(self) -> None:
        if self._instance_lock_handle is not None:
            return
        lock_path = self._paths.run_dir / "vsummary-mysql.lock"
        handle = lock_path.open("a+b")
        try:
            handle.seek(0)
            handle.write(b"0")
            handle.flush()
            handle.seek(0)
            if sys.platform == "win32":
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            handle.close()
            raise ManagedLocalMySqlError(
                "Another cookie instance is already managing this local MySQL data directory."
            ) from error
        self._instance_lock_handle = handle

    def _release_instance_lock(self) -> None:
        handle = self._instance_lock_handle
        if handle is None:
            return
        try:
            handle.seek(0)
            if sys.platform == "win32":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            self._instance_lock_handle = None
            handle.close()

    def _is_initialized(self) -> bool:
        return (self._paths.data_dir / "auto.cnf").is_file()

    def _validate_runtime_binary(self) -> None:
        if not self._mysqld_path().is_file():
            raise ManagedLocalMySqlError(
                "Managed MySQL runtime is missing from the cookie installation. Reinstall the full package."
            )

    def _validate_mysql_paths(self) -> None:
        if sys.platform != "win32":
            return
        mysql_paths = (self._mysql_home, self._paths.root)
        if all(str(path).isascii() for path in mysql_paths):
            return
        raise ManagedLocalMySqlPathError(
            "当前安装目录或数据目录包含中文或特殊字符，内置 MySQL 无法启动。"
            "请将完整安装包移动到纯英文路径后重新启动，例如 E:\\Apps\\cookie。"
        )

    def _mysqld_path(self) -> Path:
        return self._mysql_home / "bin" / ("mysqld.exe" if sys.platform == "win32" else "mysqld")

    def _mysqladmin_path(self) -> Path:
        path = self._mysql_home / "bin" / ("mysqladmin.exe" if sys.platform == "win32" else "mysqladmin")
        if not path.is_file():
            raise ManagedLocalMySqlError("Managed MySQL runtime is missing mysqladmin.")
        return path

    def _read_error_log_tail(self) -> str:
        if not self._paths.error_log_path.is_file():
            return "No MySQL error log was created."
        try:
            lines = self._paths.error_log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return "MySQL error log could not be read."
        return " ".join(lines[-8:]) or "MySQL error log is empty."


def _default_data_root() -> Path:
    configured_root = os.environ.get("VSUMMARY_DATA")
    if configured_root:
        root = Path(configured_root).expanduser()
        if not root.is_absolute():
            raise ManagedLocalMySqlError("VSUMMARY_DATA must be an absolute path.")
        return root
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "VSummary"
    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        raise ManagedLocalMySqlError("LOCALAPPDATA is required for managed local MySQL.")
    return Path(local_app_data) / "VSummary"


def _select_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def _is_loopback_port_open(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.25)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def _new_password() -> str:
    # token_urlsafe avoids quotes and SQL metacharacters while retaining enough entropy.
    return secrets.token_urlsafe(32)


def _process_is_running(pid: int) -> bool:
    """用平台原生 API 判断 PID 是否仍为运行中的进程。"""

    if sys.platform != "win32":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True

    synchronize = 0x00100000
    wait_object_0 = 0
    wait_timeout = 258
    handle = ctypes.windll.kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        return False
    try:
        result = ctypes.windll.kernel32.WaitForSingleObject(handle, 0)
        if result == wait_object_0:
            return False
        if result == wait_timeout:
            return True
        raise ManagedLocalMySqlError("Unable to determine whether managed MySQL exited.")
    finally:
        ctypes.windll.kernel32.CloseHandle(handle)
