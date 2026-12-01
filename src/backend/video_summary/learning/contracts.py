from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, model_validator


LearningTool = Literal["ai-summary", "overview", "preview", "mindmap", "practice", "notes", "knowledge-cards", "ai-chat", "studio"]
ReadingTool = Literal["ai-summary", "overview"]


class ReadingPosition(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)

    anchor_id: StrictStr = Field(min_length=1, max_length=256)
    anchor_label: StrictStr = Field(max_length=512)
    ordinal: StrictInt = Field(ge=0, le=100000)
    offset_ratio: float = Field(default=0, ge=0, le=1, strict=True)
    content_version: StrictStr = Field(min_length=1, max_length=192, pattern=r"^[A-Za-z0-9:_-]+$")


class LearningProgressUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)

    mutation_id: UUID
    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    expected_version: StrictInt = Field(ge=0)
    source_version: StrictInt = Field(ge=0)
    position_seconds: float | None = Field(default=None, ge=0, le=1728000, strict=True)
    reading: dict[ReadingTool, ReadingPosition | None] | None = None
    last_tool: LearningTool | None = None
    completed: StrictBool | None = None

    @model_validator(mode="after")
    def require_changes(self):
        supplied = self.model_fields_set & {"position_seconds", "reading", "last_tool", "completed"}
        if not supplied or any(getattr(self, name) is None for name in supplied):
            raise ValueError("请提供要保存的学习位置或手动完成状态，不能提交空值。")
        if "reading" in supplied and not self.reading:
            raise ValueError("阅读位置不能为空；清除一个位置时请明确指定阅读类型。")
        return self


class LearningProgressConflict(Exception):
    def __init__(self, message: str, *, current, fields=(), code="learning_progress_conflict"):
        super().__init__(message)
        self.current = current
        self.fields = list(fields)
        self.code = code


class LearningProgressScopeChanged(Exception):
    pass
