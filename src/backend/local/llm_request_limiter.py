"""Local model admission learned from completed requests and explicit feedback.

Only opaque identities and small counters are persisted. A starting limit of one
is a conservative probe, not a claim about the provider's actual capacity.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
from pathlib import Path
import re
import time
from typing import Callable
from uuid import uuid4

from filelock import FileLock, Timeout

from backend.shared.cache_safety import require_unredirected


_SLOT_NAME = re.compile(r"slot-[0-9a-f]{32}\.lock\Z")
_KINDS = {"concurrency", "rpm", "tpm", "quota", "rate_limit", "transient"}
_DEFAULT_WAIT = {"concurrency": 15.0, "rpm": 5.0, "tpm": 15.0,
                 "quota": 30.0, "rate_limit": 5.0, "transient": 2.0}
LOGGER = logging.getLogger(__name__)


class _UnrestrictedLease:
    def release(self):
        pass


class LocalModelRequestLimiter:
    """Share model slots across Local API threads, workers, and local processes."""

    def __init__(self, root: Path, *, ceiling: Callable[[], int],
                 check_cancelled: Callable[[], None], acquisition_timeout: float = 3600,
                 poll_seconds: float = 0.05, clock: Callable[[], float] = time.time):
        if not math.isfinite(acquisition_timeout) or acquisition_timeout <= 0:
            raise ValueError("Model admission timeout must be finite and positive.")
        if not math.isfinite(poll_seconds) or poll_seconds <= 0:
            raise ValueError("Model admission polling must be finite and positive.")
        self.root = require_unredirected(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._ceiling = ceiling
        self.check_cancelled = check_cancelled
        self.acquisition_timeout = acquisition_timeout
        self.poll_seconds = poll_seconds
        self.clock = clock

    def try_acquire(self, resource: str):
        # Job count, ASR, embeddings and reranking keep their existing behavior.
        if resource == "llm":
            raise ValueError("Local model admission requires the request identity.")
        return _UnrestrictedLease()

    def for_llm_request(self, request: dict):
        ceiling = self._ceiling()
        if type(ceiling) is not int or ceiling < 1:
            raise ValueError("Model admission ceiling must be a positive integer.")
        identity = [str(request.get("custom_llm_provider", "")).strip().lower(),
                    str(request.get("api_base", "")).strip().rstrip("/"),
                    hashlib.sha256(str(request.get("api_key") or "").encode()).hexdigest(),
                    str(request.get("model", "")).strip()]
        opaque = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
        return _ModelRequest(self, self.root / opaque, ceiling)


class _ModelRequest:
    def __init__(self, owner: LocalModelRequestLimiter, root: Path, ceiling: int):
        self.owner, self.root, self.ceiling = owner, require_unredirected(root), ceiling
        self.root.mkdir(parents=True, exist_ok=True)
        self.acquisition_timeout = owner.acquisition_timeout
        self.poll_seconds = owner.poll_seconds
        self.check_cancelled = owner.check_cancelled
        self.state_path = root / "state.json"

    def _fresh(self, *, cooling=False):
        return {"version": 1, "limit": 1, "success_streak": 0, "epoch": uuid4().hex,
                "cooldown_until": self.owner.clock() + (2.0 if cooling else 0.0)}

    def _read(self):
        if not self.state_path.exists():
            return self._fresh(), True
        try:
            if self.state_path.stat().st_size > 8192:
                raise ValueError("Oversized admission state")
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            if (not isinstance(state, dict) or state.get("version") != 1
                    or type(state.get("limit")) is not int or state["limit"] < 1
                    or type(state.get("success_streak")) is not int or not 0 <= state["success_streak"] < 4
                    or not isinstance(state.get("epoch"), str) or not re.fullmatch(r"[0-9a-f]{32}", state["epoch"])
                    or type(state.get("cooldown_until")) not in (int, float)
                    or not math.isfinite(state["cooldown_until"])):
                raise ValueError("Invalid admission state")
            adjusted = {key: state[key] for key in ("version", "limit", "success_streak", "epoch", "cooldown_until")}
            adjusted["cooldown_until"] = min(state["cooldown_until"], self.owner.clock() + 120)
            if adjusted["limit"] > self.ceiling:
                adjusted.update(limit=self.ceiling, success_streak=0, epoch=uuid4().hex)
            return adjusted, adjusted != state
        except (ValueError, TypeError, KeyError):
            # Corrupt/old counters never grant additional capacity.
            return self._fresh(cooling=True), True

    def _write(self, state):
        temporary = self.root / f"state-{uuid4().hex}.tmp"
        try:
            temporary.write_text(json.dumps(state, sort_keys=True, allow_nan=False), encoding="utf-8")
            temporary.replace(self.state_path)
        finally:
            temporary.unlink(missing_ok=True)

    def _mutex(self, timeout=0):
        return FileLock(str(self.root / "state.lock"), timeout=timeout, thread_local=False)

    def try_acquire(self, resource: str):
        if resource != "llm":
            raise ValueError("Model admission only supports llm requests.")
        try:
            with self._mutex():
                state, changed = self._read()
                if changed:
                    self._write(state)
                if self.owner.clock() < state["cooldown_until"]:
                    return None
                active, idle = 0, []
                try:
                    for path in self.root.iterdir():
                        if not _SLOT_NAME.fullmatch(path.name):
                            continue
                        lock = FileLock(str(path), thread_local=False)
                        try:
                            lock.acquire(timeout=0)
                        except Timeout:
                            active += 1
                        else:
                            idle.append(lock)
                    # Count every occupied slot, including slots from a prior
                    # higher limit. A downgrade must not admit beside them.
                    if active >= state["limit"]:
                        return None
                    if idle:
                        chosen = idle.pop()
                    else:
                        chosen = FileLock(str(self.root / f"slot-{uuid4().hex}.lock"), thread_local=False)
                        chosen.acquire(timeout=0)
                    return _ModelLease(self, chosen, state["epoch"])
                finally:
                    for lock in idle:
                        lock.release()
        except Timeout:
            return None


class _ModelLease:
    def __init__(self, request: _ModelRequest, lock: FileLock, epoch: str):
        self.request, self.lock, self.epoch = request, lock, epoch

    def release(self):
        self.lock.release()

    def record_success(self):
        if self.epoch is None:
            return
        try:
            with self.request._mutex(timeout=5):
                state, _ = self.request._read()
                if state["epoch"] != self.epoch or self.request.owner.clock() < state["cooldown_until"]:
                    return
                state["success_streak"] += 1
                if state["success_streak"] >= 4:
                    state["limit"] = min(state["limit"] + 1, self.request.ceiling)
                    state["success_streak"] = 0
                self.request._write(state)
        except (OSError, Timeout) as error:
            LOGGER.warning("Unable to store successful model admission feedback: %s", type(error).__name__)

    def feedback(self, kind: str, retry_after=None) -> bool:
        if kind not in _KINDS:
            return False
        self.epoch = None
        delay = _DEFAULT_WAIT[kind]
        if type(retry_after) in (int, float) and math.isfinite(retry_after):
            delay = max(delay, min(120.0, max(0.0, float(retry_after))))
        try:
            with self.request._mutex(timeout=5):
                state, _ = self.request._read()
                state.update(success_streak=0, epoch=uuid4().hex,
                             cooldown_until=max(state["cooldown_until"], self.request.owner.clock() + delay))
                if kind == "concurrency":
                    state["limit"] = 1
                self.request._write(state)
        except (OSError, Timeout) as error:
            LOGGER.warning("Unable to store failed model admission feedback: %s", type(error).__name__)
            return False
        return True
