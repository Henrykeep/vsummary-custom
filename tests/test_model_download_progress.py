from hashlib import sha1, sha256
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend.video_summary.infrastructure.asr.huggingface_model_downloader import (
    HuggingFaceCacheWarmSpec, HuggingFaceDownloadCancelled, HuggingFaceDownloadSpec, HuggingFaceModelDownloader,
    _CancellableProgress, _safe_model_file,
    _build_file_plan, _check_download_space, _fallback_download, _publish_model_directory, _require_model_drive,
)


class _Reporter:
    def __init__(self):
        self.events = []
        self.cancelled = False

    def update(self, stage, progress=None, detail=None):
        self.events.append((stage, progress, detail))

    def is_cancel_requested(self):
        return self.cancelled

    def raise_if_cancelled(self):
        if self.cancelled:
            raise HuggingFaceDownloadCancelled()


class ModelDownloadProgressTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.cache = Path(self.temporary.name)
        self.spec = HuggingFaceCacheWarmSpec("example/model", self.cache, ("*.json", "*.onnx"))
        self.revision = "a" * 40
        self.contents = {"config.json": b'{"value":1}', "model.onnx": b"model-payload-for-resume"}
        self.files = [SimpleNamespace(rfilename=name, size=len(content), blob_id=None, lfs={"sha256": sha256(content).hexdigest()}) for name, content in self.contents.items()]
        self.info = SimpleNamespace(sha=self.revision, siblings=self.files)
        self.hub_patch = patch("huggingface_hub.HfApi", return_value=SimpleNamespace(model_info=lambda *args, **kwargs: self.info))
        self.hub_patch.start()
        self.addCleanup(self.hub_patch.stop)
        self.calls = []

    def _stream(self, *, spec, url, headers, plan, progress):
        self.calls.append((plan.filename, plan.resume_path.stat().st_size if plan.resume_path.exists() else 0))
        with plan.resume_path.open("ab") as target:
            remaining = self.contents[plan.filename][target.tell():]
            midpoint = max(1, len(remaining) // 2)
            for content in (remaining[:midpoint], remaining[midpoint:]):
                progress.update(len(content))
                target.write(content)

    def test_resume_uses_existing_hf_partial_and_reports_byte_counts(self):
        partial = self.cache / "models--example--model/blobs" / (self.files[1].lfs["sha256"] + ".incomplete")
        partial.parent.mkdir(parents=True)
        partial.write_bytes(self.contents["model.onnx"][:6])
        reporter = _Reporter()
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            root = HuggingFaceModelDownloader().warm_cache(self.spec, reporter)
        self.assertIn(("model.onnx", 6), self.calls)
        self.assertEqual((root / "refs/main").read_text(), self.revision)
        self.assertTrue((root / "snapshots" / self.revision / ".vsummary-manifest.json").exists())
        self.assertTrue(any("MiB/s" in (event[2] or "") for event in reporter.events))
        percentages = [value for stage, value, _ in reporter.events if stage == "download" and value is not None]
        self.assertEqual(percentages, sorted(percentages))

    def test_second_download_reuses_verified_files(self):
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            downloader = HuggingFaceModelDownloader()
            downloader.warm_cache(self.spec, _Reporter())
            self.calls.clear()
            downloader.warm_cache(self.spec, _Reporter())
        self.assertEqual(self.calls, [])

    def test_existing_hf_blobs_are_reused_even_with_a_leftover_partial(self):
        blobs = self.cache / "models--example--model/blobs"
        blobs.mkdir(parents=True)
        for metadata in self.files:
            content = self.contents[metadata.rfilename]
            (blobs / metadata.lfs["sha256"]).write_bytes(content)
            (blobs / (metadata.lfs["sha256"] + ".incomplete")).write_bytes(content[:3])
        reporter = _Reporter()
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            root = HuggingFaceModelDownloader().warm_cache(self.spec, reporter)
        self.assertEqual(self.calls, [])
        for filename, content in self.contents.items():
            self.assertEqual((root / "snapshots" / self.revision / filename).read_bytes(), content)
        self.assertEqual(list(blobs.glob("*.incomplete")), [])
        percentages = [value for stage, value, _ in reporter.events if stage == "download" and value is not None]
        self.assertEqual(percentages[-1], 95.0)

    def test_git_sha1_normal_files_are_verified_and_repaired(self):
        content = self.contents["config.json"]
        self.files[0].lfs = None
        self.files[0].blob_id = sha1(f"blob {len(content)}\0".encode("ascii") + content).hexdigest()
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            downloader = HuggingFaceModelDownloader()
            root = downloader.warm_cache(self.spec, _Reporter())
            (root / "snapshots" / self.revision / "config.json").write_bytes(b"x" * len(content))
            self.calls.clear()
            downloader.warm_cache(self.spec, _Reporter())
        self.assertEqual(self.calls, [("config.json", 0)])

    def test_failed_new_revision_keeps_previous_revision_ready(self):
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            root = HuggingFaceModelDownloader().warm_cache(self.spec, _Reporter())
        old_revision = self.revision
        self.info.sha = "b" * 40
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=ConnectionError("interrupted")):
            with self.assertRaises(ConnectionError):
                HuggingFaceModelDownloader().warm_cache(self.spec, _Reporter())
        self.assertEqual((root / "refs/main").read_text(), old_revision)
        for filename, content in self.contents.items():
            self.assertEqual((root / "snapshots" / old_revision / filename).read_bytes(), content)

    def test_same_size_corrupt_file_is_repaired_without_redownloading_good_file(self):
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=self._stream):
            downloader = HuggingFaceModelDownloader()
            root = downloader.warm_cache(self.spec, _Reporter())
            (root / "snapshots" / self.revision / "model.onnx").write_bytes(b"x" * len(self.contents["model.onnx"]))
            self.calls.clear()
            downloader.warm_cache(self.spec, _Reporter())
        self.assertEqual(self.calls, [("model.onnx", 0)])

    def test_cancellation_keeps_partial_and_does_not_publish_revision(self):
        reporter = _Reporter()

        def interrupted(*, spec, url, headers, plan, progress):
            plan.resume_path.write_bytes(self.contents[plan.filename][:3])
            reporter.cancelled = True
            progress.update(3)

        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=interrupted):
            with self.assertRaises(HuggingFaceDownloadCancelled):
                HuggingFaceModelDownloader().warm_cache(self.spec, reporter)
        root = self.cache / "models--example--model"
        self.assertFalse((root / "refs/main").exists())
        self.assertTrue(any((root / "blobs").glob("*.incomplete")))

    def test_unknown_total_is_not_fake_percentage_and_cancel_checked_each_chunk(self):
        reporter = _Reporter()
        progress = _CancellableProgress(reporter=reporter, total=None, initial=5)
        progress.set_current_file("model.onnx", initial=5)
        progress.update(3)
        self.assertIsNone(reporter.events[-1][1])
        self.assertEqual(progress.counted_for_current_file, 8)
        reporter.cancelled = True
        with self.assertRaises(HuggingFaceDownloadCancelled):
            progress.update(1)

    def test_paths_cannot_escape_project_cache(self):
        for filename in ("../outside", "C:/outside", "sub\\outside", "/outside"):
            with self.subTest(filename=filename), self.assertRaises(ValueError):
                _safe_model_file(self.cache, filename)

    def test_flat_resume_directory_reparse_point_is_rejected_before_download(self):
        target = self.cache / "flat-model"
        partial = self.cache / ".flat-model.download/.incomplete"
        partial.mkdir(parents=True)
        real_lstat = Path.lstat

        def redirected(path, *arguments, **keywords):
            metadata = real_lstat(path, *arguments, **keywords)
            return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT) if path == partial else metadata

        spec = HuggingFaceDownloadSpec("example/model", target, ("config.json",), ())
        with patch.object(Path, "lstat", redirected), patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file") as stream:
            with self.assertRaisesRegex(ValueError, "重解析点"):
                HuggingFaceModelDownloader().download(spec, _Reporter())
            stream.assert_not_called()

    def test_download_plan_is_reusable_for_flat_model_layout(self):
        target = self.cache / "download"
        target.mkdir()
        path = target / "config.json"
        path.write_bytes(self.contents["config.json"])
        plan = _build_file_plan(self.files[0], temp_dir=target, resume_dir=target / ".incomplete")
        self.assertTrue(plan.already_complete)
        self.assertEqual(plan.target_path, path)

    def test_flat_model_download_pins_revision_and_repairs_same_size_corruption(self):
        target = self.cache / "flat-model"
        temporary = target.with_name(".flat-model.download")
        temporary.mkdir()
        (temporary / "config.json").write_bytes(self.contents["config.json"])
        (temporary / "model.onnx").write_bytes(b"x" * len(self.contents["model.onnx"]))
        spec = HuggingFaceDownloadSpec("example/model", target, ("config.json", "model.onnx"), ())
        revisions = []

        def stream(**arguments):
            revisions.append(arguments["spec"].revision)
            self._stream(**arguments)

        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader._stream_to_resume_file", side_effect=stream):
            result = HuggingFaceModelDownloader().download(spec, _Reporter())
        self.assertEqual(result, target)
        self.assertEqual(self.calls, [("model.onnx", 0)])
        self.assertEqual(revisions, [self.revision])
        self.assertEqual((target / "model.onnx").read_bytes(), self.contents["model.onnx"])

    def test_fallback_progress_adds_only_unaccounted_resumed_bytes(self):
        resume = self.cache / ".incomplete"
        resume.mkdir()
        plan = _build_file_plan(self.files[1], temp_dir=self.cache, resume_dir=resume)
        plan.resume_path.write_bytes(self.contents["model.onnx"][:5])
        reporter = _Reporter()
        progress = _CancellableProgress(reporter=reporter, total=len(self.contents["model.onnx"]), initial=5)
        progress.set_current_file("model.onnx", initial=5)

        def download(**arguments):
            target = Path(arguments["local_dir"]) / arguments["filename"]
            target.parent.mkdir(parents=True)
            target.write_bytes(self.contents[arguments["filename"]])
            return str(target)

        spec = HuggingFaceDownloadSpec("example/model", self.cache, (), (), revision=self.revision)
        with patch("huggingface_hub.hf_hub_download", side_effect=download):
            _fallback_download(spec=spec, plan=plan, progress=progress)
        self.assertEqual(progress.counted_for_current_file, len(self.contents["model.onnx"]))
        self.assertEqual(reporter.events[-1][1], 95.0)

    def test_disk_preflight_checks_remaining_bytes_plus_reserve(self):
        plan = _build_file_plan(self.files[1], temp_dir=self.cache, resume_dir=self.cache)
        with patch("backend.video_summary.infrastructure.asr.huggingface_model_downloader.shutil.disk_usage", return_value=SimpleNamespace(free=256 * 1024 * 1024)):
            with self.assertRaises(OSError):
                _check_download_space(self.cache, [plan])

    def test_directory_publish_restores_old_model_if_rename_fails(self):
        target = self.cache / "model"
        target.mkdir()
        (target / "old").write_bytes(b"old")
        temporary = self.cache / ".model.download"
        temporary.mkdir()
        (temporary / "new").write_bytes(b"new")
        real_replace = Path.replace

        def replace(path, destination):
            if path == temporary:
                raise OSError("simulated interrupted publish")
            return real_replace(path, destination)

        with patch.object(Path, "replace", new=replace):
            with self.assertRaises(OSError):
                _publish_model_directory(temporary, target)
        self.assertEqual((target / "old").read_bytes(), b"old")
        self.assertTrue((temporary / "new").exists())

    def test_model_paths_must_be_absolute_and_non_system_drive(self):
        with self.assertRaises(ValueError):
            _require_model_drive(Path("relative-model"))
        import os
        if os.name == "nt":
            with self.assertRaises(ValueError):
                _require_model_drive(Path("C:/models"))


if __name__ == "__main__":
    unittest.main()
