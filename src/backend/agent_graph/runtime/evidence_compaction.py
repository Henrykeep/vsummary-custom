"""Coalesce proven overlapping transcript windows without removing unique evidence."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
import json
import math


_WINDOW_FIELDS = {"doc_id", "evidence_id", "score", "start_seconds", "end_seconds", "text", "snippet", "segments", "best_match"}


@dataclass
class _Window:
    index: int
    hit: dict[str, object]
    group: str
    segments: list[dict[str, object]]
    keys: list[str]


def compact_transcript_evidence(hits: list[dict[str, object]]) -> list[dict[str, object]]:
    """Merge only selected, versioned windows whose exact segment sets overlap.

    Original hit metadata and best matches remain in merged_evidence, with indexes
    into the union for reconstructing each original window. Already numbered or
    unverified evidence is returned unchanged. No retrieval limit is changed.
    """
    windows = [window for index, hit in enumerate(hits) if (window := _window(index, hit)) is not None]
    groups: list[list[_Window]] = []
    for window in windows:
        overlaps = [group for group in groups if group[0].group == window.group
                    and any(set(member.keys).intersection(window.keys) for member in group)]
        if not overlaps:
            groups.append([window])
            continue
        combined = [window]
        for group in overlaps:
            combined.extend(group)
            groups.remove(group)
        groups.append(sorted(combined, key=lambda member: member.index))

    replacements = {}
    removed = set()
    for group in groups:
        if len(group) < 2:
            continue
        merged = _merge(group)
        if len(_json(merged)) >= len(_json([member.hit for member in group])):
            continue
        replacements[group[0].index] = merged
        removed.update(member.index for member in group[1:])
    return [replacements.get(index, hit) for index, hit in enumerate(hits) if index not in removed]


def _window(index: int, hit: dict[str, object]) -> _Window | None:
    if (hit.get("source_type") != "transcript_chunk" or hit.get("source_family") != "transcript"
            or not isinstance(hit.get("series_id"), str) or not hit["series_id"].strip()
            or not isinstance(hit.get("video_id"), str) or not hit["video_id"].strip()
            or not isinstance(hit.get("transcript_version"), (str, int)) or isinstance(hit.get("transcript_version"), bool)
            or not str(hit["transcript_version"]).strip()
            or any(field in hit for field in ("merged_evidence", "source_number", "source_label"))):
        return None
    segments = hit.get("segments")
    if not isinstance(segments, list) or not segments:
        return None
    previous_start = -1.0
    for segment in segments:
        if not isinstance(segment, dict) or "anchor_id" in segment:
            return None
        start, end = segment.get("start_seconds"), segment.get("end_seconds")
        if not _time(start) or not _time(end) or end < start or start < previous_start:
            return None
        if not isinstance(segment.get("text"), str) or not segment["text"].strip():
            return None
        previous_start = start
    start, end = hit.get("start_seconds"), hit.get("end_seconds")
    if not _time(start) or not _time(end) or start > min(segment["start_seconds"] for segment in segments) or end < max(segment["end_seconds"] for segment in segments):
        return None
    expanded_text = " ".join(segment["text"] for segment in segments)
    if hit.get("text") != expanded_text or ("snippet" in hit and hit["snippet"] != expanded_text):
        return None
    if not isinstance(hit.get("best_match"), dict):
        return None
    try:
        group = _json({key: value for key, value in hit.items() if key not in _WINDOW_FIELDS})
        keys = [_json(segment) for segment in segments]
        _json(hit)
    except (ValueError, TypeError):
        return None
    return _Window(index, hit, group, segments, keys)


def _merge(windows: list[_Window]) -> dict[str, object]:
    counts: Counter[str] = Counter()
    values = {}
    for window in windows:
        counts |= Counter(window.keys)
        for key, segment in zip(window.keys, window.segments, strict=True):
            values.setdefault(key, segment)
    ordered = sorted(values, key=lambda key: (values[key]["start_seconds"], values[key]["end_seconds"]))
    segments = []
    positions = {}
    for key in ordered:
        positions[key] = list(range(len(segments), len(segments) + counts[key]))
        segments.extend(deepcopy(values[key]) for _ in range(counts[key]))
    provenance = []
    for window in windows:
        used: Counter[str] = Counter()
        indices = []
        for key in window.keys:
            indices.append(positions[key][used[key]])
            used[key] += 1
        metadata = {key: deepcopy(value) for key, value in window.hit.items() if key not in {"text", "snippet", "segments"}}
        provenance.append({**metadata, "segment_indices": indices})
    text = " ".join(segment["text"] for segment in segments)
    return {**deepcopy(windows[0].hit), "segments": segments, "text": text, "snippet": text,
            "start_seconds": min(window.hit["start_seconds"] for window in windows),
            "end_seconds": max(window.hit["end_seconds"] for window in windows),
            "merged_evidence": provenance}


def _time(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
