"""Coordinate platform request starts across threads and local worker processes."""

import json
import math
import time
from pathlib import Path
from collections.abc import Callable
from contextlib import contextmanager

from filelock import FileLock, Timeout

from backend.shared.filesystem import atomic_write_text


CANCELLATION_POLL_SECONDS = 0.1


class RequestPacer:
    def __init__(self, *, interval_seconds: float, state_path: Path):
        if not math.isfinite(interval_seconds) or interval_seconds < 0:
            raise ValueError("Request interval must be finite and non-negative.")
        self.interval_seconds = interval_seconds
        self._state_path = state_path
        state_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = FileLock(str(state_path.with_suffix(".lock")))

    @contextmanager
    def _locked(self, check_cancelled=None):
        while True:
            if check_cancelled:
                check_cancelled()
            try:
                self._lock.acquire(timeout=CANCELLATION_POLL_SECONDS)
                break
            except Timeout:
                continue
        try:
            if check_cancelled:
                check_cancelled()
            yield
        finally:
            self._lock.release()

    def _read_state(self):
        try:
            state = json.loads(self._state_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (ValueError, UnicodeError) as error:
            raise ValueError("Request pacing state is unreadable; no request was started.") from error
        if not isinstance(state, dict) or any(
            type(state[name]) not in (int, float) or not math.isfinite(state[name]) or state[name] < 0
            for name in ("started_at", "cooldown_until") if name in state
        ):
            raise ValueError("Request pacing state is invalid; no request was started.")
        return state

    def defer(self, seconds: float) -> None:
        if isinstance(seconds, bool) or not math.isfinite(seconds) or seconds < 0:
            raise ValueError("Request cooldown must be finite and non-negative.")
        with self._locked():
            state = self._read_state()
            state["cooldown_until"] = max(state.get("cooldown_until", 0), time.time() + seconds)
            atomic_write_text(self._state_path, json.dumps(state))

    def wait(self, check_cancelled: Callable[[], None] | None = None,
            *, on_wait: Callable[[float], None] | None = None) -> None:
        while True:
            with self._locked(check_cancelled):
                state = self._read_state()
                now = time.time()
                last = state.get("started_at")
                cooldown = max(0, state.get("cooldown_until", 0) - now)
                remaining = max(cooldown, 0 if last is None else last + self.interval_seconds - now)
                if remaining <= 0:
                    state["started_at"] = now
                    atomic_write_text(self._state_path, json.dumps(state))
                    return
                if check_cancelled:
                    check_cancelled()
            if cooldown > 0 and on_wait:
                on_wait(cooldown)
            time.sleep(min(remaining, CANCELLATION_POLL_SECONDS))
