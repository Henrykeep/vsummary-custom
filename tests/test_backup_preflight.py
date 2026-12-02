import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.api.dependencies import get_workspace_services
from backend.api.di.container import get_container
from backend.local import backup_preflight as preflight
from backend.local.routes.backup import router as backup_router
from tests import test_workspace_backup as backup_tests


def _fake_container(app_root):
    return SimpleNamespace(root_dir=app_root)


def _fake_services(data_root, session_factory=None):
    workspace = SimpleNamespace(blob_store=SimpleNamespace(root=data_root / "blobs"), session_factory=session_factory)
    return SimpleNamespace(linked_series_workspace=workspace)


class BackupPreflightTests(unittest.TestCase):
    def setUp(self):
        self.fixture = backup_tests.WorkspaceBackupTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.destination = self.fixture.root / "backups/new-complete"

    def call(self, **changes):
        values = {"app_root": self.fixture.app, "data_root": self.fixture.data, "mysql_home": self.fixture.mysql,
            "destination": self.destination, "app_version": "test-version",
            "external_media_paths": [str(self.fixture.external)]}
        return preflight.backup_preflight(**{**values, **changes})

    def test_ready_preflight_reports_paths_capacity_versions_and_no_execution(self):
        with patch.object(preflight, "disk_identity", side_effect=lambda path: "disk-b" if Path(path) == self.destination else "disk-a"):
            result = self.call()
        self.assertEqual(result["state"], "ready_for_cold_backup")
        self.assertFalse(result["executes_backup"])
        self.assertFalse(result["writes_performed"])
        self.assertEqual(result["model_calls"], 0)
        self.assertEqual(result["versions"]["app_version"], "test-version")
        self.assertTrue(result["versions"]["mysql_binary_present"])
        self.assertTrue(result["credentials"]["present"])
        self.assertFalse(result["credentials"]["cross_machine_supported"])
        self.assertGreater(result["estimate"]["payload_bytes"], 0)
        self.assertGreater(result["estimate"]["required_bytes"], result["estimate"]["payload_bytes"])
        self.assertTrue(result["estimate"]["external_media"]["complete"])
        self.assertFalse(self.destination.exists())
        self.assertEqual(result["destination"]["same_physical_disk"], False)

    def test_same_physical_disk_is_an_explicit_warning_not_a_silent_pass(self):
        with patch.object(preflight, "disk_identity", return_value="physical-disk:0"):
            result = self.call()
        self.assertTrue(result["destination"]["same_physical_disk"])
        self.assertTrue(any("同一块物理磁盘" in warning for warning in result["warnings"]))
        self.assertEqual(set(result["destination"]["device"]["relations"]), {"data_root", "app_root"})
        self.assertEqual(result["destination"]["device"]["reason"].count("同一块物理磁盘"), 1)
        check = next(item for item in result["checks"] if item["id"] == "physical_disk")
        self.assertEqual(check["state"], "warn")

    def test_unknown_physical_disk_is_reported_as_unproven(self):
        with patch.object(preflight, "disk_identity", return_value=None):
            result = self.call()
        self.assertIsNone(result["destination"]["same_physical_disk"])
        self.assertTrue(any("无法只读确认" in warning for warning in result["warnings"]))

    def test_low_capacity_blocks_without_creating_destination(self):
        with patch.object(preflight.shutil, "disk_usage", return_value=SimpleNamespace(free=1, total=2)):
            result = self.call()
        self.assertEqual(result["state"], "blocked")
        self.assertTrue(any("剩余空间不足" in blocker for blocker in result["blockers"]))
        self.assertFalse(self.destination.exists())

    def test_existing_target_or_target_nested_in_source_is_blocked(self):
        self.destination.parent.mkdir(parents=True)
        self.destination.mkdir()
        self.assertEqual(self.call()["state"], "blocked")
        nested = self.fixture.data / "nested-backup"
        self.assertEqual(self.call(destination=nested)["state"], "blocked")

    @unittest.skipUnless(os.name == "nt", "Windows drive policy")
    def test_system_drive_destination_is_rejected(self):
        result = self.call(destination=Path("C:/forbidden-backup"))
        self.assertEqual(result["state"], "blocked")
        self.assertTrue(any("非 C" in blocker or "非系统" in blocker for blocker in result["blockers"]))

    def test_missing_credential_version_or_external_media_are_not_hidden(self):
        (self.fixture.data / "mysql/vsummary_app.dpapi").unlink()
        self.assertTrue(any("加密凭据" in blocker for blocker in self.call(app_version=None)["blockers"]))
        missing = self.fixture.root / "external-media/missing.mp4"
        result = self.call(external_media_paths=[str(missing)])
        self.assertFalse(result["estimate"]["external_media"]["complete"])
        self.assertTrue(any("缺失/不安全" in warning for warning in result["warnings"]))

    def test_missing_application_version_blocks_receipt_capture(self):
        result = self.call(app_version=None)
        self.assertEqual(result["state"], "blocked")
        self.assertTrue(any("应用版本" in blocker for blocker in result["blockers"]))

    def test_preflight_reads_file_metadata_but_never_hashes_payload_or_copies(self):
        before = sorted(path.relative_to(self.fixture.root).as_posix() for path in self.fixture.root.rglob("*"))
        with patch.object(preflight.backup_tool, "_hash_file", side_effect=AssertionError("preflight must not hash payload")):
            result = self.call()
        after = sorted(path.relative_to(self.fixture.root).as_posix() for path in self.fixture.root.rglob("*"))
        self.assertEqual(result["state"], "ready_for_cold_backup")
        self.assertEqual(before, after)

    def test_explicit_app_version_wins_over_version_file(self):
        (self.fixture.app / "VERSION").write_text("file-version\n", encoding="utf-8")
        result = self.call(app_version="request-version")
        self.assertEqual(result["versions"]["app_version"], "request-version")
        self.assertIn("请求参数", result["versions"]["version_source"])

    def test_schema_and_external_media_are_read_without_writes(self):
        class FakeSession:
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def execute(self, statement):
                if "alembic_version" in str(statement):
                    return SimpleNamespace(scalar=lambda: "0031_head")
                return SimpleNamespace(scalars=lambda: ["D:/media/a.mp4", "D:/media/b.mp4"])

        revision, paths = preflight.read_schema_and_external_media(lambda: FakeSession())
        self.assertEqual(revision, "0031_head")
        self.assertEqual(paths, ["D:/media/a.mp4", "D:/media/b.mp4"])
        revision, paths = preflight.read_schema_and_external_media(lambda: (_ for _ in ()).throw(RuntimeError("offline")))
        self.assertIsNone(revision)
        self.assertIsNone(paths)


class RestorePreviewTests(unittest.TestCase):
    def setUp(self):
        self.fixture = backup_tests.WorkspaceBackupTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.receipt, self.manifest = self.fixture.complete_backup()
        self.destination = self.fixture.root / "restorations/new-rehearsal"

    def call(self, **changes):
        values = {"backup": self.fixture.destination, "app_root": self.fixture.app, "mysql_home": self.fixture.mysql,
            "app_version": "test-version", "destination": self.destination,
            "source_data_root": self.fixture.data, "volumes": []}
        return preflight.restore_preview(**{**values, **changes})

    def test_default_plan_creates_a_new_rehearsal_workspace_and_never_overwrites(self):
        with patch.object(preflight.backup_tool, "_unprotect", side_effect=AssertionError("preview must not decrypt")):
            result = self.call()
        self.assertEqual(result["state"], "ready_for_isolated_rehearsal")
        self.assertEqual(result["mode"], "independent_rehearsal_workspace")
        self.assertTrue(result["creates_new_workspace"])
        self.assertFalse(result["overwrites_existing"])
        self.assertFalse(result["one_click_overwrite"])
        self.assertFalse(result["executes_restore"])
        self.assertFalse(result["writes_performed"])
        self.assertTrue(result["archive_integrity_verified"])
        self.assertFalse(result["source_modified"])
        self.assertFalse(result["database_started"])
        self.assertFalse(result["credentials_decrypted"])
        self.assertFalse(self.destination.exists())
        self.assertIn("coverage", result)
        self.assertTrue(any("备份之后新增" in item for item in result["not_included"]))

    def test_existing_destination_is_blocked_and_left_untouched(self):
        self.destination.mkdir(parents=True)
        marker = self.destination / "keep.txt"
        marker.write_text("untouched", encoding="utf-8")
        result = self.call()
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertTrue(result["blockers"])
        self.assertEqual(marker.read_text(encoding="utf-8"), "untouched")
        self.assertEqual(list(self.destination.iterdir()), [marker])

    def test_same_physical_disk_is_explicitly_warned_for_restore(self):
        with patch.object(preflight, "disk_identity", return_value="physical-disk:7"):
            result = self.call()
        self.assertEqual(result["state"], "ready_for_isolated_rehearsal")
        self.assertTrue(result["device_relation"]["same_physical_disk"])
        self.assertTrue(any("同一块物理磁盘" in warning for warning in result["warnings"]))

    def test_invalid_or_incomplete_archive_returns_blocked_reviewable_result(self):
        result = self.call(backup=self.fixture.root / "missing-archive")
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertFalse(result["archive_integrity_verified"])
        self.assertTrue(result["blockers"])
        self.assertFalse(self.destination.exists())

    def test_version_or_credential_mismatch_blocks_without_rewriting_manifest(self):
        before = (self.fixture.destination / "manifest.json").read_bytes()
        result = self.call(app_version="different-version")
        self.assertEqual(result["state"], "blocked_no_execution")
        self.assertTrue(any("版本" in blocker for blocker in result["blockers"]))
        self.assertEqual((self.fixture.destination / "manifest.json").read_bytes(), before)


class BackupPreflightApiTests(unittest.TestCase):
    def setUp(self):
        self.fixture = backup_tests.WorkspaceBackupTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.container = _fake_container(self.fixture.app)
        self.services = _fake_services(self.fixture.data)
        app = FastAPI()
        app.include_router(backup_router)
        app.dependency_overrides[get_container] = lambda: self.container
        app.dependency_overrides[get_workspace_services] = lambda: self.services
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_preflight_endpoint_returns_structured_read_only_result(self):
        destination = self.fixture.root / "api-backups/new"
        response = self.client.get("/api/backup/preflight", params={"destination": str(destination),
            "mysql_home": str(self.fixture.mysql), "app_version": "test-version"})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["state"], "ready_for_cold_backup")
        self.assertFalse(body["executes_backup"])
        self.assertFalse(body["writes_performed"])
        self.assertFalse(destination.exists())
        self.assertTrue(any(item["id"] == "physical_disk" for item in body["checks"]))

    def test_preflight_endpoint_requires_destination_and_rejects_negative_limit(self):
        self.assertEqual(self.client.get("/api/backup/preflight").status_code, 422)
        response = self.client.get("/api/backup/preflight", params={"destination": str(self.fixture.root / "x"),
            "max_external_bytes": -1})
        self.assertEqual(response.status_code, 422)

    def test_restore_preview_endpoint_returns_rehearsal_plan_not_execution(self):
        self.fixture.complete_backup()
        destination = self.fixture.root / "api-restores/new"
        response = self.client.get("/api/backup/restore-preview", params={"backup": str(self.fixture.destination),
            "destination": str(destination), "mysql_home": str(self.fixture.mysql), "app_version": "test-version"})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["mode"], "independent_rehearsal_workspace")
        self.assertFalse(body["overwrites_existing"])
        self.assertFalse(body["executes_restore"])
        self.assertGreater(body["capacity"]["required_bytes"], 0)
        self.assertTrue(body["versions"]["source_fingerprints_match"])
        self.assertFalse(body["credentials"]["decrypted"])
        self.assertFalse(destination.exists())

    def test_missing_workspace_blob_root_is_a_clear_conflict(self):
        self.services.linked_series_workspace = SimpleNamespace(blob_store=SimpleNamespace(root=None), session_factory=None)
        response = self.client.get("/api/backup/preflight", params={"destination": str(self.fixture.root / "x")})
        self.assertEqual(response.status_code, 409)
