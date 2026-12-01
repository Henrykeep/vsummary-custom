from __future__ import annotations

import math
from typing import Any


def partition_chapter_transcript(
    chapters: list[object],
    segments: list[dict[str, Any]],
) -> tuple[list[list[dict[str, Any]]], list[dict[str, Any]]]:
    """Assign each original segment once, keeping unmatched source text separate."""
    assigned: list[list[dict[str, Any]]] = [[] for _ in chapters]
    unassigned: list[dict[str, Any]] = []
    ranges = [
        (_seconds(chapter.get("start_seconds")), _seconds(chapter.get("end_seconds")))
        if isinstance(chapter, dict) else (None, None)
        for chapter in chapters
    ]
    for segment in segments:
        segment_start = _seconds(segment.get("start_seconds"))
        for index, (start, end) in enumerate(ranges):
            if segment_start is not None and start is not None and end is not None and start <= segment_start < end:
                assigned[index].append(segment)
                break
        else:
            unassigned.append(segment)
    return assigned, unassigned


def _seconds(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)
