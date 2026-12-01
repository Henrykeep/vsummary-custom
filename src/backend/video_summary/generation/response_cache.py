"""Reusable, content-addressed cache for already validated model responses.

Job checkpoints protect retries of one durable job. This cache is deliberately
separate: it lets a later job reuse an exactly matching, fully validated
response while still invalidating on model, prompt, source, or implementation
changes through the caller-provided identity.
"""

from __future__ import annotations

import json
from pathlib import Path
import time

from backend.shared.cache_safety import checkpoint_directory_lock, require_cache_path
from backend.shared.filesystem import KeyedLockManager, atomic_write_text
from backend.video_summary.generation.checkpoints import checkpoint_identity


MAX_RESPONSE_CACHE_BYTES = 8 * 1024 * 1024
MAX_RESPONSE_CACHE_AGE_SECONDS = 30 * 24 * 60 * 60
_locks = KeyedLockManager()


def load_response_cache(cache_dir: Path | None, stage: str, identity: str) -> dict:
    if cache_dir is None or not identity:
        return {}
    root = cache_dir / "llm-response-cache" / stage
    path = root / f"{identity}.json"
    try:
        require_cache_path(root, path)
        if not path.is_file() or path.stat().st_size > MAX_RESPONSE_CACHE_BYTES:
            return {}
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            envelope = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(envelope, dict):
                return {}
            created_at = envelope.get("created_at")
            if not isinstance(created_at, (int, float)) or not 0 <= time.time() - created_at <= MAX_RESPONSE_CACHE_AGE_SECONDS:
                return {}
            payload = envelope.get("payload")
            if (
                envelope.get("version") != 1
                or envelope.get("identity") != identity
                or not isinstance(payload, dict)
                or envelope.get("payload_hash") != checkpoint_identity(payload)
            ):
                return {}
            responses = payload.get("responses")
            return dict(responses) if isinstance(responses, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def store_response_cache(cache_dir: Path | None, stage: str, identity: str, responses: dict) -> None:
    if cache_dir is None or not identity or not responses:
        return
    root = cache_dir / "llm-response-cache" / stage
    path = root / f"{identity}.json"
    payload = {"version": 1, "responses": responses}
    envelope = {
        "version": 1,
        "identity": identity,
        "created_at": time.time(),
        "payload": payload,
        "payload_hash": checkpoint_identity(payload),
    }
    try:
        text = json.dumps(envelope, ensure_ascii=False, allow_nan=False)
        if len(text.encode("utf-8")) > MAX_RESPONSE_CACHE_BYTES:
            return
        require_cache_path(root, path)
        with _locks.hold(str(path)), checkpoint_directory_lock(root):
            require_cache_path(root, path)
            atomic_write_text(path, text)
    except (OSError, ValueError, TypeError):
        return
