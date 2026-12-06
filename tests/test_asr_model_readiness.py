from hashlib import sha256
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import struct
import tempfile
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from tokenizers import Tokenizer, models

from backend.video_summary.infrastructure.asr.faster_whisper_models import FasterWhisperModelManager
from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import FasterWhisperTranscriber
from backend.video_summary.infrastructure.asr.huggingface_asr_models import AsrModelSpec, HuggingFaceAsrModelManager
from backend.video_summary.infrastructure.asr.model_validation import MODEL_MANIFEST, SMALL_FILE_BYTES, VALIDATION_CACHE_SECONDS
from backend.video_summary.infrastructure.asr.whisper_cpp_models import WhisperCppModelManager


def _ctranslate_model(payload=b"weights"):
    def string(value):
        content = value.encode("utf-8") + b"\0"
        return struct.pack("<H", len(content)) + content

    return (struct.pack("<I", 6) + string("WhisperSpec") + struct.pack("<II", 3, 1)
            + string("encoder.weight") + struct.pack("<BIBI", 1, len(payload), 1, len(payload))
            + payload + struct.pack("<I", 0))


def _ggml_model():
    return (struct.pack("<12i", 0x67676D6C, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0)
            + struct.pack("<2ifI", 1, 1, 0.5, 2)
            + struct.pack("<I", 1) + b"a" + struct.pack("<I", 1) + b"b" + b"\0" * 32)


class _Reporter:
    def __init__(self):
        self.events = []
        self.completions = []

    def update(self, stage, progress=None, detail=None):
        self.events.append((stage, progress, detail))

    def raise_if_cancelled(self):
        return None

    def completed(self, detail=None):
        self.completions.append(detail)


class AsrModelReadinessTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.clock = Mock(return_value=100.0)
        self.faster = FasterWhisperModelManager(self.root / "data/models/faster-whisper", validation_clock=self.clock)
        self.cpp = WhisperCppModelManager(self.root / "data/models/whisper-cpp", validation_clock=self.clock)

    def _faster_files(self, *, weights=b"weights"):
        tokenizer = Tokenizer(models.WordLevel({"[UNK]": 0, "离线模型检查": 1}, unk_token="[UNK]"))
        files = {"model.bin": _ctranslate_model(weights), "config.json": b"{}",
                 "tokenizer.json": tokenizer.to_str().encode("utf-8"), "vocabulary.json": b'["token"]',
                 "preprocessor_config.json": b'{}'}
        return self._write_files(self.faster, files)

    def _cpp_files(self):
        return self._write_files(self.cpp, {"ggml-small.bin": _ggml_model()})

    def _write_files(self, manager, files):
        directory = manager.resolve_model_dir("small")
        directory.mkdir(parents=True, exist_ok=True)
        for filename, content in files.items():
            (directory / filename).write_bytes(content)
        return files

    def _manifest(self, manager, files):
        payload = {"version": 1, "repo_id": manager.download_spec("small").repo_id, "revision": "a" * 40,
                   "files": [{"path": filename, "size": len(content), "digest": sha256(content).hexdigest()}
                             for filename, content in files.items()]}
        (manager.resolve_model_dir("small") / MODEL_MANIFEST).write_text(json.dumps(payload), encoding="utf-8")

    def _mock_download(self, manager, files):
        self.calls = []
        info = SimpleNamespace(sha="a" * 40, siblings=[SimpleNamespace(rfilename=name, size=len(content),
            lfs={"sha256": sha256(content).hexdigest()}, blob_id=None) for name, content in files.items()])
        hub = patch("huggingface_hub.HfApi", return_value=SimpleNamespace(model_info=lambda *args, **kwargs: info))
        hub.start()
        self.addCleanup(hub.stop)
        environment = patch("backend.video_summary.infrastructure.asr.huggingface_asr_models.apply_runtime_env_overrides")
        environment.start()
        self.addCleanup(environment.stop)

        def stream(*, plan, progress, **arguments):
            self.calls.append(plan.filename)
            with plan.resume_path.open("ab") as output:
                content = files[plan.filename][output.tell():]
                output.write(content)
                progress.update(len(content))

        download = patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=stream)
        download.start()
        self.addCleanup(download.stop)

    def test_legacy_models_are_structurally_ready_but_not_remote_hash_verified(self):
        self._faster_files()
        self._cpp_files()
        for manager in (self.faster, self.cpp):
            with self.subTest(manager=type(manager).__name__):
                status = manager.model_status("small")
                self.assertTrue(status.ready)
                self.assertFalse(status.verified)
                self.assertIn("尚未核验远端哈希", status.detail)
                self.assertFalse((manager.resolve_model_dir("small") / MODEL_MANIFEST).exists())

    def test_faster_required_files_include_real_tokenizer_and_vocabulary(self):
        files = self._faster_files()
        for filename in ("model.bin", "config.json", "tokenizer.json", "vocabulary.json"):
            path = self.faster.resolve_model_dir("small") / filename
            path.unlink()
            with self.subTest(filename=filename):
                self.assertFalse(self.faster.is_downloaded("small"))
            path.write_bytes(files[filename])

    def test_json_and_native_tokenizer_are_really_parsed(self):
        files = self._faster_files()
        for filename, invalid in (("config.json", b"[]"), ("tokenizer.json", b"{}"), ("vocabulary.json", b"{}"),
                                  ("preprocessor_config.json", b"{broken")):
            path = self.faster.resolve_model_dir("small") / filename
            path.write_bytes(invalid)
            with self.subTest(filename=filename):
                self.assertFalse(self.faster.is_downloaded("small"))
            path.write_bytes(files[filename])

    def test_large_v3_models_require_preprocessor_configuration(self):
        files = self._faster_files()
        for model_id in ("large-v3", "large-v3-turbo"):
            directory = self.faster.resolve_model_dir(model_id)
            directory.mkdir()
            for filename, content in files.items():
                if filename != "preprocessor_config.json":
                    (directory / filename).write_bytes(content)
            self.assertFalse(self.faster.is_downloaded(model_id))
            (directory / "preprocessor_config.json").write_text("{}")
            self.assertFalse(self.faster.is_downloaded(model_id))
            (directory / "preprocessor_config.json").write_text('{"feature_size":128}')
            self.assertTrue(self.faster.is_downloaded(model_id))

    def test_zero_or_truncated_binary_is_not_ready(self):
        self._faster_files()
        cpp_files = self._cpp_files()
        for manager, filename in ((self.faster, "model.bin"), (self.cpp, "ggml-small.bin")):
            path = manager.resolve_model_dir("small") / filename
            for invalid in (b"", b"arbitrary binary", _ctranslate_model()[:-8] if manager is self.faster else cpp_files[filename][:52]):
                path.write_bytes(invalid)
                with self.subTest(manager=type(manager).__name__, length=len(invalid)):
                    self.assertFalse(manager.is_downloaded("small"))

    def test_manifest_enables_verified_status_and_detects_corruption(self):
        files = self._faster_files()
        self._manifest(self.faster, files)
        self.assertTrue(self.faster.model_status("small").verified)
        path = self.faster.resolve_model_dir("small") / "model.bin"
        path.write_bytes(_ctranslate_model(b"changed"))
        self.assertFalse(self.faster.is_downloaded("small"))

    def test_manifest_must_cover_optional_files_and_reject_wrong_repo_or_traversal(self):
        files = self._faster_files()
        self._manifest(self.faster, {name: content for name, content in files.items() if name != "preprocessor_config.json"})
        self.assertFalse(self.faster.is_downloaded("small"))
        self._manifest(self.faster, files)
        manifest = self.faster.resolve_model_dir("small") / MODEL_MANIFEST
        payload = json.loads(manifest.read_text())
        payload["repo_id"] = "wrong/model"
        manifest.write_text(json.dumps(payload))
        self.assertFalse(self.faster.is_downloaded("small"))
        payload["files"][0]["path"] = "../outside"
        manifest.write_text(json.dumps(payload))
        self.assertFalse(self.faster.is_downloaded("small"))

    def test_explicit_prepare_upgrades_legacy_manifest_without_redownloading_weights(self):
        for manager, files in ((self.faster, self._faster_files()), (self.cpp, self._cpp_files())):
            with self.subTest(manager=type(manager).__name__):
                self._mock_download(manager, files)
                before = {name: (manager.resolve_model_dir("small") / name).read_bytes() for name in files}
                reporter = _Reporter()
                manager.download("small", reporter)
                self.assertEqual(self.calls, [])
                self.assertTrue(manager.model_status("small").verified)
                self.assertEqual(before, {name: (manager.resolve_model_dir("small") / name).read_bytes() for name in files})
                self.assertEqual(len(reporter.completions), 1)

    def test_prepare_only_downloads_corrupt_file_not_complete_weight(self):
        files = self._faster_files()
        (self.faster.resolve_model_dir("small") / "tokenizer.json").write_text("{}")
        self._mock_download(self.faster, files)
        self.faster.download("small", _Reporter())
        self.assertEqual(self.calls, ["tokenizer.json"])
        self.assertTrue(self.faster.is_downloaded("small"))

    def test_verified_complete_prepare_stays_offline(self):
        files = self._faster_files()
        self._manifest(self.faster, files)
        with patch.object(self.faster._downloader, "download") as download:
            self.faster.download("small", _Reporter())
        download.assert_not_called()

    def test_post_download_false_completion_is_rejected(self):
        self._faster_files()
        self.faster._downloader = Mock()
        reporter = _Reporter()
        with patch("backend.video_summary.infrastructure.asr.huggingface_asr_models.apply_runtime_env_overrides"):
            with self.assertRaisesRegex(RuntimeError, "下载后校验失败"):
                self.faster.download("small", reporter)
        self.assertEqual(reporter.completions, [])

    def test_failed_repair_preserves_old_final_even_after_reusing_good_hardlink(self):
        files = self._faster_files()
        directory = self.faster.resolve_model_dir("small")
        (directory / "tokenizer.json").write_text("{}")
        before = {path.name: path.read_bytes() for path in directory.iterdir()}
        self._mock_download(self.faster, files)
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=ConnectionError("offline")):
            with self.assertRaises(ConnectionError):
                self.faster.download("small", _Reporter())
        self.assertEqual(before, {path.name: path.read_bytes() for path in directory.iterdir()})

    def test_hardlink_unsupported_copies_locally_without_network(self):
        files = self._faster_files()
        self._mock_download(self.faster, files)
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader.os.link", side_effect=OSError("unsupported")):
            self.faster.download("small", _Reporter())
        self.assertEqual(self.calls, [])
        self.assertTrue(self.faster.model_status("small").verified)

    def test_copy_fallback_checks_space_and_leaves_final_unchanged(self):
        files = self._faster_files()
        self._mock_download(self.faster, files)
        directory = self.faster.resolve_model_dir("small")
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader.os.link", side_effect=OSError("unsupported")), \
             patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader.shutil.disk_usage", return_value=SimpleNamespace(free=1)):
            with self.assertRaises(OSError):
                self.faster.download("small", _Reporter())
        self.assertEqual(self.calls, [])
        self.assertEqual(files, {path.name: path.read_bytes() for path in directory.iterdir()})

    def test_remote_hash_valid_but_invalid_format_cannot_replace_old_model(self):
        files = self._faster_files()
        directory = self.faster.resolve_model_dir("small")
        self._mock_download(self.faster, {**files, "tokenizer.json": b"{}"})
        with self.assertRaisesRegex(ValueError, "tokenizer"):
            self.faster.download("small", _Reporter())
        self.assertEqual(files, {path.name: path.read_bytes() for path in directory.iterdir()})

    def test_old_staging_files_do_not_satisfy_missing_remote_dependencies(self):
        files = self._faster_files()
        staging = self.faster.resolve_model_dir("small").with_name(".small.download")
        staging.mkdir()
        (staging / "vocabulary.json").write_bytes(files["vocabulary.json"])
        self._mock_download(self.faster, {name: value for name, value in files.items() if name != "vocabulary.json"})
        with self.assertRaisesRegex(RuntimeError, "缺少匹配文件"):
            self.faster.download("small", _Reporter())
        self.assertEqual(files, {path.name: path.read_bytes() for path in self.faster.resolve_model_dir("small").iterdir()})

    def test_same_stat_large_binary_cache_expires_and_force_bypasses_it(self):
        files = self._faster_files(weights=b"a" * (SMALL_FILE_BYTES + 1))
        self._manifest(self.faster, files)
        self.assertTrue(self.faster.is_downloaded("small"))
        path = self.faster.resolve_model_dir("small") / "model.bin"
        metadata = path.stat()
        path.write_bytes(_ctranslate_model(b"b" * (SMALL_FILE_BYTES + 1)))
        real_stat = Path.stat
        with patch.object(Path, "stat", lambda current, *args, **kwargs: metadata if current == path else real_stat(current, *args, **kwargs)):
            self.assertTrue(self.faster.is_downloaded("small"))
            self.clock.return_value += VALIDATION_CACHE_SECONDS
            self.assertFalse(self.faster.is_downloaded("small"))
            path.write_bytes(files["model.bin"])
            self.assertFalse(self.faster.is_downloaded("small"))
            self.assertTrue(self.faster.is_downloaded("small", force_validate=True))

    def test_repeated_polls_do_not_read_large_weights_or_load_tokenizer_again(self):
        files = self._faster_files(weights=b"a" * (SMALL_FILE_BYTES + 1))
        self._manifest(self.faster, files)
        self.assertTrue(self.faster.is_downloaded("small"))
        with patch.object(self.faster, "_offline_validator", side_effect=AssertionError("no reload")), \
             patch("backend.video_summary.infrastructure.asr.huggingface_asr_models.verify_manifest", side_effect=AssertionError("no rehash")):
            for _ in range(5):
                self.assertTrue(self.faster.is_downloaded("small"))

    def test_local_resolver_and_transcriber_never_fall_back_to_remote_id(self):
        with self.assertRaisesRegex(RuntimeError, "本地语音模型"):
            self.faster.resolve_model_source("small")
        with patch("faster_whisper.WhisperModel") as model:
            with self.assertRaisesRegex(RuntimeError, "本地模型目录"):
                FasterWhisperTranscriber("small", "cpu", "int8", "fast")
            model.assert_not_called()
            self._faster_files()
            resolved = self.faster.resolve_model_source("small")
            transcriber = FasterWhisperTranscriber(resolved, "cpu", "int8", "fast")
            model.assert_not_called()
            model.return_value.transcribe.return_value = ([], SimpleNamespace(language="en", duration=1))
            transcriber.transcribe(self.root / "audio.wav", self.root / "output")
            self.assertTrue(model.call_args.kwargs["local_files_only"])
            self.assertEqual(model.call_args.args[0], resolved)

    def test_concurrent_first_transcribes_construct_one_model_and_preserve_decode_options(self):
        self._faster_files()
        arrived = Barrier(4)
        native = Mock()
        native.transcribe.side_effect = lambda *args, **kwargs: (
            [SimpleNamespace(start=.125, end=1.875, text=" complete source ")],
            SimpleNamespace(language="en", duration=2.0))
        with patch("faster_whisper.WhisperModel", return_value=native) as model:
            transcriber = FasterWhisperTranscriber(self.faster.resolve_model_source("small"),
                "cpu", "int8", "accurate", language="en", initial_prompt="Context")
            model.assert_not_called()
            identity = transcriber.cache_identity

            def transcribe(index):
                arrived.wait(timeout=5)
                return transcriber.transcribe(self.root / "audio.wav", self.root / str(index))

            with ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(transcribe, range(4)))
            model.assert_called_once()
            self.assertEqual(transcriber.cache_identity, identity)
            self.assertTrue(all(result == results[0] for result in results))
            segment = results[0].segments[0]
            self.assertEqual((segment.start_seconds, segment.end_seconds, segment.text), (.125, 1.875, "complete source"))
            for call in native.transcribe.call_args_list:
                self.assertEqual(call.kwargs, {"language": "en", "vad_filter": True, "beam_size": 5,
                    "best_of": 5, "condition_on_previous_text": True, "temperature": [0., .2, .4, .6, .8, 1.],
                    "initial_prompt": "Context"})

    def test_failed_native_initialization_is_retryable(self):
        self._faster_files()
        native = Mock()
        native.transcribe.return_value = ([], SimpleNamespace(language="en", duration=1))
        with patch("faster_whisper.WhisperModel", side_effect=[RuntimeError("native allocation failed"), native]) as model:
            transcriber = FasterWhisperTranscriber(self.faster.resolve_model_source("small"), "cpu", "int8", "fast")
            with self.assertRaisesRegex(RuntimeError, "native allocation failed"):
                transcriber.transcribe(self.root / "audio.wav", self.root / "output")
            transcriber.transcribe(self.root / "audio.wav", self.root / "output")
            transcriber.transcribe(self.root / "audio.wav", self.root / "output")
            self.assertEqual(model.call_count, 2)
            self.assertEqual(native.transcribe.call_count, 2)

    def test_model_files_are_revalidated_before_delayed_load(self):
        self._faster_files()
        with patch("faster_whisper.WhisperModel") as model:
            transcriber = FasterWhisperTranscriber(self.faster.resolve_model_source("small"), "cpu", "int8", "fast")
            (self.faster.resolve_model_dir("small") / "model.bin").unlink()
            with self.assertRaisesRegex(RuntimeError, "本地模型目录"):
                transcriber.transcribe(self.root / "audio.wav", self.root / "output")
            model.assert_not_called()

    def test_each_required_pattern_is_mandatory(self):
        spec = AsrModelSpec("small", "Small", "example/model", ("model.bin",), ("*",),
                            required_file_patterns=("tokenizer.*", "vocabulary.*"))
        manager = HuggingFaceAsrModelManager(self.root / "data/models/custom", specs=(spec,))
        self._write_files(manager, {"model.bin": b"model", "tokenizer.json": b"{}"})
        self.assertFalse(manager.is_downloaded("small"))


if __name__ == "__main__":
    unittest.main()
