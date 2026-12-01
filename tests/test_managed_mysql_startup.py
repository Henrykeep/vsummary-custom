from contextlib import ExitStack
from pathlib import Path
import subprocess
import unittest
from unittest.mock import MagicMock, patch

from backend.local.persistence import managed_mysql
from backend.local.persistence.managed_mysql import ManagedLocalMySql, ManagedLocalMySqlError
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions


class ManagedMySqlStartupTests(unittest.TestCase):
    def setUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        workspace = Path(__file__).resolve().parents[1]
        self.manager = ManagedLocalMySql(
            mysql_home=workspace / ".cache" / "mock-mysql-runtime",
            data_root=workspace / ".cache" / "mock-mysql-data",
        )
        self.options = DatabaseOptions(
            url="mysql+pymysql://vsummary_app:test-only@127.0.0.1:3310/vsummary",
            pool_size=2,
        )
        self.engine_factory = self.patches.enter_context(patch.object(managed_mysql, "create_database_engine"))
        self.engine_factory.side_effect = AssertionError("A test must supply its own simulated database engine.")
        self.patches.enter_context(patch.object(managed_mysql.subprocess, "Popen", side_effect=AssertionError("No process launch allowed.")))
        self.patches.enter_context(patch.object(managed_mysql.subprocess, "run", side_effect=AssertionError("No subprocess allowed.")))
        self.patches.enter_context(patch.object(managed_mysql, "load_local_mysql_password", side_effect=AssertionError("No credential access allowed.")))
        self.patches.enter_context(patch.object(managed_mysql, "save_local_mysql_password", side_effect=AssertionError("No credential writes allowed.")))
        self.port_open = self.patches.enter_context(patch.object(managed_mysql, "_is_loopback_port_open", return_value=False))
        self.select_port = self.patches.enter_context(patch.object(managed_mysql, "_select_loopback_port", return_value=3311))
        self.patches.enter_context(patch.object(self.manager, "_read_error_log_tail", return_value="Simulated log."))

    def _engine(self, data_directory=None):
        engine = MagicMock()
        connection = engine.connect.return_value.__enter__.return_value
        connection.execute.return_value.scalar_one.return_value = (
            str(self.manager.paths.data_dir) if data_directory is None else data_directory
        )
        self.engine_factory.side_effect = None
        self.engine_factory.return_value = engine
        return engine, connection

    def _owned_server(self):
        process = MagicMock()
        process.poll.return_value = None
        self.manager._owns_server = True
        self.manager._process = process
        self.manager._active_options = self.options
        self.patches.enter_context(patch.object(self.manager, "_read_server_pid", return_value=8765))
        self.patches.enter_context(patch.object(self.manager, "_wait_for_port_to_close"))
        self.patches.enter_context(patch.object(self.manager, "_wait_for_server_exit"))
        return process

    def test_probe_sets_finite_timeouts_without_changing_business_options(self):
        engine, connection = self._engine()
        with self.manager._connect_to_managed_server(self.options) as verified:
            self.assertIs(verified, connection)
        probe_options = self.engine_factory.call_args.args[0]
        self.assertEqual(probe_options.pool_size, self.options.pool_size)
        self.assertEqual(probe_options.parsed_url.password, self.options.parsed_url.password)
        for name in ("connect_timeout", "read_timeout", "write_timeout"):
            self.assertEqual(probe_options.parsed_url.query[name], "2")
            self.assertNotIn(name, self.options.parsed_url.query)
        engine.dispose.assert_called_once_with()

    def test_failed_connect_disposes_probe_engine(self):
        engine, _connection = self._engine()
        engine.connect.side_effect = TimeoutError("Simulated non-MySQL listener.")
        with self.assertRaises(TimeoutError):
            with self.manager._connect_to_managed_server(self.options):
                self.fail("An unresponsive listener cannot be healthy.")
        engine.dispose.assert_called_once_with()

    def test_failed_query_disposes_probe_engine(self):
        engine, connection = self._engine()
        connection.execute.side_effect = TimeoutError("Simulated read timeout.")
        with self.assertRaises(TimeoutError):
            with self.manager._connect_to_managed_server(self.options):
                self.fail("An unresponsive database cannot be healthy.")
        engine.dispose.assert_called_once_with()

    def test_probe_rejects_wrong_or_invalid_data_directory(self):
        for directory in (str(self.manager.paths.root / "unrelated-data"), "relative/data", 12):
            with self.subTest(directory=directory):
                engine, _connection = self._engine(directory)
                with self.assertRaises(ManagedLocalMySqlError):
                    with self.manager._connect_to_managed_server(self.options):
                        self.fail("Only this application's data directory may be accepted.")
                engine.dispose.assert_called_once_with()

    def test_existing_expected_server_is_reused_without_taking_ownership(self):
        self.port_open.return_value = True
        self._engine(str(self.manager.paths.data_dir) + "/")
        with patch.object(self.manager, "_start_server") as start:
            result, changed = self.manager._start_existing_instance(self.options)
        self.assertIs(result, self.options)
        self.assertFalse(changed)
        self.assertFalse(self.manager._owns_server)
        self.select_port.assert_not_called()
        start.assert_not_called()

    def test_unrelated_database_on_saved_port_is_never_reused_or_shutdown(self):
        self.port_open.return_value = True
        _engine, connection = self._engine(str(self.manager.paths.root / "another-database"))
        with patch.object(self.manager, "_start_server") as start:
            result, changed = self.manager._start_existing_instance(self.options)
        self.assertTrue(changed)
        self.assertEqual(result.parsed_url.port, 3311)
        self.assertIs(self.manager._active_options, result)
        start.assert_called_once_with(port=3311, init_file=None)
        self.assertEqual([str(call.args[0]) for call in connection.execute.call_args_list], ["SELECT @@datadir"])

    def test_non_mysql_listener_on_saved_port_is_not_reused(self):
        self.port_open.return_value = True
        engine, _connection = self._engine()
        engine.connect.side_effect = TimeoutError("Simulated protocol handshake timeout.")
        with patch.object(self.manager, "_start_server") as start:
            result, changed = self.manager._start_existing_instance(self.options)
        self.assertTrue(changed)
        self.assertEqual(result.parsed_url.port, 3311)
        start.assert_called_once_with(port=3311, init_file=None)
        engine.dispose.assert_called_once_with()

    def test_windows_bootstrap_and_restart_disable_x_protocol_and_bind_only_to_loopback(self):
        for init_file in (None, self.manager.paths.bootstrap_sql_path):
            with self.subTest(bootstrap=init_file is not None):
                manager = ManagedLocalMySql(mysql_home=self.manager._mysql_home, data_root=self.manager.paths.root)
                with (patch.object(managed_mysql.sys, "platform", "win32"),
                        patch.object(managed_mysql.subprocess, "Popen") as launch,
                        patch.object(managed_mysql.tempfile, "TemporaryDirectory") as socket_directory):
                    manager._start_server(port=3311, init_file=init_file)
                launch.assert_called_once()
                arguments = launch.call_args.args[0]
                self.assertEqual(arguments[0], str(manager._mysql_home / "bin" / "mysqld.exe"))
                self.assertEqual(arguments.count("--mysqlx=0"), 1)
                self.assertEqual([value for value in arguments if value.startswith("--bind-address=")],
                    ["--bind-address=127.0.0.1"])
                self.assertIn("--port=3311", arguments)
                self.assertIn(f"--datadir={manager.paths.data_dir}", arguments)
                if init_file is not None:
                    self.assertIn(f"--init-file={init_file}", arguments)
                else:
                    self.assertFalse(any(value.startswith("--init-file=") for value in arguments))
                self.assertTrue(manager._owns_server)
                socket_directory.assert_not_called()

    def test_macos_keeps_default_isolation_and_private_socket_with_x_protocol_disabled(self):
        with (patch.object(managed_mysql.sys, "platform", "darwin"),
                patch.object(managed_mysql.subprocess, "Popen") as launch,
                patch.object(managed_mysql.tempfile, "TemporaryDirectory") as socket_directory):
            socket_directory.return_value.name = "/tmp/vsummary-test-socket"
            self.manager._start_server(port=3311, init_file=None)
        launch.assert_called_once()
        arguments = launch.call_args.args[0]
        self.assertEqual(arguments[1], "--no-defaults")
        self.assertEqual(arguments.count("--mysqlx=0"), 1)
        self.assertIn("--bind-address=127.0.0.1", arguments)
        self.assertIn("--socket=/tmp/vsummary-test-socket/mysql.sock", arguments)
        socket_directory.assert_called_once_with(prefix="vsummary-mysql-", dir="/tmp")
        self.assertIs(self.manager._socket_directory, socket_directory.return_value)

    def test_readiness_rejects_wrong_database_and_respects_retry_deadline(self):
        engine, _connection = self._engine(str(self.manager.paths.root / "another-database"))
        with patch.object(managed_mysql.time, "monotonic", side_effect=[0, 0, 31]), patch.object(managed_mysql.time, "sleep"):
            with self.assertRaisesRegex(ManagedLocalMySqlError, "within 30 seconds") as raised:
                self.manager._wait_for_database(self.options)
        self.assertIn("does not belong", str(raised.exception.__cause__))
        engine.dispose.assert_called_once_with()

    def test_shutdown_uses_the_same_verified_connection(self):
        engine, connection = self._engine()
        self.manager._shutdown_server(self.options)
        self.assertEqual([str(call.args[0]) for call in connection.execute.call_args_list], ["SELECT @@datadir", "SHUTDOWN"])
        connection.invalidate.assert_called_once_with()
        engine.connect.assert_called_once_with()
        engine.dispose.assert_called_once_with()

    def test_shutdown_does_not_touch_an_unrelated_database(self):
        engine, connection = self._engine(str(self.manager.paths.root / "another-database"))
        with self.assertRaises(ManagedLocalMySqlError):
            self.manager._shutdown_server(self.options)
        self.assertEqual([str(call.args[0]) for call in connection.execute.call_args_list], ["SELECT @@datadir"])
        connection.invalidate.assert_not_called()
        engine.dispose.assert_called_once_with()

    def test_shutdown_invalidates_disconnected_connection_without_reusing_it(self):
        engine, connection = self._engine()
        result = connection.execute.return_value
        connection.execute.side_effect = [result, OSError("Server disconnected during shutdown.")]
        with self.assertRaises(OSError):
            self.manager._shutdown_server(self.options)
        connection.invalidate.assert_called_once_with()
        engine.dispose.assert_called_once_with()

    def test_stop_uses_active_port_without_reading_corrupt_state_or_credentials(self):
        process = self._owned_server()
        with patch.object(self.manager, "_read_runtime_state", side_effect=ManagedLocalMySqlError("Corrupt JSON.")) as state, patch.object(self.manager, "_shutdown_server") as shutdown, patch.object(self.manager, "_release_instance_lock") as release:
            self.manager.stop()
        state.assert_not_called()
        shutdown.assert_called_once_with(self.options)
        process.terminate.assert_called_once_with()
        release.assert_called_once_with()
        self.assertIsNone(self.manager._active_options)
        self.assertIsNone(self.manager._process)
        self.assertFalse(self.manager._owns_server)

    def test_stop_does_not_shutdown_or_terminate_an_unowned_server(self):
        process = MagicMock()
        self.manager._active_options = self.options
        self.manager._process = process
        with patch.object(self.manager, "_shutdown_server") as shutdown, patch.object(self.manager, "_release_instance_lock") as release:
            self.manager.stop()
        shutdown.assert_not_called()
        process.terminate.assert_not_called()
        process.kill.assert_not_called()
        release.assert_called_once_with()

    def test_shutdown_and_process_cleanup_failures_still_release_lock(self):
        for failure in (OSError("Terminate denied."), subprocess.TimeoutExpired("mock-mysql", 5)):
            with self.subTest(failure=type(failure).__name__):
                process = self._owned_server()
                process.terminate.side_effect = failure
                process.kill.side_effect = OSError("Kill denied.")
                with patch.object(self.manager, "_shutdown_server", side_effect=TimeoutError("Shutdown timeout.")), patch.object(self.manager, "_release_instance_lock") as release:
                    self.manager.stop()
                release.assert_called_once_with()
                self.assertFalse(self.manager._owns_server)
                self.assertIsNone(self.manager._process)

    def test_stop_releases_lock_when_process_poll_fails(self):
        process = self._owned_server()
        process.poll.side_effect = OSError("Poll failed.")
        with patch.object(self.manager, "_shutdown_server", side_effect=TimeoutError("Shutdown timeout.")), patch.object(self.manager, "_release_instance_lock") as release:
            self.manager.stop()
        release.assert_called_once_with()
        self.assertFalse(self.manager._owns_server)

    def test_stop_attempts_socket_cleanup_even_if_unlock_fails(self):
        socket_directory = MagicMock()
        socket_directory.cleanup.side_effect = RuntimeError("Simulated cleanup failure.")
        self.manager._socket_directory = socket_directory
        with patch.object(self.manager, "_release_instance_lock", side_effect=OSError("Unlock failed.")):
            self.manager.stop()
        socket_directory.cleanup.assert_called_once_with()
        self.assertIsNone(self.manager._socket_directory)

    def test_startup_preserves_original_error_when_cleanup_fails(self):
        original = ManagedLocalMySqlError("Invalid runtime JSON.")
        for name in ("_require_database_driver", "_validate_runtime_binary", "_validate_mysql_paths", "_ensure_directories", "_acquire_instance_lock"):
            self.patches.enter_context(patch.object(self.manager, name))
        self.patches.enter_context(patch.object(self.manager, "_read_runtime_state", side_effect=original))
        self.patches.enter_context(patch.object(self.manager, "_release_instance_lock", side_effect=OSError("Unlock failed.")))
        with self.assertRaises(ManagedLocalMySqlError) as raised:
            self.manager.start_and_migrate()
        self.assertIs(raised.exception.__cause__, original)
        self.assertIn("Invalid runtime JSON", str(raised.exception))

    def test_failed_restart_cleans_up_new_port_without_publishing_or_migrating(self):
        process = self._owned_server()
        self.manager._owns_server = False
        self.manager._process = None
        for name in ("_require_database_driver", "_validate_runtime_binary", "_validate_mysql_paths", "_ensure_directories", "_acquire_instance_lock"):
            self.patches.enter_context(patch.object(self.manager, name))
        self.patches.enter_context(patch.object(self.manager, "_read_runtime_state", return_value={"port": 3310}))
        self.patches.enter_context(patch.object(self.manager, "_options_from_state", return_value=self.options))

        def launch(**_arguments):
            self.manager._owns_server = True
            self.manager._process = process

        self.patches.enter_context(patch.object(self.manager, "_start_server", side_effect=launch))
        self.patches.enter_context(patch.object(self.manager, "_wait_for_database", side_effect=ManagedLocalMySqlError("Wrong database at new port.")))
        with patch.object(self.manager, "_shutdown_server") as shutdown, patch.object(self.manager, "_release_instance_lock") as release, patch.object(self.manager, "_write_runtime_state") as publish, patch.object(managed_mysql, "upgrade_to_head") as migrate:
            with self.assertRaisesRegex(ManagedLocalMySqlError, "Wrong database"):
                self.manager.start_and_migrate()
        self.assertEqual(shutdown.call_args.args[0].parsed_url.port, 3311)
        publish.assert_not_called()
        migrate.assert_not_called()
        process.terminate.assert_called_once_with()
        release.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
