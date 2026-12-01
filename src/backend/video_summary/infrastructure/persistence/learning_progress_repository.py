from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
import json

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.learning_progress_models import LearningProgress, LearningProgressMutation
from backend.video_summary.infrastructure.persistence.models import Series, Video, Workspace
from backend.video_summary.learning.contracts import LearningProgressConflict, LearningProgressScopeChanged, LearningProgressUpdate


def _iso(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.astimezone(timezone.utc).isoformat()


def _scope(context):
    return {"workspace_id": context.workspace_id, "actor_id": context.actor_id}


class SqlLearningProgressRepository:
    def __init__(self, sessions, *, workspace_id, clock=None):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _context(self, context: WorkspaceContext):
        if context.workspace_id != self.workspace_id or len(context.actor_id) > 128:
            raise LookupError("learning workspace not found")

    def _resource(self, session, context, series_id, video_id, *, lock=False):
        self._context(context)
        query = select(Video, Series.title).join(Series, Series.id == Video.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(
            Video.id == video_id, Video.series_id == series_id, Series.workspace_id == context.workspace_id,
            Workspace.deleted_at.is_(None), Series.deleted_at.is_(None), Series.import_published.is_(True), Video.deleted_at.is_(None))
        result = session.execute(query.with_for_update() if lock else query).first()
        if result is None:
            raise LookupError("learning video not found")
        return result

    @staticmethod
    def _owned(context, series_id, video_id):
        return (LearningProgress.workspace_id == context.workspace_id, LearningProgress.actor_id == context.actor_id,
            LearningProgress.series_id == series_id, LearningProgress.video_id == video_id)

    @staticmethod
    def _owned_mutation(context, series_id, video_id, mutation_id):
        return (LearningProgressMutation.workspace_id == context.workspace_id, LearningProgressMutation.actor_id == context.actor_id,
            LearningProgressMutation.series_id == series_id, LearningProgressMutation.video_id == video_id,
            LearningProgressMutation.mutation_id == mutation_id)

    def _remember_mutation(self, session, context, series_id, video_id, mutation_id, fingerprint):
        session.add(LearningProgressMutation(workspace_id=context.workspace_id, actor_id=context.actor_id,
            series_id=series_id, video_id=video_id, mutation_id=mutation_id, mutation_hash=fingerprint, created_at=self.clock()))

    @staticmethod
    def _record(row, video, series_title):
        reading = deepcopy(row.reading) if row is not None else {}
        duration = video.duration_ms / 1000 if video.duration_ms is not None and video.duration_ms > 0 else None
        seconds = row.position_seconds if row is not None else 0
        return {"series_id": video.series_id, "video_id": video.id, "video_title": video.title, "series_title": series_title,
            "version": row.row_version if row is not None else 0, "current_source_version": video.content_version,
            "source_version": row.source_version if row is not None else video.content_version,
            "duration_seconds": duration, "position_seconds": min(seconds, duration) if duration is not None else seconds,
            "reading": reading, "last_tool": row.last_tool if row is not None else "ai-summary",
            "completed": row.completed if row is not None else False,
            "last_studied_at": _iso(row.last_studied_at) if row is not None else None,
            "updated_at": _iso(row.updated_at) if row is not None else None,
            "stale_reading": [tool for tool, position in reading.items() if position.get("source_version") != video.content_version]}

    def get(self, context, series_id, video_id):
        with self.sessions() as session:
            video, series_title = self._resource(session, context, series_id, video_id)
            row = session.scalar(select(LearningProgress).where(*self._owned(context, series_id, video_id)))
            return {"scope": _scope(context), "progress": self._record(row, video, series_title)}

    def resume(self, context):
        self._context(context)
        with self.sessions() as session:
            result = session.execute(select(LearningProgress, Video, Series.title)
                .join(Video, Video.id == LearningProgress.video_id)
                .join(Series, Series.id == LearningProgress.series_id)
                .join(Workspace, Workspace.id == LearningProgress.workspace_id).where(
                    LearningProgress.workspace_id == context.workspace_id, LearningProgress.actor_id == context.actor_id,
                    LearningProgress.completed.is_(False), Video.series_id == Series.id, Series.workspace_id == context.workspace_id,
                    Workspace.deleted_at.is_(None), Series.deleted_at.is_(None), Series.import_published.is_(True), Video.deleted_at.is_(None))
                .order_by(LearningProgress.last_studied_at.desc(), LearningProgress.updated_at.desc(), LearningProgress.video_id)
                .limit(1)).first()
            return {"scope": _scope(context), "progress": self._record(*result) if result is not None else None}

    def update(self, context, series_id, video_id, request: LearningProgressUpdate):
        self._context(context)
        if request.expected_workspace_id != context.workspace_id or request.expected_actor_id != context.actor_id:
            raise LearningProgressScopeChanged("当前学习账号已变化，请重新读取；旧账号的待保存记录不会写给新账号。")
        fingerprint = sha256(json.dumps(request.model_dump(mode="json", exclude_unset=True), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        for retry in range(3):
            try:
                return self._update(context, series_id, video_id, request, fingerprint)
            except IntegrityError:
                if retry == 2:
                    raise
        raise RuntimeError("learning progress transaction did not settle")

    def _update(self, context, series_id, video_id, request, fingerprint):
        with self.sessions.begin() as session:
            video, series_title = self._resource(session, context, series_id, video_id, lock=True)
            row = session.scalar(select(LearningProgress).where(*self._owned(context, series_id, video_id)).with_for_update())
            current = {"scope": _scope(context), "progress": self._record(row, video, series_title)}
            mutation_id = str(request.mutation_id)
            mutation = session.scalar(select(LearningProgressMutation).where(
                *self._owned_mutation(context, series_id, video_id, mutation_id)).with_for_update())
            if mutation is not None:
                if mutation.mutation_hash != fingerprint:
                    raise LearningProgressConflict("同一个学习保存标识不能用于不同内容。", current=current, fields=["mutation_id"])
                return current
            if row is not None and row.last_mutation_id == mutation_id:
                if row.last_mutation_hash != fingerprint:
                    raise LearningProgressConflict("同一个学习保存标识不能用于不同内容。", current=current, fields=["mutation_id"])
                self._remember_mutation(session, context, series_id, video_id, mutation_id, fingerprint)
                return current
            version = row.row_version if row is not None else 0
            if request.expected_version > version:
                raise LearningProgressConflict("服务器学习记录版本与当前页面不一致，请先重新读取。", current=current)
            patch = request.model_dump(mode="json", exclude_unset=True)
            changes = {name: patch[name] for name in ("position_seconds", "last_tool", "completed") if name in patch}
            if "position_seconds" in changes and video.duration_ms is not None and video.duration_ms > 0:
                changes["position_seconds"] = min(changes["position_seconds"], video.duration_ms / 1000)
            reading = deepcopy(row.reading) if row is not None else {}
            for tool, position in (patch.get("reading") or {}).items():
                changes[f"reading.{tool}"] = {**position, "source_version": request.source_version} if position is not None else None
            if any(name.startswith("reading.") and value is not None for name, value in changes.items()) and request.source_version != video.content_version:
                raise LearningProgressConflict("课程正文已改版，请重新读取后保存阅读位置；待保存记录仍可比较。", current=current,
                    fields=[name for name in changes if name.startswith("reading.")], code="learning_content_changed")
            fields = deepcopy(row.field_versions) if row is not None else {}
            changed = {}
            for name, value in changes.items():
                previous = reading.get(name.split(".", 1)[1]) if name.startswith("reading.") else getattr(row, name, None)
                if row is None or value != previous:
                    changed[name] = value
            conflicts = [name for name in changed if fields.get(name, 0) > request.expected_version]
            if conflicts:
                raise LearningProgressConflict("另一窗口更新了相同学习位置。请比较后选择要保留的记录。", current=current, fields=conflicts)
            if row is not None and not changed:
                # Accepted no-ops also reserve their identity without faking recent learning.
                self._remember_mutation(session, context, series_id, video_id, mutation_id, fingerprint)
                return current
            next_version = version + 1
            values = {"row_version": next_version, "source_version": video.content_version,
                "last_mutation_id": mutation_id, "last_mutation_hash": fingerprint, "last_studied_at": self.clock()}
            for name, value in changed.items():
                fields[name] = next_version
                if name.startswith("reading."):
                    tool = name.split(".", 1)[1]
                    if value is None:
                        reading.pop(tool, None)
                    else:
                        reading[tool] = value
                else:
                    values[name] = value
            values.update(reading=reading, field_versions=fields, updated_at=values["last_studied_at"])
            if row is None:
                row = LearningProgress(workspace_id=context.workspace_id, actor_id=context.actor_id, series_id=series_id, video_id=video_id,
                    position_seconds=values.pop("position_seconds", 0), last_tool=values.pop("last_tool", "ai-summary"),
                    completed=values.pop("completed", False), created_at=values["last_studied_at"], **values)
                session.add(row)
                session.flush()
            else:
                # Field revisions permit independent changes; the final comparison still runs atomically in SQL.
                result = session.execute(update(LearningProgress).where(*self._owned(context, series_id, video_id), LearningProgress.row_version == version)
                    .values(**values).execution_options(synchronize_session=False))
                if result.rowcount != 1:
                    raise LearningProgressConflict("学习记录在保存时再次变化，请重新比较。", current=current, fields=list(changed))
                session.refresh(row)
            self._remember_mutation(session, context, series_id, video_id, mutation_id, fingerprint)
            return {"scope": _scope(context), "progress": self._record(row, video, series_title)}
