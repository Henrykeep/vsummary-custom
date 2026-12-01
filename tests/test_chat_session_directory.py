from datetime import datetime, timezone
from types import SimpleNamespace
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.agent.memory.context import AgentContext
from backend.agent.session.directory import snapshot_context
from backend.agent.session.models import AgentSessionMessageEntry, AgentSessionSnapshot
from backend.agent_graph.runtime.service import AgentGraphService
from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.agent import router
from backend.core.chat import ChatMessage
from backend.core.context import WorkspaceContext
from backend.core.request_context import bind_workspace_context
from backend.video_summary.infrastructure.persistence.sql_agent_session_store import SESSION_SNAPSHOTS, SqlAgentSessionStore


class ChatSessionDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        SESSION_SNAPSHOTS.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine)
        self.store = SqlAgentSessionStore(self.sessions, workspace_id="workspace")
        self.other_store = SqlAgentSessionStore(self.sessions, workspace_id="other-workspace")
        self.actor = WorkspaceContext("workspace", "actor-a", "test-request")
        self.library = SimpleNamespace(series=[
            SimpleNamespace(id="course", title="课程", videos=[SimpleNamespace(id="lesson", title="第一课")]),
            SimpleNamespace(id="other-course", title="其他课程", videos=[SimpleNamespace(id="other-lesson", title="其他课")]),
        ])
        self.container = SimpleNamespace(agent_session_store=self.store,
            list_video_library=SimpleNamespace(run=lambda: self.library))
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_context] = lambda: self.actor
        app.dependency_overrides[get_workspace_services] = lambda: self.container
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.context = AgentContext(session_id="video|course|lesson", scope_type="video", series_id="course", video_id="lesson")

    def add_snapshot(self, session_id="video|course|lesson::original", *, context=None, actor_id=None,
            workspace_id="workspace", title=None, updated_at="2026-11-21T10:00:00+00:00", legacy=False):
        context = context or self.context.model_copy(update={"session_id": session_id})
        snapshot = AgentSessionSnapshot(session_id=session_id, memory_key=session_id, context=context,
            messages=[AgentSessionMessageEntry(role="user", content="反馈机制为什么会改变系统稳定性？",
                created_at="2026-11-20T09:00:00+00:00"),
                AgentSessionMessageEntry(role="assistant", content="完整原文与引用仍保留。", created_at=updated_at)],
            title=title, actor_id=actor_id, updated_at=updated_at)
        payload = snapshot.model_dump(mode="json")
        if legacy:
            for key in ("title", "created_at", "actor_id", "cleared_at"):
                payload.pop(key, None)
        with self.sessions.begin() as session:
            session.execute(SESSION_SNAPSHOTS.insert().values(workspace_id=workspace_id, session_id=session_id,
                memory_key=session_id, payload=payload, updated_at=datetime.fromisoformat(updated_at)))
        return snapshot

    def directory(self, **parameters):
        return self.client.get("/api/agent/sessions", params={"scope_type": "video", "series_id": "course",
            "video_id": "lesson", **parameters})

    def import_sessions(self, entries, context=None):
        return self.client.post("/api/agent/sessions/import", json={"context": context or {
            "scope_type": "video", "series_id": "course", "video_id": "lesson"}, "sessions": entries})

    def stored_row(self, session_id):
        with self.sessions() as session:
            row = session.execute(select(SESSION_SNAPSHOTS).where(
                SESSION_SNAPSHOTS.c.workspace_id == "workspace", SESSION_SNAPSHOTS.c.session_id == session_id)).mappings().one_or_none()
        return dict(row) if row is not None else None

    def test_existing_unindexed_snapshot_is_discovered_without_schema_or_payload_migration(self):
        self.add_snapshot(legacy=True)
        response = self.directory()
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["scope_key"], "video|course|lesson")
        entry = payload["sessions"][0]
        self.assertEqual(entry["session_id"], "video|course|lesson::original")
        self.assertEqual(entry["title"], "反馈机制为什么会改变系统稳定性？")
        self.assertEqual(entry["created_at"], "2026-11-20T09:00:00+00:00")
        self.assertEqual(entry["message_count"], 2)
        self.assertNotIn("messages", entry)
        self.assertNotIn("完整原文", response.text)

    def test_snapshot_context_overrides_an_unrelated_or_unencoded_session_identifier(self):
        self.add_snapshot("legacy-custom-session")
        self.add_snapshot("video|other-course|other-lesson::encoded", context=self.context)
        response = self.directory()
        self.assertEqual({entry["session_id"] for entry in response.json()["sessions"]},
            {"legacy-custom-session", "video|other-course|other-lesson::encoded"})

    def test_exact_legacy_scope_fills_missing_ids_but_never_overrides_real_context(self):
        partial = AgentContext(session_id="ignored", scope_type="video", series_id="", video_id=None)
        self.add_snapshot("video|course|lesson::partial", context=partial)
        self.add_snapshot("video|course|lesson::wrong", context=AgentContext(session_id="ignored",
            scope_type="video", series_id="other-course", video_id="other-lesson"))
        self.add_snapshot("prefix-video|course|lesson::not-exact", context=partial)
        entries = self.directory().json()["sessions"]
        self.assertEqual([entry["session_id"] for entry in entries], ["video|course|lesson::partial"])

    def test_directory_is_sorted_by_update_time_with_stable_identifiers(self):
        self.add_snapshot("video|course|lesson::first", updated_at="2026-11-21T08:00:00+00:00")
        self.add_snapshot("video|course|lesson::second", updated_at="2026-11-21T11:00:00+00:00")
        self.assertEqual([entry["session_id"] for entry in self.directory().json()["sessions"]],
            ["video|course|lesson::second", "video|course|lesson::first"])

    def test_workspace_actor_and_resource_boundaries_hide_other_histories(self):
        self.add_snapshot(actor_id="actor-a")
        self.add_snapshot("video|course|lesson::other-actor", actor_id="actor-b")
        self.add_snapshot("video|course|lesson::other-workspace", workspace_id="other-workspace")
        self.add_snapshot("video|other-course|other-lesson::different", context=AgentContext(session_id="different",
            scope_type="video", series_id="other-course", video_id="other-lesson"))
        self.assertEqual(len(self.directory().json()["sessions"]), 1)
        self.assertEqual(self.directory(series_id="not-owned").status_code, 404)
        self.assertEqual(self.directory(video_id="other-lesson").status_code, 404)
        self.assertEqual(self.directory(scope_type="invalid").status_code, 422)

    def test_import_keeps_existing_identifiers_title_messages_and_citations(self):
        original = self.add_snapshot(title="原来的自定义标题")
        entry = {"session_id": original.session_id, "title": "不能覆盖原有标题"}
        for _ in range(2):
            self.assertEqual(self.import_sessions([entry]).status_code, 200)
        restored = self.store.get_snapshot(original.session_id, actor_id="actor-a")
        self.assertEqual(restored.messages, original.messages)
        self.assertEqual(restored.title, "原来的自定义标题")
        with self.sessions() as session:
            self.assertEqual(len(session.execute(select(SESSION_SNAPSHOTS.c.session_id)).all()), 1)

    def test_import_transfers_old_browser_title_and_registers_empty_topics_idempotently(self):
        original = self.add_snapshot(legacy=True)
        entries = [{"session_id": original.session_id, "title": "浏览器原有标题"},
            {"session_id": "video|course|lesson::empty", "title": "新对话 2",
                "created_at": "2026-11-21T09:00:00+00:00", "updated_at": "2026-11-21T09:00:00+00:00"}]
        for _ in range(2):
            response = self.import_sessions(entries)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(len(response.json()["sessions"]), 2)
        restored = self.store.get_snapshot(original.session_id, actor_id="actor-a")
        self.assertEqual(restored.title, "浏览器原有标题")
        self.assertEqual(restored.messages, original.messages)
        self.assertEqual(self.store.get_snapshot("video|course|lesson::empty").message_count, 0)

    def test_import_is_atomic_and_does_not_retarget_or_replace_another_actor(self):
        self.add_snapshot("video|course|lesson::protected", actor_id="actor-b")
        response = self.import_sessions([{"session_id": "video|course|lesson::new", "title": "新对话"},
            {"session_id": "video|course|lesson::protected", "title": "越权"}])
        self.assertEqual(response.status_code, 404)
        self.assertIsNone(self.store.get_snapshot("video|course|lesson::new"))
        self.assertEqual(self.store.get_snapshot("video|course|lesson::protected").actor_id, "actor-b")
        self.assertEqual(self.import_sessions([{"session_id": "video|other-course|other-lesson::foreign"}]).status_code, 404)
        self.assertEqual(self.import_sessions([{"session_id": "arbitrary-new-id"}]).status_code, 404)

    def test_recovery_and_clear_check_actual_scope_not_the_requested_identifier_prefix(self):
        original = self.add_snapshot("legacy-custom-session")
        body = {"session_id": original.session_id, "context": {"scope_type": "video",
            "series_id": "other-course", "video_id": "other-lesson"}}
        for endpoint in ("recover", "clear"):
            response = self.client.post(f"/api/agent/session/{endpoint}", json=body)
            self.assertEqual(response.status_code, 404)
            self.assertNotIn("完整原文", response.text)
        self.assertEqual(self.store.get_snapshot(original.session_id).message_count, 2)
        response = self.client.post("/api/agent/session/recover", json={"session_id": original.session_id})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["message_count"], 2)

    def test_deleted_resource_cannot_be_recovered_or_cleared_from_old_snapshot(self):
        original = self.add_snapshot()
        self.library.series[0].videos = []
        for endpoint in ("recover", "clear"):
            response = self.client.post(f"/api/agent/session/{endpoint}", json={"session_id": original.session_id})
            self.assertEqual(response.status_code, 404)
        self.assertEqual(self.store.get_snapshot(original.session_id).message_count, 2)

    def test_cleared_messages_do_not_reappear_from_a_late_browser_index_import(self):
        original = self.add_snapshot()
        response = self.client.post("/api/agent/session/clear", json={"session_id": original.session_id})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.directory().json()["sessions"], [])
        self.assertIsNone(self.store.get_snapshot(original.session_id))
        response = self.import_sessions([{"session_id": original.session_id, "title": "过期索引"}])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["sessions"], [])
        with self.sessions() as session:
            payload = session.scalar(select(SESSION_SNAPSHOTS.c.payload))
        self.assertEqual(payload["messages"], [])
        self.assertIsNone(payload["title"])

    def test_actual_graph_recorder_cannot_restore_history_cleared_during_a_running_turn(self):
        original = self.add_snapshot(actor_id="actor-a")
        context = self.context.model_copy(update={"session_id": original.session_id})
        cleared_rows = []
        fixture = self

        class NoAiGraph:
            def invoke(self, state):
                fixture.assertEqual(len(state["memory_messages"]), 2)
                fixture.store.clear_snapshot(original.session_id, context=context)
                fixture.assertIsNone(fixture.store.get_snapshot(original.session_id))
                cleared_rows.append(fixture.stored_row(original.session_id))
                return {"answer": "Synthetic late answer, no AI."}

        service = AgentGraphService(context_loader=SimpleNamespace(load=lambda _: context),
            graph=NoAiGraph(), session_store=self.store)
        with bind_workspace_context(self.actor):
            service.run_turn(session_id=original.session_id, user_message="Question already in flight", context_override=context)
        self.assertIsNone(self.store.get_snapshot(original.session_id))
        self.assertEqual(self.stored_row(original.session_id), cleared_rows[0])
        self.assertEqual(cleared_rows[0]["payload"]["messages"], [])
        self.assertIsNotNone(cleared_rows[0]["payload"]["cleared_at"])
        self.assertEqual(self.directory().json()["sessions"], [])

    def test_actual_first_turn_cleared_before_registration_is_fenced_and_cannot_be_imported_again(self):
        session_id = "video|course|lesson::unregistered-first-turn"
        context = self.context.model_copy(update={"session_id": session_id})
        cleared_rows = []
        fixture = self

        class NoAiGraph:
            def invoke(self, state):
                fixture.assertEqual(len(state["memory_messages"]), 0)
                response = fixture.client.post("/api/agent/session/clear", json={"session_id": session_id,
                    "context": {"scope_type": "video", "series_id": "course", "video_id": "lesson"}})
                fixture.assertEqual(response.status_code, 200)
                cleared_rows.append(fixture.stored_row(session_id))
                return {"answer": "Synthetic first answer arriving after clear."}

        service = AgentGraphService(context_loader=SimpleNamespace(load=lambda _: context),
            graph=NoAiGraph(), session_store=self.store)
        with bind_workspace_context(self.actor):
            service.run_turn(session_id=session_id, user_message="First question already in flight", context_override=context)
        self.assertIsNone(self.store.get_snapshot(session_id))
        self.assertEqual(self.stored_row(session_id), cleared_rows[0])
        response = self.import_sessions([{"session_id": session_id, "title": "Late browser registration"}])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["sessions"], [])
        self.assertEqual(self.stored_row(session_id), cleared_rows[0])

    def test_appending_or_clearing_again_cannot_change_an_existing_tombstone_but_a_new_id_can_be_saved(self):
        original = self.add_snapshot(actor_id="actor-a")
        with bind_workspace_context(self.actor):
            self.store.clear_snapshot(original.session_id, context=self.context)
            cleared = self.stored_row(original.session_id)
            self.store.append_turn(session_id=original.session_id, memory_key="late-memory", context=self.context,
                messages=[ChatMessage(role="user", content="Late question"), ChatMessage(role="assistant", content="Late answer")])
            self.store.clear_snapshot(original.session_id, context=self.context)
            self.assertEqual(self.stored_row(original.session_id), cleared)
            new_id = "video|course|lesson::genuinely-new-topic"
            self.store.append_turn(session_id=new_id, memory_key=new_id, context=self.context,
                messages=[ChatMessage(role="user", content="New question"), ChatMessage(role="assistant", content="New answer")])
        snapshot = self.store.get_snapshot(new_id)
        self.assertEqual(snapshot.message_count, 2)
        self.assertIsNone(snapshot.cleared_at)
        self.assertEqual(snapshot.actor_id, "actor-a")
        self.assertIsNone(self.store.get_snapshot(original.session_id))

    def test_a_stale_upsert_prepared_before_clear_cannot_change_tombstone_payload_memory_or_timestamp(self):
        original = self.add_snapshot(actor_id="actor-a")
        stale = original.model_copy(update={"memory_key": "obsolete-memory", "title": "Obsolete title",
            "updated_at": "2026-11-22T12:00:00+00:00", "cleared_at": None})
        with bind_workspace_context(self.actor):
            self.store.clear_snapshot(original.session_id, context=self.context)
            cleared = self.stored_row(original.session_id)
            with self.sessions.begin() as session:
                self.store._insert_snapshot(session, stale)
        self.assertEqual(self.stored_row(original.session_id), cleared)
        self.assertIsNone(self.store.get_snapshot(original.session_id))

    def test_clear_between_append_read_and_its_upsert_wins_atomically(self):
        original = self.add_snapshot(actor_id="actor-a")
        cleared_rows = []
        fixture = self

        class ClearAtWriteBoundaryStore(SqlAgentSessionStore):
            def _insert_snapshot(self, session, snapshot, *, ignore_existing=False):
                fixture.store.clear_snapshot(snapshot.session_id, context=snapshot.context)
                cleared_rows.append(fixture.stored_row(snapshot.session_id))
                return super()._insert_snapshot(session, snapshot, ignore_existing=ignore_existing)

        boundary_store = ClearAtWriteBoundaryStore(self.sessions, workspace_id="workspace")
        with bind_workspace_context(self.actor):
            boundary_store.append_turn(session_id=original.session_id, memory_key="late-memory", context=self.context,
                messages=[ChatMessage(role="assistant", content="Prepared before concurrent clear")])
        self.assertEqual(self.stored_row(original.session_id), cleared_rows[0])
        self.assertIsNone(self.store.get_snapshot(original.session_id))

    def test_unknown_clear_also_clears_a_same_owner_registration_or_first_save_that_wins_the_insert_race(self):
        fixture = self
        for insert_kind in ("registration", "first-save"):
            with self.subTest(insert_kind=insert_kind):
                session_id = f"video|course|lesson::clear-race-{insert_kind}"
                context = self.context.model_copy(update={"session_id": session_id})

                class InsertAtClearBoundaryStore(SqlAgentSessionStore):
                    def _insert_snapshot(self, session, snapshot, *, ignore_existing=False):
                        if insert_kind == "registration":
                            fixture.store.register_sessions(context, [{"session_id": session_id, "title": "Late topic"}])
                        else:
                            fixture.store.append_turn(session_id=session_id, memory_key=session_id, context=context,
                                messages=[ChatMessage(role="user", content="First in-flight question")])
                        return super()._insert_snapshot(session, snapshot, ignore_existing=ignore_existing)

                boundary_store = InsertAtClearBoundaryStore(self.sessions, workspace_id="workspace")
                with bind_workspace_context(self.actor):
                    boundary_store.clear_snapshot(session_id, context=context)
                payload = self.stored_row(session_id)["payload"]
                self.assertEqual(payload["messages"], [])
                self.assertIsNone(payload["title"])
                self.assertIsNotNone(payload["cleared_at"])
                self.assertEqual(payload["actor_id"], "actor-a")
                self.assertIsNone(self.store.get_snapshot(session_id))

    def test_clear_cannot_fence_another_owner_or_scope_even_if_its_row_is_inserted_after_the_clear_read(self):
        fixture = self
        for conflict in ("actor", "scope"):
            with self.subTest(conflict=conflict):
                session_id = f"video|course|lesson::foreign-race-{conflict}"
                context = self.context.model_copy(update={"session_id": session_id})
                owner = "actor-b" if conflict == "actor" else "actor-a"
                actual_context = context if conflict == "actor" else AgentContext(session_id=session_id,
                    scope_type="video", series_id="other-course", video_id="other-lesson")

                class ForeignInsertAtClearBoundaryStore(SqlAgentSessionStore):
                    def _insert_snapshot(self, session, snapshot, *, ignore_existing=False):
                        fixture.add_snapshot(session_id, context=actual_context, actor_id=owner)
                        return super()._insert_snapshot(session, snapshot, ignore_existing=ignore_existing)

                boundary_store = ForeignInsertAtClearBoundaryStore(self.sessions, workspace_id="workspace")
                with bind_workspace_context(self.actor), self.assertRaises(LookupError):
                    boundary_store.clear_snapshot(session_id, context=context)
                payload = self.stored_row(session_id)["payload"]
                self.assertEqual(len(payload["messages"]), 2)
                self.assertIsNone(payload["cleared_at"])
                self.assertEqual(payload["actor_id"], owner)
                self.assertEqual(payload["context"]["series_id"], actual_context.series_id)

    def test_unknown_clear_requires_an_exact_authorized_scope_and_keeps_no_context_legacy_calls_as_no_ops(self):
        context = {"scope_type": "video", "series_id": "course", "video_id": "lesson"}
        for session_id in ("unencoded-unknown", "prefix-video|course|lesson::unknown",
                "video|other-course|other-lesson::unknown", "video|course|lesson::"):
            with self.subTest(session_id=session_id):
                response = self.client.post("/api/agent/session/clear", json={"session_id": session_id, "context": context})
                self.assertEqual(response.status_code, 404)
                self.assertIsNone(self.stored_row(session_id))
        self.store.clear_snapshot("legacy-unknown-no-context")
        self.assertIsNone(self.stored_row("legacy-unknown-no-context"))
        original = self.add_snapshot(actor_id="actor-b")
        response = self.client.post("/api/agent/session/clear", json={"session_id": original.session_id, "context": context})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.store.get_snapshot(original.session_id).message_count, 2)

    def test_mysql_upsert_fences_every_mutable_column_with_the_stored_clear_marker(self):
        original = self.add_snapshot(actor_id="actor-a")
        statements = []
        dialect = mysql.dialect(paramstyle="named")

        class RecordingMysqlSession:
            def get_bind(self):
                return SimpleNamespace(dialect=dialect)

            def execute(self, statement):
                statements.append(statement)
                return SimpleNamespace(scalar=lambda: None)

        self.store._insert_snapshot(RecordingMysqlSession(), original)
        compiled = statements[0].compile(dialect=dialect)
        clear_parameters = [name for name, value in compiled.params.items() if value == "cleared_at"]
        self.assertEqual(len(clear_parameters), 3)
        self.assertIn("ON DUPLICATE KEY UPDATE", str(compiled))
        for parameter in clear_parameters:
            self.assertGreaterEqual(str(compiled).count(f":{parameter}"), 2)
        update_sql = str(compiled).split("ON DUPLICATE KEY UPDATE", 1)[1]
        self.assertLess(update_sql.index("updated_at ="), update_sql.index("payload ="))

    def test_first_turn_updates_empty_topic_title_without_losing_its_created_time(self):
        session_id = "video|course|lesson::new"
        created_at = "2026-11-20T09:00:00+00:00"
        self.import_sessions([{"session_id": session_id, "title": "新对话 2", "created_at": created_at}])
        with bind_workspace_context(self.actor):
            self.store.append_turn(session_id=session_id, memory_key=session_id, context=self.context,
                messages=[ChatMessage(role="user", content="第一问"), ChatMessage(role="assistant", content="完整回答")])
        snapshot = self.store.get_snapshot(session_id)
        self.assertEqual(snapshot.title, "第一问")
        self.assertEqual(snapshot.created_at, created_at)
        self.assertEqual(snapshot.actor_id, "actor-a")
        first_message_time = snapshot.messages[0].created_at
        with bind_workspace_context(self.actor):
            self.store.append_turn(session_id=session_id, memory_key=session_id, context=self.context,
                messages=[ChatMessage(role="user", content="第一问"), ChatMessage(role="assistant", content="完整回答"),
                    ChatMessage(role="user", content="第二问")])
        self.assertEqual(self.store.get_snapshot(session_id).messages[0].created_at, first_message_time)

    def test_request_bound_store_cannot_read_write_or_clear_another_actor_or_workspace(self):
        original = self.add_snapshot(actor_id="actor-b")
        with bind_workspace_context(self.actor):
            self.assertIsNone(self.store.get_snapshot(original.session_id))
            self.store.clear_snapshot(original.session_id)
            with self.assertRaises(LookupError):
                self.store.append_turn(session_id=original.session_id, memory_key=original.session_id,
                    context=self.context, messages=[])
            with self.assertRaises(LookupError):
                self.other_store.get_snapshot(original.session_id)
        self.assertEqual(self.store.get_snapshot(original.session_id).message_count, 2)


if __name__ == "__main__":
    unittest.main()
