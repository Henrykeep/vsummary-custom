from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re
from typing import Literal
from uuid import UUID

from pydantic import ConfigDict, Field, StrictInt, StrictStr, field_validator, model_validator

from backend.video_summary.practice.contracts import StrictPayload


IssueTarget = Literal["question", "reference", "grading"]
IssueAction = Literal["comment", "confirm", "dismiss", "reopen"]
IssueCollectionState = Literal["pending", "all", "confirmed", "dismissed"]


class PracticeIssueScopeChanged(Exception):
    pass


class PracticeIssueCursorInvalid(Exception):
    def __init__(self):
        super().__init__("核对列表游标已失效或与当前筛选不匹配，请重新加载。")


class PracticeIssueVersionConflict(Exception):
    def __init__(self, message, *, current):
        super().__init__(message)
        self.current = current


class PracticeIssueCollectionQuery(StrictPayload):
    model_config = ConfigDict(str_strip_whitespace=False)

    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    state: IssueCollectionState = "pending"
    series_id: StrictStr | None = Field(default=None, min_length=1, max_length=26)
    target: IssueTarget | None = None
    created_from: datetime | None = None
    created_to: datetime | None = None
    limit: StrictInt = Field(default=20, ge=1, le=50)
    cursor: StrictStr | None = None

    @field_validator("created_from", "created_to", mode="before")
    @classmethod
    def explicit_utc_boundary(cls, value):
        if value is None:
            return None
        if isinstance(value, str):
            if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)", value) is None:
                raise ValueError("核对列表时间边界必须使用显式UTC时间，精度不能超过微秒。")
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() != timedelta(0):
            raise ValueError("核对列表时间边界必须使用显式UTC时间。")
        return value.astimezone(timezone.utc)

    @model_validator(mode="after")
    def ordered_boundaries(self):
        if self.created_from is not None and self.created_to is not None and self.created_from >= self.created_to:
            raise ValueError("核对列表开始时间必须早于结束时间。")
        return self

    def verify_scope(self, context):
        if (self.expected_workspace_id != context.workspace_id
                or self.expected_actor_id != context.actor_id):
            raise PracticeIssueScopeChanged("工作区或账号已变化，请重新读取本人核对记录后再操作。")

    def cursor_filters(self):
        return {"state": self.state, "series_id": self.series_id, "target": self.target,
            "created_from": self.created_from.isoformat(timespec="microseconds") if self.created_from is not None else None,
            "created_to": self.created_to.isoformat(timespec="microseconds") if self.created_to is not None else None}


class PracticeIssueBinding(StrictPayload):
    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    question_id: UUID
    source_version: StrictInt = Field(ge=1)
    attempt_id: UUID | None = None

    def verify_scope(self, context):
        if (self.expected_workspace_id != context.workspace_id
                or self.expected_actor_id != context.actor_id):
            raise PracticeIssueScopeChanged("工作区或账号已变化，请重新读取本人核对记录后再操作。")


class CreatePracticeIssueRequest(PracticeIssueBinding):
    request_id: UUID
    target: IssueTarget
    reason: StrictStr = Field(min_length=3, max_length=6000)


class AppendPracticeIssueEventRequest(PracticeIssueBinding):
    request_id: UUID
    expected_version: StrictInt = Field(ge=1)
    action: IssueAction
    reason: StrictStr = Field(min_length=3, max_length=6000)
