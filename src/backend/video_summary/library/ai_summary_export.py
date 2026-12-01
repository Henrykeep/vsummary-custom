"""Export a lecture as ordinary Markdown without losing its saved evidence.

This renderer only reads the published document. It never generates frames,
contacts a model, or follows URLs supplied by generated citation text.
"""

from __future__ import annotations

import math
import re
from urllib.parse import quote, urlencode, urlsplit

from backend.core.citations import CitationReference
from backend.video_summary.library.markdown_citations import markdown_protected_spans, numeric_citation_markers
from backend.video_summary.library.models import VideoAiSummaryDTO
from backend.video_summary.library.note_images import (
    format_note_image_label,
    format_note_image_timestamp,
    parse_note_image_markers,
)


class AiSummaryExportError(ValueError):
    """The saved references cannot be exported without guessing their meaning."""


def render_ai_summary_markdown(summary: VideoAiSummaryDTO, *, base_url: str) -> str:
    """Preserve lecture text/code and expand only recognized image/reference tokens."""
    base_url = _site_base_url(base_url)
    content = summary.content.rstrip("\r\n")
    citations: dict[int, CitationReference] = {}
    for citation in summary.citations:
        if not re.fullmatch(r"[0-9]{1,18}", citation.id):
            continue
        identifier = int(citation.id)
        if identifier in citations:
            raise AiSummaryExportError("AI 概括的来源编号重复，请核对来源后再导出。")
        citations[identifier] = citation

    # A private reference-label namespace prevents collisions with user-written
    # Markdown definitions (including numeric definitions already in the body).
    prefix = "vsummary-citation"
    while f"[{prefix}" in content.casefold():
        prefix += "-export"
    edits: list[tuple[int, int, str]] = []
    used: dict[int, CitationReference] = {}
    for marker in numeric_citation_markers(content):
        identifier = marker.citation_id
        if identifier not in citations:
            raise AiSummaryExportError(f"AI 概括的来源 {identifier} 缺少记录，请核对来源后再导出。")
        used[identifier] = citations[identifier]
        edits.append((marker.start, marker.end, f"[{identifier}][{prefix}-{identifier}]"))
    for marker in parse_note_image_markers(content):
        preceding = content[:marker.start]
        slash_count = len(preceding) - len(preceding.rstrip("\\"))
        if slash_count % 2 or not math.isfinite(marker.seconds):
            continue
        time = format_note_image_timestamp(marker.seconds)
        video_path = _video_path(base_url, summary.series_id, summary.video_id)
        image_url = f"{video_path}/frames/{time}.jpg"
        watch_url = f"{video_path}/preview#t={time}"
        label = format_note_image_label(marker.seconds)
        edits.append((marker.start, marker.end,
            f"![课程画面 {label}](<{image_url}>)\n\n[回看 {label}](<{watch_url}>)"))

    pieces: list[str] = []
    cursor = 0
    for start, end, replacement in sorted(edits):
        pieces.extend((content[cursor:start], replacement))
        cursor = end
    pieces.append(content[cursor:])
    body = "".join(pieces)
    if not _has_title(content):
        body = f"# {_literal(summary.title).replace(chr(10), ' ')}\n\n{body}"
    if used:
        definitions: list[str] = []
        sources = ["## 来源与回看", ""]
        for identifier, citation in used.items():
            entries = _source_entries(citation, summary, base_url)
            exact_links = {entry[1] for entry in entries if entry[1] is not None}
            # Ambiguous time matches keep every candidate; never silently select
            # the first candidate as though it were an established location.
            unambiguous = len(exact_links) == 1 and not any(entry[0].startswith("候选片段") for entry in entries)
            target = next(iter(exact_links)) if unambiguous else _reading_url(base_url, summary.series_id, summary.video_id)
            definitions.append(f"[{prefix}-{identifier}]: <{target}>")
            kind = {"transcript": "原文", "visual": "课程画面"}.get(citation.source_type, citation.source_type)
            sources.extend((f"### 来源 {identifier} · {_literal(kind)}", "", _literal(citation.label), ""))
            if not entries:
                sources.extend((f"[打开本课原文](<{target}>)", "", "该来源未保存时间定位。", ""))
            for description, watch_url, reading_url, text in entries:
                links = f"[{description}](<{watch_url}>) · " if watch_url else f"{description} · "
                sources.extend((f"{links}[打开对应课节原文](<{reading_url}>)", ""))
                if text:
                    sources.extend(("\n".join(f"> {_literal(line)}" for line in text.splitlines()), ""))
        body += "\n\n" + "\n".join(definitions) + "\n\n" + "\n".join(sources).rstrip("\n")
    return body + "\n"


def _source_entries(citation: CitationReference, summary: VideoAiSummaryDTO, base_url: str) -> list[tuple[str, str | None, str, str]]:
    entries = []
    seen = set()
    for slot in citation.slots:
        series_id, video_id = slot.series_id or summary.series_id, slot.video_id or summary.video_id
        reading_url = _reading_url(base_url, series_id, video_id)
        positions = [(slot.start_seconds, slot.end_seconds, slot.text or "", False)] if _valid_seconds(slot.start_seconds) else []
        if not positions and slot.candidates:
            positions = [(item.start_seconds, item.end_seconds, item.text or slot.text or "", True) for item in slot.candidates]
        if not positions:
            positions = [(None, None, slot.text or "", False)]
        for start, end, text, candidate in positions:
            key = (series_id, video_id, start, end, text)
            if key in seen:
                continue
            seen.add(key)
            watch_url = None
            description = "未保存时间定位"
            if _valid_seconds(start):
                timestamp = format_note_image_timestamp(start)
                description = f"{'候选片段' if candidate else '回看视频'} {format_note_image_label(start)}"
                if _valid_seconds(end) and end > start:
                    timestamp += f",{format_note_image_timestamp(end)}"
                    description += f"–{format_note_image_label(end)}"
                watch_url = f"{_video_path(base_url, series_id, video_id)}/preview#t={timestamp}"
            entries.append((description, watch_url, reading_url, text))
    return entries


def _valid_seconds(value: float | None) -> bool:
    return isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def _video_path(base_url: str, series_id: str, video_id: str) -> str:
    return f"{base_url}api/videos/{quote(series_id, safe='')}/{quote(video_id, safe='')}"


def _reading_url(base_url: str, series_id: str, video_id: str) -> str:
    return f"{base_url}?{urlencode({'series': series_id, 'video': video_id, 'tool': 'overview'})}"


def _site_base_url(value: str) -> str:
    parsed = urlsplit(value)
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password
            or parsed.query or parsed.fragment or re.search(r"[\s<>\\\x00-\x1f\x7f]", value)):
        raise AiSummaryExportError("导出地址无效，请从当前网站重新导出。")
    # Only the serving site's origin/root is accepted. Citation URLs are never
    # used for generated links, and IDs are always encoded as path components.
    return value.rstrip("/") + "/"


def _literal(value: str) -> str:
    return re.sub(r"([\\`*_{}\[\]()<>#+!|~$])", r"\\\1", value)


def _has_title(content: str) -> bool:
    protected = markdown_protected_spans(content)
    for match in re.finditer(r"(?m)^ {0,3}#(?:[ \t]+|$)", content):
        if not any(protected[match.start():match.end()]):
            return True
    for match in re.finditer(r"(?m)^[^\r\n]+\r?\n {0,3}=+[ \t]*$", content):
        if not any(protected[match.start():match.end()]):
            return True
    return False
