from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field, StrictInt, StrictStr, field_validator, model_validator

from backend.video_summary.practice.contracts import StrictPayload


class ReviewVersionConflict(Exception):
    def __init__(self, message, *, current):
        super().__init__(message)
        self.current = current


class ReviewScopeChanged(Exception):
    pass


def verify_expected_review_scope(context, workspace_id, actor_id):
    if (workspace_id is None) != (actor_id is None):
        raise ValueError("复习请求必须同时确认工作区与账号。")
    if workspace_id is not None and (workspace_id != context.workspace_id or actor_id != context.actor_id):
        raise ReviewScopeChanged("工作区或账号已变化，请重新读取复习队列后再操作。")


class ReviewExpectedScope(StrictPayload):
    expected_workspace_id: StrictStr | None = Field(default=None, min_length=1, max_length=26)
    expected_actor_id: StrictStr | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def paired_scope(self):
        if (self.expected_workspace_id is None) != (self.expected_actor_id is None):
            raise ValueError("复习请求必须同时确认工作区与账号。")
        return self


class ReviewSchedule(ReviewExpectedScope):
    due_at: datetime

    @field_validator("due_at")
    @classmethod
    def timezone_required(cls, value):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("复习时间必须包含时区。")
        return value


class AddReviewRequest(ReviewExpectedScope):
    set_id: UUID
    question_id: UUID
    attempt_id: UUID
    due_at: datetime | None = None
    purpose: Literal["remediation", "retention"] = "remediation"

    @field_validator("due_at")
    @classmethod
    def timezone_required(cls, value):
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("复习时间必须包含时区。")
        return value

    @model_validator(mode="after")
    def explicit_retention(self):
        if self.purpose == "retention" and (self.due_at is None or self.expected_workspace_id is None):
            raise ValueError("自愿保持必须明确复习时间，并确认工作区与账号。")
        return self


class UpdateReviewRequest(ReviewSchedule):
    expected_version: StrictInt = Field(ge=1)
    purpose: Literal["remediation", "retention"] | None = None
    attempt_id: UUID | None = None

    @model_validator(mode="after")
    def explicit_baseline_change(self):
        if (self.purpose is None) != (self.attempt_id is None):
            raise ValueError("改变安排目的或作答基线，必须同时指定目的与作答记录。")
        if self.purpose is not None and self.expected_workspace_id is None:
            raise ValueError("改变安排目的或作答基线，必须确认工作区与账号。")
        return self
