"""Project full graph evidence into a lossless, prompt-only representation.

The graph keeps complete evidence for citation rendering and navigation. LLM
prompts only need one canonical copy of each fact, so transcript items are
rendered once as anchor-prefixed lines instead of serializing ``segments``,
``text`` and ``snippet`` independently.
"""

from __future__ import annotations

import json


_TRANSCRIPT_SOURCE_TYPES = frozenset({"transcript_chunk", "transcript_full"})


def build_prompt_evidence(items: list[dict[str, object]]) -> list[dict[str, object]]:
    """Return a new prompt view; never mutate the original evidence list."""
    projected: list[dict[str, object]] = []
    for item in items:
        payload = dict(item)
        if _is_transcript(payload):
            _compact_transcript(payload)
        else:
            _drop_duplicate_snippet(payload)
        projected.append(payload)
    return projected


def dump_prompt_json(value: object) -> str:
    """Serialize structured prompt input without indentation-only token cost."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _is_transcript(item: dict[str, object]) -> bool:
    return (
        str(item.get("source_family", "")).strip() == "transcript"
        or str(item.get("source_type", "")).strip() in _TRANSCRIPT_SOURCE_TYPES
    )


def _compact_transcript(item: dict[str, object]) -> None:
    segments = item.get("segments")
    rendered = _render_anchored_segments(segments)
    if not rendered:
        _drop_duplicate_snippet(item)
        return
    item["text"] = rendered
    item["segment_count"] = len(segments)
    item.pop("snippet", None)
    item.pop("segments", None)


def _drop_duplicate_snippet(item: dict[str, object]) -> None:
    text = item.get("text")
    snippet = item.get("snippet")
    if isinstance(text, str) and isinstance(snippet, str) and text.strip() == snippet.strip():
        item.pop("snippet", None)


def _render_anchored_segments(raw_segments: object) -> str:
    if not isinstance(raw_segments, list):
        return ""
    lines: list[str] = []
    for segment in raw_segments:
        if not isinstance(segment, dict):
            continue
        text = " ".join(str(segment.get("text", "")).split())
        anchor_id = str(segment.get("anchor_id", "")).strip()
        start_seconds = _as_float(segment.get("start_seconds"))
        end_seconds = _as_float(segment.get("end_seconds"))
        if not text or not anchor_id or start_seconds is None:
            continue
        end_label = _format_seconds(end_seconds) if end_seconds is not None else "?"
        lines.append(
            f"[{anchor_id}] ({_format_seconds(start_seconds)}–{end_label}) {text}"
        )
    return "\n".join(lines)


def _format_seconds(value: float) -> str:
    total_seconds = max(0, int(value))
    minutes, seconds = divmod(total_seconds, 60)
    return f"{minutes:02d}:{seconds:02d}"


def _as_float(value: object) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return None
