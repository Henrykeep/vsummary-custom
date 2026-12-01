"""Conservatively reject known Markdown shells without rewriting their content."""

from __future__ import annotations

import html
import re


_ATX_HEADING = re.compile(r"^ {0,3}#{1,6}(?:[ \t]+|$)")
_SETEXT_UNDERLINE = re.compile(r"^ {0,3}(?:=+|-+)[ \t]*$")
_THEMATIC_BREAK = re.compile(r"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})([^\r\n]*)$")
_OTHER_BLOCK = re.compile(r"^(?: {4}|\t)|^ {0,3}(?:>|[-+*][ \t]|\d+[.)][ \t]|\||<|\[\^|\$|\\[\[(])")
_ENTITY = re.compile(r"&(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9A-Fa-f]+);")
_LINK_DEFINITION = re.compile(
    r"^ {0,3}\[(?!\^)([^\[\]\\\r\n]+)\]:[ \t]*(?:<[^<>\r\n]*>|[^\s<>()]+)"
    r"(?:[ \t]+(?:\"[^\"\r\n]*\"|'[^'\r\n]*'|\([^()\r\n]*\)))?[ \t]*$"
)


def _blank(line: str) -> bool:
    return not _ENTITY.sub(lambda match: html.unescape(match[0]), line).strip()


def _link_definition(line: str) -> bool:
    match = _LINK_DEFINITION.fullmatch(line)
    return bool(match and match[1].strip())


def _fence(line: str):
    match = _FENCE.fullmatch(line)
    return match if match and not (match[1][0] == "`" and "`" in match[2]) else None


def _table_cells(line: str) -> list[str] | None:
    value = line.strip()
    if not value.startswith("|") or not value.endswith("|"):
        return None
    cells = value[1:-1].split("|")
    return cells if len(cells) >= 2 else None


def _empty_table_end(lines: list[str], index: int) -> int:
    header = _table_cells(lines[index])
    delimiter = _table_cells(lines[index + 1]) if index + 1 < len(lines) else None
    if not header or not all(_blank(cell) for cell in header) or not delimiter or len(header) != len(delimiter):
        return index
    if not all(re.fullmatch(r"[ \t]*:?-{3,}:?[ \t]*", cell) for cell in delimiter):
        return index
    end = index + 2
    while end < len(lines):
        cells = _table_cells(lines[end])
        if not cells or not all(_blank(cell) for cell in cells):
            break
        end += 1
    return end


def has_markdown_body(content: str) -> bool:
    """Return False only for recognized empty shells, not for semantic thinness."""
    lines = re.split(r"\r\n|\r|\n", content)
    index = 0
    while index < len(lines):
        line = lines[index]
        if line.startswith(("    ", "\t")) and line.strip():
            return True
        if _blank(line):
            index += 1
            continue
        fence = _fence(line)
        if fence:
            closing = re.compile(r"^ {0,3}" + re.escape(fence[1][0]) + "{" + str(len(fence[1])) + r",}[ \t]*$")
            index += 1
            while index < len(lines) and not closing.fullmatch(lines[index]):
                if lines[index].strip():
                    return True
                index += 1
            index += 1
            continue
        if _ATX_HEADING.match(line) or _THEMATIC_BREAK.fullmatch(line) or _link_definition(line):
            index += 1
            continue
        table_end = _empty_table_end(lines, index)
        if table_end > index:
            index = table_end
            continue
        if "|" in line or _OTHER_BLOCK.match(line):
            return True
        following = index + 1
        while following < len(lines) and not _blank(lines[following]):
            next_line = lines[following]
            if _SETEXT_UNDERLINE.fullmatch(next_line):
                index = following + 1
                break
            if "|" in next_line or _fence(next_line) or _ATX_HEADING.match(next_line) or _THEMATIC_BREAK.fullmatch(next_line) or _OTHER_BLOCK.match(next_line):
                return True
            following += 1
        else:
            return True
    return False
