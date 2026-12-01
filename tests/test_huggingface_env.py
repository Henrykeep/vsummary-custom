import os
from pathlib import Path
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch

from backend.local.storage import prepare_local_storage
from backend.shared.huggingface_env import HUGGINGFACE_PATH_ENV_KEYS, plan_huggingface_paths, refresh_loaded_huggingface_paths
from backend.video_summary.infrastructure.config.settings import apply_runtime_env_overrides


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"
PATH_NAMES = (
    "HF_HOME", "hf_cache_home", "default_cache_path", "default_assets_cache_path",
    "default_xet_cache_path", "HUGGINGFACE_HUB_CACHE", "HF_HUB_CACHE",
    "HUGGINGFACE_ASSETS_CACHE", "HF_ASSETS_CACHE", "HF_TOKEN_PATH", "HF_STORED_TOKENS_PATH", "HF_XET_CACHE",
)
COPIED_NAMES = {
    "huggingface_hub.utils._cache_assets": "HF_ASSETS_CACHE",
    "huggingface_hub.utils._cache_manager": "HF_HUB_CACHE",
    "huggingface_hub.file_download": "HUGGINGFACE_HUB_CACHE",
}


def _fake_loaded_modules():
    constants = ModuleType("huggingface_hub.constants")
    for name in PATH_NAMES:
        setattr(constants, name, "C:\\not-created\\huggingface")
    constants.ENDPOINT = "https://previous.example"
    constants._HF_DEFAULT_ENDPOINT = "https://huggingface.co"
    modules = {"huggingface_hub.constants": constants}
    for name, field in COPIED_NAMES.items():
        module = ModuleType(name)
        setattr(module, field, "C:\\not-created\\huggingface")
        modules[name] = module
    return modules


class HuggingFaceEnvironmentTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="hf-env-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.home = self.root / "huggingface"
        self.modules = _fake_loaded_modules()
        self.constants = self.modules["huggingface_hub.constants"]
        self.module_patch = patch.dict(sys.modules, self.modules)
        self.module_patch.start()
        self.addCleanup(self.module_patch.stop)

    def test_plan_and_refresh_update_loaded_copies_without_creating_any_files(self):
        environment = {"HF_HOME": str(self.home), "HF_TOKEN_PATH": str(self.home / "credentials" / "token")}
        original = vars(self.constants).copy()

        plan = plan_huggingface_paths(environment)

        self.assertEqual(vars(self.constants), original)
        with patch("builtins.open", side_effect=AssertionError("must not open token or cache files")), patch.object(Path, "mkdir", side_effect=AssertionError("must not create files")):
            refresh_loaded_huggingface_paths(plan)
        for field in PATH_NAMES:
            self.assertEqual(getattr(self.constants, field), plan[field])
        for name, field in COPIED_NAMES.items():
            self.assertEqual(getattr(self.modules[name], field), plan[field])
        self.assertEqual(Path(self.constants.HF_STORED_TOKENS_PATH), self.home / "credentials" / "stored_tokens")
        self.assertFalse(self.home.exists())

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_prepare_refreshes_preimported_defaults_before_making_temp_directory(self):
        with patch.dict(os.environ, {}, clear=True):
            prepare_local_storage(self.root, self.root / "data")
            self.assertEqual(Path(self.constants.HF_HOME), self.root / "data" / "cache" / "huggingface")
            for field in PATH_NAMES:
                self.assertNotEqual(Path(getattr(self.constants, field)).drive.upper(), "C:")
            for name, field in COPIED_NAMES.items():
                self.assertEqual(getattr(self.modules[name], field), getattr(self.constants, field))
            self.assertTrue((self.root / ".cache" / "tmp").is_dir())

    def test_config_override_refreshes_modern_legacy_copies_and_endpoint(self):
        hub = self.root / "alternate-hub"
        assets = self.root / "alternate-assets"
        with patch.dict(os.environ, {"HF_HOME": str(self.home)}, clear=True), patch(
            "backend.video_summary.infrastructure.config.settings._load_dotenv",
            return_value={"HF_HUB_CACHE": str(hub), "HUGGINGFACE_ASSETS_CACHE": str(assets), "HF_ENDPOINT": "https://mirror.example/"},
        ):
            apply_runtime_env_overrides(self.root)
            self.assertEqual(self.constants.HF_HUB_CACHE, str(hub))
            self.assertEqual(self.constants.HUGGINGFACE_HUB_CACHE, str(hub))
            self.assertEqual(self.constants.HF_ASSETS_CACHE, str(assets))
            self.assertEqual(self.constants.HUGGINGFACE_ASSETS_CACHE, str(assets))
            self.assertEqual(self.constants.ENDPOINT, "https://mirror.example")
            for name, field in COPIED_NAMES.items():
                self.assertEqual(getattr(self.modules[name], field), getattr(self.constants, field))
            self.assertEqual(os.environ["HUGGINGFACE_HUB_CACHE"], str(hub))
        self.assertFalse(self.home.exists())

    def test_new_home_preserves_explicit_existing_cache_directories(self):
        hub = self.root / "shared-hub"
        updated_home = self.root / "new-home"
        with patch.dict(os.environ, {"HF_HOME": str(self.home), "HF_HUB_CACHE": str(hub)}, clear=True), patch(
            "backend.video_summary.infrastructure.config.settings._load_dotenv", return_value={"HF_HOME": str(updated_home)}
        ):
            apply_runtime_env_overrides(self.root)
            self.assertEqual(self.constants.HF_HOME, str(updated_home))
            self.assertEqual(self.constants.HF_HUB_CACHE, str(hub))
            self.assertEqual(Path(self.constants.default_cache_path), updated_home / "hub")

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_missing_home_fails_closed_without_mutating_environment_or_modules(self):
        original = vars(self.constants).copy()
        with patch.dict(os.environ, {"HF_HUB_CACHE": str(self.root / "hub")}, clear=True), patch(
            "backend.video_summary.infrastructure.config.settings._load_dotenv", return_value={"HF_ENDPOINT": "https://mirror.example"}
        ):
            before = dict(os.environ)
            with self.assertRaisesRegex(ValueError, "HF_HOME"):
                apply_runtime_env_overrides(self.root)
            self.assertEqual(dict(os.environ), before)
            self.assertEqual(vars(self.constants), original)

    @unittest.skipUnless(os.name == "nt", "Windows placement rule")
    def test_invalid_derived_or_shadowed_paths_fail_before_any_mutation(self):
        for invalid_name in HUGGINGFACE_PATH_ENV_KEYS:
            with self.subTest(name=invalid_name), patch.dict(os.environ, {"HF_HOME": str(self.home), invalid_name: "C:\\not-created\\cache"}, clear=True), patch(
                "backend.video_summary.infrastructure.config.settings._load_dotenv", return_value={"HF_ENDPOINT": "https://mirror.example"}
            ):
                before = dict(os.environ)
                original = vars(self.constants).copy()
                with self.assertRaises(ValueError):
                    apply_runtime_env_overrides(self.root)
                self.assertEqual(dict(os.environ), before)
                self.assertEqual(vars(self.constants), original)
        with patch.dict(os.environ, {"HF_HOME": str(self.home), "HF_XET_CACHE": "relative-cache"}, clear=True):
            before = dict(os.environ)
            with self.assertRaises(ValueError):
                prepare_local_storage(self.root, self.root / "data")
            self.assertEqual(dict(os.environ), before)

    def test_non_windows_endpoint_only_change_keeps_default_cache_behavior(self):
        original = {name: getattr(self.constants, name) for name in PATH_NAMES}
        with patch("backend.shared.huggingface_env.os.name", "posix"), patch.dict(os.environ, {}, clear=True), patch(
            "backend.video_summary.infrastructure.config.settings._load_dotenv", return_value={"HF_ENDPOINT": "https://mirror.example"}
        ):
            apply_runtime_env_overrides(self.root)
        self.assertEqual({name: getattr(self.constants, name) for name in PATH_NAMES}, original)
        self.assertEqual(self.constants.ENDPOINT, "https://mirror.example")

    def test_absent_sdk_is_not_imported_by_refresh(self):
        with patch.dict(sys.modules, {name: None for name in self.modules}):
            plan = plan_huggingface_paths({"HF_HOME": str(self.home)})
            refresh_loaded_huggingface_paths(plan)
            self.assertTrue(all(sys.modules[name] is None for name in self.modules))
        self.assertFalse(self.home.exists())


if __name__ == "__main__":
    unittest.main()
