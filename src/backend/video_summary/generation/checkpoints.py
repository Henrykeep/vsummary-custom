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
    "mindmap",
    "transcript-enhance",
    "knowledge-cards",
    "practice",
}
PIPELINE_STATE_FILENAME = "pipeline.json"
PIPELINE_STATE_VERSION = 1
PIPELINE_STAGE_NAMES = ("summary", "mindmap", "knowledge_cards")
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


def current_checkpoint_job_id() -> str | None:
    scope = _scope.get()
    return scope[1] if scope is not None else None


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


def store_checkpoint_progress(
    *,
    stage: str,
    template: str | None = None,
    completed_parts: int | None = None,
    total_parts: int | None = None,
    completed_visual_batches: int | None = None,
    total_visual_batches: int | None = None,
    detail: str = "",
) -> None:
    """Persist lightweight, bounded resume progress beside job checkpoints."""
    scope = _scope.get()
    if scope is None or not isinstance(stage, str) or not stage.strip():
        return
    root, job_id = scope
    path = root / "progress.json"
    try:
        require_cache_path(root, path)
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            existing: dict[str, object] = {}
            if path.is_file() and path.stat().st_size <= 64 * 1024:
                try:
                    raw = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(raw, dict) and raw.get("version") == 1 and raw.get("job_id") == job_id:
                        existing = raw
                except (OSError, ValueError, TypeError):
                    existing = {}
            now = time.time()
            resolved_completed_parts = (
                max(0, int(completed_parts))
                if completed_parts is not None
                else max(0, int(existing.get("completed_parts", 0)))
            )
            resolved_total_parts = (
                max(resolved_completed_parts, int(total_parts))
                if total_parts is not None
                else max(resolved_completed_parts, int(existing.get("total_parts", 0)))
            )
            resolved_completed_visual = (
                max(0, int(completed_visual_batches))
                if completed_visual_batches is not None
                else max(0, int(existing.get("completed_visual_batches", 0)))
            )
            resolved_total_visual = (
                max(resolved_completed_visual, int(total_visual_batches))
                if total_visual_batches is not None
                else max(resolved_completed_visual, int(existing.get("total_visual_batches", 0)))
            )
            payload = {
                "version": 1,
                "job_id": job_id,
                "stage": stage.strip(),
                "template": template if isinstance(template, str) and template.strip() else existing.get("template"),
                "completed_parts": resolved_completed_parts,
                "total_parts": resolved_total_parts,
                "completed_visual_batches": resolved_completed_visual,
                "total_visual_batches": resolved_total_visual,
                "detail": detail.strip() if isinstance(detail, str) and detail.strip() else str(existing.get("detail") or ""),
                "updated_at": now,
            }
            atomic_write_text(path, json.dumps(payload, ensure_ascii=False, allow_nan=False))
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Unable to save optional generation checkpoint progress", extra={"stage": stage})


def load_checkpoint_progress(cache_dir: Path | None, job_id: str | None) -> dict | None:
    """Read validated checkpoint progress if reusable stage data exists on disk."""
    if cache_dir is None or not isinstance(job_id, str) or not _JOB_COMPONENT.fullmatch(job_id):
        return None
    root = cache_dir / "llm-checkpoints" / job_id
    path = root / "progress.json"
    try:
        require_cache_path(root, path)
        if not root.is_dir():
            return None
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            if not path.is_file() or path.stat().st_size > 64 * 1024:
                return None
            raw = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict) or raw.get("version") != 1 or raw.get("job_id") != job_id:
                return None
            updated_at = raw.get("updated_at")
            if not isinstance(updated_at, (int, float)) or not 0 <= time.time() - updated_at <= MAX_CHECKPOINT_AGE_SECONDS:
                return None
            has_stage_file = any(
                (root / f"{stage}.json").is_file()
                for stage in ("ai-summary", "ai-summary-visual-fragments", "summary", "knowledge-cards")
            )
            if not has_stage_file:
                return None
            completed_parts = max(0, int(raw.get("completed_parts", 0)))
            total_parts = max(completed_parts, int(raw.get("total_parts", 0)))
            completed_visual = max(0, int(raw.get("completed_visual_batches", 0)))
            total_visual = max(completed_visual, int(raw.get("total_visual_batches", 0)))
            return {
                "job_id": job_id,
                "stage": str(raw.get("stage") or "generate_ai_summary"),
                "template": raw.get("template") if isinstance(raw.get("template"), str) else None,
                "completed_parts": completed_parts,
                "total_parts": total_parts,
                "completed_visual_batches": completed_visual,
                "total_visual_batches": total_visual,
                "detail": str(raw.get("detail") or ""),
                "updated_at": float(updated_at),
            }
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Ignoring unreadable generation checkpoint progress")
        return None


def load_pipeline_state(cache_dir: Path | None, job_id: str | None) -> dict | None:
    """Read the durable, cross-process state of one AI-summary pipeline.

    The state lives beside the LLM response checkpoints in the same
    job-scoped directory. Unlike the ContextVar-bound model checkpoints, this
    reader takes the cache root explicitly so an API process that never ran the
    job can report progress and resume it.
    """

    if cache_dir is None or not isinstance(job_id, str) or not _JOB_COMPONENT.fullmatch(job_id):
        return None
    root = cache_dir / "llm-checkpoints" / job_id
    path = root / PIPELINE_STATE_FILENAME
    try:
        require_cache_path(root, path)
        if not root.is_dir():
            return None
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            if not path.is_file() or path.stat().st_size > MAX_CHECKPOINT_BYTES:
                return None
            envelope = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(envelope, dict) or envelope.get("version") != PIPELINE_STATE_VERSION:
                return None
            if envelope.get("job_id") != job_id:
                return None
            updated_at = envelope.get("updated_at")
            if not isinstance(updated_at, (int, float)) or not 0 <= time.time() - updated_at <= MAX_CHECKPOINT_AGE_SECONDS:
                return None
            payload = envelope.get("payload")
            if not isinstance(payload, dict) or envelope.get("payload_hash") != checkpoint_identity(payload):
                return None
            stages = payload.get("stages")
            if not isinstance(stages, dict) or any(name not in stages for name in PIPELINE_STAGE_NAMES):
                return None
            return payload
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Ignoring unreadable AI summary pipeline state", extra={"job_id": job_id})
        return None


def store_pipeline_state(cache_dir: Path | None, job_id: str | None, state: dict) -> None:
    """Atomically persist one pipeline state snapshot under its job directory."""

    if cache_dir is None or not isinstance(job_id, str) or not _JOB_COMPONENT.fullmatch(job_id):
        return
    if not isinstance(state, dict):
        raise TypeError("pipeline state must be a mapping")
    stages = state.get("stages")
    if not isinstance(stages, dict) or any(name not in stages for name in PIPELINE_STAGE_NAMES):
        raise ValueError("pipeline state must carry summary, mindmap and knowledge_cards stages")
    root = cache_dir / "llm-checkpoints" / job_id
    path = root / PIPELINE_STATE_FILENAME
    try:
        envelope = {
            "version": PIPELINE_STATE_VERSION,
            "job_id": job_id,
            "updated_at": time.time(),
            "payload": state,
            "payload_hash": checkpoint_identity(state),
        }
        text = json.dumps(envelope, ensure_ascii=False, allow_nan=False)
        if len(text.encode("utf-8")) > MAX_CHECKPOINT_BYTES:
            LOGGER.warning("AI summary pipeline state exceeds checkpoint size limit", extra={"job_id": job_id})
            return
        require_cache_path(root, path)
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            atomic_write_text(path, text)
    except (OSError, ValueError, TypeError):
        LOGGER.warning("Unable to save AI summary pipeline state", extra={"job_id": job_id})


def clear_generation_checkpoints(cache_dir: Path, job_id: str | None) -> None:
    if not isinstance(job_id, str) or not _JOB_COMPONENT.fullmatch(job_id):
        return
    # A checkpoint belongs to exactly one durable job. Keeping every stage in
    # a job-specific directory means a new generation can never overwrite the
    # previous job's cached ai-summary/summary responses while both are active.
    root = cache_dir / "llm-checkpoints" / job_id
    for filename in (*(f"{stage}.json" for stage in _STAGES), "progress.json"):
        path = root / filename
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
            LOGGER.warning("Unable to remove published generation checkpoint", extra={"stage": filename})
