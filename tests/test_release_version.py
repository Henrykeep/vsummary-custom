import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from tools import release_version
from updater import update as updater_update


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "quality-tests" / "release-version"


class ReleaseVersionToolTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="state-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "updater").mkdir()

    def write_state(self, version, installed_version=None):
        (self.root / "VERSION").write_text(version, encoding="utf-8")
        if installed_version is not None:
            payload = {"variant": "cpu", "app_version": installed_version}
            (self.root / "updater" / "installed.json").write_text(
                json.dumps(payload, indent=2), encoding="utf-8")

    def installed_payload(self):
        return json.loads((self.root / "updater" / "installed.json").read_text(encoding="utf-8"))

    def test_parser_round_trips_supported_versions(self):
        for value in ("v0.6.0", "v1.2.3.4", "v1.2.3-alpha", "v1.2.3-alpha.2",
                      "v1.2.3-beta.1", "v1.2.3-rc.2", "v1.2.3-hotfix.1"):
            self.assertEqual(release_version.parse_release_version(value).text(), value)

    def test_ordering_matches_runtime_updater(self):
        versions = ("v0.6.0", "v1.2.3.4", "v1.2.3-alpha", "v1.2.3-alpha.2",
                    "v1.2.3-beta.1", "v1.2.3-rc.1", "v1.2.3", "v1.2.3-hotfix.1")
        for left in versions:
            for right in versions:
                expected = updater_update._compare_release_versions(left, right)
                self.assertEqual(release_version.compare_release_versions(left, right), expected,
                                 f"{left} vs {right}")

    def test_invalid_versions_match_runtime_updater_rejection(self):
        for value in ("0.6.0", "v1.2", "v1.2.3.0", "v01.2.3", "v1.2.3-gamma.1", "v1.2.3 "):
            with self.assertRaises(RuntimeError):
                updater_update._parse_release_version(value)
            with self.assertRaises(release_version.VersionError):
                release_version.parse_release_version(value)

    def test_check_accepts_consistent_state(self):
        self.write_state("v0.6.0", "v0.6.0")
        report = release_version.check_version(self.root)
        self.assertTrue(report.ok, report.problems)
        self.assertEqual(report.version, "v0.6.0")
        self.assertEqual(report.installed_app_version, "v0.6.0")

    def test_repository_version_state_is_consistent(self):
        report = release_version.check_version(TEST_ROOT.parents[2])
        self.assertTrue(report.ok, report.problems)

    def test_check_allows_source_checkout_without_installed_state(self):
        self.write_state("v0.6.0")
        report = release_version.check_version(self.root)
        self.assertTrue(report.ok, report.problems)
        self.assertIsNone(report.installed_app_version)
        self.assertEqual(report.notes, ())

    def test_check_notes_installed_state_without_app_version(self):
        self.write_state("v0.6.0")
        (self.root / "updater" / "installed.json").write_text(
            json.dumps({"variant": "cpu"}), encoding="utf-8")
        report = release_version.check_version(self.root)
        self.assertTrue(report.ok, report.problems)
        self.assertIsNone(report.installed_app_version)
        self.assertEqual(report.notes,
                         ("updater/installed.json has no app_version; the next bump will add it.",))

    def test_check_reports_mismatch_and_invalid_grammar(self):
        self.write_state("v0.6.0", "v0.6.1")
        report = release_version.check_version(self.root)
        self.assertFalse(report.ok)
        self.assertTrue(any("disagree" in problem for problem in report.problems))

        self.write_state("0.6", "0.6")
        report = release_version.check_version(self.root)
        self.assertFalse(report.ok)
        self.assertTrue(any("VERSION:" in problem for problem in report.problems))

    def test_check_reports_invalid_installed_json(self):
        (self.root / "VERSION").write_text("v0.6.0", encoding="utf-8")
        (self.root / "updater" / "installed.json").write_text("{", encoding="utf-8")
        report = release_version.check_version(self.root)
        self.assertFalse(report.ok)
        self.assertTrue(any("not valid JSON" in problem for problem in report.problems))

    def test_bump_patch_updates_version_and_installed_state(self):
        self.write_state("v0.6.0", "v0.6.0")
        result = release_version.bump_version(self.root, "patch")
        self.assertEqual((result.previous, result.current), ("v0.6.0", "v0.6.1"))
        self.assertTrue(result.installed_updated)
        self.assertEqual((self.root / "VERSION").read_text(encoding="utf-8").strip(), "v0.6.1")
        self.assertEqual(self.installed_payload(), {"variant": "cpu", "app_version": "v0.6.1"})
        self.assertTrue(release_version.check_version(self.root).ok)

    def test_bump_fills_missing_installed_app_version(self):
        self.write_state("v0.6.0")
        (self.root / "updater" / "installed.json").write_text(
            json.dumps({"variant": "cpu"}), encoding="utf-8")
        result = release_version.bump_version(self.root, "patch")
        self.assertTrue(result.installed_updated)
        self.assertEqual(self.installed_payload(), {"variant": "cpu", "app_version": "v0.6.1"})

    def test_bump_resets_lower_parts_and_clears_prerelease(self):
        cases = (
            ("v1.2.3.4", "minor", "v1.3.0"),
            ("v1.2.3-rc.2", "major", "v2.0.0"),
            ("v1.2.3-rc.2", "patch", "v1.2.4"),
            ("v1.2.3", "hotfix", "v1.2.3.1"),
            ("v1.2.3.1", "hotfix", "v1.2.3.2"),
        )
        for previous, part, expected in cases:
            with self.subTest(previous=previous, part=part):
                self.write_state(previous, previous)
                result = release_version.bump_version(self.root, part)
                self.assertEqual(result.current, expected)
                self.assertEqual(self.installed_payload()["app_version"], expected)

    def test_bump_refuses_inconsistent_state_and_leaves_files_untouched(self):
        self.write_state("v0.6.0", "v0.6.1")
        before = (self.root / "VERSION").read_text(encoding="utf-8")
        with self.assertRaises(release_version.VersionError):
            release_version.bump_version(self.root, "patch")
        self.assertEqual((self.root / "VERSION").read_text(encoding="utf-8"), before)
        self.assertEqual(self.installed_payload()["app_version"], "v0.6.1")

    def test_bump_dry_run_writes_nothing(self):
        self.write_state("v0.6.0", "v0.6.0")
        result = release_version.bump_version(self.root, "patch", dry_run=True)
        self.assertTrue(result.dry_run)
        self.assertFalse(result.installed_updated)
        self.assertEqual((self.root / "VERSION").read_text(encoding="utf-8").strip(), "v0.6.0")
        self.assertEqual(self.installed_payload()["app_version"], "v0.6.0")

    def test_cli_check_reports_status_and_exit_code(self):
        self.write_state("v0.6.0", "v0.6.0")
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = release_version.main(["--root", str(self.root), "check"])
        self.assertEqual(code, 0)
        self.assertIn("status: ok", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")

        self.write_state("v0.6.0", "v0.6.1")
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = release_version.main(["--root", str(self.root), "check"])
        self.assertEqual(code, 1)
        self.assertIn("status: invalid", stdout.getvalue())
        self.assertIn("disagree", stderr.getvalue())

    def test_cli_check_prints_missing_app_version_note(self):
        self.write_state("v0.6.0")
        (self.root / "updater" / "installed.json").write_text(
            json.dumps({"variant": "cpu"}), encoding="utf-8")
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = release_version.main(["--root", str(self.root), "check"])
        self.assertEqual(code, 0)
        self.assertIn("note: updater/installed.json has no app_version", stdout.getvalue())
        self.assertEqual(stderr.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
