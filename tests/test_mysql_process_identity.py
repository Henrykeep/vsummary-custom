from contextlib import ExitStack
import copy
from datetime import datetime, timezone
from pathlib import Path
import unittest
from unittest.mock import patch

from tools import workspace_backup as backup


class MySqlProcessIdentityTests(unittest.TestCase):
    """Exercise ownership with synthetic dictionaries and forbid external effects."""

    def setUp(self):
        self.app = Path("D:/offline-fixtures/vsummary")
        self.data = self.app / ".vsummary"
        executable = str(self.app / "runtime/mysql/bin/mysqld.exe")
        command = (
            f'"{executable}" --standalone --datadir="{self.data / "mysql/data"}" '
            "--port=63234 --bind-address=127.0.0.1"
        )
        self.launcher = {
            "ProcessId": 39396,
            "ParentProcessId": 14688,
            "Name": "mysqld.exe",
            "ExecutablePath": executable,
            "CommandLine": command,
            "CreationDate": "2026-11-22T03:04:05.000000+00:00",
        }
        self.worker = {
            **self.launcher,
            "ProcessId": 39656,
            "ParentProcessId": self.launcher["ProcessId"],
            "CreationDate": "2026-11-22T03:04:05.000500+00:00",
        }
        effects = ExitStack()
        self.addCleanup(effects.close)
        effects.enter_context(patch.object(backup.os, "getpid", return_value=90000))
        for name in (
            "scan_processes", "_port_open", "create_database_engine", "_protect",
            "_unprotect", "load_local_mysql_password", "ManagedLocalMySql",
        ):
            effects.enter_context(patch.object(backup, name, side_effect=AssertionError(f"Offline test called {name}")))
        effects.enter_context(patch.object(backup.subprocess, "run", side_effect=AssertionError("Offline test launched a process")))
        effects.enter_context(patch.object(backup.socket, "socket", side_effect=AssertionError("Offline test opened a socket")))

    def pair(self):
        return [copy.deepcopy(self.launcher), copy.deepcopy(self.worker)]

    def assert_all_candidates_retained(self, processes):
        self.assertEqual(
            backup.source_processes(processes, self.app, self.data),
            ([], [process["ProcessId"] for process in processes]),
        )

    def test_identical_direct_launcher_worker_pair_returns_worker(self):
        self.assertEqual(backup.source_processes(self.pair(), self.app, self.data), ([], [39656]))

    def test_pair_is_identified_independently_of_snapshot_order(self):
        self.assertEqual(backup.source_processes(list(reversed(self.pair())), self.app, self.data), ([], [39656]))

    def test_equal_reliable_creation_times_are_allowed(self):
        processes = self.pair()
        processes[1]["CreationDate"] = processes[0]["CreationDate"]
        self.assertEqual(backup.source_processes(processes, self.app, self.data), ([], [39656]))

    def test_powershell_round_trip_utc_timestamps_are_supported(self):
        processes = self.pair()
        processes[0]["CreationDate"] = "2026-11-22T03:04:05.0000000Z"
        processes[1]["CreationDate"] = "2026-11-22T03:04:05.0005000Z"
        self.assertEqual(backup.source_processes(processes, self.app, self.data), ([], [39656]))

    def test_creation_times_are_compared_as_instants_across_offsets(self):
        processes = self.pair()
        processes[0]["CreationDate"] = "2026-11-22T12:00:00.000000+08:00"
        processes[1]["CreationDate"] = "2026-11-22T04:00:00.000500+00:00"
        self.assertEqual(backup.source_processes(processes, self.app, self.data), ([], [39656]))
        processes[1]["CreationDate"] = "2026-11-22T03:59:59.999999+00:00"
        self.assert_all_candidates_retained(processes)

    def test_mysql_process_name_comparison_is_case_insensitive(self):
        processes = self.pair()
        processes[0]["Name"] = "MYSQLD.EXE"
        processes[1]["Name"] = "MySqlD.ExE"
        self.assertEqual(backup.source_processes(processes, self.app, self.data), ([], [39656]))

    def test_application_detection_remains_active_when_pair_is_collapsed(self):
        application = {
            "ProcessId": 37556,
            "ParentProcessId": 14688,
            "Name": "python.exe",
            "ExecutablePath": str(self.app / "runtime/python.exe"),
            "CommandLine": "python -m backend.api.http.server --port 4173",
        }
        self.assertEqual(backup.source_processes([application, *self.pair()], self.app, self.data), ([37556], [39656]))

    def test_a_single_candidate_is_not_discarded(self):
        for process in self.pair():
            with self.subTest(pid=process["ProcessId"]):
                self.assert_all_candidates_retained([process])

    def test_unrelated_identical_mysql_processes_remain_ambiguous(self):
        processes = self.pair()
        processes[1]["ParentProcessId"] = 15555
        self.assert_all_candidates_retained(processes)

    def test_two_siblings_remain_ambiguous(self):
        processes = self.pair()
        processes[1]["ParentProcessId"] = processes[0]["ParentProcessId"]
        self.assert_all_candidates_retained(processes)

    def test_two_process_parent_cycle_remains_ambiguous(self):
        processes = self.pair()
        processes[0]["ParentProcessId"] = processes[1]["ProcessId"]
        self.assert_all_candidates_retained(processes)

    def test_self_parent_reference_remains_ambiguous(self):
        for index in (0, 1):
            with self.subTest(index=index):
                processes = self.pair()
                processes[index]["ParentProcessId"] = processes[index]["ProcessId"]
                self.assert_all_candidates_retained(processes)

    def test_three_level_mysql_tree_is_not_collapsed(self):
        processes = self.pair()
        processes.append({
            **self.worker,
            "ProcessId": 40500,
            "ParentProcessId": self.worker["ProcessId"],
            "CreationDate": "2026-11-22T03:04:05.001000+00:00",
        })
        self.assert_all_candidates_retained(processes)

    def test_launcher_with_two_workers_is_not_collapsed(self):
        processes = self.pair()
        processes.append({**self.worker, "ProcessId": 40500})
        self.assert_all_candidates_retained(processes)

    def test_extra_unrelated_source_mysql_process_prevents_collapse(self):
        processes = self.pair()
        processes.append({**self.launcher, "ProcessId": 40500, "ParentProcessId": 15555})
        self.assert_all_candidates_retained(processes)

    def test_duplicate_snapshot_entry_prevents_collapse(self):
        processes = self.pair()
        processes.append(copy.deepcopy(processes[0]))
        self.assert_all_candidates_retained(processes)

    def test_duplicate_candidate_pids_prevent_collapse(self):
        processes = self.pair()
        processes[1]["ProcessId"] = processes[0]["ProcessId"]
        self.assert_all_candidates_retained(processes)

    def test_full_executable_paths_must_match_character_for_character(self):
        executable = self.worker["ExecutablePath"]
        variants = (
            executable.lower(), executable.replace("\\", "/"),
            f'"{executable}"', executable + " ",
            str(self.app / "another-runtime/bin/mysqld.exe"),
        )
        for variant in variants:
            with self.subTest(executable=variant):
                processes = self.pair()
                processes[1]["ExecutablePath"] = variant
                self.assert_all_candidates_retained(processes)

    def test_full_command_lines_must_match_character_for_character(self):
        command = self.worker["CommandLine"]
        variants = (
            command.lower(), command.replace("\\", "/"), command.replace('"', ""),
            command + " ", command.replace("--port=63234", "--port=63235"),
            command + " --skip-networking",
        )
        for variant in variants:
            with self.subTest(command=variant):
                processes = self.pair()
                processes[1]["CommandLine"] = variant
                self.assert_all_candidates_retained(processes)

    def test_equal_nonabsolute_or_nonmysql_executables_prevent_collapse(self):
        for executable in (
            "mysqld.exe", r"runtime\mysqld.exe", r"\mysql\bin\mysqld.exe",
            r"D:runtime\mysqld.exe", r"D:\tools\other.exe",
        ):
            with self.subTest(executable=executable):
                processes = self.pair()
                for process in processes:
                    process["ExecutablePath"] = executable
                self.assert_all_candidates_retained(processes)

    def test_missing_or_invalid_name_and_executable_prevent_collapse(self):
        for field in ("Name", "ExecutablePath"):
            for index in (0, 1):
                for value in (None, "", " ", 123, True):
                    with self.subTest(field=field, index=index, value=value):
                        processes = self.pair()
                        processes[index][field] = value
                        self.assert_all_candidates_retained(processes)
                with self.subTest(field=field, index=index, absent=True):
                    processes = self.pair()
                    del processes[index][field]
                    self.assert_all_candidates_retained(processes)

    def test_unreadable_mysql_command_line_fails_closed(self):
        for index in (0, 1):
            for value in (None, ""):
                with self.subTest(index=index, value=value):
                    processes = self.pair()
                    processes[index]["CommandLine"] = value
                    with self.assertRaises(backup.BackupError):
                        backup.source_processes(processes, self.app, self.data)

    def test_missing_or_invalid_parent_pids_prevent_collapse(self):
        for index in (0, 1):
            for value in (None, "39396", 39396.0, True, False, -1):
                with self.subTest(index=index, value=value):
                    processes = self.pair()
                    processes[index]["ParentProcessId"] = value
                    self.assert_all_candidates_retained(processes)
            with self.subTest(index=index, absent=True):
                processes = self.pair()
                del processes[index]["ParentProcessId"]
                self.assert_all_candidates_retained(processes)

    def test_boolean_parent_pid_cannot_match_numeric_pid(self):
        processes = self.pair()
        processes[0]["ProcessId"] = 1
        processes[1]["ParentProcessId"] = True
        self.assert_all_candidates_retained(processes)

    def test_invalid_candidate_pids_prevent_collapse(self):
        for index in (0, 1):
            for value in (0, -1, True, False):
                with self.subTest(index=index, value=value):
                    processes = self.pair()
                    processes[index]["ProcessId"] = value
                    if index == 0:
                        processes[1]["ParentProcessId"] = value
                    self.assert_all_candidates_retained(processes)

    def test_missing_or_invalid_creation_times_prevent_collapse(self):
        values = (
            None, "", " ", True, 0, {}, datetime(2026, 11, 22, tzinfo=timezone.utc),
            "2026-11-22T03:04:05.000000", "2026-13-22T03:04:05+00:00",
            "not-a-timestamp", "/Date(1795316645000)/", "20261122110405.000000+480",
        )
        for index in (0, 1):
            for value in values:
                with self.subTest(index=index, value=value):
                    processes = self.pair()
                    processes[index]["CreationDate"] = value
                    self.assert_all_candidates_retained(processes)
            with self.subTest(index=index, absent=True):
                processes = self.pair()
                del processes[index]["CreationDate"]
                self.assert_all_candidates_retained(processes)

    def test_child_created_before_launcher_prevents_collapse(self):
        processes = self.pair()
        processes[1]["CreationDate"] = "2026-11-22T03:04:04.999999+00:00"
        self.assert_all_candidates_retained(processes)

    def test_snapshot_dictionaries_are_not_mutated(self):
        processes = self.pair()
        original = copy.deepcopy(processes)
        backup.source_processes(processes, self.app, self.data)
        self.assertEqual(processes, original)


if __name__ == "__main__":
    unittest.main()
