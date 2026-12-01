"""Verify chat clear fences against an isolated table in the existing local MySQL."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re

from sqlalchemy import MetaData, create_engine, inspect, select, text
from sqlalchemy.engine import URL
from sqlalchemy.orm import sessionmaker

from backend.agent.memory.context import AgentContext
from backend.agent.session.models import AgentSessionMessageEntry, AgentSessionSnapshot
from backend.core.chat import ChatMessage
from backend.core.context import WorkspaceContext
from backend.core.request_context import bind_workspace_context
from backend.local.persistence.local_credentials import load_local_mysql_password
from backend.video_summary.infrastructure.persistence import sql_agent_session_store as storage


def check(condition: bool, label: str) -> None:
    if not condition:
        raise AssertionError(label)
    print(f"PASS {label}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-root", required=True, type=Path)
    parser.add_argument("--expected-port", required=True, type=int)
    parser.add_argument("--table-name", required=True)
    arguments = parser.parse_args()
    root = arguments.data_root.resolve(strict=True)
    if root.drive.upper() == "C:" or not re.fullmatch(r"cookie_chat_qa_\d{8}_[0-9a-f]{8}", arguments.table_name):
        raise ValueError("Use a non-system data root and a dedicated cookie_chat_qa table name.")
    state = json.loads((root / "mysql" / "runtime.json").read_text(encoding="utf-8"))
    if state.get("port") != arguments.expected_port:
        raise ValueError("The local MySQL port changed; verify the target before testing.")
    password = load_local_mysql_password(root / "mysql" / "vsummary_app.dpapi")
    engine = create_engine(URL.create("mysql+pymysql", username=state["user"], password=password,
        host="127.0.0.1", port=arguments.expected_port, database=state["database"]), pool_pre_ping=True)
    original = storage.SESSION_SNAPSHOTS
    table = original.to_metadata(MetaData(), name=arguments.table_name)
    created = False
    try:
        with engine.connect() as connection:
            datadir = Path(connection.execute(text("SELECT @@datadir")).scalar_one()).resolve(strict=True)
            datadir.relative_to(root / "mysql" / "data")
            print(f"MySQL version: {connection.execute(text('SELECT VERSION()')).scalar_one()}")
            print(f"Temporary table: {state['database']}.{arguments.table_name}")
            print(f"Data directory: {datadir}")
        if inspect(engine).has_table(arguments.table_name):
            raise ValueError("The temporary table already exists; no existing table will be changed.")
        table.create(engine)
        created = True
        storage.SESSION_SNAPSHOTS = table
        sessions = sessionmaker(engine)
        store = storage.SqlAgentSessionStore(sessions, workspace_id="cookie-qa-workspace")
        actor = WorkspaceContext("cookie-qa-workspace", "cookie-qa-actor", "cookie-qa-request")
        context = AgentContext(session_id="video|cookie-qa-course|cookie-qa-lesson", scope_type="video",
            series_id="cookie-qa-course", video_id="cookie-qa-lesson")
        original_id = f"{context.session_id}::original"
        messages = [ChatMessage(role="user", content="Synthetic question"),
            ChatMessage(role="assistant", content="Synthetic answer")]
        with bind_workspace_context(actor):
            store.append_turn(session_id=original_id, memory_key=original_id, context=context, messages=messages)
            check(store.get_snapshot(original_id).message_count == 2, "initial turn saved")
            store.clear_snapshot(original_id, context=context)
            store.append_turn(session_id=original_id, memory_key=original_id, context=context, messages=messages)
            check(store.get_snapshot(original_id) is None, "late turn cannot revive a cleared session")
            store.register_sessions(context, [{"session_id": original_id, "title": "Late index import"}])
            check(not store.list_snapshots(context), "late directory import cannot revive the session")
            timestamp = datetime.now(timezone.utc).isoformat()
            stale = AgentSessionSnapshot(session_id=original_id, memory_key="stale-memory", context=context,
                messages=[AgentSessionMessageEntry(role="user", content="Stale content", created_at=timestamp)],
                actor_id=actor.actor_id, updated_at=timestamp)
            with sessions.begin() as session:
                store._insert_snapshot(session, stale)
            with sessions() as session:
                row = session.execute(select(table).where(table.c.session_id == original_id)).mappings().one()
                check(bool(row["payload"]["cleared_at"]) and row["payload"]["messages"] == [], "atomic upsert preserves the clear marker")
                check(row["memory_key"] != "stale-memory", "atomic upsert preserves every protected column")
                payload_time = datetime.fromisoformat(row["payload"]["updated_at"]).replace(tzinfo=None)
                check(abs((row["updated_at"] - payload_time).total_seconds()) < 1, "MySQL clear timestamp and payload agree within DATETIME precision")
            unknown_id = f"{context.session_id}::first-turn"
            store.clear_snapshot(unknown_id, context=context)
            store.append_turn(session_id=unknown_id, memory_key=unknown_id, context=context, messages=messages)
            check(store.get_snapshot(unknown_id) is None, "clearing before the first turn creates a fence")
            new_id = f"{context.session_id}::new-topic"
            store.append_turn(session_id=new_id, memory_key=new_id, context=context, messages=messages)
            check(store.get_snapshot(new_id).message_count == 2, "a new topic still saves normally")
        with bind_workspace_context(WorkspaceContext(actor.workspace_id, "other-actor", "other-request")):
            try:
                store.clear_snapshot(new_id, context=context)
            except LookupError:
                print("PASS another actor cannot clear the topic")
            else:
                raise AssertionError("Another actor cleared the topic.")
    finally:
        storage.SESSION_SNAPSHOTS = original
        try:
            if created:
                table.drop(engine)
                check(not inspect(engine).has_table(arguments.table_name), "temporary table removed")
        finally:
            engine.dispose()


if __name__ == "__main__":
    main()
