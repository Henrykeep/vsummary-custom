from contextlib import nullcontext
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from filelock import Timeout

from backend.bilibili.ytdlp_bilibili import BilibiliDownloader, DownloadCancelled, _extract_info, _extract_view_info, _wait_bilibili_request
from backend.shared.request_pacing import RequestPacer
from backend.shared.ytdlp import RiskControlError


class FakeClock:
    def __init__(self):
        self.now = 100.0

    def time(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class RequestCooldownTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state_path = Path(directory.name) / "bilibili.json"
        self.clock = FakeClock()
        clock_patch = patch("backend.shared.request_pacing.time", self.clock)
        clock_patch.start()
        self.addCleanup(clock_patch.stop)

    def test_cooldown_is_shared_by_instances_even_when_interval_is_zero(self):
        first = RequestPacer(interval_seconds=0, state_path=self.state_path)
        second = RequestPacer(interval_seconds=0, state_path=self.state_path)
        first.wait()
        first.defer(60)
        waiting = Mock()
        second.wait(on_wait=waiting)
        state = json.loads(self.state_path.read_text())
        self.assertGreaterEqual(state["started_at"], 160)
        self.assertEqual(state["cooldown_until"], 160)
        self.assertGreater(waiting.call_count, 1)

    def test_old_interval_only_state_remains_compatible(self):
        self.state_path.write_text(json.dumps({"started_at": 100}))
        pacer = RequestPacer(interval_seconds=2, state_path=self.state_path)
        pacer.wait()
        self.assertGreaterEqual(self.clock.now, 102)
        self.assertEqual(set(json.loads(self.state_path.read_text())), {"started_at"})

    def test_wait_releases_lock_and_observes_a_new_longer_cooldown(self):
        pacer = RequestPacer(interval_seconds=1, state_path=self.state_path)
        other = RequestPacer(interval_seconds=1, state_path=self.state_path)
        pacer.defer(10)
        extended = False

        def extend(_remaining):
            nonlocal extended
            if not extended:
                extended = True
                other.defer(60)

        pacer.wait(on_wait=extend)
        self.assertGreaterEqual(self.clock.now, 160)
        self.assertEqual(json.loads(self.state_path.read_text())["cooldown_until"], 160)

    def test_new_shorter_cooldown_never_shortens_existing_deadline(self):
        pacer = RequestPacer(interval_seconds=0, state_path=self.state_path)
        pacer.defer(60)
        self.clock.now = 105
        pacer.defer(5)
        self.assertEqual(json.loads(self.state_path.read_text())["cooldown_until"], 160)

    def test_cancelled_wait_never_marks_a_request_as_started(self):
        pacer = RequestPacer(interval_seconds=0, state_path=self.state_path)
        pacer.wait()
        pacer.defer(60)

        def cancel():
            if self.clock.now > 100.2:
                raise DownloadCancelled("cancelled while waiting")

        with self.assertRaises(DownloadCancelled):
            pacer.wait(cancel)
        self.assertEqual(json.loads(self.state_path.read_text())["started_at"], 100)
        self.assertLess(self.clock.now, 101)

    def test_cancelled_file_lock_wait_is_interruptible(self):
        pacer = RequestPacer(interval_seconds=1, state_path=self.state_path)
        lock = Mock()
        lock.acquire.side_effect = Timeout(str(self.state_path))
        pacer._lock = lock
        cancellation = Mock(side_effect=[None, DownloadCancelled("cancelled acquiring lock")])
        with self.assertRaises(DownloadCancelled):
            pacer.wait(cancellation)
        lock.acquire.assert_called_once()
        lock.release.assert_not_called()
        self.assertFalse(self.state_path.exists())

    def test_invalid_state_fails_before_starting_and_is_not_overwritten(self):
        for raw in ('{', '[]', '{"started_at":true}', '{"cooldown_until":NaN}', '{"started_at":-1}'):
            with self.subTest(raw=raw):
                self.state_path.write_text(raw)
                pacer = RequestPacer(interval_seconds=0, state_path=self.state_path)
                with self.assertRaises(ValueError):
                    pacer.wait()
                self.assertEqual(self.state_path.read_text(), raw)

    def test_cooldown_validation_never_creates_a_deadline(self):
        pacer = RequestPacer(interval_seconds=0, state_path=self.state_path)
        for seconds in (-1, float("inf"), float("nan"), True):
            with self.subTest(seconds=seconds), self.assertRaises(ValueError):
                pacer.defer(seconds)
        self.assertFalse(self.state_path.exists())

    def test_download_progress_reports_cooldown_without_claiming_percentage(self):
        pacer = RequestPacer(interval_seconds=0, state_path=self.state_path)
        pacer.defer(12)
        reporter = Mock()
        _wait_bilibili_request(pacer, reporter)
        self.assertTrue(reporter.update.called)
        self.assertLessEqual(reporter.update.call_count, 4)
        for call in reporter.update.call_args_list:
            self.assertEqual(call.args[:2], ("download", None))
            self.assertIn("冷却", call.args[2])
            self.assertIn("可取消", call.args[2])


class BilibiliCooldownIntegrationTests(unittest.TestCase):
    def test_independent_python_process_waits_for_persisted_cooldown(self):
        with tempfile.TemporaryDirectory() as directory:
            state_path = Path(directory) / "request-pacing.json"
            pacer = RequestPacer(interval_seconds=0, state_path=state_path)
            pacer.defer(0.5)
            deadline = json.loads(state_path.read_text())["cooldown_until"]
            program = """
import json
from pathlib import Path
import sys
from backend.shared.request_pacing import RequestPacer
state_path = Path(sys.argv[1])
RequestPacer(interval_seconds=0, state_path=state_path).wait()
print(json.loads(state_path.read_text())["started_at"])
"""
            process = subprocess.run([sys.executable, "-B", "-c", program, str(state_path)],
                capture_output=True, text=True, timeout=15, check=True)
            self.assertGreaterEqual(float(process.stdout.strip()), deadline)
            self.assertEqual(json.loads(state_path.read_text())["cooldown_until"], deadline)

    def test_download_risk_sets_shared_cooldown_before_releasing_the_slot(self):
        with tempfile.TemporaryDirectory() as directory:
            pacer = Mock()
            downloader = BilibiliDownloader(request_pacer=pacer)
            reporter = Mock()
            risk = RiskControlError("risk")
            with patch("backend.bilibili.ytdlp_bilibili._bilibili_download_slot", return_value=nullcontext()), \
                    patch("backend.bilibili.ytdlp_bilibili.temporary_cookie_file", return_value=nullcontext(None)), \
                    patch.object(downloader, "_download_formats", side_effect=risk):
                with self.assertRaises(RiskControlError):
                    downloader.download("BV1example", 1, Path(directory), reporter)
            pacer.defer.assert_called_once_with(60)
            reporter.failed.assert_called_once()

    def test_metadata_risk_and_downloader_share_the_existing_pacer(self):
        pacer = Mock(interval_seconds=1)
        provider = Mock()
        provider.extract_info.side_effect = RuntimeError("HTTP Error 412 secret-token")
        with patch("yt_dlp.YoutubeDL", return_value=nullcontext(provider)), \
                patch("backend.bilibili.ytdlp_bilibili.temporary_cookie_file", return_value=nullcontext(None)):
            with self.assertRaises(RiskControlError) as caught:
                _extract_info("https://www.bilibili.com/video/BV1example", request_pacer=pacer, selected_cookie="")
        self.assertNotIn("secret-token", str(caught.exception))
        pacer.wait.assert_called_once()
        pacer.defer.assert_called_once_with(60)

    def test_view_api_412_is_classified_and_opens_shared_cooldown(self):
        pacer = Mock(interval_seconds=1)
        response = Mock(status_code=412)
        with patch("backend.bilibili.ytdlp_bilibili.httpx.get", return_value=response):
            with self.assertRaises(RiskControlError):
                _extract_view_info("BV1example", request_pacer=pacer, selected_cookie="")
        response.json.assert_not_called()
        pacer.wait.assert_called_once()
        pacer.defer.assert_called_once_with(60)

    def test_unrelated_error_does_not_trigger_platform_cooldown(self):
        pacer = Mock(interval_seconds=1)
        response = Mock(status_code=503)
        response.raise_for_status.side_effect = RuntimeError("unavailable")
        with patch("backend.bilibili.ytdlp_bilibili.httpx.get", return_value=response), self.assertRaises(RuntimeError):
            _extract_view_info("BV1example", request_pacer=pacer, selected_cookie="")
        pacer.defer.assert_not_called()


if __name__ == "__main__":
    unittest.main()
