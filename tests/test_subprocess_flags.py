import os
import ast
from pathlib import Path
from types import SimpleNamespace
import subprocess
import unittest
from unittest.mock import patch

from backend.shared import subprocess_flags
from backend.video_summary.infrastructure import runtime_capabilities


class SubprocessFlagTests(unittest.TestCase):
    def test_no_window_flags_matches_platform_constant(self):
        self.assertEqual(
            subprocess_flags.no_window_flags(),
            getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if os.name == "nt":
            self.assertGreater(subprocess_flags.no_window_flags(), 0)

    def test_background_process_flags_combine_platform_constants(self):
        expected = (
            getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )
        self.assertEqual(subprocess_flags.background_process_flags(), expected)


class RuntimeCapabilitySpawnTests(unittest.TestCase):
    def test_nvidia_probe_hides_console(self):
        with patch.object(runtime_capabilities.subprocess, "run") as run:
            run.return_value = SimpleNamespace(returncode=0, stdout="NVIDIA-SMI")
            self.assertTrue(runtime_capabilities._is_nvidia_cuda_available())
        self.assertEqual(run.call_args.kwargs["creationflags"], subprocess_flags.no_window_flags())

    def test_amd_probe_hides_console(self):
        with patch.object(runtime_capabilities.subprocess, "run") as run:
            run.return_value = SimpleNamespace(returncode=0, stdout="AMD Radeon")
            self.assertTrue(runtime_capabilities._has_amd_display_adapter())
        self.assertEqual(run.call_args.kwargs["creationflags"], subprocess_flags.no_window_flags())


class SpawnAuditTests(unittest.TestCase):
    def test_backend_subprocess_calls_pass_creationflags(self):
        root = Path(__file__).resolve().parents[1] / "src" / "backend"
        missing = []
        for path in root.rglob("*.py"):
            try:
                tree = ast.parse(path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, SyntaxError):
                continue
            for node in ast.walk(tree):
                if not isinstance(node, ast.Call):
                    continue
                function = node.func
                if not (isinstance(function, ast.Attribute)
                        and isinstance(function.value, ast.Name)
                        and function.value.id == "subprocess"
                        and function.attr in {"run", "Popen", "call", "check_output"}):
                    continue
                if not any(keyword.arg == "creationflags" for keyword in node.keywords):
                    missing.append(f"{path.relative_to(root.parent.parent)}:{node.lineno}")
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
