from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, StringConstraints, model_validator


ReadingSourceKind = Literal["transcript", "structured_summary", "ai_summary", "manual_note"]
ReadingMarkKind = Literal["excerpt", "bookmark"]


class ReadingReference(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)

    source_kind: ReadingSourceKind
    note_id: StrictStr | None = Field(default=None, min_length=1, max_length=26)
    source_version: StrictInt = Field(ge=0)
    content_version: StrictStr = Field(pattern=r"^sha256:[a-f0-9]{64}$")
    anchor: StrictStr | None = Field(default=None, min_length=1, max_length=256)
    anchor_label: StrictStr = Field(default="", max_length=512)
    ordinal: StrictInt | None = Field(default=None, ge=0, le=100000)
    start_seconds: float | None = Field(default=None, ge=0, le=1728000, strict=True)
    end_seconds: float | None = Field(default=None, ge=0, le=1728000, strict=True)

    @model_validator(mode="after")
    def validate_source(self):
        if (self.source_kind == "manual_note") != bool(self.note_id):
            raise ValueError("手动笔记引用需要笔记标识；其他来源不能携带笔记标识。")
        if (self.start_seconds is None) != (self.end_seconds is None):
            raise ValueError("来源时间需要同时提供开始与结束位置。")
        if self.start_seconds is not None and self.end_seconds < self.start_seconds:
            raise ValueError("来源结束时间不能早于开始时间。")
        if self.source_kind == "transcript" and self.start_seconds is None and self.anchor != "document-start":
            raise ValueError("逐字稿引用需要原文时间或明确的文档起点。")
        if self.source_kind in {"manual_note", "ai_summary"} and self.start_seconds is not None:
            raise ValueError("笔记和概括书签使用正文锚点，不能将任意时间当成来源时间。")
        return self


class ReadingMarkCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)

    mutation_id: UUID
    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    kind: ReadingMarkKind
    title: StrictStr = Field(default="", max_length=256)
    quote: Annotated[StrictStr, StringConstraints(strip_whitespace=False)] = Field(default="", max_length=4000)
    reference: ReadingReference

    @model_validator(mode="after")
    def require_excerpt(self):
        if self.kind == "excerpt" and not self.quote.strip():
            raise ValueError("摘录需要选中的正文；仅保存位置时请使用书签。")
        return self


class ReadingMarkFilters(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    series_id: StrictStr | None = Field(default=None, min_length=1, max_length=26)
    video_id: StrictStr | None = Field(default=None, min_length=1, max_length=26)
    kind: ReadingMarkKind | None = None
    source_kind: ReadingSourceKind | None = None
    q: StrictStr = Field(default="", max_length=256)


class ReadingMarkQuery(ReadingMarkFilters):
    page: StrictInt = Field(default=1, ge=1, le=100000)
    page_size: StrictInt = Field(default=20, ge=1, le=50)


class ReadingMarkExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    filters: ReadingMarkFilters = Field(default_factory=ReadingMarkFilters)


class ReadingMarkConflict(Exception):
    def __init__(self, message: str, *, code="reading_mark_conflict", current=None):
        super().__init__(message)
        self.code = code
        self.current = current


class ReadingMarkScopeChanged(Exception):
    pass
