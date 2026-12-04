"""Keep the existing local relay alive from a current-user Windows scheduled task.

This supervisor never kills an adopted process or an unknown port owner. It
does not change power settings or run when the configured user is logged out.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import subprocess
import sys
import time
from typing import Callable

import psutil


ROOT = Path(__file__).resolve().parents[1]
STATE_DIR = ROOT / ".cache" / "relay-supervisor"
LOG = logging.getLogger("relay-supervisor")


@dataclass(frozen=True)
class ServiceSpec:
    name: str
    argv: tuple[str, ...]
    port: int | None = None
    depends_on: str | None = None


@dataclass(frozen=True)
class ProcessRecord:
    pid: int
    created: float
    exe: str
    argv: tuple[str, ...]
    user: str


def process_matches(spec: ServiceSpec, record: ProcessRecord, user: str) -> bool:
    return (bool(spec.argv) and bool(record.argv)
            and os.path.normcase(record.exe) == os.path.normcase(spec.argv[0])
            and record.user.casefold() == user.casefold()
            and len(record.argv) == len(spec.argv)
            and os.path.normcase(record.argv[0]) == os.path.normcase(spec.argv[0])
            and record.argv[1:] == spec.argv[1:])


def service_specs(root: Path = ROOT) -> tuple[ServiceSpec, ...]:
    python = str(root / "runtime" / "python.exe")
    ssh = str(Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "OpenSSH" / "ssh.exe")
    return (
        ServiceSpec("backend", (python, "-m", "backend.api.http.server", "--host", "127.0.0.1",
            "--port", "4173", "--managed-mysql-home", str(root / "runtime" / "mysql"),
            "--managed-data-root", str(root / ".vsummary")), 4173),
        ServiceSpec("gateway", (python, "-m", "uvicorn", "backend.local.http.access_proxy:app",
            "--host", "127.0.0.1", "--port", "4183"), 4183),
        ServiceSpec("ssh", (ssh, "-NT", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15", "-o",
            "ServerAliveCountMax=3", "-o", "ConnectTimeout=15", "-o", "ForwardAgent=no",
            "-o", "PermitLocalCommand=no", "-R", "127.0.0.1:14183:127.0.0.1:4183", "cloudphone-vps"), depends_on="gateway"),
    )


def runtime_environment(root: Path) -> dict[str, str]:
    if root.resolve().drive.casefold() == "c:":
        raise ValueError("Project runtime and logs must be outside C:")
    env = dict(os.environ)
    cache, data = root / ".cache", root / ".vsummary"
    env.update({"VSUMMARY_DATA": str(data), "VSUMMARY_CACHE": str(cache),
        "TEMP": str(cache / "tmp"), "TMP": str(cache / "tmp"), "PYTHONPATH": str(root / "src"),
        "PYTHONDONTWRITEBYTECODE": "1", "LITELLM_LOCAL_MODEL_COST_MAP": "True",
        "PIP_CACHE_DIR": str(cache / "pip"), "UV_CACHE_DIR": str(cache / "uv"),
        "NPM_CONFIG_CACHE": str(cache / "npm"), "HF_HOME": str(data / "cache" / "huggingface"),
        "HF_HUB_DISABLE_XET": "1", "HF_HUB_DISABLE_SYMLINKS_WARNING": "1"})
    for name, suffix in {"HUGGINGFACE_HUB_CACHE": "hub", "HF_HUB_CACHE": "hub",
                         "HF_ASSETS_CACHE": "assets", "HUGGINGFACE_ASSETS_CACHE": "assets",
                         "HF_TOKEN_PATH": "token", "HF_XET_CACHE": "xet"}.items():
        env[name] = str(Path(env["HF_HOME"]) / suffix)
    for name, suffix in {"TORCH_HOME": "torch", "XDG_CACHE_HOME": "xdg", "CUDA_CACHE_PATH": "cuda",
                         "TRITON_CACHE_DIR": "triton", "NUMBA_CACHE_DIR": "numba", "MPLCONFIGDIR": "matplotlib"}.items():
        env[name] = str(cache / suffix)
    paths = [root / "runtime", root / "runtime" / "Library" / "bin", root / "runtime" / "Scripts"]
    paths.extend((root / "runtime" / "Lib" / "site-packages" / "nvidia").glob("*/bin"))
    env["PATH"] = os.pathsep.join(map(str, paths)) + os.pathsep + env.get("PATH", "")
    Path(env["TEMP"]).mkdir(parents=True, exist_ok=True)
    return env


def inspect_processes(user: str) -> list[ProcessRecord]:
    records = []
    for process in psutil.process_iter():
        try:
            if process.username().casefold() != user.casefold():
                continue
        except psutil.NoSuchProcess:
            continue
        except psutil.AccessDenied:
            # System identities may be inaccessible to this limited user.
            continue
        try:
            records.append(ProcessRecord(process.pid, process.create_time(), process.exe(),
                                         tuple(process.cmdline()), process.username()))
        except psutil.NoSuchProcess:
            continue
        # Once the user matches, inaccessible command identity must fail the
        # snapshot, not masquerade as an absent SSH process with no local port.
    return records


def port_owners(port: int) -> list[tuple[str, int | None]]:
    return [(connection.laddr.ip, connection.pid) for connection in psutil.net_connections(kind="tcp")
            if connection.status == psutil.CONN_LISTEN and connection.laddr.port == port]


class Supervisor:
    def __init__(self, specs: tuple[ServiceSpec, ...], *, user: str,
                 inspect_processes: Callable, port_owner: Callable, launch: Callable,
                 clock: Callable = time.monotonic):
        self.specs, self.user = specs, user
        self.inspect_processes, self.port_owner = inspect_processes, port_owner
        self.launch, self.clock = launch, clock
        self.slots = {spec.name: {"record": None, "child": None, "started": 0.0, "failures": 0,
            "restart_count": 0, "next_retry_at": 0.0, "last_exit_code": None} for spec in specs}

    def tick(self) -> dict:
        # A failed snapshot must not be interpreted as an empty process table.
        records = self.inspect_processes()
        now, result = self.clock(), {}
        for spec in self.specs:
            slot = self.slots[spec.name]
            matches = [record for record in records if process_matches(spec, record, self.user)]
            owners = self.port_owner(spec.port) if spec.port is not None else []
            old, child = slot["record"], slot["child"]
            child_exit = child.poll() if child is not None else None
            disappeared = (old is not None and child is None
                and not any((r.pid, r.created) == (old.pid, old.created) for r in matches))
            if child_exit is not None or disappeared:
                if child_exit is not None:
                    # The snapshot may precede poll() observing process exit.
                    # Never adopt that already-exited PID from this snapshot.
                    matches = [record for record in matches if record.pid != child.pid]
                    owners = self.port_owner(spec.port) if spec.port is not None else []
                stable = now - slot["started"] >= 60
                slot["failures"] = 1 if stable else slot["failures"] + 1
                slot["next_retry_at"] = now + min(60, 2 ** min(slot["failures"], 6))
                slot["last_exit_code"] = child_exit
                slot["record"], slot["child"] = None, None
                LOG.warning("%s exited; code=%s retry_in=%ss", spec.name, child_exit, slot["next_retry_at"] - now)
            state = {"pid": None, "created": None, "last_exit_code": slot["last_exit_code"],
                     "restart_count": slot["restart_count"], "next_retry_at": slot["next_retry_at"]}
            if len(matches) > 1 or any(ip != "127.0.0.1" or not matches or pid != matches[0].pid for ip, pid in owners):
                state.update(status="blocked", reason="Duplicate service or unrecognized listening process")
            elif matches:
                record = matches[0]
                if slot["record"] is None:
                    slot["record"], slot["started"] = record, now
                    LOG.info("%s adopted pid=%s created=%s", spec.name, record.pid, record.created)
                state.update(status="running" if spec.port is None or owners else "starting",
                             pid=record.pid, created=record.created)
            elif slot["child"] is not None:
                # A live child can be between CreateProcess and the snapshot.
                state.update(status="starting", pid=slot["child"].pid)
            elif spec.depends_on and result.get(spec.depends_on, {}).get("status") != "running":
                state.update(status="blocked", reason="Required authenticated gateway is not listening")
            elif now < slot["next_retry_at"]:
                state.update(status="backoff")
            else:
                try:
                    slot["child"] = self.launch(spec)
                    slot["started"] = now
                    slot["restart_count"] += 1
                    state.update(status="started", pid=slot["child"].pid, restart_count=slot["restart_count"])
                    LOG.info("%s started pid=%s", spec.name, slot["child"].pid)
                except OSError as error:
                    slot["failures"] += 1
                    slot["next_retry_at"] = now + min(60, 2 ** min(slot["failures"], 6))
                    state.update(status="backoff", reason=type(error).__name__, next_retry_at=slot["next_retry_at"])
                    LOG.exception("%s failed to start", spec.name)
            result[spec.name] = state
        return result


def launch_service(spec: ServiceSpec, root: Path, state_dir: Path, env: dict):
    # Rotate only closed output files while the corresponding service is absent.
    paths = [state_dir / f"{spec.name}.{suffix}.log" for suffix in ("stdout", "stderr")]
    for path in paths:
        if path.exists() and path.stat().st_size:
            path.replace(path.with_suffix(".previous.log"))
    with paths[0].open("ab") as stdout, paths[1].open("ab") as stderr:
        return subprocess.Popen(spec.argv, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                stdout=stdout, stderr=stderr, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def local_health() -> dict:
    import urllib.request
    result = {}
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open("http://127.0.0.1:4173/api/health", timeout=2) as response:
            result["backend"] = response.status == 200 and json.loads(response.read(4096)).get("status") == "ok"
    except Exception as error:
        result["backend"] = False
        result["error"] = type(error).__name__
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="One supervision iteration (may start missing services)")
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("This task supervisor requires Windows")
    env = runtime_environment(ROOT)
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    import msvcrt
    lock = (STATE_DIR / "supervisor.lock").open("a+b")
    lock.seek(0)
    if not lock.read(1):
        lock.write(b"0")
        lock.flush()
    lock.seek(0)
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        lock.close()
        return 0
    handler = RotatingFileHandler(STATE_DIR / "supervisor.log", maxBytes=1024*1024, backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    LOG.addHandler(handler)
    LOG.setLevel(logging.INFO)
    user = psutil.Process().username()
    supervisor = Supervisor(service_specs(), user=user, inspect_processes=lambda: inspect_processes(user),
        port_owner=port_owners, launch=lambda spec: launch_service(spec, ROOT, STATE_DIR, env))
    LOG.info("Supervisor pid=%s parent=%s user=%s", os.getpid(), os.getppid(), user)
    try:
        while True:
            state = {"pid": os.getpid(), "parent_pid": os.getppid(), "user": user,
                     "heartbeat": datetime.now(timezone.utc).isoformat()}
            try:
                state["services"] = supervisor.tick()
                state["health"] = local_health()
            except Exception as error:
                state["error"] = type(error).__name__
                LOG.exception("Observation failed; no unobserved service is restarted")
            temporary = STATE_DIR / "state.pending.json"
            temporary.write_text(json.dumps(state, indent=2), encoding="utf-8")
            temporary.replace(STATE_DIR / "state.json")
            if args.once:
                return 0
            time.sleep(10)
    finally:
        # Never terminate adopted or started services on supervisor exit.
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        lock.close()


if __name__ == "__main__":
    raise SystemExit(main())
