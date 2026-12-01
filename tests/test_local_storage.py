import os
from contextlib import contextmanager
from pathlib import Path
import tempfile
import time
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend.local.storage import apply_cleanup, inspect_storage, prepare_local_storage, preview_cleanup, require_data_drive


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
COMPUTE_CACHES = {
    "CUDA_CACHE_PATH": "cuda",
    "TRITON_CACHE_DIR": "triton",
    "NUMBA_CACHE_DIR": "numba",
    "MPLCONFIGDIR": "matplotlib",
}


class LocalStorageTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="storage-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.cache = self.root / "cache"

    def _checkpoint(self, *, aged=True):
        path = self.cache / "generation-stages" / "video" / "llm-checkpoints" / "summary.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}", encoding="utf-8")
        if aged:
            timestamp = time.time() - 8 * 86400
            os.utime(path, (timestamp, timestamp))
        return path

    def test_cleanup_only_selects_aged_checkpoints_not_model_or_course(self):
        checkpoint = self._checkpoint()
        protected = self.cache / "generation-stages" / "video" / "original.mp4"
        protected.write_bytes(b"video")
        preview = preview_cleanup(self.cache)
        self.assertEqual([item["path"] for item in preview["files"]], [str(checkpoint.resolve())])
        result = apply_cleanup(self.cache, preview["token"])
        self.assertEqual(result["removed_files"], 1)
        self.assertTrue(protected.exists())
        self.assertFalse(checkpoint.exists())

    def test_recent_and_changed_files_are_preserved(self):
        self._checkpoint(aged=False)
        self.assertFalse(preview_cleanup(self.cache)["files"])
        path = self._checkpoint()
        preview = preview_cleanup(self.cache)
        path.write_text("new complete response", encoding="utf-8")
        with self.assertRaises(ValueError):
            apply_cleanup(self.cache, preview["token"])
        self.assertTrue(path.exists())

    def test_cleanup_rechecks_file_after_acquiring_shared_writer_lock(self):
        path = self._checkpoint()
        preview = preview_cleanup(self.cache)

        @contextmanager
        def racing_writer(root):
            path.write_text("fresh successful response", encoding="utf-8")
            yield root

        with patch("backend.local.storage.checkpoint_directory_lock", side_effect=racing_writer):
            with self.assertRaises(ValueError):
                apply_cleanup(self.cache, preview["token"])
        self.assertEqual(path.read_text(encoding="utf-8"), "fresh successful response")

    def test_cleanup_rejects_redirected_cache_root_and_ancestor(self):
        checkpoint = self._checkpoint()
        original_lstat = Path.lstat
        for target in (self.cache, self.root):
            def redirected(path, *args, **kwargs):
                metadata = original_lstat(path, *args, **kwargs)
                return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT) if path == target else metadata
            with self.subTest(target=target), patch.object(Path, "lstat", redirected):
                with self.assertRaises(ValueError):
                    preview_cleanup(self.cache)
            self.assertTrue(checkpoint.exists())

    def test_inspection_reports_paths_and_overlap_without_double_count(self):
        workspace = SimpleNamespace(cache_root=self.cache, blob_store=SimpleNamespace(root=self.root / "data" / "blobs"))
        self.cache.mkdir()
        (self.cache / "test.bin").write_bytes(b"1234")
        with patch.dict(os.environ, {"HF_HOME": str(self.cache / "huggingface")}, clear=True):
            report = inspect_storage(self.root, workspace)
        entries = {item["id"]: item for item in report["locations"]}
        self.assertEqual(entries["workspace_cache"]["bytes"], 4)
        self.assertEqual(Path(entries["study_packs"]["path"]), self.root / "data" / "exports" / "study-packs")
        self.assertFalse(entries["study_packs"]["exists"])
        self.assertEqual(entries["env:HF_HOME"]["included_in"], "workspace_cache")
        self.assertTrue(all(Path(entry["path"]).is_absolute() for entry in report["locations"]))

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_system_drive_is_rejected_before_creating_data(self):
        with self.assertRaises(ValueError):
            require_data_drive(Path("C:/vsummary-test-not-created"))
        with patch.dict(os.environ, {}, clear=True):
            resolved = prepare_local_storage(self.root, self.root / "data")
            self.assertEqual(resolved, self.root / "data")
            self.assertTrue(os.environ["TEMP"].startswith(str(self.root)))
            self.assertEqual(os.environ["PYTHONDONTWRITEBYTECODE"], "1")

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_existing_c_drive_model_cache_is_not_silently_accepted(self):
        for name in ("HF_HOME", "HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE", "HF_ASSETS_CACHE", "HUGGINGFACE_ASSETS_CACHE", "HF_TOKEN_PATH", "HF_XET_CACHE"):
            with self.subTest(name=name), patch.dict(os.environ, {name: "C:/models"}, clear=True):
                with self.assertRaises(ValueError):
                    prepare_local_storage(self.root, self.root / "data")
                self.assertNotIn("VSUMMARY_DATA", os.environ)

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_new_huggingface_aliases_follow_effective_home_and_preserve_explicit_drive(self):
        home = self.root / "shared-hf-home"
        custom_hub = self.root / "custom-hub"
        with patch.dict(os.environ, {"HF_HOME": str(home), "HF_HUB_CACHE": str(custom_hub)}, clear=True):
            prepare_local_storage(self.root, self.root / "data")
            self.assertEqual(Path(os.environ["HF_HUB_CACHE"]), custom_hub)
            self.assertEqual(Path(os.environ["HUGGINGFACE_HUB_CACHE"]), custom_hub)
            self.assertEqual(Path(os.environ["HF_ASSETS_CACHE"]), home / "assets")
            self.assertEqual(Path(os.environ["HF_TOKEN_PATH"]), home / "token")

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_compute_caches_follow_project_drive_and_launcher_sets_them_before_python(self):
        launcher = (Path(__file__).resolve().parents[1] / "start.bat").read_text(encoding="utf-8")
        python_launch = launcher.index(r'call "%ROOT%\runtime\python.exe"')
        with patch.dict(os.environ, {}, clear=True):
            prepare_local_storage(self.root, self.root / "data")
            for name, directory in COMPUTE_CACHES.items():
                with self.subTest(name=name):
                    self.assertEqual(Path(os.environ[name]), self.root / ".cache" / directory)
                    directive = rf'if not defined {name} set "{name}=%VSUMMARY_CACHE%\{directory}"'
                    system_drive_guard = f'if /i "!{name}:~0,2!"=="C:" ('
                    self.assertIn(directive, launcher)
                    self.assertIn(system_drive_guard, launcher)
                    self.assertLess(launcher.index(system_drive_guard), launcher.index(directive))
                    self.assertLess(launcher.index(directive), python_launch)
                    guard_body = launcher.split(system_drive_guard, 1)[1].split(directive, 1)[0]
                    self.assertIn("exit /b 1", guard_body)

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_existing_c_drive_compute_cache_is_rejected_before_environment_changes(self):
        for name in COMPUTE_CACHES:
            with self.subTest(name=name), patch.dict(os.environ, {name: "C:/not-created/compute-cache"}, clear=True):
                with self.assertRaises(ValueError):
                    prepare_local_storage(self.root, self.root / "data")
                self.assertNotIn("VSUMMARY_DATA", os.environ)
                self.assertFalse((self.root / ".cache" / "tmp").exists())

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_explicit_compute_cache_paths_are_preserved_and_visible(self):
        custom_paths = {name: str(self.root / "explicit-caches" / directory) for name, directory in COMPUTE_CACHES.items()}
        workspace = SimpleNamespace(cache_root=self.cache, blob_store=SimpleNamespace(root=self.root / "data" / "blobs"))
        with patch.dict(os.environ, custom_paths, clear=True):
            prepare_local_storage(self.root, self.root / "data")
            entries = {item["id"]: item for item in inspect_storage(self.root, workspace)["locations"]}
            for name, selected in custom_paths.items():
                with self.subTest(name=name):
                    self.assertEqual(Path(os.environ[name]), Path(selected))
                    self.assertEqual(Path(entries[f"env:{name}"]["path"]), Path(selected))


if __name__ == "__main__":
    unittest.main()
