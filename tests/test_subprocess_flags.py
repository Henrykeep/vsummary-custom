import os
import ast
from pathlib import Path
from types import SimpleNamespace
import subprocess
import unittest
from unittest.mock import patch

from backend.shared import subprocess_flags
from backend.video_summary.infrastructure import runtime_capabilities


SPAWN_FUNCS = {"run", "Popen", "call", "check_call", "check_output"}
SHELL_FUNCS = {"system", "popen"}


def _spawn_violations(source, filename="<test>"):
    tree = ast.parse(source)
    subprocess_names = {"subprocess"}
    os_names = {"os"}
    spawn_aliases = {}
    shell_aliases = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "subprocess":
                    subprocess_names.add(alias.asname or alias.name)
                elif alias.name == "os":
                    os_names.add(alias.asname or alias.name)
        elif isinstance(node, ast.ImportFrom):
            for alias in node.names:
                local = alias.asname or alias.name
                if node.module == "subprocess" and alias.name in SPAWN_FUNCS:
                    spawn_aliases[local] = alias.name
                elif node.module == "os" and alias.name in SHELL_FUNCS:
                    shell_aliases[local] = alias.name

    violations = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        function = node.func
        spawn_call = False
        shell_call = False
        if isinstance(function, ast.Attribute) and isinstance(function.value, ast.Name):
            owner = function.value.id
            if owner in subprocess_names and function.attr in SPAWN_FUNCS:
                spawn_call = True
            elif owner in os_names and function.attr in SHELL_FUNCS:
                shell_call = True
        elif isinstance(function, ast.Name):
            spawn_call = function.id in spawn_aliases
            shell_call = function.id in shell_aliases
        if not (spawn_call or shell_call):
            continue
        has_flags = any(keyword.arg == "creationflags" for keyword in node.keywords)
        if shell_call or not has_flags:
            violations.append(f"{filename}:{node.lineno}")
    return violations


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
    def test_audit_detects_aliases_and_shell_calls(self):
        source = """
import subprocess as sp
from subprocess import Popen, check_call
import os as operating_system
sp.run(["tool"])
Popen(["tool"])
check_call(["tool"])
operating_system.system("tool")
operating_system.popen("tool")
"""
        self.assertEqual(
            _spawn_violations(source),
            ["<test>:5", "<test>:6", "<test>:7", "<test>:8", "<test>:9"],
        )

    def test_audit_accepts_calls_with_creationflags(self):
        source = """
import subprocess
from subprocess import Popen as start
subprocess.run(["tool"], creationflags=1)
start(["tool"], creationflags=1)
"""
        self.assertEqual(_spawn_violations(source), [])

    def test_backend_subprocess_calls_pass_creationflags(self):
        root = Path(__file__).resolve().parents[1] / "src" / "backend"
        missing = []
        for path in root.rglob("*.py"):
            try:
                source = path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError, SyntaxError):
                continue
            try:
                missing.extend(_spawn_violations(source, str(path.relative_to(root.parent.parent))))
            except SyntaxError:
                continue
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
