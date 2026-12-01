import hashlib
import json
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from tools import workspace_backup as backup
from tools import workspace_recovery as recovery
import test_workspace_backup as backup_tests


def volumes(*, same_device=False, unknown=False):
    return [{"drive": "D:", "device_ids": ["disk-1"], "mapping_complete": not unknown, "bus_types": ["NVMe"]},
        {"drive": "E:", "device_ids": ["disk-1" if same_device else "disk-2"], "mapping_complete": not unknown, "bus_types": ["USB"]}]


class RecoveryDeviceTests(unittest.TestCase):
    def test_non_system_rule_supports_explicit_other_local_drive_but_not_c_unc_or_system(self):
        for drive in ("D:", "E:", "f:"):
            self.assertTrue(backup._non_system_local_drive(drive))
        for drive in ("C:", "c:", "\\\\server\\share", "", "D", "D:/"):
            self.assertFalse(backup._non_system_local_drive(drive))
        with patch.dict(recovery.os.environ, {"SystemDrive": "F:"}):
            self.assertFalse(backup._non_system_local_drive("F:"))

    def test_different_drive_letters_on_same_physical_disk_are_not_independent(self):
        result = recovery.independent_device(PureWindowsPath("D:/data"), PureWindowsPath("E:/backup"), volumes(same_device=True))
        self.assertFalse(result["independent"])
        self.assertIn("同一物理", result["reason"])

    def test_same_letter_is_not_independent_even_without_hardware_inventory(self):
        result = recovery.independent_device(PureWindowsPath("D:/data"), PureWindowsPath("D:/backup"), [])
        self.assertFalse(result["independent"])

    def test_verified_distinct_current_physical_devices_do_not_claim_archive_original_or_rehearsal(self):
        result = recovery.independent_device(PureWindowsPath("D:/data"), PureWindowsPath("E:/backup"), volumes())
        self.assertTrue(result["independent"])
        self.assertFalse(result["archive_original_device_verified"])
        self.assertIn("不等于异机恢复", result["reason"])

    def test_unknown_mapping_or_virtual_bus_cannot_be_called_safe(self):
        for records in ([], volumes(unknown=True), [*volumes()[:1], {**volumes()[1], "bus_types": ["Virtual"]}]):
            result = recovery.independent_device(PureWindowsPath("D:/data"), PureWindowsPath("E:/backup"), records)
            self.assertIsNone(result["independent"])

    def test_inventory_is_read_only_hidden_no_auto_selection_and_hashes_device_identity(self):
        payload = [{"drive": "D:", "free_bytes": 100, "total_bytes": 200, "drive_type": "Fixed", "filesystem": "NTFS",
            "disk_ids": ["1:private-device-serial"], "bus_types": ["NVMe"], "mapping_complete": True}]
        with patch.object(recovery.subprocess, "run", return_value=SimpleNamespace(stdout=json.dumps(payload))) as run:
            records = recovery.storage_inventory()
        self.assertEqual(records[0]["device_ids"], [hashlib.sha256(b"1:private-device-serial").hexdigest()])
        self.assertFalse(records[0]["selected"])
        self.assertNotIn("private-device-serial", str(records))
        arguments = run.call_args.args[0]
        self.assertIn("-NonInteractive", arguments)
        self.assertNotIn("Remove-Item", arguments[-1])
        self.assertNotIn("Start-Process", arguments[-1])
        self.assertIn("creationflags", run.call_args.kwargs)

    def test_malformed_inventory_does_not_produce_a_false_safety_result(self):
        for value in ({"drive": "D:"}, [{"drive": "D:", "free_bytes": True, "total_bytes": 1}],
                      [{"drive": "D:", "free_bytes": 0, "total_bytes": 1, "disk_ids": "secret", "bus_types": []}]):
            with patch.object(recovery.subprocess, "run", return_value=SimpleNamespace(stdout=json.dumps(value))), self.assertRaises(backup.BackupError):
                recovery.storage_inventory()


class WorkspaceRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = backup_tests.WorkspaceBackupTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.receipt, self.manifest = self.fixture.complete_backup()
        self.target = self.fixture.root / "new-target/recovery"

    def plan(self, **changes):
        values = {"backup": self.fixture.destination, "destination": self.target, "app_root": self.fixture.app,
            "mysql_home": self.fixture.mysql, "app_version": "test-version"}
        return recovery.plan_recovery(**{**values, **changes})

    def assert_no_target(self):
        self.assertFalse(self.target.exists())
        self.assertFalse(self.target.with_name(self.target.name + ".partial").exists())

    def test_matching_plan_verifies_all_archive_bytes_without_starting_copying_decrypting_or_migrating(self):
        with patch.object(backup, "_unprotect", side_effect=AssertionError("No decryption in a plan")):
            result = self.plan()
        self.assertEqual(result["state"], "ready_no_execution")
        self.assertTrue(result["archive_integrity_verified"])
        self.assertEqual(result["payload_files"], len(self.manifest["files"]))
        self.assertTrue(result["versions"]["source_fingerprints_match"])
        self.assertTrue(result["versions"]["mysql_binary_matches"])
        for field in ("source_modified", "database_started", "migrations_performed", "data_copied"):
            self.assertFalse(result[field])
        self.assert_no_target()

    def test_unmatched_source_app_version_or_mysql_blocks_without_rewriting_manifest(self):
        before = (self.fixture.destination / "manifest.json").read_bytes()
        wrong_version = self.plan(app_version="new-version")
        self.assertEqual(wrong_version["state"], "blocked_no_execution")
        (self.fixture.app / "src/backend/local/persistence/managed_mysql.py").write_text("changed = True\n", encoding="utf-8")
        wrong_source = self.plan()
        self.assertFalse(wrong_source["versions"]["source_fingerprints_match"])
        (self.fixture.mysql / "bin/mysqld.exe").write_bytes(b"different-existing-runtime")
        wrong_mysql = self.plan()
        self.assertFalse(wrong_mysql["versions"]["mysql_binary_matches"])
        self.assertEqual((self.fixture.destination / "manifest.json").read_bytes(), before)
        self.assert_no_target()

    def test_other_windows_user_is_reported_as_rebind_required_not_automatically_decrypted(self):
        with patch.object(backup, "current_windows_identity", return_value={"sid": "other-user"}), \
                patch.object(backup, "_unprotect", side_effect=AssertionError("No key export")):
            result = self.plan()
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertFalse(result["credentials"]["same_windows_user"])
        self.assertFalse(result["credentials"]["cross_user_automatic_restore_supported"])
        self.assertFalse(result["credentials"]["decrypted"])
        self.assertIn("重新绑定", result["credentials"]["action"])
        self.assert_no_target()

    def test_existing_target_partial_target_source_or_archive_nesting_is_rejected(self):
        self.target.parent.mkdir(parents=True)
        self.target.mkdir()
        self.assertEqual(self.plan()["state"], "blocked_no_execution")
        for target in (self.fixture.app / "nested", self.fixture.data / "nested", self.fixture.destination / "nested"):
            with self.subTest(target=target), self.assertRaises(backup.BackupError):
                self.plan(destination=target)
        partial_target = self.fixture.root / "another"
        partial_target.with_name(partial_target.name + ".partial").mkdir()
        self.assertEqual(self.plan(destination=partial_target)["state"], "blocked_no_execution")

    def test_low_capacity_is_a_blocker_and_not_a_partial_success(self):
        with patch.object(recovery.shutil, "disk_usage", return_value=SimpleNamespace(free=1)):
            result = self.plan()
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertGreater(result["capacity"]["required_bytes"], result["capacity"]["free_bytes"])
        self.assert_no_target()

    def test_restore_plan_requires_matching_source_runtime_and_explicit_version(self):
        for changes in ({"app_root": None}, {"mysql_home": None}, {"app_version": None}):
            with self.subTest(changes=changes), self.assertRaises(backup.BackupError):
                self.plan(**changes)
        self.assert_no_target()

    def test_independent_copy_requires_explicit_current_source_and_confirmed_physical_device(self):
        with self.assertRaises(backup.BackupError):
            self.plan(purpose="independent-copy")
        result = self.plan(purpose="independent-copy", source_data_root=self.fixture.data, volumes=[])
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertFalse(result["device"]["independent"])
        self.assert_no_target()

    def test_same_disk_rehearsal_can_be_planned_but_is_not_claimed_as_independent_backup(self):
        result = self.plan(purpose="rehearse", source_data_root=self.fixture.data, volumes=[])
        self.assertEqual(result["state"], "ready_no_execution")
        self.assertFalse(result["device"]["independent"])
        self.assertIn("不代表", result["warnings"][0])
        self.assert_no_target()

    def test_no_confirmation_cannot_copy_even_when_synthetic_device_check_would_pass(self):
        with self.assertRaises(backup.BackupError):
            recovery.copy_verified_backup(backup=self.fixture.destination, destination=self.target,
                source_data_root=self.fixture.data, confirm_independent_device=False, volumes=[])
        self.assert_no_target()

    def test_copy_preserves_all_encrypted_bytes_and_original_manifest_in_offline_synthetic_device_test(self):
        before = {path.relative_to(self.fixture.destination).as_posix(): path.read_bytes()
            for path in self.fixture.destination.rglob("*") if path.is_file()}
        with patch.object(recovery, "independent_device", return_value={"independent": True, "synthetic_test_only": True}), \
                patch.object(backup, "_unprotect", side_effect=AssertionError("Copy encrypted bytes only")):
            result = recovery.copy_verified_backup(backup=self.fixture.destination, destination=self.target,
                source_data_root=self.fixture.data, confirm_independent_device=True, volumes=[])
        after = {path.relative_to(self.target).as_posix(): path.read_bytes() for path in self.target.rglob("*") if path.is_file()}
        self.assertEqual(before, after)
        self.assertEqual(result["state"], "complete_verified_independent_copy")
        self.assertFalse(result["credentials_decrypted"])
        self.assertFalse(result["recovery_rehearsal_performed"])
        self.assertEqual(backup.verify_backup(self.target)["manifest_sha256"], self.manifest["manifest_sha256"])
        self.assertFalse(self.target.with_name(self.target.name + ".partial").exists())

    def test_failed_copy_or_staged_hash_verification_never_publishes_final_target(self):
        for failure in ("copy", "verify"):
            target = self.fixture.root / f"failed-{failure}"
            original_verify = backup._verify_manifest_files
            def verify(root, manifest, *, deadline):
                if root.name.endswith(".partial"):
                    raise backup.BackupError("Synthetic staged hash mismatch")
                return original_verify(root, manifest, deadline=deadline)
            with self.subTest(failure=failure), patch.object(recovery, "independent_device", return_value={"independent": True}):
                if failure == "copy":
                    with patch.object(backup, "_copy_bytes", side_effect=backup.BackupError("Synthetic copy failure")), self.assertRaises(backup.BackupError):
                        recovery.copy_verified_backup(backup=self.fixture.destination, destination=target,
                            source_data_root=self.fixture.data, confirm_independent_device=True, volumes=[])
                else:
                    with patch.object(backup, "_verify_manifest_files", side_effect=verify), self.assertRaises(backup.BackupError):
                        recovery.copy_verified_backup(backup=self.fixture.destination, destination=target,
                            source_data_root=self.fixture.data, confirm_independent_device=True, volumes=[])
            self.assertFalse(target.exists())
            self.assertEqual(json.loads((target.with_name(target.name + ".partial") / "failure.json").read_text())["state"], "failed_partial")
        self.assertEqual(backup.verify_backup(self.fixture.destination)["manifest_sha256"], self.manifest["manifest_sha256"])

    def test_archive_tampering_is_integrity_failure_before_any_destination_is_created(self):
        entry = self.manifest["files"][0]
        (self.fixture.destination / entry["path"]).write_bytes(b"changed")
        with self.assertRaises(backup.BackupError):
            self.plan()
        self.assert_no_target()

    def test_newer_candidate_migration_is_flagged_for_isolated_upgrade_not_direct_production(self):
        path = self.fixture.app / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0002_next.py"
        path.write_text('revision = "0002_next"\ndown_revision = "0001_initial"\n', encoding="utf-8")
        result = self.plan()
        self.assertTrue(result["versions"]["isolated_upgrade_required"])
        self.assertFalse(result["versions"]["source_fingerprints_match"])
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertFalse(result["migrations_performed"])
        self.assert_no_target()
