from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

from sqlalchemy import create_engine, event, select, text
from sqlalchemy.orm import sessionmaker

from backend.video_summary.infrastructure import media_tools
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.models import (
    Artifact, Base, ExternalMediaReference, Series, Video, Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "quality-tests" / "media-tools"
EXPECTED_FLAGS = getattr(media_tools.subprocess, "CREATE_NO_WINDOW", 0)


class MediaToolConsoleTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="spawn-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.calls = []

    def fake_run(self, command, **kwargs):
        self.calls.append(kwargs)
        target = Path(command[-1])
        if command[0] == "ffmpeg" and "-movflags" in command:
            target.write_bytes(b"mp4")
        return SimpleNamespace(returncode=0, stdout="12.5\n", stderr=b"")

    def fake_popen(self, command, **kwargs):
        self.calls.append(kwargs)
        Path(command[-1]).write_bytes(b"media")
        return SimpleNamespace(returncode=0, communicate=lambda: (b"", b""))

    def assert_hidden(self):
        self.assertTrue(self.calls)
        for kwargs in self.calls:
            self.assertIn("creationflags", kwargs)
            self.assertEqual(kwargs["creationflags"], EXPECTED_FLAGS)

    def test_probe_duration_hides_console(self):
        with patch.object(media_tools.subprocess, "run", side_effect=self.fake_run):
            duration = media_tools.FfmpegMediaProcessor().probe_duration(self.root / "video.mp4")
        self.assertEqual(duration, 12.5)
        self.assert_hidden()

    def test_extract_audio_hides_console(self):
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools.FfmpegMediaProcessor, "_has_audio_stream", return_value=True), \
                patch.object(media_tools.subprocess, "Popen", side_effect=self.fake_popen):
            output = processor.extract_audio(self.root / "video.mp4", self.root / "audio.wav")
        self.assertEqual(output, self.root / "audio.wav")
        self.assert_hidden()

    def test_extract_frame_hides_console(self):
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools, "_cached_has_video_stream", return_value=True), \
                patch.object(media_tools.subprocess, "Popen", side_effect=self.fake_popen):
            output = processor.extract_frame(self.root / "video.mp4", 3.5, self.root / "frame.jpg")
        self.assertEqual(output, self.root / "frame.jpg")
        self.assert_hidden()

    def test_browser_playback_preparation_hides_console(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools.FfmpegMediaProcessor, "needs_browser_playback_optimization",
                          return_value=True), \
                patch.object(media_tools.subprocess, "run", side_effect=self.fake_run):
            self.assertEqual(processor.ensure_browser_playable_mp4(video), video)
        self.assert_hidden()

    def test_non_h264_video_is_transcoded_for_safari(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools.FfmpegMediaProcessor, "needs_browser_playback_optimization",
                          return_value=False), \
                patch.object(media_tools, "_cached_video_codec", return_value="av1"), \
                patch.object(media_tools.subprocess, "run", side_effect=self.fake_run) as run:
            self.assertEqual(processor.ensure_browser_playable_mp4(video, allow_transcode=True), video)
        command = run.call_args.args[0]
        self.assertEqual(command[0], "ffmpeg")
        self.assertIn("libx264", command)
        self.assertIn("yuv420p", command)
        self.assertIn("0:a:0?", command)
        self.assertNotIn("copy", command)

    def test_h264_video_is_remuxed_without_reencoding(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools.FfmpegMediaProcessor, "needs_browser_playback_optimization",
                          return_value=True), \
                patch.object(media_tools, "_cached_video_codec", return_value="h264"), \
                patch.object(media_tools.subprocess, "run", side_effect=self.fake_run) as run:
            self.assertEqual(processor.ensure_browser_playable_mp4(video, allow_transcode=True), video)
        command = run.call_args.args[0]
        self.assertIn("copy", command)
        self.assertNotIn("libx264", command)

    def test_transcode_needed_when_video_codec_is_not_h264(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        processor = media_tools.FfmpegMediaProcessor()
        with patch.object(media_tools, "_is_browser_playable_mp4", return_value=True):
            for codec in ("av1", "hevc"):
                with self.subTest(codec=codec), patch.object(media_tools, "_cached_video_codec", return_value=codec):
                    self.assertTrue(processor.needs_browser_playback_transcode(video))
            with patch.object(media_tools, "_cached_video_codec", return_value="h264"):
                self.assertFalse(processor.needs_browser_playback_transcode(video))
            self.assertFalse(processor.needs_browser_playback_optimization(video))

    def test_import_preparation_remains_lossless_for_non_h264_video(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        with patch.object(media_tools.FfmpegMediaProcessor, "needs_browser_playback_optimization",
                          return_value=True), \
                patch.object(media_tools, "_cached_video_codec") as probe, \
                patch.object(media_tools.subprocess, "run", side_effect=self.fake_run) as run:
            media_tools.FfmpegMediaProcessor().ensure_browser_playable_mp4(video)
        probe.assert_not_called()
        self.assertIn("copy", run.call_args.args[0])
        self.assertNotIn("libx264", run.call_args.args[0])

    def test_playable_h264_is_unchanged(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")
        with patch.object(media_tools.FfmpegMediaProcessor, "needs_browser_playback_optimization",
                          return_value=False), \
                patch.object(media_tools, "_cached_video_codec", return_value="h264"), \
                patch.object(media_tools.subprocess, "run") as run:
            media_tools.FfmpegMediaProcessor().ensure_browser_playable_mp4(video, allow_transcode=True)
        run.assert_not_called()
        self.assertEqual(video.read_bytes(), b"original")

    def test_failed_transcode_keeps_input_and_removes_partial_output(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")

        def fail(command, **_kwargs):
            Path(command[-1]).write_bytes(b"partial")
            return SimpleNamespace(returncode=1, stderr=b"transcode failed")

        with patch.object(media_tools, "_cached_video_codec", return_value="av1"), \
                patch.object(media_tools.subprocess, "run", side_effect=fail), \
                self.assertLogs(media_tools.LOGGER, level="ERROR"), \
                self.assertRaises(media_tools.subprocess.CalledProcessError):
            media_tools.FfmpegMediaProcessor().ensure_browser_playable_mp4(video, allow_transcode=True)
        self.assertEqual(video.read_bytes(), b"original")
        self.assertEqual(list(self.root.iterdir()), [video])

    def test_codec_probe_is_cached_until_file_changes(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"av1")
        responses = [SimpleNamespace(returncode=0, stdout="av1\n"),
                     SimpleNamespace(returncode=0, stdout="h264\n")]
        with patch.object(media_tools.subprocess, "run", side_effect=responses) as run:
            self.assertEqual(media_tools._cached_video_codec(video), "av1")
            self.assertEqual(media_tools._cached_video_codec(video), "av1")
            self.assertEqual(run.call_count, 1)
            video.write_bytes(b"h264")
            self.assertEqual(media_tools._cached_video_codec(video), "h264")
            self.assertEqual(run.call_count, 2)

    def test_codec_probe_hides_console(self):
        video = self.root / "video.mp4"
        video.write_bytes(b"original")

        def fake_run(command, **kwargs):
            self.calls.append(kwargs)
            return SimpleNamespace(returncode=0, stdout="av1\n", stderr=b"")

        with patch.object(media_tools.subprocess, "run", side_effect=fake_run):
            codec = media_tools._cached_video_codec(video)
        self.assertEqual(codec, "av1")
        self.assert_hidden()

    def test_stream_probes_hide_console(self):
        with patch.object(media_tools.subprocess, "run", side_effect=self.fake_run):
            self.assertTrue(media_tools.FfmpegMediaProcessor._has_audio_stream(self.root / "video.mp4"))
            self.assertTrue(media_tools.FfmpegMediaProcessor._has_video_stream(self.root / "video.mp4"))
        self.assertEqual(len(self.calls), 2)
        self.assert_hidden()


class BrowserPreviewPersistenceTests(unittest.TestCase):
    """Real SQL and BlobStore with an offline media processor at the codec boundary."""

    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="preview-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.source_path = self.root / "source.mp4"
        self.source_path.write_bytes(b"front:av1")
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        with self.engine.begin() as connection:
            connection.execute(text("CREATE TABLE linked_series_metadata (series_id VARCHAR(26) PRIMARY KEY, payload JSON NOT NULL)"))
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", owner_scope_id="test", title="Workspace"))
            session.flush()
            session.add(Series(id="series", workspace_id="workspace", title="Series", position=0))
            session.flush()
            session.add(Video(id="video", series_id="series", title="Video", source_kind="video"))
            session.flush()
            session.add(ExternalMediaReference(video_id="video", source_path=str(self.source_path)))
        self.blobs = FileBlobStore(self.root / "blobs")
        self.media = Mock(spec=media_tools.FfmpegMediaProcessor)
        self.media.needs_browser_playback_optimization.side_effect = lambda path: path.read_bytes().startswith(b"tail:")
        self.media.needs_browser_playback_transcode.side_effect = lambda path: path.read_bytes().endswith((b":av1", b":hevc"))

        def prepare(path, *, allow_transcode=False):
            codec = b"h264" if allow_transcode else path.read_bytes().split(b":")[-1]
            path.write_bytes(b"front:" + codec)
            return path

        self.media.ensure_browser_playable_mp4.side_effect = prepare
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs,
            cache_root=self.root / "cache", workspace_id="workspace", media_processor=self.media)

    def seed_legacy_preview(self):
        with self.source_path.open("rb") as stream:
            staged = self.blobs.put_staging(job_id="legacy", source=stream, content_type="video/mp4")
        reference = self.blobs.commit(staged, object_key="artifacts/video/browser_preview/preview.mp4")
        with self.sessions.begin() as session:
            session.add(Artifact(id="legacy", workspace_id="workspace", video_id="video", kind="browser_preview",
                blob_key=reference.key, sha256=reference.sha256, byte_size=reference.byte_size,
                media_type=reference.content_type, created_at=datetime.now() - timedelta(days=1)))
        return reference

    def test_faststart_av1_source_gets_derived_h264_preview(self):
        result = self.workspace.get_video_preview_source("series", "video")
        self.assertNotEqual(result.source_path, self.source_path)
        self.assertEqual(result.source_path.read_bytes(), b"front:h264")
        self.assertEqual(self.source_path.read_bytes(), b"front:av1")
        self.assertTrue(self.media.ensure_browser_playable_mp4.call_args.kwargs["allow_transcode"])
        self.assertEqual(self.workspace.get_video_preview_source("series", "video").source_path, result.source_path)
        self.assertEqual(self.media.ensure_browser_playable_mp4.call_count, 1)

    def test_legacy_av1_preview_is_upgraded_and_reused_without_overwriting_old_blob(self):
        legacy = self.seed_legacy_preview()
        result = self.workspace.get_video_preview_source("series", "video")
        self.assertEqual(result.source_path.read_bytes(), b"front:h264")
        self.assertEqual(self.source_path.read_bytes(), b"front:av1")
        self.assertEqual(self.blobs.read_path(legacy).read_bytes(), b"front:av1")
        self.assertEqual(self.workspace.get_video_preview_source("series", "video").source_path, result.source_path)
        self.assertEqual(self.media.ensure_browser_playable_mp4.call_count, 1)

    def test_failed_upgrade_preserves_legacy_preview_and_source(self):
        legacy = self.seed_legacy_preview()
        self.media.ensure_browser_playable_mp4.side_effect = RuntimeError("transcode failed")
        with self.assertRaisesRegex(RuntimeError, "transcode failed"):
            self.workspace.get_video_preview_source("series", "video")
        self.assertEqual(self.blobs.read_path(legacy).read_bytes(), b"front:av1")
        self.assertEqual(self.source_path.read_bytes(), b"front:av1")
        self.assertEqual(list((self.root / "cache" / "preview-staging" / "video").iterdir()), [])
        with self.sessions() as session:
            self.assertEqual(len(session.scalars(select(Artifact)).all()), 1)

    def test_repeated_preview_publish_reuses_blob_and_artifact(self):
        first = self.workspace._create_browser_preview("video", self.source_path, allow_transcode=True)
        second = self.workspace._create_browser_preview("video", self.source_path, allow_transcode=True)
        self.assertEqual(first, second)
        with self.sessions() as session:
            self.assertEqual(len(session.scalars(select(Artifact)).all()), 1)

    def test_copy_import_only_remuxes_non_h264_media(self):
        self.source_path.write_bytes(b"tail:av1")
        self.workspace._import_paths("series", [self.source_path], storage_mode="copy")
        with self.sessions() as session:
            video_id = session.scalar(select(Video.id).where(Video.external_source_id.is_not(None)))
        imported = self.workspace.get_video_source("series", video_id)
        self.assertEqual(imported.source_path.read_bytes(), b"front:av1")
        self.assertEqual(self.source_path.read_bytes(), b"tail:av1")
        self.assertFalse(self.media.ensure_browser_playable_mp4.call_args.kwargs["allow_transcode"])
        preview = self.workspace.get_video_preview_source("series", video_id)
        self.assertEqual(preview.source_path.read_bytes(), b"front:h264")
        self.assertNotEqual(preview.source_path, imported.source_path)
        self.assertEqual(imported.source_path.read_bytes(), b"front:av1")
        self.assertEqual(self.source_path.read_bytes(), b"tail:av1")
        self.assertTrue(self.media.ensure_browser_playable_mp4.call_args.kwargs["allow_transcode"])

    def test_hardlink_import_preview_does_not_mutate_source(self):
        self.workspace._import_paths("series", [self.source_path], storage_mode="hardlink")
        with self.sessions() as session:
            video_id = session.scalar(select(Video.id).where(Video.external_source_id.is_not(None)))
        imported = self.workspace.get_video_source("series", video_id)
        self.assertTrue(imported.source_path.samefile(self.source_path))
        preview = self.workspace.get_video_preview_source("series", video_id)
        self.assertEqual(preview.source_path.read_bytes(), b"front:h264")
        self.assertFalse(preview.source_path.samefile(self.source_path))
        self.assertEqual(imported.source_path.read_bytes(), b"front:av1")
        self.assertEqual(self.source_path.read_bytes(), b"front:av1")

    def test_import_preview_remains_lossless_until_requested(self):
        self.source_path.write_bytes(b"tail:av1")
        self.workspace._prepare_browser_preview("video", self.source_path)
        self.assertFalse(self.media.ensure_browser_playable_mp4.call_args.kwargs["allow_transcode"])
        result = self.workspace.get_video_preview_source("series", "video")
        self.assertEqual(result.source_path.read_bytes(), b"front:h264")
        self.assertEqual(self.source_path.read_bytes(), b"tail:av1")

    def test_h264_source_is_returned_without_derived_copy(self):
        self.source_path.write_bytes(b"front:h264")
        result = self.workspace.get_video_preview_source("series", "video")
        self.assertEqual(result.source_path, self.source_path)
        self.media.ensure_browser_playable_mp4.assert_not_called()


if __name__ == "__main__":
    unittest.main()
