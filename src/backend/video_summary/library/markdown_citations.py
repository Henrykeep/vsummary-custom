"""Rewrite explicit numeric references without rewriting Markdown syntax or code."""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Mapping
from dataclasses import dataclass
import re


@dataclass(frozen=True)
class NumericCitationMarker:
    start: int
    end: int
    citation_id: int


def _escaped(text: str, position: int) -> bool:
    cursor = position - 1
    while cursor >= 0 and text[cursor] == "\\":
        cursor -= 1
    return (position - cursor - 1) % 2 == 1


def _label(value: str) -> str:
    return " ".join(value.split()).casefold()


def _block_protection(text: str, *, protect_definitions: bool = True) -> tuple[bytearray, set[str]]:
    protected = bytearray(len(text))
    definitions: set[str] = set()
    fence_character = ""
    fence_length = 0
    offset = 0
    for line in text.splitlines(keepends=True):
        payload = re.sub(r"^(?:[ \t]{0,3}>[ \t]?)+", "", line)
        fence_payload = re.sub(r"^ {0,3}(?:[-+*]|\d+[.)])[ \t]+", "", payload)
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})([^\r\n]*)", fence_payload)
        is_protected = bool(fence_character)
        if fence_character:
            if marker and marker[1][0] == fence_character and len(marker[1]) >= fence_length and not marker[2].strip():
                fence_character = ""
                fence_length = 0
        elif marker and not (marker[1][0] == "`" and "`" in marker[2]):
            fence_character, fence_length = marker[1][0], len(marker[1])
            is_protected = True
        elif payload.startswith(("    ", "\t")):
            is_protected = True
        definition = re.match(r"^ {0,3}\[([^\]\r\n]+)\]:", payload) if protect_definitions else None
        if definition and not is_protected:
            definitions.add(_label(definition[1]))
            is_protected = True
        if is_protected:
            protected[offset:offset + len(line)] = b"\x01" * len(line)
        offset += len(line)
    return protected, definitions


def _delimiter_pairs(text: str, opening: str, closing: str) -> dict[int, int]:
    stack: list[int] = []
    pairs: dict[int, int] = {}
    for cursor, character in enumerate(text):
        if character not in {opening, closing} or _escaped(text, cursor):
            continue
        if character == opening:
            stack.append(cursor)
        elif stack:
            pairs[stack.pop()] = cursor + 1
    return pairs


def _closing_delimiter(text: str, start: int, delimiter: str, *, line_limit: bool = False) -> int | None:
    cursor = start + len(delimiter)
    while cursor < len(text):
        candidate = text.find(delimiter, cursor)
        if candidate < 0 or (line_limit and "\n" in text[start:candidate]):
            return None
        if not _escaped(text, candidate):
            return candidate + len(delimiter)
        cursor = candidate + len(delimiter)
    return None


def markdown_protected_spans(text: str, *, protect_links: bool = True, protect_definitions: bool = True) -> bytearray:
    """Return a source-offset mask for syntax that must not be rewritten."""
    protected, definitions = _block_protection(text, protect_definitions=protect_definitions)
    brackets = _delimiter_pairs(text, "[", "]")
    parentheses = _delimiter_pairs(text, "(", ")")
    backtick_runs: dict[int, list[int]] = {}
    for run in re.finditer(r"`+", text):
        backtick_runs.setdefault(len(run[0]), []).append(run.start())
    cursor = 0
    while cursor < len(text):
        if protected[cursor]:
            cursor += 1
            continue
        end = None
        character = text[cursor]
        if text.startswith((r"\(", r"\["), cursor) and not _escaped(text, cursor):
            closer = r"\)" if text[cursor + 1] == "(" else r"\]"
            closing = text.find(closer, cursor + 2)
            end = closing + 2 if closing >= 0 else None
        elif character == "`" and not _escaped(text, cursor):
            opener = re.compile(r"`+").match(text, cursor)[0]
            candidates = backtick_runs[len(opener)]
            candidate_index = bisect_left(candidates, cursor + len(opener))
            if candidate_index < len(candidates):
                end = candidates[candidate_index] + len(opener)
        elif character == "$" and not _escaped(text, cursor):
            delimiter = "$$" if text.startswith("$$", cursor) else "$"
            end = _closing_delimiter(text, cursor, delimiter, line_limit=len(delimiter) == 1)
        elif text.startswith("<!--", cursor):
            closing = text.find("-->", cursor + 4)
            end = closing + 3 if closing >= 0 else len(text)
        elif character == "<" and not _escaped(text, cursor):
            tag = re.compile(r"<(pre|code|script|style|textarea|kbd|math|a)\b[^>]*>", re.IGNORECASE).match(text, cursor)
            if tag:
                closing = re.search(rf"</{tag[1]}\s*>", text[cursor + len(tag[0]):], re.IGNORECASE)
                end = cursor + len(tag[0]) + closing.end() if closing else len(text)
            else:
                tag = re.compile(r"<(?:/?[A-Za-z][^>\r\n]*|[A-Za-z][A-Za-z0-9+.-]*:[^>\r\n]*|[^<>\s]+@[^<>\s]+)>").match(text, cursor)
                end = cursor + len(tag[0]) if tag else None
        elif protect_links and character == "[" and not _escaped(text, cursor):
            label_end = brackets.get(cursor)
            if label_end is not None:
                label_text = text[cursor + 1:label_end - 1]
                following = label_end
                while following < len(text) and text[following] in " \t\r\n":
                    following += 1
                if following < len(text) and text[following] == "(":
                    end = parentheses.get(following)
                elif following < len(text) and text[following] == "[":
                    reference_end = brackets.get(following)
                    if reference_end is not None:
                        reference_label = text[following + 1:reference_end - 1] or label_text
                        if _label(reference_label) in definitions:
                            end = reference_end
                if end is None and _label(label_text) in definitions:
                    end = label_end
                if end is None and cursor > 0 and text[cursor - 1] == "!" and not _escaped(text, cursor - 1):
                    end = label_end
        if end is not None:
            protected[cursor:end] = b"\x01" * (end - cursor)
            cursor = end
        else:
            cursor += 1
    return protected


def _inline_image_link_end(text: str, opening: int) -> int | None:
    cursor = opening + 1
    while cursor < len(text) and text[cursor].isspace():
        cursor += 1
    if cursor >= len(text):
        return None
    if text[cursor] == "<":
        cursor += 1
        while cursor < len(text) and text[cursor] != ">":
            if text[cursor] in "\r\n<":
                return None
            cursor += 2 if text[cursor] == "\\" else 1
        if cursor >= len(text):
            return None
        cursor += 1
    else:
        depth = 0
        while cursor < len(text):
            character = text[cursor]
            if character == "\\":
                if cursor + 1 >= len(text) or text[cursor + 1] in "\r\n":
                    return None
                cursor += 2
                continue
            if character.isspace():
                if depth:
                    return None
                break
            if character == "(":
                depth += 1
            elif character == ")":
                if not depth:
                    return cursor + 1
                depth -= 1
            elif character == "<" or ord(character) < 32:
                return None
            cursor += 1
        if depth:
            return None
    whitespace_start = cursor
    while cursor < len(text) and text[cursor].isspace():
        cursor += 1
    if cursor >= len(text):
        return None
    if text[cursor] == ")":
        return cursor + 1
    if cursor == whitespace_start or text[cursor] not in "\"'(":
        return None
    delimiter = text[cursor]
    closer = ")" if delimiter == "(" else delimiter
    title_start = cursor
    cursor += 1
    while cursor < len(text):
        if text[cursor] == "\\":
            cursor += 2
        elif text[cursor] == closer:
            break
        elif delimiter == "(" and text[cursor] == "(":
            return None
        else:
            cursor += 1
    if cursor >= len(text) or re.search(r"\n[ \t\r]*\n", text[title_start:cursor]):
        return None
    cursor += 1
    while cursor < len(text) and text[cursor].isspace():
        cursor += 1
    return cursor + 1 if cursor < len(text) and text[cursor] == ")" else None


def _image_reference_blocks(text: str, protected: bytearray) -> tuple[bytearray, set[str]]:
    """Recognize complete standalone definitions without letting prose define images."""
    block_protected, _ = _block_protection(text, protect_definitions=False)
    definitions: set[str] = set()
    paragraph_open = False
    offset = 0
    for line in text.splitlines(keepends=True):
        payload = line.rstrip("\r\n")
        first_content = offset + len(line) - len(line.lstrip(" \t"))
        definition = re.match(r"^ {0,3}\[([^\[\]\r\n]+)\]:[ \t]*(.*)", payload)
        if not payload.strip():
            paragraph_open = False
        elif block_protected[first_content]:
            if not (paragraph_open and payload.startswith(("    ", "\t"))):
                paragraph_open = False
        elif definition and not paragraph_open and not protected[first_content]:
            destination = definition[2].strip(" \t")
            wrapped = f"({destination})"
            label = _label(definition[1])
            if label and len(definition[1]) <= 999 and destination and _inline_image_link_end(wrapped, 0) == len(wrapped):
                definitions.add(label)
                protected[offset:offset + len(line)] = b"\x01" * len(line)
                block_protected[offset:offset + len(line)] = b"\x01" * len(line)
            else:
                paragraph_open = True
        elif re.match(r"^ {0,3}#{1,6}(?:[ \t]+|$)", payload):
            paragraph_open = False
        else:
            paragraph_open = True
        offset += len(line)
    return block_protected, definitions


def strip_markdown_image_links(markdown: str) -> str:
    """Remove generated image links while preserving code, math and ordinary prose."""
    protected = markdown_protected_spans(markdown, protect_links=False, protect_definitions=False)
    block_protected, definitions = _image_reference_blocks(markdown, protected)
    brackets = _delimiter_pairs(markdown, "[", "]")
    pieces: list[str] = []
    previous = 0
    for match in re.finditer(r"!\[", markdown):
        start = match.start()
        if start < previous or protected[start] or _escaped(markdown, start):
            continue
        label_end = brackets.get(start + 1)
        if label_end is None:
            continue
        if "\n" in markdown[start:label_end] or "\r" in markdown[start:label_end] or any(block_protected[start:label_end]):
            continue
        label_text = markdown[start + 2:label_end - 1]
        end = _inline_image_link_end(markdown, label_end) if markdown[label_end:label_end + 1] == "(" else None
        following = label_end
        while following < len(markdown) and markdown[following] in " \t\r\n":
            following += 1
        if end is None and markdown[following:following + 1] == "[":
            reference_end = brackets.get(following)
            if reference_end is not None:
                reference_label = markdown[following + 1:reference_end - 1] or label_text
                if _label(reference_label) in definitions:
                    end = reference_end
        if end is None and _label(label_text) in definitions:
            end = label_end
        if end is None or re.search(r"\n[ \t\r]*\n", markdown[start:end]) or any(block_protected[start:end]):
            continue
        pieces.append(markdown[previous:start])
        previous = end
    pieces.append(markdown[previous:])
    return "".join(pieces)


def follows_index_expression(text: str, position: int) -> bool:
    """Trace adjacent index groups to their identifier/call, not prose [1][2]."""
    cursor = position
    while cursor and text[cursor - 1] == "]":
        depth = 1
        cursor -= 1
        while cursor and depth:
            cursor -= 1
            if text[cursor] == "]":
                depth += 1
            elif text[cursor] == "[":
                depth -= 1
        if depth:
            return False
    preceding = text[cursor - 1] if cursor else ""
    return bool(preceding and (preceding == ")" or preceding.isascii() and (preceding.isalnum() or preceding == "_")))


def numeric_citation_markers(markdown: str, declared_ids: set[int] | None = None) -> list[NumericCitationMarker]:
    """Return ordinary-text references only; ambiguous indexing remains literal."""
    protected = markdown_protected_spans(markdown)
    markers: list[NumericCitationMarker] = []
    for match in re.finditer(r"\[([0-9]+)\]", markdown):
        start, end = match.span()
        if len(match[1]) > 18:
            continue
        citation_id = int(match[1])
        if declared_ids is not None and citation_id not in declared_ids:
            continue
        if any(protected[start:end]) or _escaped(markdown, start):
            continue
        preceding = markdown[start - 1] if start else ""
        following = markdown[end] if end < len(markdown) else ""
        if follows_index_expression(markdown, start) or preceding in ("[", "!"):
            continue
        if following and (following in "]" or following.isascii() and (following.isalnum() or following == "_")):
            continue
        markers.append(NumericCitationMarker(start, end, citation_id))
    return markers


def rewrite_numeric_citations(markdown: str, replacements: Mapping[int, int | str | None]) -> str:
    """Change only explicitly mapped references and preserve every other character."""
    pieces: list[str] = []
    cursor = 0
    for marker in numeric_citation_markers(markdown, set(replacements)):
        value = replacements[marker.citation_id]
        pieces.append(markdown[cursor:marker.start])
        pieces.append("" if value is None else f"[{value}]")
        cursor = marker.end
    pieces.append(markdown[cursor:])
    return "".join(pieces)
