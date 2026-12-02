from pathlib import Path
from types import SimpleNamespace
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from backend.video_summary.infrastructure import subtitle_transcripts
from backend.video_summary.infrastructure.asr import aliyun_bailian_transcriber
from backend.video_summary.infrastructure.persistence import linked_cover_sync


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "quality-tests" / "console-flags"
EXPECTED_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class SubprocessConsoleFlagTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="spawn-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.calls = []

    def fake_popen(self, command, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(returncode=0, communicate=lambda: ("out", ""))

    def fake_run(self, command, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    def assert_hidden(self):
        self.assertTrue(self.calls)
        for kwargs in self.calls:
            self.assertIn("creationflags", kwargs)
            self.assertEqual(kwargs["creationflags"], EXPECTED_FLAGS)

    def test_subtitle_subprocess_hides_console(self):
        with patch.object(subtitle_transcripts.subprocess, "Popen", side_effect=self.fake_popen):
            completed = subtitle_transcripts._run_subprocess(["ffmpeg", "-version"])
        self.assertEqual(completed.returncode, 0)
        self.assert_hidden()

    def test_cover_download_ffmpeg_hides_console(self):
        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *exc_info):
                return False

            def read(self, limit):
                return b"jpeg-data"

        target = self.root / "cover.jpg"
        with patch.object(linked_cover_sync.urllib.request, "urlopen", return_value=Response()), \
                patch.object(linked_cover_sync.subprocess, "run", side_effect=self.fake_run):
            linked_cover_sync.download_cover("https://example.invalid/cover.jpg", target)
        self.assert_hidden()

    def test_aliyun_audio_compression_hides_console(self):
        with patch.object(aliyun_bailian_transcriber.subprocess, "run", side_effect=self.fake_run):
            target = aliyun_bailian_transcriber._compress_for_upload(
                self.root / "audio.wav", self.root)
        self.assertEqual(target, self.root / "audio.opus")
        self.assert_hidden()


if __name__ == "__main__":
    unittest.main()
