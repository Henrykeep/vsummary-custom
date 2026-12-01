from contextlib import contextmanager, ExitStack
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from tools import workspace_backup as backup
from backend.local.persistence.managed_mysql import ManagedLocalMySql, ManagedLocalMySqlError


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache/tests"


class FakeResult:
    def __init__(self, rows, columns=None, scalar=False):
        self.rows = rows
        self.columns = columns or (list(rows[0]) if rows else [])
        self.scalar = scalar

    def mappings(self):
        return self

    def all(self):
        return [row[self.columns[0]] for row in self.rows] if self.scalar else self.rows

    def one(self):
        if len(self.rows) != 1:
            raise AssertionError("Expected exactly one fake row")
        return self.rows[0]

    def scalars(self):
        return FakeResult(self.rows, self.columns, scalar=True)

    def keys(self):
        return self.columns

    def __iter__(self):
        return iter(self.rows)


class FakeConnection:
    def __init__(self, data_directory, tables):
        self.data_directory = data_directory
        self.tables = tables
        self.statements = []
        self.commits = 0

    def execution_options(self, **_options):
        return self

    def execute(self, statement, values=None):
        query = str(statement)
        self.statements.append(query)
        if query.startswith("SELECT @@datadir"):
            return FakeResult([{"data_directory": str(self.data_directory), "version": "8.4.13", "port": 3310}])
        if "INFORMATION_SCHEMA.TABLES" in query:
            return FakeResult([{"name": name} for name in sorted(self.tables)])
        if "INFORMATION_SCHEMA.KEY_COLUMN_USAGE" in query:
            return FakeResult([{"table_name": name, "column_name": self.primary_key(name)} for name in sorted(self.tables)])
        if query.startswith("SELECT version_num"):
            return FakeResult(self.tables["alembic_version"])
        if query.startswith("SELECT * FROM"):
            name = query.split("`")[1]
            return FakeResult(sorted(self.tables[name], key=lambda row: row[self.primary_key(name)]))
        if query.startswith("SELECT blob_key"):
            name = query.split("`")[1]
            return FakeResult([{key: row[key] for key in ("blob_key", "sha256", "byte_size")} for row in self.tables[name]])
        if query.startswith("SELECT video_id"):
            return FakeResult([{key: row[key] for key in ("video_id", "source_path")} for row in self.tables["external_media_references"]])
        if query.startswith("UPDATE external_media_references"):
            for row in self.tables["external_media_references"]:
                if row["video_id"] == values["video"] and row["source_path"] == values["source"]:
                    row["source_path"] = values["target"]
                    return SimpleNamespace(rowcount=1)
            return SimpleNamespace(rowcount=0)
        raise AssertionError(f"Unexpected SQL in isolated test: {query}")

    def primary_key(self, name):
        return "version_num" if name == "alembic_version" else "video_id" if name == "external_media_references" else "id"

    def commit(self):
        self.commits += 1


class WorkspaceBackupTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="workspace-backup-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.app = self.root / "application"
        self.data = self.root / "local-data"
        self.mysql = self.root / "mysql-runtime"
        self.receipt_path = self.root / "receipts/final.json"
        self.destination = self.root / "archives/complete"
        self.restoration = self.root / "restorations/rehearsal"
        for relative in ("config", "src/backend/local/persistence", "src/backend/video_summary/infrastructure/persistence/migrations/versions"):
            (self.app / relative).mkdir(parents=True, exist_ok=True)
        (self.app / "config/settings.toml").write_text("api_key = 'synthetic-secret'\n", encoding="utf-8")
        (self.app / ".env").write_text("OPENAI_API_KEY=synthetic-env-secret\n", encoding="utf-8")
        (self.app / "src/backend/local/persistence/managed_mysql.py").write_text("value = 1\n", encoding="utf-8")
        migration = self.app / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0001_initial.py"
        migration.write_text('revision = "0001_initial"\ndown_revision = None\n', encoding="utf-8")
        for relative in ("mysql/data", "mysql/logs", "mysql/run", "blobs/objects/images", "blobs/staging/job"):
            (self.data / relative).mkdir(parents=True, exist_ok=True)
        (self.data / "mysql/data/auto.cnf").write_bytes(b"[auto]\nserver-uuid=test-only\n")
        (self.data / "mysql/data/mysql.ibd").write_bytes(b"complete physical database fixture")
        (self.data / "mysql/vsummary_app.dpapi").write_bytes(b"already-encrypted-credential")
        (self.data / "mysql/runtime.json").write_text(json.dumps({"version": 1, "port": 3310, "database": "vsummary", "user": "vsummary_app"}), encoding="utf-8")
        self.log = self.data / "mysql/logs/mysqld.err"
        self.log.write_text("2026-11-22T00:00:00Z [Server] mysqld: ready for connections.\n", encoding="utf-8")
        self.blob = self.data / "blobs/objects/images/source.png"
        self.blob.write_bytes(b"original-image-bytes")
        (self.data / "blobs/staging/job/in-progress").write_bytes(b"preserved-staging")
        self.external = self.root / "external-media/original.mp4"
        self.external.parent.mkdir()
        self.external.write_bytes(b"external-original-media")
        (self.mysql / "bin").mkdir(parents=True)
        (self.mysql / "share").mkdir()
        (self.mysql / "bin/mysqld.exe").write_bytes(b"existing-bundled-runtime-not-executed")
        checksum = hashlib.sha256(self.blob.read_bytes()).hexdigest()
        self.tables = {
            "alembic_version": [{"version_num": "0001_initial"}],
            "artifacts": [{"id": "image", "blob_key": "images/source.png", "sha256": checksum, "byte_size": self.blob.stat().st_size}],
            "external_media_references": [{"video_id": "video", "source_path": str(self.external)}],
            "learning_review_items": [{"id": "review", "due_at": datetime(2026, 12, 1), "version": 3}],
            "notes": [{"id": "note", "content": "完整原文与深度笔记保留；不截短。"}],
            "practice_attempts": [{"id": "attempt", "answer": "原始回答", "score": 0}],
            "series": [{"id": "series", "title": "完整课程"}],
        }
        self.connection = FakeConnection(self.data / "mysql/data", self.tables)
        self.engine = MagicMock()
        self.engine.connect.return_value.__enter__.return_value = self.connection
        self.running = True
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.patches.enter_context(patch.object(backup, "scan_processes", return_value=[]))
        self.patches.enter_context(patch.object(backup, "_port_open", side_effect=lambda _port: self.running))
        self.patches.enter_context(patch.object(backup, "current_windows_identity", return_value={"sid": "S-1-test-user", "user": "test-user", "credential_scope": "windows_current_user_dpapi", "cross_machine_supported": False}))
        self.patches.enter_context(patch.object(backup, "create_database_engine", return_value=self.engine))
        self.patches.enter_context(patch.object(backup, "load_local_mysql_password", return_value="synthetic-only-password"))
        self.patches.enter_context(patch.object(backup, "_protect", side_effect=lambda value: b"encrypted:" + value[::-1]))
        self.patches.enter_context(patch.object(backup, "_unprotect", side_effect=lambda value: value.removeprefix(b"encrypted:")[::-1]))
        self.patches.enter_context(patch.object(backup.subprocess, "Popen", side_effect=AssertionError("No process launches in backup tests")))
        self.patches.enter_context(patch.object(backup.subprocess, "run", side_effect=AssertionError("No subprocesses in backup tests")))
        self.patches.enter_context(patch.object(ManagedLocalMySql, "start_and_migrate", side_effect=AssertionError("No migrations or application startup in backup tests")))

    def capture(self, **extra):
        return backup.capture_receipt(app_root=self.app, data_root=self.data, mysql_home=self.mysql,
            output=self.receipt_path, app_version="test-version", **extra)

    def stop_database(self, *, timestamp=None, version="8.4.13"):
        self.running = False
        stopped_at = (timestamp or datetime.now(timezone.utc)).isoformat().replace("+00:00", "Z")
        with self.log.open("a", encoding="utf-8") as stream:
            stream.write(f"{stopped_at} [Server] mysqld: Shutdown complete (mysqld {version}).\n")

    def complete_backup(self, **extra):
        receipt = self.capture()
        self.stop_database()
        manifest = backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination, **extra)
        return receipt, manifest

    def restore(self, **extra):
        return backup.restore_workspace(backup=self.destination, destination=self.restoration, app_root=self.app,
            mysql_home=self.mysql, app_version="test-version", **extra)

    def rewrite_manifest(self, update):
        manifest = json.loads((self.destination / "manifest.json").read_text(encoding="utf-8"))
        update(manifest)
        manifest.pop("manifest_sha256")
        sealed = backup._seal(manifest, "manifest_sha256")
        (self.destination / "manifest.json").write_text(json.dumps(sealed), encoding="utf-8")
        (self.destination / "manifest.sha256").write_text(sealed["manifest_sha256"], encoding="ascii")

    def test_capture_uses_select_only_and_keeps_all_table_and_external_metadata(self):
        receipt = self.capture()
        self.assertTrue(all(statement.startswith("SELECT") for statement in self.connection.statements))
        self.assertEqual(self.connection.commits, 0)
        self.assertEqual(receipt["schema_revision"], "0001_initial")
        self.assertEqual({entry["name"] for entry in receipt["tables"]}, set(self.tables))
        self.assertEqual(receipt["external_media"][0]["sha256"], hashlib.sha256(self.external.read_bytes()).hexdigest())
        self.assertEqual(receipt["windows_user"]["credential_scope"], "windows_current_user_dpapi")
        self.assertEqual(receipt["source"]["blob_root"], str(self.data / "blobs"))
        self.engine.dispose.assert_called_once()

    def test_backup_verify_restore_preserve_database_blobs_history_and_encrypted_configuration(self):
        receipt, manifest = self.complete_backup()
        verified = backup.verify_backup(self.destination, app_root=self.app, mysql_home=self.mysql, app_version="test-version")
        self.assertEqual(verified["manifest_sha256"], manifest["manifest_sha256"])
        self.assertEqual(manifest["coverage"]["original_media"], "complete")
        self.assertEqual(manifest["receipt"]["tables"], receipt["tables"])
        for entry in manifest["files"]:
            self.assertNotIn(b"synthetic-secret", (self.destination / entry["path"]).read_bytes())
            self.assertNotIn(b"synthetic-env-secret", (self.destination / entry["path"]).read_bytes())
        report = self.restore()
        self.assertEqual(report["state"], "restored_not_rehearsed")
        self.assertEqual((self.restoration / "data/mysql/data/mysql.ibd").read_bytes(), (self.data / "mysql/data/mysql.ibd").read_bytes())
        self.assertEqual((self.restoration / "data/blobs/objects/images/source.png").read_bytes(), self.blob.read_bytes())
        self.assertEqual((self.restoration / "data/blobs/staging/job/in-progress").read_bytes(), b"preserved-staging")
        self.assertEqual((self.restoration / "runtime/config/settings.toml").read_bytes(), (self.app / "config/settings.toml").read_bytes())
        self.assertEqual((self.restoration / "runtime/.env").read_bytes(), (self.app / ".env").read_bytes())
        self.assertFalse((self.restoration / "data/mysql/runtime.json").exists())

    def test_cold_copy_is_not_a_hardlink_even_when_source_is_hardlinked(self):
        linked_source = self.data / "blobs/objects/images/duplicate.png"
        os.link(self.blob, linked_source)
        _, manifest = self.complete_backup()
        copied = self.destination / "payload/data/blobs/objects/images/source.png"
        self.assertFalse(copied.samefile(self.blob))
        self.assertEqual(copied.stat().st_nlink, 1)
        self.blob.write_bytes(b"later external edit")
        self.assertEqual(copied.read_bytes(), b"original-image-bytes")
        self.assertEqual(len(manifest["files"]), 9)

    @unittest.skipUnless(os.name == "nt", "same Windows byte-range lock")
    def test_same_instance_lock_prevents_source_application_manager_from_reopening(self):
        with backup.source_instance_lock(self.data, self.mysql):
            another = ManagedLocalMySql(mysql_home=self.mysql, data_root=self.data)
            with self.assertRaises(ManagedLocalMySqlError):
                another._acquire_instance_lock()
        another._acquire_instance_lock()
        another._release_instance_lock()

    @unittest.skipUnless(os.name == "nt", "same Windows byte-range lock")
    def test_source_lock_is_held_throughout_backup_copy(self):
        self.capture()
        self.stop_database()
        original_copy = backup._copy_bytes
        inspected = []
        def copy_under_lock(source, target, **options):
            manager = ManagedLocalMySql(mysql_home=self.mysql, data_root=self.data)
            with self.assertRaises(ManagedLocalMySqlError):
                manager._acquire_instance_lock()
            inspected.append(source)
            return original_copy(source, target, **options)
        with patch.object(backup, "_copy_bytes", side_effect=copy_under_lock):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.assertTrue(inspected)

    def test_capture_refuses_application_pid_or_missing_database_listener(self):
        process = {"ProcessId": os.getpid() + 100, "Name": "python.exe", "ExecutablePath": str(self.app / "runtime/python.exe"), "CommandLine": "python -m backend.local.http.server"}
        with patch.object(backup, "scan_processes", return_value=[process]), self.assertRaises(backup.BackupError):
            self.capture()
        self.running = False
        with self.assertRaises(backup.BackupError):
            self.capture()
        self.assertFalse(self.receipt_path.exists())

    def test_backup_refuses_live_database_process_or_listener(self):
        self.capture()
        self.stop_database()
        process = {"ProcessId": os.getpid() + 101, "Name": "mysqld.exe", "ExecutablePath": str(self.mysql / "bin/mysqld.exe"), "CommandLine": f'mysqld --datadir="{self.data / "mysql/data"}"'}
        with patch.object(backup, "scan_processes", return_value=[process]), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        with patch.object(backup, "_port_open", return_value=True), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.assertFalse(self.destination.exists())

    def test_backup_refuses_live_pid_even_when_its_command_line_does_not_identify_mysql(self):
        self.capture()
        self.stop_database()
        process_id = os.getpid() + 103
        (self.data / "mysql/run/mysqld.pid").write_text(str(process_id), encoding="ascii")
        process = {"ProcessId": process_id, "Name": "unknown.exe", "ExecutablePath": "", "CommandLine": "unknown"}
        with patch.object(backup, "scan_processes", return_value=[process]), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_unknown_application_or_database_process_identity_fails_closed(self):
        for name in ("python.exe", "mysqld.exe"):
            process = {"ProcessId": os.getpid() + 104, "Name": name, "ExecutablePath": None, "CommandLine": None}
            with self.subTest(name=name), self.assertRaises(backup.BackupError):
                backup.source_processes([process], self.app, self.data)

    def test_actual_api_http_server_entry_is_detected_even_outside_the_bundled_python(self):
        process = {"ProcessId": os.getpid() + 105, "Name": "python.exe", "ExecutablePath": "C:/existing-tools/python.exe", "CommandLine": "python -m backend.api.http.server --port 4173"}
        applications, _databases = backup.source_processes([process], self.app, self.data)
        self.assertEqual(applications, [process["ProcessId"]])

    def test_shell_diagnostic_text_is_not_treated_as_a_source_server(self):
        for name in ("powershell.exe", "pwsh.exe", "cmd.exe"):
            process = {"ProcessId": os.getpid() + 106, "ParentProcessId": os.getpid(), "Name": name,
                "ExecutablePath": f"C:/existing-tools/{name}",
                "CommandLine": "echo backend.api.http.server backend.local.http.server backend.api.main uvicorn cookie.exe vsummary.exe"}
            with self.subTest(name=name):
                self.assertEqual(backup.source_processes([process], self.app, self.data), ([], []))

    def test_application_identity_is_checked_by_name_or_executable_basename(self):
        for name in ("python.exe", "pythonw.exe", "uvicorn.exe", "cookie.exe", "vsummary.exe"):
            process = {"ProcessId": os.getpid() + 107, "ParentProcessId": os.getppid(), "Name": "pwsh.exe",
                "ExecutablePath": f"C:/existing-tools/{name}", "CommandLine": "python -m backend.api.http.server"}
            with self.subTest(executable=name):
                applications, _databases = backup.source_processes([process], self.app, self.data)
                self.assertEqual(applications, [process["ProcessId"]])
        process = {"ProcessId": os.getpid() + 108, "Name": "pwsh.exe",
            "ExecutablePath": "C:/existing-tools/mysqld.exe", "CommandLine": f'mysqld --datadir="{self.data / "mysql/data"}"'}
        self.assertEqual(backup.source_processes([process], self.app, self.data), ([], [process["ProcessId"]]))
        process["CommandLine"] = None
        with self.assertRaises(backup.BackupError):
            backup.source_processes([process], self.app, self.data)

    def test_other_bundled_python_and_esbuild_processes_are_not_exempted_as_helpers(self):
        entries = (
            ("python.exe", "runtime/python.exe", "python unrelated.py"),
            ("python.exe", "runtime/python.exe", "python tools/workspace_backup.py capture-receipt"),
            ("esbuild.exe", "src/frontend/node_modules/@esbuild/win32-x64/esbuild.exe", "esbuild --service=0.27.4 --ping"),
            ("esbuild.exe", "src/frontend/node_modules/@esbuild/win32-x64/esbuild.exe", ""),
        )
        for name, relative, command in entries:
            process = {"ProcessId": os.getpid() + 109, "ParentProcessId": os.getpid(), "Name": name,
                "ExecutablePath": str(self.app / relative), "CommandLine": command}
            with self.subTest(command=command):
                self.assertEqual(backup.source_processes([process], self.app, self.data), ([process["ProcessId"]], []))

    def test_last_historical_shutdown_is_not_accepted_without_a_new_completion(self):
        self.log.write_text("2026-11-21T00:00:00Z [Server] Shutdown complete (mysqld 8.4.13).\n2026-11-22T00:00:00Z [Server] ready for connections.\n", encoding="utf-8")
        self.capture()
        self.running = False
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_stale_shutdown_timestamp_restarted_instance_and_rewritten_log_are_refused(self):
        receipt = self.capture()
        original_log = self.log.read_bytes()
        self.stop_database(timestamp=datetime.fromisoformat(receipt["captured_at"]) - timedelta(days=1))
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.log.write_bytes(original_log + b"2026-11-22T01:00:00Z [Server] ready for connections.\n")
        self.stop_database()
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.log.write_bytes(b"rewritten" + original_log)
        self.stop_database()
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_wrong_mysql_shutdown_version_is_refused(self):
        self.capture()
        self.stop_database(version="8.4.12")
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_source_configuration_or_application_change_after_receipt_is_refused(self):
        self.capture()
        self.stop_database()
        path = self.app / "config/settings.toml"
        original = path.read_bytes()
        path.write_bytes(original + b"changed=true\n")
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        path.write_bytes(original)
        (self.app / "src/backend/local/persistence/managed_mysql.py").write_text("value = 2\n", encoding="utf-8")
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_copy_failure_keeps_auditable_partial_and_never_publishes_success(self):
        self.capture()
        self.stop_database()
        with patch.object(backup, "_copy_bytes", side_effect=backup.BackupError("simulated copy failure")), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        partial = self.destination.with_name(self.destination.name + ".partial")
        self.assertEqual(json.loads((partial / "failure.json").read_text(encoding="utf-8"))["state"], "failed_partial")
        self.assertFalse(self.destination.exists())
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(partial)

    def test_source_changed_during_copy_fails_even_when_application_and_db_are_stopped(self):
        self.capture()
        self.stop_database()
        original_copy = backup._copy_bytes
        changed = False
        def changing_source(source, target, **options):
            nonlocal changed
            result = original_copy(source, target, **options)
            if not changed:
                source.write_bytes(source.read_bytes() + b"changed after copy")
                changed = True
            return result
        with patch.object(backup, "_copy_bytes", side_effect=changing_source), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.assertFalse(self.destination.exists())

    def test_source_shutdown_log_changes_during_copy_are_refused(self):
        self.capture()
        self.stop_database()
        original_copy = backup._copy_bytes
        def changed_log(source, target, **options):
            result = original_copy(source, target, **options)
            with self.log.open("ab") as stream:
                stream.write(b"unexpected later log activity\n")
            return result
        with patch.object(backup, "_copy_bytes", side_effect=changed_log), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_missing_blob_reference_fails_instead_of_claiming_full_learning_material(self):
        self.capture()
        self.stop_database()
        self.blob.unlink()
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.assertFalse(self.destination.exists())

    def test_external_media_missing_or_over_size_requires_explicit_partial_media(self):
        receipt = self.capture(max_external_bytes=1)
        self.assertFalse(receipt["external_media"][0]["present"])
        self.stop_database()
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        manifest = backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination, allow_partial_media=True)
        self.assertEqual(manifest["coverage"]["original_media"], "partial-media")
        self.assertFalse(manifest["external_media"][0]["included"])

    def test_unknown_schema_and_wrong_source_datadir_cannot_create_receipt(self):
        self.tables["alembic_version"][0]["version_num"] = "unrecognized"
        with self.assertRaises(backup.BackupError):
            self.capture()
        self.tables["alembic_version"][0]["version_num"] = "0001_initial"
        self.connection.data_directory = self.mysql
        with self.assertRaises(backup.BackupError):
            self.capture()
        self.assertFalse(self.receipt_path.exists())

    def test_backup_and_restore_reject_existing_or_overlapping_targets(self):
        self.capture()
        self.stop_database()
        for target in (self.data, self.data / "archive", self.app / "archive", self.data.parent):
            with self.subTest(target=target), self.assertRaises(backup.BackupError):
                backup.backup_workspace(receipt_path=self.receipt_path, destination=target)
        backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        self.restoration.mkdir(parents=True)
        sentinel = self.restoration / "do-not-overwrite"
        sentinel.write_bytes(b"original")
        with self.assertRaises(backup.BackupError):
            self.restore()
        self.assertEqual(sentinel.read_bytes(), b"original")
        with self.assertRaises(backup.BackupError):
            backup.restore_workspace(backup=self.destination, destination=self.data, app_root=self.app, mysql_home=self.mysql, app_version="test-version")

    @unittest.skipUnless(os.name == "nt", "Windows non-system-drive rule")
    def test_system_drive_unc_relative_and_drive_root_are_rejected(self):
        for value in ("C:/not-created-vsummary-backup", "D:/", "relative-backup", "//server/share/backup"):
            with self.subTest(value=value), self.assertRaises(backup.BackupError):
                backup.checked_path(Path(value))

    def test_reparse_points_on_source_or_target_ancestors_are_refused(self):
        original = Path.lstat
        for target in (self.root, self.data / "mysql/data"):
            def redirected(path, *args, **options):
                metadata = original(path, *args, **options)
                if path == target:
                    return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)
                return metadata
            with self.subTest(target=target), patch.object(Path, "lstat", redirected), self.assertRaises(backup.BackupError):
                backup.checked_path(target, existing=True)

    def test_hash_tampering_missing_payload_or_unlisted_files_fail_before_restore(self):
        self.complete_backup()
        copied = self.destination / "payload/data/mysql/data/mysql.ibd"
        original = copied.read_bytes()
        copied.write_bytes(b"damaged")
        with self.assertRaises(backup.BackupError):
            self.restore()
        self.assertFalse(self.restoration.exists())
        copied.write_bytes(original)
        unlisted = self.destination / "unexpected.txt"
        unlisted.write_text("not in inventory", encoding="utf-8")
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination)
        unlisted.unlink()
        copied.unlink()
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination)

    def test_manifest_seal_or_format_version_tampering_is_refused(self):
        self.complete_backup()
        path = self.destination / "manifest.json"
        original = path.read_bytes()
        manifest = json.loads(original)
        manifest["coverage"]["original_media"] = "invented claim"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination)
        path.write_bytes(original)
        self.rewrite_manifest(lambda value: value.update(format_version=999))
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination)

    def test_unsafe_restore_mapping_is_refused_even_with_recomputed_manifest_hash(self):
        self.complete_backup()
        self.rewrite_manifest(lambda value: value["files"][0].update(restore_path="data/../../online-database"))
        with self.assertRaises(backup.BackupError):
            self.restore()
        self.assertFalse(self.restoration.exists())

    def test_receipt_structural_omission_is_not_accepted_even_with_a_new_checksum(self):
        receipt = self.capture()
        receipt.pop("receipt_sha256")
        receipt.pop("startup_log")
        sealed = backup._seal(receipt, "receipt_sha256")
        self.receipt_path.write_text(json.dumps(sealed), encoding="utf-8")
        self.stop_database()
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)

    def test_omitted_sql_blob_or_false_media_coverage_is_refused_before_restore(self):
        self.complete_backup()
        payload = "payload/data/blobs/objects/images/source.png"
        (self.destination / payload).unlink()
        def omit_file(value):
            value["files"] = [entry for entry in value["files"] if entry["path"] != payload]
            value["bytes"] = sum(entry["bytes"] for entry in value["files"])
        self.rewrite_manifest(omit_file)
        with self.assertRaises(backup.BackupError):
            self.restore()
        self.assertFalse(self.restoration.exists())

    def test_false_complete_media_claim_fails_verification(self):
        self.capture(max_external_bytes=1)
        self.stop_database()
        backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination, allow_partial_media=True)
        self.rewrite_manifest(lambda value: value["coverage"].update(original_media="complete"))
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination)

    def test_configuration_decryption_failure_preserves_partial_without_overwriting_source(self):
        self.complete_backup()
        original = (self.app / ".env").read_bytes()
        with patch.object(backup, "_unprotect", side_effect=backup.BackupError("decryption refused")), self.assertRaises(backup.BackupError):
            self.restore()
        partial = self.restoration.with_name(self.restoration.name + ".partial")
        self.assertEqual(json.loads((partial / "failure.json").read_text(encoding="utf-8"))["state"], "failed_partial")
        self.assertFalse(self.restoration.exists())
        self.assertEqual((self.app / ".env").read_bytes(), original)

    def test_windows_user_binding_and_runtime_or_app_version_mismatch_are_refused(self):
        self.complete_backup()
        with patch.object(backup, "current_windows_identity", return_value={"sid": "S-1-other-user"}), self.assertRaises(backup.BackupError):
            self.restore()
        with self.assertRaises(backup.BackupError):
            backup.verify_backup(self.destination, app_version="incompatible")
        (self.mysql / "bin/mysqld.exe").write_bytes(b"new incompatible runtime")
        with self.assertRaises(backup.BackupError):
            self.restore()

    def test_low_disk_space_and_timeout_do_not_publish_output(self):
        self.capture()
        self.stop_database()
        with patch.object(backup.shutil, "disk_usage", return_value=SimpleNamespace(free=0)), self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination)
        with self.assertRaises(backup.BackupError):
            backup.backup_workspace(receipt_path=self.receipt_path, destination=self.destination, timeout_seconds=0.000001)
        self.assertFalse(self.destination.exists())

    def test_isolated_rehearsal_validates_all_sql_then_rebinds_only_target_external_pointer(self):
        receipt, _ = self.complete_backup()
        original_source_pointer = self.tables["external_media_references"][0]["source_path"]
        self.external.unlink()
        connections = []
        @contextmanager
        def isolated(**options):
            connection = FakeConnection(options["restoration"] / "data/mysql/data", copy.deepcopy(self.tables))
            connections.append(connection)
            yield connection
        with patch.object(backup, "isolated_mysql", side_effect=isolated):
            report = backup.rehearse_workspace(backup=self.destination, destination=self.restoration, app_root=self.app,
                mysql_home=self.mysql, app_version="test-version")
        self.assertEqual(report["state"], "passed")
        self.assertTrue(report["sql_verified_before_rebinding"])
        self.assertEqual(report["table_counts"], {entry["name"]: entry["rows"] for entry in receipt["tables"]})
        self.assertEqual(self.tables["external_media_references"][0]["source_path"], original_source_pointer)
        self.assertTrue(Path(connections[0].tables["external_media_references"][0]["source_path"]).is_relative_to(self.restoration))
        self.assertEqual(connections[0].commits, 1)
        self.assertFalse(report["migrations_performed"])

    def test_rehearsal_sql_content_mismatch_or_failed_clean_shutdown_is_not_success(self):
        self.complete_backup()
        @contextmanager
        def changed_sql(**options):
            tables = copy.deepcopy(self.tables)
            tables["notes"][0]["content"] = "changed after final receipt"
            yield FakeConnection(options["restoration"] / "data/mysql/data", tables)
        with patch.object(backup, "isolated_mysql", side_effect=changed_sql), self.assertRaises(backup.BackupError):
            backup.rehearse_workspace(backup=self.destination, destination=self.restoration, app_root=self.app,
                mysql_home=self.mysql, app_version="test-version")
        report = json.loads((self.restoration / "rehearsal-report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["state"], "failed_rehearsal")
        self.assertFalse(report["sql_verified_before_rebinding"])
        second_restoration = self.root / "restorations/second"
        @contextmanager
        def failed_stop(**options):
            yield FakeConnection(options["restoration"] / "data/mysql/data", copy.deepcopy(self.tables))
            raise backup.BackupError("isolation shutdown failed")
        with patch.object(backup, "isolated_mysql", side_effect=failed_stop), self.assertRaises(backup.BackupError):
            backup.rehearse_workspace(backup=self.destination, destination=second_restoration, app_root=self.app,
                mysql_home=self.mysql, app_version="test-version")
        self.assertEqual(json.loads((second_restoration / "rehearsal-report.json").read_text(encoding="utf-8"))["state"], "failed_rehearsal")

    def test_isolated_mysql_launch_never_uses_source_root_or_automatic_migrations(self):
        self.complete_backup()
        self.restore()
        process = MagicMock()
        process.poll.return_value = None
        process.wait.return_value = 0
        @contextmanager
        def verified_connection(_manager, _options):
            yield self.connection
        with patch.object(backup.subprocess, "Popen", return_value=process) as launch, \
             patch.object(ManagedLocalMySql, "_connect_to_managed_server", verified_connection), \
             patch.object(ManagedLocalMySql, "_read_server_pid", return_value=123), \
             patch.object(ManagedLocalMySql, "_shutdown_server"), \
             patch.object(ManagedLocalMySql, "_wait_for_port_to_close"), \
             patch.object(ManagedLocalMySql, "_wait_for_server_exit"):
            with backup.isolated_mysql(restoration=self.restoration, mysql_home=self.mysql, timeout_seconds=10):
                pass
        arguments = launch.call_args.args[0]
        self.assertIn("--no-defaults", arguments)
        self.assertIn("--skip-replica-start", arguments)
        self.assertIn("--event-scheduler=OFF", arguments)
        self.assertIn(f"--datadir={self.restoration / 'data/mysql/data'}", arguments)
        self.assertNotIn(f"--datadir={self.data / 'mysql/data'}", arguments)
        self.assertEqual(launch.call_args.kwargs["env"]["TEMP"], str(self.restoration / "data/tmp"))
        self.assertNotIn("--port=3310", arguments)

    def test_isolated_mysql_refuses_changed_runtime_before_decrypting_or_starting(self):
        self.complete_backup()
        self.restore()
        (self.mysql / "bin/mysqld.exe").write_bytes(b"different-runtime-not-executed")
        with patch.object(backup, "load_local_mysql_password") as decrypt, patch.object(backup, "ManagedLocalMySql") as manager:
            with self.assertRaises(backup.BackupError):
                with backup.isolated_mysql(restoration=self.restoration, mysql_home=self.mysql, timeout_seconds=10):
                    pass
        decrypt.assert_not_called()
        manager.assert_not_called()

    def test_isolated_mysql_refuses_reparse_sink_before_decrypting_or_starting(self):
        self.complete_backup()
        self.restore()
        sink = self.restoration / "data/tmp"
        original = Path.lstat

        def redirected(path, *args, **options):
            metadata = original(path, *args, **options)
            if path == sink:
                return SimpleNamespace(st_mode=metadata.st_mode,
                    st_file_attributes=getattr(metadata, "st_file_attributes", 0) | stat.FILE_ATTRIBUTE_REPARSE_POINT)
            return metadata

        with patch.object(Path, "lstat", redirected), patch.object(backup, "load_local_mysql_password") as decrypt, \
                patch.object(backup, "ManagedLocalMySql") as manager:
            with self.assertRaises(backup.BackupError):
                with backup.isolated_mysql(restoration=self.restoration, mysql_home=self.mysql, timeout_seconds=10):
                    pass
        decrypt.assert_not_called()
        manager.assert_not_called()

    def test_isolated_mysql_refuses_hardlinked_writable_sinks_before_decrypting_or_starting(self):
        self.complete_backup()
        self.restore()
        original = Path.stat
        for relative in ("mysql/data", "mysql/logs", "mysql/run", "tmp", "exports"):
            sink = self.restoration / "data" / relative / "linked-placeholder"
            sink.write_bytes(b"synthetic shared-file candidate")
            for link_count in (0, 2):
                def linked_metadata(path, *args, **options):
                    metadata = original(path, *args, **options)
                    if path == sink:
                        return SimpleNamespace(st_mode=metadata.st_mode, st_nlink=link_count)
                    return metadata

                with self.subTest(relative=relative, link_count=link_count), patch.object(Path, "stat", linked_metadata), \
                        patch.object(backup, "load_local_mysql_password") as decrypt, patch.object(backup, "ManagedLocalMySql") as manager:
                    with self.assertRaises(backup.BackupError):
                        with backup.isolated_mysql(restoration=self.restoration, mysql_home=self.mysql, timeout_seconds=10):
                            pass
                decrypt.assert_not_called()
                manager.assert_not_called()

    def test_cli_required_inputs_and_failure_exit_are_explicit(self):
        with patch("sys.stderr"), self.assertRaises(SystemExit):
            backup.main(["backup"])
        with patch.object(backup, "backup_workspace", side_effect=backup.BackupError("refused")), patch("sys.stderr"):
            self.assertEqual(backup.main(["backup", "--receipt", str(self.receipt_path), "--destination", str(self.destination)]), 2)


class WindowsBackupIdentityTests(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "native Windows read-only process scan")
    def test_native_scan_preserves_parent_pid_and_ignores_its_shell_diagnostic_text(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="native-backup-scan-") as directory:
            helper_script = "$backup_entry_text='backend.api.http.server'; " + backup.PROCESS_SCAN_SCRIPT
            with patch.dict(os.environ, {"VSUMMARY_BACKUP_CACHE": str(Path(directory) / "helper-cache")}), \
                    patch.object(backup, "PROCESS_SCAN_SCRIPT", helper_script):
                processes = backup.scan_processes()
            current = next(process for process in processes if process["ProcessId"] == os.getpid())
            self.assertEqual(current["ParentProcessId"], os.getppid())
            helpers = [process for process in processes if process.get("Name", "").lower() == "powershell.exe"
                and helper_script in str(process.get("CommandLine") or "")]
            self.assertTrue(helpers)
            applications, _databases = backup.source_processes(processes, backup.ROOT, Path(directory) / "source-data")
            self.assertNotIn(os.getpid(), applications)
            for helper in helpers:
                self.assertNotIn(helper["ProcessId"], applications)

    @unittest.skipUnless(os.name == "nt", "native Windows token identity")
    def test_native_current_user_sid_is_stable_without_a_shell_or_credentials(self):
        with patch.object(backup.subprocess, "run", side_effect=AssertionError("SID lookup cannot launch a shell")):
            first = backup.current_windows_identity()
            second = backup.current_windows_identity()
        self.assertEqual(first["sid"], second["sid"])
        self.assertTrue(first["sid"].startswith("S-1-"))
        self.assertFalse(first["cross_machine_supported"])


if __name__ == "__main__":
    unittest.main()
