from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

from backend.video_summary.infrastructure import media_tools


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

    def test_stream_probes_hide_console(self):
        with patch.object(media_tools.subprocess, "run", side_effect=self.fake_run):
            self.assertTrue(media_tools.FfmpegMediaProcessor._has_audio_stream(self.root / "video.mp4"))
            self.assertTrue(media_tools.FfmpegMediaProcessor._has_video_stream(self.root / "video.mp4"))
        self.assertEqual(len(self.calls), 2)
        self.assert_hidden()


if __name__ == "__main__":
    unittest.main()
