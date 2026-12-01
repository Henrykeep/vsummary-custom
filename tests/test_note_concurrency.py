from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import sessionmaker

from backend.api.dependencies import get_workspace_services
from backend.api.routes.videos import router
from backend.video_summary.infrastructure.persistence.models import Base, Note, OutboxEvent, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.errors import VideoNoteVersionConflictError
from backend.video_summary.library.usecases.notes import CreateVideoNote, DeleteVideoNote, GetVideoNotes, UpdateVideoNote


class NoteConcurrencyTests(unittest.TestCase):
    def setUp(self):
        temporary_root = Path(__file__).resolve().parents[1] / ".cache/test-temp/note-concurrency"
        temporary_root.mkdir(parents=True, exist_ok=True)
        temporary = TemporaryDirectory(prefix="isolated-", dir=temporary_root)
        self.addCleanup(temporary.cleanup)
        self.engine = create_engine(f"sqlite:///{Path(temporary.name) / 'notes.sqlite'}", connect_args={"check_same_thread": False})
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", title="课程", owner_scope_id="test"))
            session.flush()
            session.add(Series(id="series", title="系列", workspace_id="workspace", position=0))
            session.flush()
            session.add_all([
                Video(id="video", title="课程视频", series_id="series", source_kind="video"),
                Video(id="other-video", title="另一节课", series_id="series", source_kind="video"),
            ])
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=Mock(),
            cache_root=Path(temporary.name) / "cache", workspace_id="workspace", media_processor=Mock())
        self.workspace._refresh_rag = Mock()
        self.index = Mock()
        services = SimpleNamespace(
            get_video_notes=GetVideoNotes(self.workspace),
            create_video_note=CreateVideoNote(self.workspace, self.index),
            update_video_note=UpdateVideoNote(self.workspace, self.index),
            delete_video_note=DeleteVideoNote(self.workspace, self.index),
        )
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_services] = lambda: services
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.second_client = TestClient(app)
        self.addCleanup(self.second_client.close)
        self.notes_url = "/api/videos/series/video/notes"

    def create(self, *, title="共同底稿", content="原始课程笔记"):
        response = self.client.post(self.notes_url, json={"title": title, "content": content, "source": "manual"})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def load(self, client=None):
        response = (client or self.client).get(self.notes_url)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["notes"][0]

    def update(self, note, *, client=None, **changes):
        payload = {"title": note["title"], "content": note["content"], "expected_version": note["version"]}
        payload.update(changes)
        return (client or self.client).put(f"{self.notes_url}/{note['id']}", json=payload)

    def event_count(self):
        with self.sessions() as session:
            return session.scalar(select(func.count()).select_from(OutboxEvent))

    def test_create_read_and_consecutive_saves_return_real_versions(self):
        created = self.create()
        self.assertEqual(created["version"], 1)
        first_read = self.load()
        self.assertEqual(first_read["version"], 1)
        for expected_version in (2, 3, 4):
            response = self.update(first_read, content=f"第{expected_version}版完整正文")
            self.assertEqual(response.status_code, 200, response.text)
            first_read = response.json()
            self.assertEqual(first_read["version"], expected_version)
            self.assertEqual(first_read["created_at"], created["created_at"])
            self.assertEqual(self.load(), first_read)
        self.assertEqual(self.event_count(), 4)
        self.assertEqual(self.index.upsert_video.call_count, 4)

    def test_second_window_cannot_silently_overwrite_the_first_window(self):
        self.create()
        first_editor = self.load()
        second_editor = self.load(self.second_client)
        first_save = self.update(first_editor, title="窗口A补充", content="A增加的推导与边界")
        self.assertEqual(first_save.status_code, 200, first_save.text)
        self.index.reset_mock()
        self.workspace._refresh_rag.reset_mock()
        before_events = self.event_count()
        conflicting = self.update(second_editor, client=self.second_client, title="窗口B修改", content="B自己的草稿")
        self.assertEqual(conflicting.status_code, 409, conflicting.text)
        detail = conflicting.json()["detail"]
        self.assertEqual(detail["code"], "note_version_conflict")
        self.assertEqual(detail["current_note"], first_save.json())
        self.assertEqual(self.load(), first_save.json())
        self.assertEqual(self.event_count(), before_events)
        self.index.upsert_video.assert_not_called()
        self.workspace._refresh_rag.assert_not_called()

    def test_explicit_merge_still_conflicts_when_its_compared_snapshot_is_outdated(self):
        original = self.create()
        first_save = self.update(original, content="A的补充").json()
        first_conflict = self.update(original, content="B的草稿").json()["detail"]["current_note"]
        newest = self.update(first_save, content="A的新一轮补充").json()
        outdated_merge = self.update(first_conflict, content="A的补充\nB的草稿")
        self.assertEqual(outdated_merge.status_code, 409, outdated_merge.text)
        self.assertEqual(outdated_merge.json()["detail"]["current_note"], newest)
        merged = self.update(newest, content="A的新一轮补充\nB的草稿")
        self.assertEqual(merged.status_code, 200, merged.text)
        self.assertEqual(merged.json()["version"], 4)

    def test_replaying_an_unknown_save_does_not_publish_or_overwrite_again(self):
        original = self.create()
        saved = self.update(original, content="响应丢失但数据库已保存")
        self.assertEqual(saved.status_code, 200, saved.text)
        before = self.event_count()
        replay = self.update(original, content="响应丢失但数据库已保存")
        self.assertEqual(replay.status_code, 409, replay.text)
        self.assertEqual(replay.json()["detail"]["current_note"], saved.json())
        self.assertEqual(self.event_count(), before)

    def test_legacy_request_without_a_version_is_rejected_before_mutation(self):
        note = self.create()
        before = self.event_count()
        response = self.client.put(f"{self.notes_url}/{note['id']}", json={"title": "旧客户端", "content": "不能覆盖"})
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("expected_version", response.text)
        self.assertEqual(self.load()["content"], note["content"])
        self.assertEqual(self.event_count(), before)

    def test_invalid_version_types_are_rejected_before_mutation(self):
        note = self.create()
        for invalid in (0, -1, True, 1.5, "1", None):
            with self.subTest(version=invalid):
                response = self.update(note, content="不能覆盖", expected_version=invalid)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertEqual(self.load()["version"], 1)
        self.assertEqual(self.event_count(), 1)

    def test_internal_store_and_usecase_cannot_omit_the_expected_version(self):
        note = self.create()
        for operation in (self.workspace.update_video_note, UpdateVideoNote(self.workspace).run):
            with self.subTest(operation=operation):
                with self.assertRaises(TypeError):
                    operation("series", "video", note["id"], title="隐式覆盖", content="不能绕过保护")
        for invalid in (0, -1, True, "1", None):
            with self.subTest(version=invalid), self.assertRaises(ValueError):
                self.workspace.update_video_note("series", "video", note["id"], title="无效版本", content="不能绕过", expected_version=invalid)
        self.assertEqual(self.load()["version"], 1)

    def test_parallel_sql_updates_have_exactly_one_winner(self):
        original = self.create()
        barrier = Barrier(2)

        def save_from_window(title):
            barrier.wait(timeout=10)
            try:
                note = self.workspace.update_video_note("series", "video", original["id"], title=title,
                    content=f"{title}的草稿", expected_version=1)
                return "saved", note
            except VideoNoteVersionConflictError as error:
                return "conflict", error.current_note

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(save_from_window, ("窗口A", "窗口B")))
        self.assertEqual(sorted(status for status, _note in results), ["conflict", "saved"])
        saved = next(note for status, note in results if status == "saved")
        conflicted = next(note for status, note in results if status == "conflict")
        self.assertEqual(saved, conflicted)
        self.assertEqual(saved.version, 2)
        self.assertEqual(self.load()["title"], saved.title)
        self.assertEqual(self.event_count(), 2)

    def test_compare_version_occurs_in_the_sql_update_not_a_preflight_read(self):
        note = self.create()
        statements = []

        def capture(_connection, _cursor, statement, parameters, _context, _many):
            if statement.startswith("UPDATE notes"):
                statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", capture)
        self.assertEqual(self.update(note, content="新正文").status_code, 200)
        self.assertEqual(len(statements), 1)
        self.assertRegex(statements[0], r"WHERE .*row_version\s*=\s*\?")

    def test_missing_and_deleted_notes_return_404_not_an_unrelated_conflict_snapshot(self):
        note = self.create()
        missing = self.client.put(f"{self.notes_url}/missing", json={"title": "无", "content": "无", "expected_version": 1})
        self.assertEqual(missing.status_code, 404, missing.text)
        self.assertEqual(self.client.delete(f"{self.notes_url}/{note['id']}").status_code, 200)
        deleted = self.update(note, content="不能恢复已删除笔记")
        self.assertEqual(deleted.status_code, 404, deleted.text)
        self.assertNotIn("current_note", deleted.text)

    def test_wrong_workspace_series_or_video_cannot_read_or_edit_the_note(self):
        note = self.create()
        other_workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=Mock(),
            cache_root=self.workspace.cache_root, workspace_id="other-workspace", media_processor=Mock())
        for workspace, series_id, video_id in ((other_workspace, "series", "video"),
                (self.workspace, "wrong-series", "video"), (self.workspace, "series", "other-video")):
            with self.subTest(series=series_id, video=video_id, workspace=workspace.workspace_id):
                self.assertIsNone(workspace.update_video_note(series_id, video_id, note["id"], title="不能编辑",
                    content="不能跨资源", expected_version=1))
        self.assertEqual(self.load()["content"], note["content"])
        self.assertEqual(self.event_count(), 1)

    def test_deleted_series_or_video_cannot_leak_a_conflict_snapshot(self):
        note = self.create()
        for model, identifier in ((Series, "series"), (Video, "video")):
            with self.subTest(resource=model.__name__):
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = datetime.now(timezone.utc)
                response = self.update(note, content="不能编辑", expected_version=99)
                self.assertEqual(response.status_code, 404, response.text)
                self.assertNotIn("current_note", response.text)
                self.assertEqual(self.client.get(self.notes_url).status_code, 404)
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None

    def test_source_and_complete_long_content_survive_versioned_updates(self):
        note = self.workspace.create_video_note("series", "video", title="保留来源", content="原始正文", source="agent")
        content = "完整推导与课程边界🙂\n" * 9000 + "正文末尾不可丢失"
        updated = self.workspace.update_video_note("series", "video", note.id, title=note.title,
            content=content, expected_version=note.version)
        self.assertEqual(updated.source, "agent")
        self.assertEqual(updated.content, content)
        self.assertEqual(updated.version, 2)
        with self.assertRaises(VideoNoteVersionConflictError) as captured:
            self.workspace.update_video_note("series", "video", note.id, title=note.title,
                content="旧稿", expected_version=1)
        self.assertEqual(captured.exception.current_note.content, content)

    def test_publication_failure_rolls_back_content_version_and_index_event(self):
        note = self.create()
        before = self.load()
        self.index.reset_mock()
        with patch("backend.video_summary.infrastructure.persistence.sql_video_workspace._enqueue_outbox_event", side_effect=RuntimeError("索引事件无法提交")):
            with self.assertRaisesRegex(RuntimeError, "索引事件"):
                self.workspace.update_video_note("series", "video", note["id"], title="不能部分发布",
                    content="失败的草稿", expected_version=1)
        self.assertEqual(self.load(), before)
        self.assertEqual(self.event_count(), 1)
        self.index.upsert_video.assert_not_called()

    def test_orm_matches_existing_note_schema_and_current_read_uses_a_mysql_lock(self):
        from sqlalchemy.dialects import mysql

        self.assertEqual(Note.__table__.c.content.type.compile(dialect=mysql.dialect()), "LONGTEXT")
        self.assertEqual(Note.__table__.c.row_version.type.compile(dialect=mysql.dialect()), "INTEGER")
        query = select(Note).where(Note.id == "note", Note.video_id == "video", Note.deleted_at.is_(None)).with_for_update()
        statement = str(query.compile(dialect=mysql.dialect(), compile_kwargs={"literal_binds": True}))
        self.assertTrue(statement.endswith("FOR UPDATE"))


if __name__ == "__main__":
    unittest.main()
