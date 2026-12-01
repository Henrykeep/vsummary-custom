"""MySQL Agent 会话快照存储。"""

from __future__ import annotations

from datetime import datetime, timezone
import json

from sqlalchemy import Column, DateTime, JSON, MetaData, String, Table, and_, case, func, or_, select, update
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session, sessionmaker

from backend.agent.memory.context import AgentContext
from backend.core.chat import ChatMessage
from backend.core.request_context import get_workspace_context
from backend.agent.session.directory import chat_scope_key, is_default_session_title, same_chat_scope, session_created_at, session_title, snapshot_context
from backend.agent.session.models import AgentSessionMessageEntry, AgentSessionSnapshot


SESSION_SNAPSHOTS = Table("agent_session_snapshots", MetaData(),
    Column("workspace_id", String(26), primary_key=True),
    Column("session_id", String(255), primary_key=True),
    Column("memory_key", String(255), nullable=False),
    Column("payload", JSON, nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False))


class SqlAgentSessionStore:
    def __init__(self, session_factory: sessionmaker[Session], *, workspace_id: str) -> None:
        if not workspace_id.strip():
            raise ValueError("SqlAgentSessionStore requires an explicit workspace_id.")
        self._sessions = session_factory
        self._workspace_id = workspace_id

    def get_snapshot(self, session_id: str, *, actor_id: str | None = None) -> AgentSessionSnapshot | None:
        actor_id = self._resolve_actor_id(actor_id)
        with self._sessions() as session:
            payload = session.execute(self._snapshot_query(session_id).where(self._actor_filter(actor_id))).scalar()
        snapshot = self._decode_snapshot(payload)
        if snapshot is None or snapshot.cleared_at:
            return None
        return snapshot

    def list_snapshots(self, context: AgentContext, *, actor_id: str | None = None) -> list[AgentSessionSnapshot]:
        actor_id = self._resolve_actor_id(actor_id)
        payload = SESSION_SNAPSHOTS.c.payload
        statement = select(payload).where(
            SESSION_SNAPSHOTS.c.workspace_id == self._workspace_id,
            self._actor_filter(actor_id),
            payload["cleared_at"].as_string().is_(None),
            or_(payload["context"]["scope_type"].as_string() == context.scope_type,
                payload["context"]["scope_type"].as_string().is_(None)),
            or_(payload["context"]["series_id"].as_string() == context.series_id,
                payload["context"]["series_id"].as_string().is_(None),
                payload["context"]["series_id"].as_string() == ""),
        ).order_by(SESSION_SNAPSHOTS.c.updated_at.desc(), SESSION_SNAPSHOTS.c.session_id)
        with self._sessions() as session:
            snapshots = [self._decode_snapshot(value) for value in session.scalars(statement)]
        return [snapshot for snapshot in snapshots if snapshot is not None and not snapshot.cleared_at
            and same_chat_scope(snapshot_context(snapshot), context)]

    def register_sessions(self, context: AgentContext, entries: list[dict[str, str]], *, actor_id: str | None = None) -> None:
        """Import identifiers and metadata idempotently; never replace existing messages."""

        actor_id = self._resolve_actor_id(actor_id)
        timestamp = datetime.now(timezone.utc).isoformat()
        with self._sessions.begin() as session:
            for entry in entries:
                session_id = entry["session_id"]
                existing = self._decode_snapshot(session.execute(self._snapshot_query(session_id).with_for_update()).scalar())
                if existing is not None:
                    self._check_snapshot_access(existing, context, actor_id)
                    if existing.cleared_at:
                        continue
                    title = existing.title if not is_default_session_title(existing.title) else entry.get("title") or session_title(existing)
                    if is_default_session_title(title):
                        title = session_title(existing)
                    session.execute(update(SESSION_SNAPSHOTS).where(
                        SESSION_SNAPSHOTS.c.workspace_id == self._workspace_id,
                        SESSION_SNAPSHOTS.c.session_id == session_id, self._actor_filter(actor_id),
                        SESSION_SNAPSHOTS.c.payload["cleared_at"].as_string().is_(None))
                        .values(payload=func.json_set(SESSION_SNAPSHOTS.c.payload,
                            "$.title", title, "$.created_at", session_created_at(existing),
                            "$.actor_id", existing.actor_id or actor_id)))
                    continue
                created_at = entry.get("created_at") or timestamp
                snapshot = AgentSessionSnapshot(session_id=session_id, memory_key=session_id,
                    context=context.model_copy(update={"session_id": session_id}), messages=[],
                    title=entry.get("title") or "当前对话", created_at=created_at,
                    updated_at=entry.get("updated_at") or created_at, actor_id=actor_id)
                self._insert_snapshot(session, snapshot, ignore_existing=True)

    def append_turn(self, *, session_id: str, memory_key: str, context: AgentContext, messages: list[ChatMessage]) -> None:
        actor_id = self._resolve_actor_id(None)
        timestamp = datetime.now(timezone.utc).isoformat()
        with self._sessions.begin() as session:
            existing = self._decode_snapshot(session.execute(self._snapshot_query(session_id).with_for_update()).scalar())
            if existing is not None:
                self._check_snapshot_access(existing, context, actor_id)
                if existing.cleared_at:
                    return
            entries = []
            for index, message in enumerate(messages):
                previous = existing.messages[index] if existing is not None and index < len(existing.messages) else None
                created_at = previous.created_at if previous is not None and previous.role == message.role and previous.content == message.content else timestamp
                entries.append(AgentSessionMessageEntry(role=message.role, content=message.content,
                    created_at=created_at, citations=message.citations))
            snapshot = AgentSessionSnapshot(session_id=session_id, memory_key=memory_key,
                context=context.model_copy(update={"session_id": session_id}), messages=entries, updated_at=timestamp,
                title=existing.title if existing is not None and not existing.cleared_at else None,
                created_at=session_created_at(existing) if existing is not None and not existing.cleared_at else timestamp,
                actor_id=existing.actor_id or actor_id if existing is not None else actor_id)
            snapshot.title = session_title(snapshot)
            self._insert_snapshot(session, snapshot)

    def clear_snapshot(self, session_id: str, *, actor_id: str | None = None, context: AgentContext | None = None) -> None:
        """Keep a permanent empty marker, including before the first turn is saved."""

        actor_id = self._resolve_actor_id(actor_id)
        with self._sessions.begin() as session:
            query = self._snapshot_query(session_id)
            if context is None:
                query = query.where(self._actor_filter(actor_id))
            existing = self._decode_snapshot(session.execute(query.with_for_update()).scalar())
            timestamp = datetime.now(timezone.utc).isoformat()
            if existing is None:
                if context is None:
                    return
                try:
                    scope_key = chat_scope_key(context)
                except ValueError as error:
                    raise LookupError("session not found") from error
                if session_id != scope_key and not (session_id.startswith(f"{scope_key}::") and session_id[len(scope_key) + 2:]):
                    raise LookupError("session not found")
                cleared = AgentSessionSnapshot(session_id=session_id, memory_key=session_id,
                    context=context.model_copy(update={"session_id": session_id}), messages=[],
                    created_at=timestamp, updated_at=timestamp, cleared_at=timestamp, actor_id=actor_id)
            else:
                if context is not None:
                    self._check_snapshot_access(existing, context, actor_id)
                if existing.cleared_at:
                    return
                cleared = existing.model_copy(update={"messages": [], "title": None,
                    "context": snapshot_context(existing), "updated_at": timestamp,
                    "cleared_at": timestamp, "actor_id": existing.actor_id or actor_id})
            self._insert_snapshot(session, cleared)

    def _snapshot_query(self, session_id: str):
        return select(SESSION_SNAPSHOTS.c.payload).where(SESSION_SNAPSHOTS.c.workspace_id == self._workspace_id,
            SESSION_SNAPSHOTS.c.session_id == session_id)

    def _actor_filter(self, actor_id: str | None):
        if actor_id is None:
            return True
        owner = SESSION_SNAPSHOTS.c.payload["actor_id"].as_string()
        return or_(owner.is_(None), owner == actor_id)

    @staticmethod
    def _scope_filter(context: AgentContext):
        payload = SESSION_SNAPSHOTS.c.payload
        fields = [or_(payload["context"]["scope_type"].as_string() == context.scope_type,
            payload["context"]["scope_type"].as_string().is_(None)),
            or_(payload["context"]["series_id"].as_string() == context.series_id,
                payload["context"]["series_id"].as_string().is_(None), payload["context"]["series_id"].as_string() == "")]
        if context.scope_type == "video":
            fields.append(or_(payload["context"]["video_id"].as_string() == context.video_id,
                payload["context"]["video_id"].as_string().is_(None), payload["context"]["video_id"].as_string() == ""))
        return and_(*fields)

    def _resolve_actor_id(self, actor_id: str | None) -> str | None:
        ownership = get_workspace_context()
        if ownership is not None:
            if ownership.workspace_id != self._workspace_id or (actor_id is not None and actor_id != ownership.actor_id):
                raise LookupError("session not found")
            return ownership.actor_id
        return actor_id

    @staticmethod
    def _decode_snapshot(payload) -> AgentSessionSnapshot | None:
        if payload is None:
            return None
        return AgentSessionSnapshot.model_validate(json.loads(payload) if isinstance(payload, str) else payload)

    @staticmethod
    def _check_snapshot_access(snapshot: AgentSessionSnapshot, context: AgentContext, actor_id: str | None) -> None:
        if actor_id is not None and snapshot.actor_id not in {None, actor_id}:
            raise LookupError("session not found")
        if not same_chat_scope(snapshot_context(snapshot), context):
            raise LookupError("session not found")

    def _insert_snapshot(self, session: Session, snapshot: AgentSessionSnapshot, *, ignore_existing: bool = False) -> None:
        values = {"workspace_id": self._workspace_id, "session_id": snapshot.session_id,
            "memory_key": snapshot.memory_key, "payload": snapshot.model_dump(mode="json"),
            "updated_at": datetime.fromisoformat(snapshot.updated_at)}
        allowed = and_(self._actor_filter(snapshot.actor_id), self._scope_filter(snapshot.context),
            SESSION_SNAPSHOTS.c.payload["cleared_at"].as_string().is_(None))
        dialect = session.get_bind().dialect.name
        if dialect == "mysql":
            statement = mysql_insert(SESSION_SNAPSHOTS).values(**values)
            if ignore_existing:
                statement = statement.on_duplicate_key_update(session_id=statement.inserted.session_id)
            else:
                statement = statement.on_duplicate_key_update([
                    ("memory_key", case((allowed, statement.inserted.memory_key), else_=SESSION_SNAPSHOTS.c.memory_key)),
                    ("updated_at", case((allowed, statement.inserted.updated_at), else_=SESSION_SNAPSHOTS.c.updated_at)),
                    ("payload", case((allowed, statement.inserted.payload), else_=SESSION_SNAPSHOTS.c.payload))])
        else:
            statement = sqlite_insert(SESSION_SNAPSHOTS).values(**values)
            if ignore_existing:
                statement = statement.on_conflict_do_nothing(index_elements=["workspace_id", "session_id"])
            else:
                statement = statement.on_conflict_do_update(index_elements=["workspace_id", "session_id"],
                    set_={"memory_key": statement.excluded.memory_key, "payload": statement.excluded.payload,
                        "updated_at": statement.excluded.updated_at},
                    where=allowed)
        session.execute(statement)
        stored = self._decode_snapshot(session.execute(self._snapshot_query(snapshot.session_id)).scalar())
        if stored is not None:
            self._check_snapshot_access(stored, snapshot.context, snapshot.actor_id)
