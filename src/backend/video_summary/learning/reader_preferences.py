from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr


class ReaderPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    font_size: StrictInt = Field(ge=14, le=22)
    line_height: float = Field(ge=1.45, le=2.2, strict=True)
    line_width_px: StrictInt = Field(ge=560, le=1000)


DEFAULT_READER_PREFERENCES = ReaderPreferences(font_size=16, line_height=1.88, line_width_px=768)


class ReaderPreferenceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)

    mutation_id: UUID
    expected_workspace_id: StrictStr = Field(min_length=1, max_length=26)
    expected_actor_id: StrictStr = Field(min_length=1, max_length=128)
    expected_version: StrictInt = Field(ge=0)
    preferences: ReaderPreferences


class ReaderPreferenceConflict(Exception):
    def __init__(self, message: str, *, current, code="reader_preferences_conflict"):
        super().__init__(message)
        self.current = current
        self.code = code


class ReaderPreferenceScopeChanged(Exception):
    pass


class ReaderPreferenceDataError(Exception):
    pass


class ReaderPreferenceService:
    def __init__(self, repository):
        self.repository = repository

    def get(self, context):
        return self.repository.get(context)

    def update(self, context, request: ReaderPreferenceUpdate):
        return self.repository.update(context, request)
