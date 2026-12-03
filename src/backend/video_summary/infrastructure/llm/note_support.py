"""Payload models and markdown helpers shared by the AI note generator.

These definitions were extracted verbatim from ``litellm_note_generator`` and
are re-exported there so existing call sites, tests, and ``isinstance`` checks
keep using one class object. Nothing here depends on the generator classes.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace
from collections.abc import Callable
import json
import math
from pathlib import Path
import re
from typing import Annotated, Literal

from pydantic import BaseModel, Field, PrivateAttr, field_validator
from PIL import Image

from backend.core.citations import CitationReference, CitationSlot
from backend.core.errors import UserVisibleError
from backend.shared.llm import build_multimodal_user_content
from backend.shared.llm.diagnostics import log_llm_event
from backend.video_summary.infrastructure.visual_frame_pool import prepare_model_input_image
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    AiSummaryVisualEvidenceDTO,
    VideoSummaryDTO,
    VideoTranscriptDTO,
    VideoVisualInputFrameDTO,
)
from backend.video_summary.library.markdown_citations import markdown_protected_spans, numeric_citation_markers, rewrite_numeric_citations
from backend.video_summary.library.markdown_body import has_markdown_body
from backend.video_summary.library.note_images import (
    caption_verified_image_markers,
    format_note_image_timestamp,
    parse_note_image_markers,
    verified_visual_caption,
)
from backend.video_summary.library.usecases.ai_notes import constrain_ai_note_image_markers


# 笔记属于创作型任务：温度略高于 0，避免模型挑最保守的写法导致句式死板、篇幅偏短。
NOTE_TEMPERATURE = 0.3

class AiSummaryEvidencePayload(BaseModel):
    timestamp_seconds: float
    text: str = Field(min_length=1)


class AiSummaryCitationPayload(BaseModel):
    citation_id: int
    source_type: Literal["transcript", "visual"]
    timestamp_seconds: float
    source_id: str | None = None


class AiSummaryPayload(BaseModel):
    markdown: str = Field(min_length=1, description="整篇最终 Markdown 笔记的字符串行数组，包含一级标题、空行和全部章节正文、解释、步骤与例子。每个元素是一行，空行用空字符串表示，保留代码缩进；按顺序用换行连接得到完整笔记。不是标题字段，不得只写标题。详略由所选风格决定，不设正文固定字数或行数上限。")
    visual_evidence: list[AiSummaryEvidencePayload] = Field(default_factory=list)
    citations: list[AiSummaryCitationPayload] = Field(default_factory=list)

    @field_validator("markdown", mode="before", json_schema_input_type=Annotated[list[str], Field(min_length=1)])
    @classmethod
    def join_markdown_lines(cls, value):
        if isinstance(value, str):
            return value
        if not isinstance(value, list) or not value or any(not isinstance(line, str) for line in value):
            raise ValueError("AI 概括正文必须是非空的字符串行数组。")
        return "\n".join(value)

    @field_validator("markdown")
    @classmethod
    def nonempty_markdown(cls, value):
        if not value.strip():
            raise ValueError("AI 概括正文不能仅包含空白。")
        return _repair_flattened_note_markdown(value)


class AiNoteImageFactsPayload(BaseModel):
    image_id: str
    facts: list[AiSummaryEvidencePayload] = Field(default_factory=list)
    uncertainty: str = ""


class AiNoteVisualPayload(BaseModel):
    images: list[AiNoteImageFactsPayload]
    _degraded_image_ids: tuple[str, ...] = PrivateAttr(default=())


@dataclass(frozen=True)
class _NoteSource:
    source_id: str
    source_type: str
    start: float
    end: float
    text: str
    order: int


@dataclass(frozen=True)
class _NoteRequest:
    messages: list[dict[str, object]]
    response_model: type[BaseModel]
    image_tokens: tuple[int, ...] = ()
    temperature: float = NOTE_TEMPERATURE
    timeout: float | None = None
    retries: int = 2
    first_chunk_timeout: float | None = None
    visual_title: str | None = None
    visual_catalog: tuple[tuple[str, tuple[float, ...]], ...] = ()
    # Transport/recovery controls deliberately stay out of checkpoint
    # identity. The callback is the request's complete business acceptance
    # check, applied before a hedged candidate may displace the primary.
    candidate_validator: Callable[[BaseModel], object] | None = None
    part_index: int | None = None
    part_total: int | None = None


@dataclass(frozen=True)
class _VisualBatchPlan:
    """Immutable visual work produced before the parent starts any request."""

    requests: tuple[_NoteRequest, ...]


@dataclass(frozen=True)
class _VisualInput:
    image_id: str
    frame: VideoVisualInputFrameDTO
    timestamps: tuple[float, ...]
    model_input_path: Path
    image_part: dict[str, object]
    estimated_tokens: int
    jpeg_bytes: int
    base64_bytes: int


def _visual_payload_is_degraded(payload: BaseModel) -> bool:
    return bool(getattr(payload, "_degraded_image_ids", ()))


def _specific_visual_uncertainty(value: str) -> bool:
    """Only suppress known blanket disclaimers, never a specific unknown."""
    if not value.strip():
        return False
    generic = re.compile(
        r"(?:部分(?:通用)?小字(?:无法确认|无法辨认|看不清)"
        r"|拼图不代表完整视频|(?:本批|本次)?拼图不代表完整视频覆盖)",
    )
    clauses = [part.strip() for part in re.split(r"[。；;\r\n]+", value) if part.strip()]
    return not clauses or not all(generic.fullmatch(part) for part in clauses)


def _note_time_label(seconds: float) -> str:
    total = int(seconds)
    hours, remainder = divmod(total, 3600)
    minutes, seconds = divmod(remainder, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}" if hours else f"{minutes:02}:{seconds:02}"


def _note_is_obviously_thin(note: GeneratedVideoAiNoteDTO, transcript: VideoTranscriptDTO) -> bool:
    """Flag drastic compression for a source-grounded review, not certify quality.

    A short explanation can legitimately teach a short lesson. Only substantial
    sources reduced to a tiny fraction of visible body trigger another request;
    ordinary detailed output incurs no extra model call. Length is an anomaly
    signal, while the reviewer still checks actual teaching content and evidence.
    """
    source_chars = sum(len(re.sub(r"\s+", "", segment.text)) for segment in transcript.segments)
    if source_chars < 2_000:
        return False
    body = rewrite_numeric_citations(
        note.content, {int(citation.id): None for citation in note.citations if citation.id.isdigit()}
    )
    for marker in reversed(parse_note_image_markers(body)):
        body = body[:marker.start] + body[marker.end:]
    protected = markdown_protected_spans(body)
    offset = 0
    prose = []
    generated_notice_section = False
    for line in body.splitlines(keepends=True):
        heading = re.match(r"^[ \t]{0,3}#{1,6}[ \t]+", line)
        if heading is not None and not protected[offset]:
            generated_notice_section = line[heading.end():].strip() in {
                "无法读取的画面", "画面中未确认的细节",
            }
        elif not generated_notice_section:
            prose.append(line)
        offset += len(line)
    body_chars = len(re.sub(r"\s+", "", "".join(prose)))
    return body_chars < max(240, source_chars // 10)


def _note_checkpoint_payload(note: GeneratedVideoAiNoteDTO) -> dict:
    payload = asdict(note)
    payload["citations"] = [citation.model_dump(mode="json") for citation in note.citations]
    return payload


def _note_steps_checkpoint(steps: list[dict]) -> dict:
    return {"checkpoint_kind": "ai-summary-steps", "version": 1, "steps": list(steps)}


def _note_steps_from_checkpoint(payload: dict | None) -> list[dict]:
    if not isinstance(payload, dict) or payload.get("checkpoint_kind") != "ai-summary-steps" or payload.get("version") != 1:
        return []
    entries = payload.get("steps")
    if not isinstance(entries, list):
        return []
    steps = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("identity"), str) or not isinstance(entry.get("response"), dict):
            break
        steps.append(entry)
    return steps


def _prepare_visual_input(image_id: str, frame: VideoVisualInputFrameDTO) -> _VisualInput:
    timestamps = _frame_times(frame)
    try:
        model_input_path = prepare_model_input_image(frame.image_path)
        content = build_multimodal_user_content(text="", image_paths=[model_input_path])
    except (OSError, ValueError) as error:
        raise UserVisibleError(
            "ai_note_image_prepare_failed",
            f"无法准备 {image_id} 的安全模型输入副本；未裁切画面，也未改用原始大图。",
        ) from error
    image_part = content[1]
    url = image_part["image_url"]["url"]
    return _VisualInput(
        image_id=image_id,
        frame=frame,
        timestamps=timestamps,
        model_input_path=model_input_path,
        image_part=image_part,
        estimated_tokens=_image_token_estimate(model_input_path),
        jpeg_bytes=model_input_path.stat().st_size,
        base64_bytes=len(url.split(",", 1)[1].encode("ascii")),
    )


def _image_token_estimate(path: Path) -> int:
    """用原始尺寸的32像素patch和512像素tile两种保守近似，不把base64长度当token。"""
    with Image.open(path) as image:
        width, height = image.size
    return max(4096, math.ceil(width / 32) * math.ceil(height / 32) * 2,
               85 + 170 * math.ceil(width / 512) * math.ceil(height / 512))


def _note_request_tokens(messages, response_format, image_tokens: tuple[int, ...]) -> int:
    normalized = []
    image_count = 0
    for message in messages:
        item = dict(message)
        content = item.get("content")
        if isinstance(content, list):
            parts = []
            for part in content:
                if part.get("type") == "image_url":
                    image_count += 1
                    parts.append({"type": "image_url"})
                else:
                    parts.append(part)
            item["content"] = parts
        normalized.append(item)
    if image_count and image_count != len(image_tokens):
        raise UserVisibleError("ai_note_image_budget_invalid", "图片预算与实际请求图片数量不一致，已停止发送。")
    schema = response_format.model_json_schema() if isinstance(response_format, type) else response_format
    text = json.dumps(normalized, ensure_ascii=False) + (json.dumps(schema, ensure_ascii=False) if schema is not None else "")
    return (len(text.encode("utf-8")) + 2) // 3 + sum(image_tokens) + 256


def _note_request_serialized_bytes(messages, response_format) -> int:
    """Return the byte size of the deterministic request material sent to a provider."""
    schema = response_format.model_json_schema() if isinstance(response_format, type) else response_format
    payload = {"messages": messages, "response_format": schema}
    return len(json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8"))


def _frame_times(frame: VideoVisualInputFrameDTO) -> tuple[float, ...]:
    if frame.evidence_timestamps:
        values = frame.evidence_timestamps
    elif frame.chapter_id != "visual-frame-pool":
        values = (frame.timestamp_seconds,)
    else:
        raise UserVisibleError("ai_note_visual_mapping_missing", "九宫格缺少每图真实时间映射，不能推测其中画面的来源；请重新生成帧池。")
    if not values or any(not math.isfinite(value) or value < 0 for value in values):
        raise UserVisibleError("ai_note_visual_mapping_invalid", "图片来源时间必须为有限非负值。")
    return tuple(values)


def _exact_visual_time(value: float, allowed: tuple[float, ...]) -> float | None:
    return next((timestamp for timestamp in allowed if math.isfinite(value) and abs(timestamp - value) <= 0.0011), None)


def _render_note_sources(sources: list[_NoteSource]) -> str:
    return "\n\n".join(
        f"<source source_id={source.source_id} source_type={source.source_type} start={source.start:.3f} end={source.end:.3f}>\n"
        f"{source.text}\n</source>" for source in sources
    )


def _note_part_result(payload: AiSummaryPayload, sources: list[_NoteSource], transcript: VideoTranscriptDTO):
    _require_note_body(payload.markdown)
    by_source = {source.source_id: source for source in sources}
    declared = {item.citation_id for item in payload.citations}
    counts = {identifier: sum(item.citation_id == identifier for item in payload.citations) for identifier in declared}
    markers = numeric_citation_markers(payload.markdown, declared)
    marker_counts = {identifier: sum(marker.citation_id == identifier for marker in markers) for identifier in declared}
    citations = []
    invalid = {}
    for citation in payload.citations:
        source = by_source.get(citation.source_id)
        if (citation.citation_id < 1 or counts[citation.citation_id] != 1 or marker_counts[citation.citation_id] < 1
                or source is None or source.source_type != citation.source_type
                or not math.isfinite(citation.timestamp_seconds) or abs(source.start - citation.timestamp_seconds) > 0.0011):
            invalid[citation.citation_id] = None
            continue
        citations.append(CitationReference(id=str(citation.citation_id), label=transcript.title,
            source_type=source.source_type, search_scope=source.source_type,
            slots=[CitationSlot(slot=1, target_type="video", series_id=transcript.series_id,
                video_id=transcript.video_id, video_title=transcript.title, start_seconds=source.start,
                end_seconds=source.end, text=source.text),
                *([CitationSlot(slot=2, target_type="transcript", series_id=transcript.series_id,
                    video_id=transcript.video_id, video_title=transcript.title, start_seconds=source.start,
                    end_seconds=source.end, text=source.text)] if source.source_type == "transcript" else [])]))
    _require_verified_citations(payload.citations, citations, markdown=payload.markdown)
    markdown = rewrite_numeric_citations(payload.markdown, invalid)
    valid_times = tuple(source.start for source in sources if source.source_type in {"transcript", "visual"})
    parts = []
    previous = 0
    for marker in parse_note_image_markers(markdown):
        parts.append(markdown[previous:marker.start])
        if any(abs(marker.seconds - timestamp) <= 0.0011 for timestamp in valid_times):
            parts.append(marker.raw)
        previous = marker.end
    parts.append(markdown[previous:])
    return "".join(parts), citations


def _require_verified_citations(
    declared: list[AiSummaryCitationPayload] | list[CitationReference],
    verified: list[CitationReference],
    *,
    markdown: str | None = None,
) -> None:
    if markdown is not None:
        declared_ids = {
            int(item.citation_id) if isinstance(item, AiSummaryCitationPayload) else int(item.id)
            for item in declared
        }
        undeclared = {
            marker.citation_id
            for marker in numeric_citation_markers(markdown)
            if marker.citation_id not in declared_ids
        }
        if undeclared:
            raise UserVisibleError(
                "ai_note_citations_undeclared",
                "正文含未声明的引用编号，未覆盖原有笔记。",
            )
    if declared and not verified:
        raise UserVisibleError("ai_note_citations_unverified", "返回的来源定位均无法校验，未覆盖原有笔记。")


def _require_note_body(markdown: str) -> None:
    if not has_markdown_body(markdown):
        raise UserVisibleError("ai_note_body_missing", "模型只返回标题、空白或空格式框架，没有生成该部分正文；未覆盖已有笔记。")


def _repair_flattened_note_markdown(markdown: str) -> str:
    if "\n" in markdown or "\r" in markdown or not re.match(r"^[ \t]{0,3}#{1,6}[ \t]+\S", markdown):
        return markdown
    if re.search(r"~{3,}", markdown):
        return markdown
    protected = markdown_protected_spans(markdown)
    if any(not protected[match.start()] for match in re.finditer(r"`+", markdown)):
        return markdown
    section_boundaries = [match for match in re.finditer(r"[ \t]{2,}(?=#{2,6}[ \t]+\S)", markdown)
        if not protected[match.end()]]
    if not section_boundaries:
        return markdown
    pieces = []
    previous = 0
    for match in re.finditer(r"[ \t]{2,}", markdown):
        if match.start() == 0 or match.end() == len(markdown) or any(protected[match.start():match.end()]):
            continue
        pieces.extend([markdown[previous:match.start()], "\n\n"])
        previous = match.end()
    if not pieces:
        return markdown
    pieces.append(markdown[previous:])
    repaired = "".join(pieces)
    log_llm_event("ai_note_flattened_markdown_repaired", characters=len(markdown),
        paragraph_boundaries=repaired.count("\n\n"))
    return repaired


def _prepare_note_part_for_merge(markdown, citations):
    """Reject undeclared prose citations without changing protected Markdown literals."""
    _require_verified_citations(citations, citations, markdown=markdown)
    return markdown


def _demote_note_headings(markdown: str) -> str:
    """Join independently written parts into one natural heading hierarchy."""
    # Heading edits must not normalise the learner-visible transcript.  A
    # model part can legitimately contain CRLF or lone CR inside an echoed
    # source block, and `splitlines()` would silently turn those bytes into
    # `\n`.  Work on line bodies while retaining each original line ending.
    raw_lines = markdown.splitlines(keepends=True)
    lines = []
    endings = []
    for raw_line in raw_lines:
        line = raw_line.rstrip("\r\n")
        lines.append(line)
        endings.append(raw_line[len(line):])

    protected = markdown_protected_spans(markdown)
    headings = []
    offset = 0
    for index, line in enumerate(lines):
        match = re.match(
            r"^([ \t]{0,3})(#{1,6})([ \t]+)(\S.*)$",
            line,
        )
        if match is not None and not protected[offset + match.start(2)]:
            headings.append((index, match))
        offset += len(raw_lines[index])
    if not headings:
        return markdown

    drop: set[int] = set()
    replacement_titles: dict[int, str] = {}
    processing_title = re.compile(
        r"^(?:(?:课程材料|原始材料|材料|资料|内容)\s*)?"
        r"(?:"
        r"第\s*\d+(?:\s*(?:/|of)\s*\d+)?\s*(?:批次|部分|批)"
        r"|(?:part|batch)\s*#?\s*\d+(?:\s*(?:/|of)\s*\d+)?"
        r")"
        r"(?=$|[\s:：—–-])",
        re.IGNORECASE,
    )
    for index, match in headings:
        title = match.group(4)
        marker = processing_title.match(title)
        if marker is None:
            continue
        retained = re.sub(r"^[\s:：—–-]+", "", title[marker.end():])
        if retained:
            replacement_titles[index] = retained
        else:
            drop.add(index)

    output = list(lines)
    first_index = headings[0][0]
    level_shift = 0 if first_index in drop else 1
    for index, match in headings:
        if index in drop:
            continue
        level = min(6, max(2, len(match.group(2)) + level_shift))
        output[index] = (
            match.group(1)
            + "#" * level
            + match.group(3)
            + replacement_titles.get(index, match.group(4))
        )
    reconstructed = []
    for index, line in enumerate(output):
        if index in drop:
            continue
        reconstructed.append(line)
        reconstructed.append(endings[index])
    cleaned = "".join(reconstructed)
    return re.sub(r"\A(?:[ \t]*(?:\r\n|\r|\n))+", "", cleaned)


def _merge_note_parts(title, parts, evidence, notices, *, note_visual_mode, note_max_images, note_image_min_gap_seconds, visual_gaps=()):
    parts = [
        (_prepare_note_part_for_merge(markdown, citations), citations)
        for markdown, citations in parts
    ]
    reserved = {int(match.group(1)) for value in [title, *notices, *visual_gaps]
        for match in re.finditer(r"\[([0-9]{1,18})\]", value)}
    for markdown, citations in parts:
        declared = {int(citation.id) for citation in citations}
        recognized = {(marker.start, marker.end) for marker in numeric_citation_markers(markdown, declared)}
        for match in re.finditer(r"\[(\d+)\]", markdown):
            if len(match.group(1)) <= 18 and (match.start(), match.end()) not in recognized:
                reserved.add(int(match.group(1)))
    next_id = 1
    display_title = title if len(title) <= 1024 else title[:1023] + "…"
    content = [f"# {display_title}"]
    if display_title != title:
        content.append(f"完整视频标题：{title}")
    result_citations = []
    for index, (markdown, citations) in enumerate(parts, 1):
        mapping = {}
        for citation in citations:
            while next_id in reserved:
                next_id += 1
            mapping[int(citation.id)] = next_id
            result_citations.append(citation.model_copy(update={"id": str(next_id)}))
            next_id += 1
        rewritten = rewrite_numeric_citations(markdown, mapping)
        content.append(_demote_note_headings(rewritten).strip())
    if notices:
        content.extend(["## 无法读取的画面", "\n\n".join(notices)])
    if visual_gaps:
        content.extend(["## 画面中未确认的细节", "\n\n".join(dict.fromkeys(visual_gaps))])
    return GeneratedVideoAiNoteDTO(content="\n\n".join(content), note_visual_mode=note_visual_mode,
        note_max_images=note_max_images, note_image_min_gap_seconds=note_image_min_gap_seconds,
        visual_evidence=tuple(evidence), citations=tuple(result_citations))


def _note_from_checkpoint(payload: dict) -> GeneratedVideoAiNoteDTO:
    if not isinstance(payload["content"], str) or not payload["content"].strip():
        raise ValueError("Invalid cached note")
    evidence = [AiSummaryEvidencePayload.model_validate(item) for item in payload["visual_evidence"]]
    return GeneratedVideoAiNoteDTO(
        content=payload["content"], note_visual_mode=payload["note_visual_mode"],
        note_max_images=int(payload["note_max_images"]), note_image_min_gap_seconds=float(payload["note_image_min_gap_seconds"]),
        visual_evidence=tuple(AiSummaryVisualEvidenceDTO(timestamp_seconds=item.timestamp_seconds, text=item.text) for item in evidence),
        citations=tuple(CitationReference.model_validate(item) for item in payload["citations"]),
    )


def _validated_note_from_checkpoint(payload: dict, arguments: dict) -> GeneratedVideoAiNoteDTO:
    """Reapply current acceptance rules before serving a complete checkpoint."""
    note = _note_from_checkpoint(payload)
    if (
        note.note_visual_mode != arguments["note_visual_mode"]
        or note.note_max_images != int(arguments["note_max_images"])
        or not math.isclose(
            note.note_image_min_gap_seconds,
            float(arguments["note_image_min_gap_seconds"]),
            abs_tol=0.001,
        )
    ):
        raise ValueError("Cached note settings no longer match this generation.")
    try:
        finalized = _finalize_ai_summary_images(
            note=note,
            duration_seconds=arguments["transcript"].duration_seconds,
        )
    except (UserVisibleError, ValueError, TypeError) as error:
        raise ValueError("Cached note no longer passes body and image checks.") from error
    if finalized.content != note.content:
        raise ValueError("Cached note changed under current body or image checks.")
    _validate_cached_note_citations(note, arguments)
    return finalized


def _validate_cached_note_citations(
    note: GeneratedVideoAiNoteDTO,
    arguments: dict,
) -> None:
    """Validate cached citations and markers against the current full sources."""
    transcript = arguments["transcript"]
    visual_context = arguments["visual_context"]
    transcript_sources = [
        (segment.start_seconds, segment.end_seconds, segment.text)
        for segment in transcript.segments
        if segment.text.strip()
    ]
    allowed_visual_times: tuple[float, ...] = ()
    if arguments["multimodal_enabled"] and visual_context.frames:
        allowed_visual_times = tuple(
            timestamp
            for frame in visual_context.frames
            for timestamp in _frame_times(frame)
        )
    visual_sources = []
    for evidence in note.visual_evidence:
        if (
            not evidence.text.strip()
            or _exact_visual_time(evidence.timestamp_seconds, allowed_visual_times) is None
        ):
            raise ValueError("Cached visual evidence is no longer supported by the current frames.")
        visual_sources.append((evidence.timestamp_seconds, evidence.timestamp_seconds, evidence.text))
    reference_texts = [
        text
        for text in (
            _extract_summary_text(arguments.get("summary")),
            _build_outline_text(arguments.get("summary")),
            visual_context.evidence_text
            if arguments["multimodal_enabled"] and visual_context.frames
            else "",
        )
        if text.strip()
    ]

    declared_ids: set[int] = set()
    for citation in note.citations:
        if not citation.id.isdecimal():
            raise ValueError("Cached citation id is invalid.")
        identifier = int(citation.id)
        if identifier < 1 or identifier in declared_ids:
            raise ValueError("Cached citation ids must be unique positive integers.")
        declared_ids.add(identifier)
        if citation.label != transcript.title or citation.search_scope != citation.source_type:
            raise ValueError("Cached citation metadata does not match this video.")
        slots = citation.slots
        if citation.source_type == "transcript":
            if len(slots) != 2 or slots[0].target_type != "video" or slots[1].target_type != "transcript":
                raise ValueError("Cached transcript citation is malformed.")
        elif citation.source_type in {"visual", "reference"}:
            if len(slots) != 1 or slots[0].target_type != "video":
                raise ValueError("Cached visual or reference citation is malformed.")
        else:
            raise ValueError("Cached citation has an unsupported source type.")
        for slot in slots:
            if (
                slot.series_id not in {None, transcript.series_id}
                or slot.video_id != transcript.video_id
                or slot.video_title != transcript.title
                or slot.start_seconds is None
                or slot.end_seconds is None
                or (slot.text is not None and not isinstance(slot.text, str))
            ):
                raise ValueError("Cached citation slots do not match the current video.")
        primary = slots[0]
        if citation.source_type == "transcript":
            transcript_slot = slots[1]
            if primary.text is not None and primary.text != transcript_slot.text:
                raise ValueError("Cached transcript video slot text does not match its source slot.")
            if not any(
                math.isclose(primary.start_seconds, start, abs_tol=0.0011)
                and math.isclose(primary.end_seconds, end, abs_tol=0.0011)
                and math.isclose(
                    transcript_slot.start_seconds,
                    start,
                    abs_tol=0.0011,
                )
                and math.isclose(
                    transcript_slot.end_seconds,
                    end,
                    abs_tol=0.0011,
                )
                and bool(transcript_slot.text)
                and transcript_slot.text in text
                for start, end, text in transcript_sources
            ):
                raise ValueError("Cached transcript citation does not match a source segment.")
        elif citation.source_type == "visual":
            if (
                not primary.text
                or not math.isclose(primary.start_seconds, primary.end_seconds, abs_tol=0.0011)
                or not any(
                    math.isclose(primary.start_seconds, start, abs_tol=0.0011)
                    and primary.text in text
                    for start, _end, text in visual_sources
                )
            ):
                raise ValueError("Cached visual citation does not match retained evidence.")
        elif (
            not primary.text
            or not math.isclose(primary.start_seconds, 0, abs_tol=0.0011)
            or not math.isclose(primary.end_seconds, 0, abs_tol=0.0011)
            or not any(primary.text in text for text in reference_texts)
        ):
            raise ValueError("Cached reference citation no longer matches the current inputs.")

    markers = numeric_citation_markers(note.content)
    marker_ids = {marker.citation_id for marker in markers}
    if any(marker_id not in declared_ids for marker_id in marker_ids):
        raise ValueError("Cached note contains an undeclared citation marker.")
    if declared_ids != marker_ids:
        raise ValueError("Cached citation declarations are not used by the note body.")


def _finalize_ai_summary_images(
    *,
    note: GeneratedVideoAiNoteDTO,
    duration_seconds: float,
) -> GeneratedVideoAiNoteDTO:
    enabled = note.note_visual_mode == "screenshots"
    duration = duration_seconds if duration_seconds is not None else float("inf")
    content = constrain_ai_note_image_markers(
        note.content,
        duration_seconds=duration,
        enabled=enabled,
        max_images=note.note_max_images,
        min_gap_seconds=note.note_image_min_gap_seconds,
    )
    if enabled:
        content = _illustrate_verified_visual_paragraphs(note, content, duration)
        content = caption_verified_image_markers(note, content)
    _require_note_body(content)
    return replace(note, content=content)


def _illustrate_verified_visual_paragraphs(note: GeneratedVideoAiNoteDTO, content: str, duration: float) -> str:
    """Fill omitted screenshots only where a retained visual source is explained.

    Existing image choices take priority. No new claim, caption, citation or
    guessed frame is introduced, and structured Markdown blocks stay untouched.
    """
    times = [marker.seconds for marker in parse_note_image_markers(content) if marker.seconds <= duration]
    if len(times) >= note.note_max_images:
        return content
    visual_times = {}
    for citation in note.citations:
        if citation.source_type != "visual" or not citation.id.isdigit():
            continue
        slots = [slot for slot in citation.slots if slot.target_type == "video"]
        if len(slots) != 1 or slots[0].start_seconds is None:
            continue
        timestamp = slots[0].start_seconds
        if not math.isfinite(timestamp) or not 0 <= timestamp <= duration:
            continue
        if verified_visual_caption(note, timestamp):
            visual_times[int(citation.id)] = timestamp
    markers = numeric_citation_markers(content, set(visual_times))
    blocks = []
    start = 0
    for separator in re.finditer(r"\r?\n[ \t]*\r?\n", content):
        blocks.append((start, separator.start()))
        start = separator.end()
    blocks.append((start, len(content)))
    insertions: dict[int, list[str]] = {}
    for marker in markers:
        timestamp = visual_times[marker.citation_id]
        if len(times) >= note.note_max_images:
            continue
        if any(abs(timestamp - previous) < max(.0011, note.note_image_min_gap_seconds) for previous in times):
            continue
        block = next(((left, right) for left, right in blocks if left <= marker.start < right), None)
        if block is None:
            continue
        lines = content[block[0]:block[1]].splitlines()
        if any(line.startswith(("    ", "\t")) or re.match(
                r"^\s*(?:#{1,6}(?:\s|$)|>|[-*+]\s|\d+[.)]\s|\||<|```|~~~|[-=]{3,}\s*$)", line)
               or "|" in line for line in lines):
            continue
        insertions.setdefault(block[1], []).append(f"[[IMG:{format_note_image_timestamp(timestamp)}]]")
        times.append(timestamp)
    newline = "\r\n" if "\r\n" in content else "\n"
    for position in sorted(insertions, reverse=True):
        images = (newline * 2).join(insertions[position])
        content = content[:position] + newline * 2 + images + content[position:]
    return content


def _to_generated_note(
    *,
    payload: AiSummaryPayload,
    transcript: VideoTranscriptDTO,
    allowed_timestamps: tuple[float, ...],
    note_visual_mode: str,
    note_max_images: int,
    note_image_min_gap_seconds: float,
) -> GeneratedVideoAiNoteDTO:
    evidence = _validated_visual_evidence(payload.visual_evidence, allowed_timestamps)
    markdown, citations = _drop_unverified_visual_citations(
        markdown=payload.markdown,
        citations=payload.citations,
        visual_evidence=evidence,
    )
    citations = _build_ai_summary_citations(
        markdown=markdown,
        citations=citations,
        transcript=transcript,
        visual_evidence=evidence,
    )
    _require_verified_citations(payload.citations, citations, markdown=payload.markdown)
    return GeneratedVideoAiNoteDTO(
        content=markdown.strip(),
        note_visual_mode=note_visual_mode,
        note_max_images=note_max_images,
        note_image_min_gap_seconds=note_image_min_gap_seconds,
        visual_evidence=tuple(evidence),
        citations=tuple(citations),
    )


def _validated_visual_evidence(
    evidence_payload: list[AiSummaryEvidencePayload],
    allowed_timestamps: tuple[float, ...],
) -> list[AiSummaryVisualEvidenceDTO]:
    evidence: list[AiSummaryVisualEvidenceDTO] = []
    seen: set[tuple[float, str]] = set()
    for item in evidence_payload:
        timestamp = _resolve_visual_evidence_timestamp(item.timestamp_seconds, allowed_timestamps)
        text = item.text.strip()
        key = (timestamp, text) if timestamp is not None else None
        if key is None or not text or key in seen:
            continue
        seen.add(key)
        evidence.append(AiSummaryVisualEvidenceDTO(timestamp_seconds=timestamp, text=text))
    return evidence


def _to_generated_note_with_degraded_citations(
    *,
    payload: AiSummaryPayload,
    transcript: VideoTranscriptDTO,
    allowed_timestamps: tuple[float, ...],
    note_visual_mode: str,
    note_max_images: int,
    note_image_min_gap_seconds: float,
) -> GeneratedVideoAiNoteDTO:
    """Keep a completed note when the model still returns invalid citation metadata."""

    evidence = _validated_visual_evidence(payload.visual_evidence, allowed_timestamps)
    markdown, citations = _drop_unverified_citations(
        markdown=payload.markdown,
        citations=payload.citations,
        transcript=transcript,
        visual_evidence=evidence,
    )
    citations = _build_ai_summary_citations(
        markdown=markdown,
        citations=citations,
        transcript=transcript,
        visual_evidence=evidence,
    )
    _require_verified_citations(payload.citations, citations, markdown=payload.markdown)
    return GeneratedVideoAiNoteDTO(
        content=markdown.strip(),
        note_visual_mode=note_visual_mode,
        note_max_images=note_max_images,
        note_image_min_gap_seconds=note_image_min_gap_seconds,
        visual_evidence=tuple(evidence),
        citations=tuple(citations),
    )


def _extract_summary_text(summary: VideoSummaryDTO | None) -> str:
    """取出概况里的核心问题描述。

    只在取值确实是字符串时返回，避免把缺失字段的 `None` 变成 `"None"` 注入提示词。
    """
    if summary is None:
        return ""
    value = summary.summary.get("core_problem")
    return str(value).strip() if isinstance(value, str) else ""


def _build_outline_text(summary: VideoSummaryDTO | None) -> str:
    """把概况的章节标题整理成参考大纲。

    笔记生成时参考该大纲，可以让章节划分与原片既有结构保持一致，
    而不是完全由模型自行切分。
    """
    if summary is None:
        return ""
    chapters = summary.summary.get("chapters")
    if not isinstance(chapters, list):
        return ""
    lines: list[str] = []
    for index, chapter in enumerate(chapters, start=1):
        if not isinstance(chapter, dict):
            continue
        chapter_title = str(chapter.get("title") or "").strip()
        if not chapter_title:
            continue
        lines.append(f"{index}. {chapter_title}")
    return "\n".join(lines)


def _format_timestamp(seconds: float) -> str:
    whole_seconds = max(0, int(seconds))
    minutes, seconds_part = divmod(whole_seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02d}:{minutes:02d}:{seconds_part:02d}" if hours else f"{minutes:02d}:{seconds_part:02d}"


def _resolve_visual_evidence_timestamp(value: float, allowed: tuple[float, ...]) -> float | None:
    """把九宫格显示到秒的模型输出回填为真实候选帧时间。"""
    if not allowed:
        return None
    candidate = min(allowed, key=lambda timestamp: abs(timestamp - value))
    return candidate if abs(candidate - value) <= 1.0 else None


def _drop_unverified_visual_citations(
    *,
    markdown: str,
    citations: list[AiSummaryCitationPayload],
    visual_evidence: list[AiSummaryVisualEvidenceDTO],
) -> tuple[str, list[AiSummaryCitationPayload]]:
    """Remove model-only visual references instead of rejecting the whole note."""

    retained = [
        citation
        for citation in citations
        if citation.source_type != "visual" or _resolve_visual_evidence(citation.timestamp_seconds, visual_evidence) is not None
    ]
    retained_ids = {citation.citation_id for citation in retained}
    removed_ids = {citation.citation_id: None for citation in citations if citation.citation_id not in retained_ids}
    return rewrite_numeric_citations(markdown, removed_ids), retained


def _drop_unverified_citations(
    *,
    markdown: str,
    citations: list[AiSummaryCitationPayload],
    transcript: VideoTranscriptDTO,
    visual_evidence: list[AiSummaryVisualEvidenceDTO],
) -> tuple[str, list[AiSummaryCitationPayload]]:
    """Remove unusable citation markers while retaining verified sources."""

    declared_by_id: dict[int, AiSummaryCitationPayload] = {}
    duplicate_ids: set[int] = set()
    for citation in citations:
        if citation.citation_id in declared_by_id:
            duplicate_ids.add(citation.citation_id)
        else:
            declared_by_id[citation.citation_id] = citation
    marker_counts: dict[int, int] = {}
    for marker in numeric_citation_markers(markdown, set(declared_by_id)):
        citation_id = marker.citation_id
        marker_counts[citation_id] = marker_counts.get(citation_id, 0) + 1

    retained_ids = {
        citation_id
        for citation_id, citation in declared_by_id.items()
        if citation_id >= 1
        and citation_id not in duplicate_ids
        and marker_counts.get(citation_id, 0) >= 1
        and _citation_is_verified(citation, transcript, visual_evidence)
    }
    removed_ids = {citation_id: None for citation_id in declared_by_id if citation_id not in retained_ids}
    return rewrite_numeric_citations(markdown, removed_ids), [declared_by_id[citation_id] for citation_id in sorted(retained_ids)]


def _citation_is_verified(
    citation: AiSummaryCitationPayload,
    transcript: VideoTranscriptDTO,
    visual_evidence: list[AiSummaryVisualEvidenceDTO],
) -> bool:
    if citation.timestamp_seconds < 0:
        return False
    if citation.source_type == "transcript":
        return _resolve_transcript_segment(citation.timestamp_seconds, transcript) is not None
    return _resolve_visual_evidence(citation.timestamp_seconds, visual_evidence) is not None


def _build_ai_summary_citations(
    *,
    markdown: str,
    citations: list[AiSummaryCitationPayload],
    transcript: VideoTranscriptDTO,
    visual_evidence: list[AiSummaryVisualEvidenceDTO],
) -> list[CitationReference]:
    declared_ids = {item.citation_id for item in citations}
    markers = numeric_citation_markers(markdown, declared_ids)
    marker_ids = {marker.citation_id for marker in markers}
    if marker_ids != declared_ids:
        raise ValueError("AI 概括正文中的引用角标必须与 citations 一一对应。")
    if len(citations) != len(declared_ids):
        raise ValueError("AI 概括引用 ID 不能重复。")
    if any(identifier < 1 for identifier in declared_ids):
        raise ValueError("AI 概括引用 ID 必须为正整数。")
    if any(item.timestamp_seconds < 0 for item in citations):
        raise ValueError("AI 概括引用时间不能为负数。")

    result: list[CitationReference] = []
    for item in sorted(citations, key=lambda citation: citation.citation_id):
        citation_id = str(item.citation_id)
        if item.source_type == "transcript":
            segment = _resolve_transcript_segment(item.timestamp_seconds, transcript)
            if segment is None:
                raise ValueError("AI 概括引用了未提供的转写时间。")
            result.append(
                CitationReference(
                    id=citation_id,
                    label=transcript.title,
                    source_type="transcript",
                    search_scope="transcript",
                    slots=[
                        CitationSlot(
                            slot=1,
                            target_type="video",
                            series_id=transcript.series_id,
                            video_id=transcript.video_id,
                            video_title=transcript.title,
                            start_seconds=segment.start_seconds,
                            end_seconds=segment.end_seconds,
                        ),
                        CitationSlot(
                            slot=2,
                            target_type="transcript",
                            series_id=transcript.series_id,
                            video_id=transcript.video_id,
                            video_title=transcript.title,
                            start_seconds=segment.start_seconds,
                            end_seconds=segment.end_seconds,
                            text=segment.text,
                        ),
                    ],
                )
            )
            continue
        evidence = _resolve_visual_evidence(item.timestamp_seconds, visual_evidence)
        if evidence is None:
            raise ValueError("AI 概括引用了未验证的视觉证据时间。")
        result.append(
            CitationReference(
                id=citation_id,
                label=transcript.title,
                source_type="visual",
                search_scope="visual",
                slots=[
                    CitationSlot(
                        slot=1,
                        target_type="video",
                        series_id=transcript.series_id,
                        video_id=transcript.video_id,
                        video_title=transcript.title,
                        start_seconds=evidence.timestamp_seconds,
                        end_seconds=evidence.timestamp_seconds,
                        text=evidence.text,
                    )
                ],
            )
        )
    return result


def _resolve_transcript_segment(timestamp: float, transcript: VideoTranscriptDTO):
    if not transcript.segments:
        return None
    candidate = min(transcript.segments, key=lambda segment: abs(segment.start_seconds - timestamp))
    return candidate if abs(candidate.start_seconds - timestamp) <= 0.01 else None


def _resolve_visual_evidence(timestamp: float, evidence: list[AiSummaryVisualEvidenceDTO]) -> AiSummaryVisualEvidenceDTO | None:
    if not evidence:
        return None
    candidate = min(evidence, key=lambda item: abs(item.timestamp_seconds - timestamp))
    return candidate if abs(candidate.timestamp_seconds - timestamp) <= 1.0 else None
