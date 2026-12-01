from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
import json

from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from backend.video_summary.infrastructure.persistence.models import Workspace
from backend.video_summary.infrastructure.persistence.reader_preference_models import ReaderPreference, ReaderPreferenceMutation
from backend.video_summary.learning.reader_preferences import (
    DEFAULT_READER_PREFERENCES, ReaderPreferenceConflict, ReaderPreferenceDataError,
    ReaderPreferenceScopeChanged, ReaderPreferences,
)


def _iso(value):
    if value is None:
        return None
    instant = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
    return instant.astimezone(timezone.utc).isoformat()


class SqlReaderPreferenceRepository:
    def __init__(self, sessions, *, workspace_id, clock=None):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _workspace(self, session, context, *, lock=False):
        if context.workspace_id != self.workspace_id or not context.actor_id or len(context.actor_id) > 128:
            raise LookupError("reader preference workspace not found")
        query = select(Workspace.id).where(Workspace.id == context.workspace_id, Workspace.deleted_at.is_(None))
        if session.scalar(query.with_for_update() if lock else query) is None:
            raise LookupError("reader preference workspace not found")

    @staticmethod
    def _owned(context):
        return (ReaderPreference.workspace_id == context.workspace_id, ReaderPreference.actor_id == context.actor_id)

    @staticmethod
    def _response(context, row):
        values = {name: getattr(row, name) for name in ("font_size", "line_height", "line_width_px")} if row is not None else DEFAULT_READER_PREFERENCES.model_dump()
        try:
            preferences = ReaderPreferences.model_validate(values).model_dump()
        except ValidationError as error:
            raise ReaderPreferenceDataError("已保存的阅读设置不符合有效范围，原记录未被覆盖；请检查资料恢复版本。") from error
        return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
            "preferences": preferences, "version": row.row_version if row is not None else 0,
            "updated_at": _iso(row.updated_at) if row is not None else None}

    def get(self, context):
        with self.sessions() as session:
            self._workspace(session, context)
            row = session.scalar(select(ReaderPreference).where(*self._owned(context)))
            return self._response(context, row)

    def update(self, context, request):
        if request.expected_workspace_id != context.workspace_id or request.expected_actor_id != context.actor_id:
            raise ReaderPreferenceScopeChanged("当前账号或工作区已变化，请重新读取；旧账号的阅读设置不会写入新账号。")
        fingerprint = sha256(json.dumps(request.model_dump(mode="json"), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        for retry in range(3):
            try:
                return self._update(context, request, fingerprint)
            except IntegrityError:
                if retry == 2:
                    raise ReaderPreferenceConflict("阅读设置与另一个窗口同时保存，请重新读取后比较。", current=self.get(context)) from None
        raise RuntimeError("reader preference transaction did not settle")

    def _update(self, context, request, fingerprint):
        with self.sessions.begin() as session:
            self._workspace(session, context, lock=True)
            row = session.scalar(select(ReaderPreference).where(*self._owned(context)).with_for_update())
            current = self._response(context, row)
            mutation_id = str(request.mutation_id)
            mutation = session.scalar(select(ReaderPreferenceMutation).where(
                ReaderPreferenceMutation.workspace_id == context.workspace_id,
                ReaderPreferenceMutation.actor_id == context.actor_id,
                ReaderPreferenceMutation.mutation_id == mutation_id).with_for_update())
            # A retry acknowledges its original save, without overwriting a newer window's values.
            if mutation is not None:
                if mutation.mutation_hash != fingerprint:
                    raise ReaderPreferenceConflict("同一个阅读设置保存标识不能用于不同内容。", current=current,
                        code="reader_preferences_mutation_reused")
                return {**current, "replayed": True}
            version = current["version"]
            if request.expected_version != version:
                raise ReaderPreferenceConflict("另一窗口已更改阅读设置，请比较后再选择要保存的版本。", current=current)
            preferences = request.preferences.model_dump()
            instant = self.clock()
            if row is None:
                row = ReaderPreference(workspace_id=context.workspace_id, actor_id=context.actor_id,
                    row_version=1, created_at=instant, updated_at=instant, **preferences)
                session.add(row)
                session.flush()
            elif preferences != current["preferences"]:
                result = session.execute(update(ReaderPreference).where(*self._owned(context), ReaderPreference.row_version == version)
                    .values(row_version=version + 1, updated_at=instant, **preferences).execution_options(synchronize_session=False))
                if result.rowcount != 1:
                    raise ReaderPreferenceConflict("阅读设置在保存时再次变化，请重新比较。", current=current)
            session.add(ReaderPreferenceMutation(workspace_id=context.workspace_id, actor_id=context.actor_id,
                mutation_id=mutation_id, mutation_hash=fingerprint, created_at=instant))
            session.flush()
            session.refresh(row)
            return {**self._response(context, row), "replayed": False}
