"""知识卡原文锚点验证与 API 引用构造。"""

from __future__ import annotations

import hashlib
import json
import math
import re

from backend.core.citations import CitationReference, CitationSlot
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO

_PATTERN = re.compile(r"#citation-(kc-source-([1-9]\d*)(?:-to-([1-9]\d*))?-([0-9a-f]{24}))(?![\w-])")


def knowledge_card_source_id(index: int, segment: TranscriptSegmentDTO) -> str:
    value = json.dumps([float(segment.start_seconds), float(segment.end_seconds), segment.text], ensure_ascii=False, separators=(",", ":"))
    return f"kc-source-{index}-{hashlib.sha256(value.encode('utf-8')).hexdigest()[:24]}"


def knowledge_card_range_source_id(index: int, segments: list[TranscriptSegmentDTO]) -> str:
    if len(segments) == 1:
        return knowledge_card_source_id(index, segments[0])
    value = json.dumps([[float(segment.start_seconds), float(segment.end_seconds), segment.text] for segment in segments], ensure_ascii=False, separators=(",", ":"))
    return f"kc-source-{index}-to-{index + len(segments) - 1}-{hashlib.sha256(value.encode('utf-8')).hexdigest()[:24]}"


def knowledge_card_citations(details: str, transcript: VideoTranscriptDTO | None) -> list[CitationReference]:
    if transcript is None:
        return []
    result, seen = [], set()
    for match in _PATTERN.finditer(details or ""):
        reference_id, raw_index, raw_end, _ = match.groups()
        index = int(raw_index)
        end_index = int(raw_end) if raw_end else index
        if reference_id in seen or index > end_index or end_index > len(transcript.segments):
            continue
        segments = transcript.segments[index - 1:end_index]
        if reference_id != knowledge_card_range_source_id(index, segments):
            continue
        if any(not (math.isfinite(segment.start_seconds) and math.isfinite(segment.end_seconds)
                and 0 <= segment.start_seconds <= segment.end_seconds) for segment in segments):
            continue
        start, end = segments[0].start_seconds, max(segment.end_seconds for segment in segments)
        text = "\n".join(segment.text for segment in segments)
        seen.add(reference_id)
        result.append(CitationReference(
            id=reference_id, label="课程原文", source_type="transcript", search_scope="video",
            slots=[
                CitationSlot(slot=1, target_type="video", series_id=transcript.series_id, video_id=transcript.video_id,
                    video_title=transcript.title, start_seconds=start, end_seconds=end),
                CitationSlot(slot=2, target_type="transcript", series_id=transcript.series_id, video_id=transcript.video_id,
                    start_seconds=start, end_seconds=end, text=text),
            ],
        ))
    return result
