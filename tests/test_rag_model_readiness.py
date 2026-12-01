import json
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from backend.video_summary.infrastructure.in_memory_progress_tracker import InMemoryProgressTracker
from backend.video_summary.infrastructure.rag.rag_models import (
    RagModelManager, _READINESS_CACHE_SECONDS, _READINESS_SMALL_FILE_BYTES,
    _validate_manifest_hashes, _validate_offline_model, _validate_onnx_container,
)


METADATA = {
    "model": "BAAI/bge-small-zh-v1.5", "model_file": "onnx/model.onnx",
    "sources": {"hf": "example/model"}, "additional_files": ["onnx/model.onnx_data"],
}
REVISION = "a" * 40


class RagModelReadinessTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.cache = self.root / "data/models/fastembed/models--example--model"
        self.snapshot = self.cache / "snapshots" / REVISION
        self.validator = Mock()
        self.clock = Mock(return_value=100.0)
        self.manager = RagModelManager(root_dir=self.root, progress_tracker=InMemoryProgressTracker(),
            offline_validator=self.validator, validation_clock=self.clock)
        self.metadata_patch = patch.object(self.manager, "_get_fastembed_metadata", return_value=METADATA)
        self.metadata_patch.start()
        self.addCleanup(self.metadata_patch.stop)

    def _files(self):
        files = {
            "config.json": b"{}", "tokenizer.json": b"{}", "tokenizer_config.json": b"{}",
            "special_tokens_map.json": b"{}", "onnx/model.onnx": b"\x08\x08\x3a\x01\x00",
            "onnx/model.onnx_data": b"weights",
        }
        for name, content in files.items():
            target = self.snapshot / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        (self.cache / "refs").mkdir(exist_ok=True)
        (self.cache / "refs/main").write_text(REVISION, encoding="utf-8")
        return files

    def test_only_weights_do_not_mean_downloaded(self):
        self._files()
        (self.snapshot / "tokenizer.json").unlink()
        self.assertFalse(self.manager.is_downloaded("embedding"))
        self.validator.assert_not_called()
        self.assertIn("修复", self.manager.get_status("embedding").detail)

    def test_each_required_file_and_external_weight_is_required(self):
        for filename in self._files():
            with self.subTest(filename=filename):
                original = (self.snapshot / filename).read_bytes()
                (self.snapshot / filename).unlink()
                self.assertFalse(self.manager.is_downloaded("embedding"))
                (self.snapshot / filename).write_bytes(original)

    def test_complete_snapshot_is_validated_once_until_file_changes(self):
        self._files()
        self.assertTrue(self.manager.is_downloaded("embedding"))
        self.assertTrue(self.manager.is_downloaded("embedding"))
        self.validator.assert_called_once_with(self.snapshot, "onnx/model.onnx")
        (self.snapshot / "config.json").write_text("{broken", encoding="utf-8")
        self.assertFalse(self.manager.is_downloaded("embedding"))

    def test_files_in_different_snapshots_do_not_combine(self):
        self._files()
        missing = self.snapshot / "tokenizer.json"
        alternative = self.cache / "snapshots" / ("b" * 40)
        alternative.mkdir()
        missing.replace(alternative / missing.name)
        self.assertFalse(self.manager.is_downloaded("embedding"))

    def test_offline_validation_failure_does_not_report_ready(self):
        self._files()
        self.validator.side_effect = ValueError("invalid tokenizer")
        self.assertFalse(self.manager.is_downloaded("embedding"))

    def test_native_tokenizer_error_is_reported_as_invalid_model(self):
        self._files()
        with patch("fastembed.common.preprocessor_utils.load_tokenizer", side_effect=Exception("native parsing error")):
            with self.assertRaisesRegex(ValueError, "分词器无法离线加载"):
                _validate_offline_model(self.snapshot, "onnx/model.onnx")
            self.manager._offline_validator = _validate_offline_model
            self.assertFalse(self.manager.is_downloaded("embedding"))
            self.assertIn("修复", self.manager.get_status("embedding").detail)

    def test_manifest_includes_optional_files_and_size_validation(self):
        files = self._files()
        (self.snapshot / ".vsummary-manifest.json").write_text(json.dumps({"files": [
            {"path": name, "size": len(content), "digest": sha256(content).hexdigest()} for name, content in files.items()
        ] + [{"path": "preprocessor_config.json", "size": 2, "digest": sha256(b"{}").hexdigest()}]}), encoding="utf-8")
        self.assertFalse(self.manager.is_downloaded("embedding"))
        (self.snapshot / "preprocessor_config.json").write_text("{}", encoding="utf-8")
        self.assertTrue(self.manager.is_downloaded("embedding"))

    def test_manifest_rejects_same_size_modified_weight(self):
        files = self._files()
        self._manifest(files)
        self.assertTrue(self.manager.is_downloaded("embedding"))
        target = self.snapshot / "onnx/model.onnx_data"
        original_stat = target.stat()
        target.write_bytes(b"changed")
        with self._frozen_stat(target, original_stat):
            self.assertFalse(self.manager.is_downloaded("embedding"))

    def test_same_stat_large_weight_is_rechecked_after_ttl_without_full_hash_each_poll(self):
        files = self._files()
        target = self.snapshot / "onnx/model.onnx_data"
        files["onnx/model.onnx_data"] = b"a" * (_READINESS_SMALL_FILE_BYTES + 1)
        target.write_bytes(files["onnx/model.onnx_data"])
        self._manifest(files)
        with patch("backend.video_summary.infrastructure.rag.rag_models._validate_manifest_hashes", wraps=_validate_manifest_hashes) as validate_hashes:
            self.assertTrue(self.manager.is_downloaded("embedding"))
            original_stat = target.stat()
            target.write_bytes(b"b" * original_stat.st_size)
            with self._frozen_stat(target, original_stat):
                for _ in range(5):
                    self.assertTrue(self.manager.is_downloaded("embedding"))
                self.assertEqual(validate_hashes.call_count, 1)
                self.clock.return_value += _READINESS_CACHE_SECONDS
                self.assertFalse(self.manager.is_downloaded("embedding"))
                self.assertEqual(validate_hashes.call_count, 2)
                for _ in range(5):
                    self.assertFalse(self.manager.is_downloaded("embedding"))
                self.assertEqual(validate_hashes.call_count, 2)

    def test_explicit_invalidation_or_forced_validation_bypasses_same_stat_cache(self):
        for force in (False, True):
            with self.subTest(force=force):
                files = self._files()
                target = self.snapshot / "onnx/model.onnx_data"
                files["onnx/model.onnx_data"] = b"a" * (_READINESS_SMALL_FILE_BYTES + 1)
                target.write_bytes(files["onnx/model.onnx_data"])
                self._manifest(files)
                self.manager.invalidate_readiness("embedding")
                self.assertTrue(self.manager.is_downloaded("embedding"))
                original_stat = target.stat()
                target.write_bytes(b"b" * original_stat.st_size)
                with self._frozen_stat(target, original_stat):
                    if not force:
                        self.manager.invalidate_readiness("embedding")
                    self.assertFalse(self.manager.is_downloaded("embedding", force_validate=force))

    def test_validation_rejects_files_changed_while_validator_is_running(self):
        self._files()
        self.validator.side_effect = lambda *_: (self.snapshot / "config.json").write_text('{"updated":true}', encoding="utf-8")
        self.assertFalse(self.manager.is_downloaded("embedding"))

    def _manifest(self, files):
        (self.snapshot / ".vsummary-manifest.json").write_text(json.dumps({"files": [
            {"path": name, "size": len(content), "digest": sha256(content).hexdigest()} for name, content in files.items()
        ]}), encoding="utf-8")

    def _frozen_stat(self, target, original):
        real_stat = Path.stat

        def unchanged(path, *arguments, **keywords):
            return original if path == target else real_stat(path, *arguments, **keywords)

        return patch.object(Path, "stat", unchanged)

    def test_retry_preserves_partial_downloads_and_existing_locks(self):
        self._files()
        partial = self.cache / "blobs/weight.incomplete"
        partial.parent.mkdir()
        partial.write_bytes(b"partial")
        lock = self.cache.parent / ".locks/models--example--model/model.lock"
        lock.parent.mkdir(parents=True)
        lock.write_bytes(b"")
        self.manager._cleanup_incomplete_model_cache(self.manager._get_spec("embedding"))
        self.assertEqual(partial.read_bytes(), b"partial")
        self.assertTrue(lock.exists())

    def test_structural_check_reads_container_without_loading_weights(self):
        self._files()
        model = self.snapshot / "onnx/model.onnx"
        _validate_onnx_container(model)
        model.write_bytes(b"\x08\x08\x3a\x64\x00")
        with self.assertRaisesRegex(ValueError, "截断"):
            _validate_onnx_container(model)
        model.write_bytes(b"not an onnx model")
        with self.assertRaises(ValueError):
            _validate_onnx_container(model)


if __name__ == "__main__":
    unittest.main()
