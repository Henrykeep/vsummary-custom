"""Convert validated classroom-note Markdown into a stable structured document.

The model response remains Markdown so existing generation, citation and image
validation can be reused.  This module derives the richer wire contract the
frontend renders: heading hierarchy, highlights, image references with real
timestamps, formulas, code blocks and citation provenance.
"""

from __future__ import annotations

import re
from typing import Any

from backend.core.citations import CitationReference
from backend.video_summary.library.note_images import (
    format_note_image_timestamp,
    parse_note_image_markers,
)


CLASSROOM_NOTES_MODE = "class_notes"
CLASSROOM_NOTES_VERSION = 1
_HEADING = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")
_FENCE = re.compile(r"^(```+|~~~+)\s*([A-Za-z0-9_+.-]*)\s*$")
_HIGHLIGHT = re.compile(r"==(.+?)==")
_BOLD = re.compile(r"\*\*(.+?)\*\*")
_LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(.*)$")
_CITATION_MARK = re.compile(r"\[(\d+)\]")


def build_classroom_notes_structure(
    *,
    title: str,
    markdown: str,
    citations: list[CitationReference] | None = None,
) -> dict[str, Any]:
    """Build the classroom-notes document consumed by the reader UI."""

    root = {
        "id": "section-1",
        "title": title.strip() or "课堂笔记",
        "level": 1,
        "parent_id": None,
        "blocks": [],
    }
    sections: list[dict[str, Any]] = [root]
    current = root
    heading_stack: dict[int, dict[str, Any]] = {1: root}
    highlights: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    formulas: list[dict[str, Any]] = []
    code_blocks: list[dict[str, Any]] = []
    paragraph: list[str] = []
    list_items: list[str] = []
    list_ordered = False
    _section_sequence = 1

    def next_section_id() -> str:
        nonlocal _section_sequence
        _section_sequence += 1
        return f"section-{_section_sequence}"

    def flush_paragraph() -> None:
        nonlocal paragraph
        if not paragraph:
            return
        text = "\n".join(paragraph).strip()
        if text:
            _append_text_blocks(current, text, highlights)
        paragraph = []

    def flush_list() -> None:
        nonlocal list_items
        if not list_items:
            return
        current["blocks"].append({
            "type": "list",
            "ordered": list_ordered,
            "items": list_items,
        })
        list_items = []

    def flush_blocks() -> None:
        flush_paragraph()
        flush_list()

    lines = markdown.splitlines()
    index = 0
    while index < len(lines):
        raw_line = lines[index]
        stripped = raw_line.strip()
        fence_match = _FENCE.match(stripped)
        if fence_match:
            flush_blocks()
            marker = fence_match.group(1)
            language = fence_match.group(2) or "text"
            index += 1
            code_lines: list[str] = []
            while index < len(lines) and not lines[index].strip().startswith(marker):
                code_lines.append(lines[index])
                index += 1
            code = "\n".join(code_lines).rstrip("\n")
            block = {"type": "code", "language": language, "text": code}
            current["blocks"].append(block)
            code_blocks.append({"section_id": current["id"], **block})
            index += 1
            continue
        if stripped.startswith("$$"):
            flush_blocks()
            formula_lines: list[str] = []
            first = stripped[2:]
            closed = False
            if first.strip():
                if first.rstrip().endswith("$$"):
                    closed_text = first.rstrip()[:-2].strip()
                    if closed_text:
                        formula_lines.append(closed_text)
                    closed = True
                else:
                    formula_lines.append(first.strip())
            index += 1
            while not closed and index < len(lines):
                candidate = lines[index].strip()
                if candidate.endswith("$$"):
                    if candidate[:-2].strip():
                        formula_lines.append(candidate[:-2].strip())
                    index += 1
                    closed = True
                    break
                formula_lines.append(candidate)
                index += 1
            text = "\n".join(formula_lines).strip()
            block = {"type": "formula", "text": text, "display": True}
            current["blocks"].append(block)
            formulas.append({"section_id": current["id"], **block})
            continue
        heading = _HEADING.match(raw_line)
        if heading:
            flush_blocks()
            level = len(heading.group(1))
            heading_title = heading.group(2).strip()
            if level == 1:
                root["title"] = heading_title or root["title"]
                current = root
                heading_stack = {1: root}
            else:
                parent = next(
                    (heading_stack[item_level] for item_level in range(level - 1, 0, -1) if item_level in heading_stack),
                    root,
                )
                section = {
                    "id": next_section_id(),
                    "title": heading_title,
                    "level": level,
                    "parent_id": parent["id"],
                    "blocks": [],
                }
                sections.append(section)
                heading_stack[level] = section
                for stale_level in [key for key in heading_stack if key > level]:
                    del heading_stack[stale_level]
                current = section
            index += 1
            continue
        if not stripped:
            flush_blocks()
            index += 1
            continue
        list_match = _LIST_ITEM.match(raw_line)
        if list_match:
            flush_paragraph()
            ordered = bool(re.match(r"^\s*\d+[.)]", raw_line))
            if list_items and ordered != list_ordered:
                flush_list()
            list_ordered = ordered
            list_items.append(list_match.group(1).strip())
            index += 1
            continue
        if stripped.startswith(">"):
            flush_blocks()
            quote_lines: list[str] = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(re.sub(r"^\s*>\s?", "", lines[index]).strip())
                index += 1
            quote_text = "\n".join(item for item in quote_lines if item).strip()
            if quote_text:
                kind = _callout_kind(quote_text)
                block = {
                    "type": "highlight" if kind != "quote" else "paragraph",
                    "text": quote_text,
                    "kind": kind,
                }
                current["blocks"].append(block)
                for value in _HIGHLIGHT.findall(quote_text):
                    highlights.append({"section_id": current["id"], "text": value.strip(), "kind": kind})
                if kind != "quote":
                    highlights.append({
                        "section_id": current["id"],
                        "text": _strip_markup(quote_text),
                        "kind": kind,
                    })
            continue
        markers = parse_note_image_markers(raw_line)
        if markers:
            flush_blocks()
            remaining = raw_line
            for marker in reversed(markers):
                remaining = remaining[:marker.start] + remaining[marker.end:]
            caption = remaining.strip(" \t-—:：")
            for marker in markers:
                image = {
                    "type": "image",
                    "timestamp_seconds": round(float(marker.seconds), 3),
                    "image_filename": f"{format_note_image_timestamp(marker.seconds)}.jpg",
                    "caption": caption or None,
                }
                current["blocks"].append(image)
                images.append({"section_id": current["id"], **{key: value for key, value in image.items() if key != "type"}})
            index += 1
            continue
        paragraph.append(raw_line.strip())
        index += 1

    flush_blocks()
    references = _citation_references(citations or [])
    return {
        "version": CLASSROOM_NOTES_VERSION,
        "mode": CLASSROOM_NOTES_MODE,
        "title": root["title"],
        "sections": sections,
        "highlights": highlights,
        "images": images,
        "formulas": formulas,
        "code_blocks": code_blocks,
        "references": references,
        "stats": {
            "section_count": len(sections),
            "highlight_count": len(highlights),
            "image_count": len(images),
            "formula_count": len(formulas),
            "code_block_count": len(code_blocks),
            "reference_count": len(references),
        },
    }


def _append_text_blocks(section: dict[str, Any], text: str, highlights: list[dict[str, Any]]) -> None:
    for value in _HIGHLIGHT.findall(text):
        highlights.append({"section_id": section["id"], "text": value.strip(), "kind": "highlight"})
    for value in _BOLD.findall(text):
        highlights.append({"section_id": section["id"], "text": value.strip(), "kind": "bold"})
    section["blocks"].append({"type": "paragraph", "text": text})


def _callout_kind(text: str) -> str:
    if "易错" in text:
        return "warning"
    if "核心结论" in text:
        return "conclusion"
    if "重点" in text:
        return "important"
    return "quote"


def _strip_markup(text: str) -> str:
    return _BOLD.sub(r"\1", _HIGHLIGHT.sub(r"\1", text)).strip()


def _citation_references(citations: list[CitationReference]) -> list[dict[str, Any]]:
    references: list[dict[str, Any]] = []
    for citation in citations:
        for slot in citation.slots:
            if slot.start_seconds is None:
                continue
            references.append({
                "citation_id": citation.id,
                "label": citation.label,
                "source_type": citation.source_type,
                "search_scope": citation.search_scope,
                "target_type": slot.target_type,
                "series_id": slot.series_id,
                "video_id": slot.video_id,
                "chapter_id": slot.chapter_id,
                "timestamp_seconds": float(slot.start_seconds),
                "end_seconds": float(slot.end_seconds) if slot.end_seconds is not None else None,
                "text": slot.text,
                "url": slot.url,
            })
    return references
