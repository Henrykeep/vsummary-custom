"""Bounded, job-scoped checkpoints for successful model responses only."""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from hashlib import sha256
import json
import logging
from pathlib import Path
import re
import time

from backend.shared.filesystem import KeyedLockManager, atomic_write_text
from backend.shared.cache_safety import checkpoint_directory_lock, require_cache_path


LOGGER = logging.getLogger(__name__)
MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024
MAX_CHECKPOINT_AGE_SECONDS = 7 * 24 * 60 * 60
_STAGES = {
    "summary",
    "ai-summary",
    "ai-summary-visual-fragments",
    "transcript-enhance",
    "knowledge-cards",
    "practice",
}
_JOB_COMPONENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}\Z")
_scope: ContextVar[tuple[Path, str] | None] = ContextVar("generation_checkpoints", default=None)
_locks = KeyedLockManager()


@contextmanager
def bind_generation_checkpoints(cache_dir: Path | None, job_id: str | None):
    """Only retries of the same durable job may reuse its previous responses."""
    scope = (
        (cache_dir / "llm-checkpoints" / job_id, job_id)
        if cache_dir is not None and isinstance(job_id, str) and _JOB_COMPONENT.fullmatch(job_id)
        else None
    )
    token = _scope.set(scope)
    try:
        yield
    finally:
        _scope.reset(token)


def checkpoint_enabled() -> bool:
    return _scope.get() is not None


def checkpoint_identity(payload: object) -> str:
    return sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()


def implementation_fingerprint(paths: tuple[str, ...]) -> str:
    """Changes to prompts, schemas or rendering invalidate prior responses."""
    digest = sha256()
    for filename in paths:
        digest.update(Path(filename).read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def file_digest(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def load_checkpoint(stage: str, identity: str | Sequence[str]) -> dict | None:
    scope = _scope.get()
    if scope is None or stage not in _STAGES:
        return None
    identities = (identity,) if isinstance(identity, str) else tuple(identity)
    if not identities or any(not isinstance(value, str) or not value for value in identities):
        return None
    root, job_id = scope
    path = root / f"{stage}.json"
    try:
        require_cache_path(root, path)
        if not root.is_dir():
            return None
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            if not path.is_file() or path.stat().st_size > MAX_CHECKPOINT_BYTES:
                return None
            envelope = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(envelope, dict):
                return None
            created_at = envelope.get("created_at")
            if not isinstance(created_at, (int, float)) or not 0 <= time.time() - created_at <= MAX_CHECKPOINT_AGE_SECONDS:
                return None
            if (
                envelope.get("version") != 1
                or envelope.get("job_id") != job_id
                or envelope.get("identity") not in identities
            ):
                return None
            payload = envelope.get("payload")
            if not isinstance(payload, dict) or envelope.get("payload_hash") != checkpoint_identity(payload):
                return None
            return payload
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Ignoring unreadable generation checkpoint", extra={"stage": stage})
        return None


def store_checkpoint(stage: str, identity: str, payload: dict) -> None:
    scope = _scope.get()
    if scope is None or stage not in _STAGES or not isinstance(identity, str) or not identity:
        return
    root, job_id = scope
    try:
        envelope = {
            "version": 1, "job_id": job_id, "identity": identity,
            "created_at": time.time(), "payload": payload, "payload_hash": checkpoint_identity(payload),
        }
        text = json.dumps(envelope, ensure_ascii=False, allow_nan=False)
        if len(text.encode("utf-8")) > MAX_CHECKPOINT_BYTES:
            return
        path = root / f"{stage}.json"
        require_cache_path(root, path)
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            atomic_write_text(path, text)
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Unable to save optional generation checkpoint", extra={"stage": stage})


def clear_generation_checkpoints(cache_dir: Path, job_id: str | None) -> None:
    if not isinstance(job_id, str) or not _JOB_COMPONENT.fullmatch(job_id):
        return
    # A checkpoint belongs to exactly one durable job. Keeping every stage in
    # a job-specific directory means a new generation can never overwrite the
    # previous job's cached ai-summary/summary responses while both are active.
    root = cache_dir / "llm-checkpoints" / job_id
    for stage in _STAGES:
        path = root / f"{stage}.json"
        try:
            require_cache_path(root, path)
            if not root.is_dir():
                continue
            with _locks.hold(str(path)), checkpoint_directory_lock(root):
                require_cache_path(root, path)
                if not path.is_file() or path.stat().st_size > MAX_CHECKPOINT_BYTES:
                    continue
                envelope = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(envelope, dict) and envelope.get("job_id") == job_id:
                    path.unlink()
        except (OSError, ValueError, TypeError):
            LOGGER.warning("Unable to remove published generation checkpoint", extra={"stage": stage})
