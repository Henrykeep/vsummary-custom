from dataclasses import replace
import os
from pathlib import Path
import socket
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

import psutil

from tools import relay_supervisor


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "quality-tests" / "relay-supervisor"
USER = r"WORKSTATION\learner"
BACKEND = relay_supervisor.ServiceSpec(
    "backend", (str(ROOT / "runtime" / "python.exe"), "-m", "example.backend", "--host", "127.0.0.1", "--port", "4173"), 4173,
)
TUNNEL = relay_supervisor.ServiceSpec(
    "ssh", (r"C:\Windows\System32\OpenSSH\ssh.exe", "-NT", "-R", "127.0.0.1:14183:127.0.0.1:4183", "example-vps"),
)


def record(spec=BACKEND, *, pid=42, created=50.0, user=USER):
    return relay_supervisor.ProcessRecord(pid, created, spec.argv[0], spec.argv, user)


class FakeChild:
    def __init__(self, pid):
        self.pid = pid
        self.returncode = None
        self.kill = Mock()
        self.terminate = Mock()

    def poll(self):
        return self.returncode


class RelayProcessIdentityTests(unittest.TestCase):
    def test_exact_command_and_same_user_can_be_adopted(self):
        self.assertTrue(relay_supervisor.process_matches(BACKEND, record(), USER))
        self.assertTrue(relay_supervisor.process_matches(BACKEND, record(user=USER.upper()), USER.lower()))

    def test_prefix_extra_arguments_other_executable_and_other_user_are_rejected(self):
        valid = record()
        invalid = [
            replace(valid, exe=str(ROOT / "other" / "python.exe")),
            replace(valid, argv=(str(ROOT / "other" / "python.exe"), *valid.argv[1:])),
            replace(valid, argv=valid.argv[:-1]),
            replace(valid, argv=(*valid.argv, "--other-mode")),
            replace(valid, argv=(*valid.argv[:-1], "4183")),
            replace(valid, argv=(valid.argv[0], "-m", "example.backend.extra", *valid.argv[3:])),
            replace(valid, argv=()),
            replace(valid, user=r"WORKSTATION\someone-else"),
        ]
        for candidate in invalid:
            with self.subTest(candidate=candidate):
                self.assertFalse(relay_supervisor.process_matches(BACKEND, candidate, USER))

    @unittest.skipUnless(os.name == "nt", "Windows executable path casing")
    def test_windows_executable_case_is_accepted_without_folding_arguments(self):
        valid = record()
        changed = replace(valid, exe=valid.exe.upper(), argv=(valid.argv[0].upper(), *valid.argv[1:]))
        self.assertTrue(relay_supervisor.process_matches(BACKEND, changed, USER))
        self.assertFalse(relay_supervisor.process_matches(
            BACKEND, replace(valid, argv=(valid.argv[0], "-M", *valid.argv[2:])), USER,
        ))

    def test_empty_service_command_is_not_an_identity_match(self):
        empty = relay_supervisor.ServiceSpec("empty", ())
        self.assertFalse(relay_supervisor.process_matches(empty, record(), USER))


class RelayProcessInspectionTests(unittest.TestCase):
    def test_same_user_identity_access_denial_fails_the_entire_snapshot(self):
        process = Mock(pid=42)
        process.username.return_value = USER
        process.create_time.return_value = 50.0
        process.exe.side_effect = psutil.AccessDenied(pid=42)
        with patch.object(psutil, "process_iter", return_value=[process]):
            with self.assertRaises(psutil.AccessDenied):
                relay_supervisor.inspect_processes(USER)

    def test_inaccessible_system_identity_and_disappeared_process_are_skipped(self):
        system = Mock(pid=4)
        system.username.side_effect = psutil.AccessDenied(pid=4)
        gone = Mock(pid=40)
        gone.username.return_value = USER
        gone.create_time.side_effect = psutil.NoSuchProcess(pid=40)
        owned = Mock(pid=42)
        owned.username.return_value = USER
        owned.create_time.return_value = 50.0
        owned.exe.return_value = BACKEND.argv[0]
        owned.cmdline.return_value = list(BACKEND.argv)
        with patch.object(psutil, "process_iter", return_value=[system, gone, owned]):
            self.assertEqual(relay_supervisor.inspect_processes(USER), [record()])


class RelaySupervisorTests(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        self.records = []
        self.owners = {}
        self.children = []
        self.scan = Mock(side_effect=lambda: list(self.records))
        self.port_owner = Mock(side_effect=lambda port: list(self.owners.get(port, [])))
        self.launch = Mock(side_effect=self.start_child)
        self.supervisor = self.make_supervisor()

    def make_supervisor(self, specs=(BACKEND,)):
        return relay_supervisor.Supervisor(
            specs, user=USER, inspect_processes=self.scan, port_owner=self.port_owner,
            launch=self.launch, clock=lambda: self.now,
        )

    def start_child(self, _spec):
        child = FakeChild(100 + len(self.children))
        self.children.append(child)
        return child

    def state(self, name="backend"):
        return self.supervisor.tick()[name]

    def adopt_backend(self):
        self.records = [record()]
        self.owners[BACKEND.port] = [("127.0.0.1", 42)]
        return self.state()

    def test_existing_healthy_process_is_adopted_without_relaunch(self):
        first = self.adopt_backend()
        self.assertEqual(first["status"], "running")
        self.assertEqual((first["pid"], first["created"]), (42, 50.0))
        self.assertEqual(first["restart_count"], 0)
        self.now += 10
        self.assertEqual(self.state()["pid"], 42)
        self.launch.assert_not_called()

    def test_matching_process_starting_before_listen_does_not_spawn_another(self):
        self.records = [record()]
        self.assertEqual(self.state()["status"], "starting")
        self.now += 10
        self.owners[BACKEND.port] = [("127.0.0.1", 42)]
        self.assertEqual(self.state()["status"], "running")
        self.launch.assert_not_called()

    def test_unknown_owner_or_non_loopback_listener_blocks_without_launch(self):
        cases = [
            ([], [("127.0.0.1", 99)]),
            ([record()], [("127.0.0.1", 99)]),
            ([record()], [("127.0.0.1", None)]),
            ([record()], [("0.0.0.0", 42)]),
            ([record()], [("::1", 42)]),
            ([record()], [("127.0.0.1", 42), ("0.0.0.0", 99)]),
        ]
        for records, owners in cases:
            with self.subTest(records=records, owners=owners):
                self.records, self.owners[BACKEND.port] = records, owners
                self.supervisor = self.make_supervisor()
                state = self.state()
                self.assertEqual(state["status"], "blocked")
                self.assertIsNone(state["pid"])
        self.launch.assert_not_called()

    def test_duplicate_exact_processes_block_even_without_a_local_port(self):
        self.supervisor = self.make_supervisor((TUNNEL,))
        self.records = [record(TUNNEL, pid=50), record(TUNNEL, pid=51)]
        self.assertEqual(self.state("ssh")["status"], "blocked")
        self.launch.assert_not_called()
        self.port_owner.assert_not_called()

    def test_new_live_child_is_not_duplicated_before_it_appears_in_snapshot(self):
        first = self.state()
        self.assertEqual((first["status"], first["restart_count"]), ("started", 1))
        self.now += 0.1
        waiting = self.state()
        self.assertEqual((waiting["status"], waiting["pid"]), ("starting", first["pid"]))
        self.launch.assert_called_once_with(BACKEND)
        self.records = [record(pid=first["pid"], created=100.01)]
        self.owners[BACKEND.port] = [("127.0.0.1", first["pid"])]
        ready = self.state()
        self.assertEqual((ready["status"], ready["created"]), ("running", 100.01))
        self.assertEqual(ready["restart_count"], 1)

    def test_owned_live_tunnel_temporarily_missing_from_snapshot_is_not_restarted(self):
        self.supervisor = self.make_supervisor((TUNNEL,))
        first = self.state("ssh")
        child = self.children[0]
        self.records = [record(TUNNEL, pid=child.pid, created=100.01)]
        self.assertEqual(self.state("ssh")["status"], "running")
        self.records = []
        self.now += 10
        missing = self.state("ssh")
        self.assertEqual((missing["status"], missing["pid"]), ("starting", first["pid"]))
        self.assertIs(self.supervisor.slots["ssh"]["child"], child)
        self.assertEqual(missing["next_retry_at"], 0)
        self.records = [record(TUNNEL, pid=child.pid, created=100.01)]
        self.assertEqual(self.state("ssh")["status"], "running")
        self.launch.assert_called_once_with(TUNNEL)
        child.kill.assert_not_called()
        child.terminate.assert_not_called()

    def test_disappeared_adopted_process_waits_before_restart(self):
        self.adopt_backend()
        self.now = 101.0
        self.records, self.owners[BACKEND.port] = [], []
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            state = self.state()
        self.assertEqual(state["status"], "backoff")
        self.assertEqual(state["next_retry_at"], 103.0)
        self.assertIsNone(state["last_exit_code"])
        self.now = 102.999
        self.assertEqual(self.state()["status"], "backoff")
        self.launch.assert_not_called()
        self.now = 103.0
        self.assertEqual(self.state()["status"], "started")
        self.launch.assert_called_once_with(BACKEND)

    def test_owned_process_exit_code_is_kept_while_restart_is_delayed(self):
        self.state()
        child = self.children[0]
        child.returncode = 23
        self.now += 0.2
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            state = self.state()
        self.assertEqual(state["status"], "backoff")
        self.assertEqual(state["last_exit_code"], 23)
        child.kill.assert_not_called()
        child.terminate.assert_not_called()
        self.now = state["next_retry_at"]
        restarted = self.state()
        self.assertEqual((restarted["status"], restarted["restart_count"]), ("started", 2))
        self.assertEqual(restarted["last_exit_code"], 23)

    def test_exited_child_in_old_snapshot_is_not_readopted_or_loses_exit_code(self):
        self.supervisor = self.make_supervisor((TUNNEL,))
        self.state("ssh")
        child = self.children[0]
        self.records = [record(TUNNEL, pid=child.pid, created=100.01)]
        self.assertEqual(self.state("ssh")["status"], "running")
        child.returncode = 7
        self.now = 101
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            failed = self.state("ssh")
        self.assertEqual(failed["status"], "backoff")
        self.assertIsNone(failed["pid"])
        self.assertEqual(failed["last_exit_code"], 7)
        self.assertIsNone(self.supervisor.slots["ssh"]["record"])
        self.assertIsNone(self.supervisor.slots["ssh"]["child"])
        self.launch.assert_called_once_with(TUNNEL)
        self.records = []
        self.now = 102
        self.assertEqual(self.state("ssh")["last_exit_code"], 7)
        self.now = failed["next_retry_at"]
        restarted = self.state("ssh")
        self.assertEqual(restarted["status"], "started")
        self.assertEqual(restarted["last_exit_code"], 7)
        self.assertNotEqual(restarted["pid"], child.pid)

    def test_repeated_early_exits_back_off_exponentially_up_to_sixty_seconds(self):
        self.supervisor = self.make_supervisor((TUNNEL,))
        self.state("ssh")
        delays = []
        for _ in range(8):
            self.children[-1].returncode = 1
            self.now += 0.01
            with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
                state = self.state("ssh")
            delays.append(round(state["next_retry_at"] - self.now, 3))
            self.assertEqual(state["status"], "backoff")
            self.now = state["next_retry_at"]
            self.assertEqual(self.state("ssh")["status"], "started")
        self.assertEqual(delays, [2, 4, 8, 16, 32, 60, 60, 60])

    def test_a_minute_of_stable_execution_resets_restart_delay(self):
        self.state()
        for _ in range(2):
            self.children[-1].returncode = 1
            self.now += 1
            with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
                retry = self.state()
            self.now = retry["next_retry_at"]
            self.state()
        self.now += 60
        self.children[-1].returncode = 2
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            state = self.state()
        self.assertEqual(state["next_retry_at"] - self.now, 2)

    def test_pid_reuse_is_a_new_identity_and_never_terminates_the_replacement(self):
        self.adopt_backend()
        replacement = record(created=100.5)
        self.records = [replacement]
        self.now = 101
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            state = self.state()
        self.assertEqual((state["status"], state["pid"], state["created"]), ("running", 42, 100.5))
        self.assertEqual(self.supervisor.slots["backend"]["record"], replacement)
        self.launch.assert_not_called()

    def test_pid_reused_by_unrelated_listener_is_blocked(self):
        self.adopt_backend()
        self.records = [replace(record(created=100.5), argv=(BACKEND.argv[0], "unrelated.py"))]
        self.now = 101
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            self.assertEqual(self.state()["status"], "blocked")
        self.launch.assert_not_called()

    def test_snapshot_failure_is_not_interpreted_as_missing_services(self):
        self.scan.side_effect = psutil.AccessDenied(pid=42)
        with self.assertRaises(psutil.AccessDenied):
            self.state()
        self.launch.assert_not_called()
        self.port_owner.assert_not_called()

    def test_inaccessible_port_snapshot_does_not_trigger_a_launch(self):
        self.port_owner.side_effect = psutil.AccessDenied()
        with self.assertRaises(psutil.AccessDenied):
            self.state()
        self.launch.assert_not_called()

    def test_launch_failure_is_backed_off_and_does_not_count_as_started(self):
        self.launch.side_effect = OSError("test launcher unavailable")
        with self.assertLogs(relay_supervisor.LOG, level="ERROR"):
            state = self.state()
        self.assertEqual(state["status"], "backoff")
        self.assertEqual(state["next_retry_at"], 102)
        self.assertEqual(state["restart_count"], 0)
        self.now = 101
        self.assertEqual(self.state()["status"], "backoff")
        self.launch.assert_called_once_with(BACKEND)

    def test_services_share_one_process_snapshot_and_restart_independently(self):
        self.supervisor = self.make_supervisor((BACKEND, TUNNEL))
        self.records = [record()]
        self.owners[BACKEND.port] = [("127.0.0.1", 42)]
        states = self.supervisor.tick()
        self.assertEqual(states["backend"]["status"], "running")
        self.assertEqual(states["ssh"]["status"], "started")
        self.scan.assert_called_once_with()
        self.launch.assert_called_once_with(TUNNEL)

    def test_unknown_gateway_port_owner_blocks_gateway_and_dependent_ssh(self):
        specs = relay_supervisor.service_specs(ROOT)
        backend, gateway, tunnel = specs
        self.assertEqual(tunnel.depends_on, "gateway")
        self.supervisor = self.make_supervisor(specs)
        self.records = [record(backend, pid=42)]
        self.owners[backend.port] = [("127.0.0.1", 42)]
        self.owners[gateway.port] = [("127.0.0.1", 99)]
        states = self.supervisor.tick()
        self.assertEqual(states["backend"]["status"], "running")
        self.assertEqual(states["gateway"]["status"], "blocked")
        self.assertEqual(states["ssh"]["status"], "blocked")
        self.assertIsNone(states["ssh"]["pid"])
        self.launch.assert_not_called()

    def test_ssh_waits_for_exact_gateway_listener_then_starts_in_same_tick(self):
        specs = relay_supervisor.service_specs(ROOT)
        backend, gateway, tunnel = specs
        self.supervisor = self.make_supervisor(specs)
        self.records = [record(backend, pid=42), record(gateway, pid=43)]
        self.owners[backend.port] = [("127.0.0.1", 42)]
        states = self.supervisor.tick()
        self.assertEqual(states["gateway"]["status"], "starting")
        self.assertEqual(states["ssh"]["status"], "blocked")
        self.launch.assert_not_called()
        self.now += 10
        self.owners[gateway.port] = [("127.0.0.1", 43)]
        ready = self.supervisor.tick()
        self.assertEqual(ready["gateway"]["status"], "running")
        self.assertEqual(ready["ssh"]["status"], "started")
        self.launch.assert_called_once_with(tunnel)


class RelaySupervisorLoopbackTests(unittest.TestCase):
    def test_owned_isolated_listener_is_restarted_after_exit(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="listener-")
        state_dir = Path(directory.name).resolve()
        self.assertTrue(state_dir.is_relative_to(TEST_ROOT.resolve()))
        self.assertNotEqual(state_dir.drive.casefold(), "c:")
        self.addCleanup(directory.cleanup)
        children = []

        def cleanup_children():
            # Only Popen handles created by this test are ever terminated.
            for child in children:
                if child.poll() is None:
                    child.terminate()
                child.wait(timeout=10)

        self.addCleanup(cleanup_children)
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        script = ("import socket,sys\n"
                  "server=socket.socket()\n"
                  "server.bind(('127.0.0.1',int(sys.argv[1])))\n"
                  "server.listen()\n"
                  "while True:\n"
                  " client,address=server.accept()\n"
                  " client.sendall(b'relay-test-ready')\n"
                  " client.close()\n")
        spec = relay_supervisor.ServiceSpec("isolated-test", (sys.executable, "-u", "-c", script, str(port)), port)
        user = psutil.Process().username()
        now = [100.0]
        env = dict(os.environ, TEMP=str(state_dir), TMP=str(state_dir), PYTHONDONTWRITEBYTECODE="1")

        def launch(service):
            child = relay_supervisor.launch_service(service, ROOT, state_dir, env)
            children.append(child)
            return child

        supervisor = relay_supervisor.Supervisor((spec,), user=user,
            inspect_processes=lambda: relay_supervisor.inspect_processes(user),
            port_owner=relay_supervisor.port_owners, launch=launch, clock=lambda: now[0])

        def wait_until_listening(child):
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    self.fail(f"Isolated child exited before listen: {child.returncode}")
                if ("127.0.0.1", child.pid) in relay_supervisor.port_owners(port):
                    return
                time.sleep(0.05)
            self.fail("Isolated listener did not bind its random loopback port")

        self.assertEqual(supervisor.tick()[spec.name]["status"], "started")
        first = children[-1]
        wait_until_listening(first)
        self.assertEqual(supervisor.tick()[spec.name]["status"], "running")
        first.terminate()
        first.wait(timeout=10)
        now[0] += 1
        with self.assertLogs(relay_supervisor.LOG, level="WARNING"):
            failed = supervisor.tick()[spec.name]
        self.assertEqual(failed["status"], "backoff")
        self.assertEqual(failed["last_exit_code"], first.returncode)
        now[0] = failed["next_retry_at"]
        self.assertEqual(supervisor.tick()[spec.name]["status"], "started")
        replacement = children[-1]
        wait_until_listening(replacement)
        ready = supervisor.tick()[spec.name]
        self.assertEqual(ready["status"], "running")
        self.assertEqual(ready["restart_count"], 2)
        self.assertEqual(ready["pid"], replacement.pid)
        with socket.create_connection(("127.0.0.1", port), timeout=2) as client:
            self.assertEqual(client.recv(32), b"relay-test-ready")


if __name__ == "__main__":
    unittest.main()
