from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator


SearchSourceKind = Literal[
    "series_title", "video_title", "transcript", "structured_summary", "ai_summary", "manual_note"
]
MAX_SEARCH_TERMS = 8
MAX_SEARCH_TERM_LENGTH = 128


class WorkspaceSearchQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(default="", max_length=512)
    page: int = Field(default=1, ge=1, le=100000)
    page_size: int = Field(default=20, ge=1, le=50)

    @model_validator(mode="after")
    def normalize_query(self):
        self.query = " ".join(self.query.split())
        if len(self.terms) > MAX_SEARCH_TERMS:
            raise ValueError("一次最多检索8个关键词，请缩小查询范围。")
        if any(len(term) > MAX_SEARCH_TERM_LENGTH for term in self.terms):
            raise ValueError("单个检索关键词最多128个字符。")
        return self

    @property
    def terms(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys(term.lower() for term in self.query.split()))


class WorkspaceSearchReference(BaseModel):
    field: str
    ordinal: int | None = None
    segment_id: str | None = None
    part_id: str | None = None
    match_offset: int = Field(ge=0)
    excerpt_offset: int = Field(ge=0)


class WorkspaceSearchMatch(BaseModel):
    id: str
    source_kind: SearchSourceKind
    title: str
    series_id: str
    series_title: str
    video_id: str | None = None
    video_title: str | None = None
    excerpt: str
    anchor: str | None = None
    start_ms: int | None = None
    end_ms: int | None = None
    note_id: str | None = None
    source_version: int | None = None
    reference: WorkspaceSearchReference


class WorkspaceSearchPage(BaseModel):
    workspace_id: str
    actor_id: str
    query: str
    page: int
    page_size: int
    total: int = Field(ge=0)
    has_more: bool
    results: list[WorkspaceSearchMatch]


SearchReferenceField = Literal[
    "title", "content", "markdown", "segments.text", "payload.title", "payload.one_sentence_summary",
    "payload.core_problem", "payload.chapters.title", "payload.chapters.summary", "payload.chapters.body",
    "payload.chapters.key_points", "payload.key_takeaways", "chapters.title", "chapters.body", "chapters.key_points",
]
SOURCE_REFERENCE_FIELDS = {
    "series_title": {"title"}, "video_title": {"title"}, "transcript": {"segments.text"},
    "structured_summary": {"title", "markdown", "payload.title", "payload.one_sentence_summary", "payload.core_problem",
        "payload.chapters.title", "payload.chapters.summary", "payload.chapters.body", "payload.chapters.key_points",
        "payload.key_takeaways", "chapters.title", "chapters.body", "chapters.key_points"},
    "ai_summary": {"title", "content"}, "manual_note": {"title", "content"},
}


class WorkspaceSearchSourceReference(WorkspaceSearchReference):
    model_config = ConfigDict(extra="forbid")

    field: SearchReferenceField
    ordinal: StrictInt | None = Field(default=None, ge=0, le=1000000)
    segment_id: str | None = Field(default=None, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    part_id: str | None = Field(default=None, max_length=192, pattern=r"^[A-Za-z0-9_:.-]+$")
    match_offset: StrictInt = Field(ge=0, le=2147483647)
    excerpt_offset: StrictInt = Field(ge=0, le=2147483647)


class WorkspaceSearchSourcePreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    result_id: str = Field(max_length=160,
        pattern=r"^(?:series_title|video_title|transcript|structured_summary|ai_summary|manual_note):[A-Za-z0-9_-]{1,128}$")
    query: str = Field(min_length=1, max_length=512)
    source_version: StrictInt | None = Field(default=None, ge=0)
    reference: WorkspaceSearchSourceReference
    expected_excerpt: str | None = Field(default=None, max_length=322)

    @model_validator(mode="after")
    def validate_source_reference(self):
        self.query = WorkspaceSearchQuery(query=self.query).query
        if not self.query:
            raise ValueError("原文片段需要原检索关键词，不能枚举所有保存正文。")
        source_kind = self.result_id.split(":", 1)[0]
        if self.reference.field not in SOURCE_REFERENCE_FIELDS[source_kind]:
            raise ValueError("原文引用字段不属于此检索来源。")
        if source_kind == "transcript" and (self.reference.ordinal is None or self.reference.segment_id is None):
            raise ValueError("字幕引用需要当前段的序号和ID。")
        return self


class WorkspaceSearchSourcePreview(BaseModel):
    workspace_id: str
    actor_id: str
    query: str
    id: str
    source_kind: SearchSourceKind
    title: str
    series_id: str
    series_title: str
    video_id: str | None = None
    video_title: str | None = None
    available: bool
    changed: bool
    notice: str
    match: WorkspaceSearchMatch | None = None
    window_text: str = Field(default="", max_length=2500)
    window_offset: int = Field(default=0, ge=0)
    field_length: int | None = Field(default=None, ge=0)
    has_before: bool = False
    has_after: bool = False
    window_hash: str | None = None
