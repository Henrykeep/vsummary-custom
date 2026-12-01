from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event, text
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.workspace_search import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import (
    AiSummary, Base, Note, Series, Summary, SummaryChapter, Transcript, TranscriptSegment, Video, Workspace,
)
from backend.video_summary.infrastructure.persistence.workspace_search_repository import (
    SqlWorkspaceSearchRepository, _literal_pattern, _page_query, _search_ctes,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.generation.renderers import render_markdown
from backend.video_summary.search.contracts import WorkspaceSearchQuery
from backend.video_summary.search.contracts import WorkspaceSearchSourcePreviewRequest
from backend.video_summary.search.service import WorkspaceSearchService


DELETED_AT = datetime(2026, 11, 22, 8, 0)


class WorkspaceSearchFixture:
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        self.context = WorkspaceContext("workspace-1", "student-not-owner", "search-test")
        self.repository = SqlWorkspaceSearchRepository(self.sessions, workspace_id="workspace-1")
        self.service = WorkspaceSearchService(self.repository)
        with self.sessions.begin() as session:
            session.add_all([
                Workspace(id="workspace-1", owner_scope_id="owner-1", title="课程空间"),
                Workspace(id="workspace-2", owner_scope_id="owner-2", title="其他空间"),
            ])
            session.flush()
            session.add_all([
                Series(id="series-1", workspace_id="workspace-1", title="共同命中课程", position=0),
                Series(id="series-2", workspace_id="workspace-2", title="其他空间课程", position=0),
                Series(id="series-unpublished", workspace_id="workspace-1", title="待发布秘密", position=1, import_published=False),
            ])
            session.flush()
            session.add_all([
                Video(id="video-1", series_id="series-1", title="共同命中视频", source_kind="video", content_version=42),
                Video(id="video-2", series_id="series-2", title="其他空间视频", source_kind="video"),
                Video(id="video-unpublished", series_id="series-unpublished", title="待发布秘密", source_kind="video"),
            ])
            session.flush()
            session.add(Transcript(video_id="video-1", content_version=7, language="zh", source_type="test"))
            session.add(Summary(video_id="video-1", content_version=9, title="结构化总结标题",
                markdown="# 结构化总结标题\n共同命中章节知识\n",
                payload={"title": "结构化总结标题", "core_problem": "共同命中核心知识",
                    "one_sentence_summary": "课程概括", "chapters": [{"id": "chapter-1", "title": "章节一",
                        "start_seconds": 100, "end_seconds": 120, "summary": "共同命中章节知识", "key_points": ["章节要点"]}],
                    "key_takeaways": ["课程收获"], "private_metadata": "不应成为命中的内部元数据"}, content_format_version=1))
            session.flush()
            session.add_all([
                TranscriptSegment(id="segment-1", video_id="video-1", content_version=7, ordinal=0,
                    start_ms=100000, end_ms=120000, text="共同命中真实字幕"),
                TranscriptSegment(id="old-segment", video_id="video-1", content_version=6, ordinal=0,
                    start_ms=0, end_ms=1000, text="过期不可见字幕"),
                SummaryChapter(id="saved-chapter-1", video_id="video-1", content_version=9, ordinal=0,
                    title="章节一", start_ms=100000, end_ms=120000, body="共同命中章节知识", payload={"id": "chapter-1"}),
                SummaryChapter(id="old-chapter", video_id="video-1", content_version=8, ordinal=0,
                    title="过期章节", body="过期不可见章节", payload={}),
                AiSummary(video_id="video-1", title="AI总结标题", content="共同命中AI总结正文", status="ready", citations=[]),
                Note(id="note-1", video_id="video-1", title="手写笔记标题", content="共同命中手写笔记正文", source="manual"),
                Note(id="private-agent-note", video_id="video-1", title="隐藏代理笔记", content="代理隐藏秘密", source="agent"),
                Note(id="deleted-note", video_id="video-1", title="删除笔记", content="已删秘密", source="manual", deleted_at=DELETED_AT),
                Note(id="foreign-note", video_id="video-2", title="其他空间笔记", content="异空间凭证", source="manual"),
                Note(id="unpublished-note", video_id="video-unpublished", title="待发布秘密", content="待发布秘密", source="manual"),
            ])

    def search(self, query, *, page=1, page_size=20, context=None):
        return self.service.search(context or self.context, WorkspaceSearchQuery(query=query, page=page, page_size=page_size))

    def editing_workspace(self):
        workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=Mock(),
            cache_root=Path(__file__).resolve().parents[1] / ".cache/search-tests/editor",
            workspace_id="workspace-1", media_processor=Mock())
        workspace.clear_generated_artifacts = Mock()
        workspace._refresh_rag = Mock()
        return workspace

    @contextmanager
    def captured_queries(self):
        statements, projections = [], []

        def collect(_connection, cursor, statement, _parameters, _context, _executemany):
            if statement.lstrip().upper().startswith(("SELECT", "WITH")):
                statements.append(statement)
                projections.append(tuple(column[0] for column in cursor.description or []))

        event.listen(self.engine, "after_cursor_execute", collect)
        try:
            yield statements, projections
        finally:
            event.remove(self.engine, "after_cursor_execute", collect)


class WorkspaceSearchTests(WorkspaceSearchFixture, unittest.TestCase):
    def test_all_six_saved_source_kinds_have_real_excerpts_and_current_versions(self):
        result = self.search("共同命中")
        self.assertEqual(result.total, 6)
        self.assertEqual([match.source_kind for match in result.results], [
            "series_title", "video_title", "transcript", "structured_summary", "ai_summary", "manual_note"])
        self.assertEqual(result.workspace_id, self.context.workspace_id)
        self.assertEqual(result.actor_id, self.context.actor_id)
        self.assertTrue(all("共同命中" in match.excerpt for match in result.results))
        transcript = next(match for match in result.results if match.source_kind == "transcript")
        self.assertEqual(transcript.source_version, 7)
        self.assertEqual((transcript.start_ms, transcript.end_ms), (100000, 120000))
        self.assertEqual(transcript.reference.segment_id, "segment-1")
        summary = next(match for match in result.results if match.source_kind == "structured_summary")
        self.assertEqual(summary.source_version, 9)
        note = next(match for match in result.results if match.source_kind == "manual_note")
        self.assertEqual(note.note_id, "note-1")
        self.assertEqual(note.source_version, 1)

    def test_keywords_are_literal_and_case_insensitive_and_wildcards_are_escaped(self):
        exact = "Test100%_safe!配置"
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = exact
            session.add(Note(id="not-a-literal-match", video_id="video-1", title="另一个笔记",
                content="Test100anythingXsafe其他配置", source="manual"))
        result = self.search("test100%_safe!配置")
        self.assertEqual([match.id for match in result.results], ["manual_note:note-1"])
        self.assertEqual(result.results[0].excerpt, exact)
        self.assertEqual(_literal_pattern("%!_"), "%!%!!!_%")

    def test_sql_injection_like_text_is_a_bound_literal_and_does_not_enumerate(self):
        literal = "x'%;DROP_TABLE!--"
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = literal
        with self.captured_queries() as (statements, _projections):
            result = self.search(literal)
        self.assertEqual([match.note_id for match in result.results], ["note-1"])
        self.assertTrue(all(literal not in statement for statement in statements))
        self.assertEqual(self.search("共同命中").total, 5)

    def test_multiple_keywords_can_occur_in_different_parts_of_the_same_document(self):
        with self.sessions.begin() as session:
            session.get(TranscriptSegment, "segment-1").text = "前半节介绍反馈"
            session.add(TranscriptSegment(id="segment-2", video_id="video-1", content_version=7, ordinal=1,
                start_ms=120000, end_ms=150000, text="后半节介绍控制"))
            summary = session.get(Summary, "video-1")
            summary.markdown = ""
            summary.payload = {"core_problem": "反馈原理", "key_takeaways": ["控制方法"], "chapters": []}
            session.get(AiSummary, "video-1").title = "反馈概念"
            session.get(AiSummary, "video-1").content = "控制实践"
            session.get(Note, "note-1").title = "控制概念"
            session.get(Note, "note-1").content = "反馈实践"
        result = self.search("  反馈\n 控制\t反馈  ")
        self.assertEqual(result.query, "反馈 控制 反馈")
        self.assertEqual({match.source_kind for match in result.results}, {
            "transcript", "structured_summary", "ai_summary", "manual_note"})
        self.assertTrue(all("反馈" in match.excerpt or "控制" in match.excerpt for match in result.results))
        reversed_terms = self.search("控制 反馈")
        self.assertEqual({match.id for match in reversed_terms.results}, {match.id for match in result.results})
        self.assertTrue(all(match.reference.match_offset < len(match.excerpt) for match in reversed_terms.results))
        self.assertEqual(self.search("反馈 不存在的词").total, 0)

    def test_title_match_does_not_pretend_unrelated_transcript_or_summary_text_matched(self):
        with self.sessions.begin() as session:
            session.get(Video, "video-1").title = "仅标题独有标记"
        result = self.search("仅标题独有标记")
        self.assertEqual([match.source_kind for match in result.results], ["video_title"])

    def test_tail_hits_inspect_entire_large_documents_but_return_only_bounded_excerpts(self):
        prefix, marker = "很长的前文。" * 30000, "尾部全文标记"
        with self.sessions.begin() as session:
            session.get(TranscriptSegment, "segment-1").text = prefix + marker
            summary = session.get(Summary, "video-1")
            summary.markdown = prefix + marker
            summary.payload = {"chapters": [{"id": "tail-chapter", "title": "末章",
                "start_seconds": 1800, "end_seconds": 1900, "summary": prefix + marker, "key_points": []}]}
            session.get(AiSummary, "video-1").content = prefix + marker
            session.get(Note, "note-1").content = prefix + marker
        result = self.search(marker)
        self.assertEqual(result.total, 4)
        for match in result.results:
            self.assertIn(marker, match.excerpt)
            self.assertLessEqual(len(match.excerpt), 322)
            self.assertEqual(match.reference.match_offset, len(prefix))
            self.assertGreater(match.reference.excerpt_offset, 100000)
        summary = next(match for match in result.results if match.source_kind == "structured_summary")
        self.assertEqual(summary.anchor, "tail-chapter")
        self.assertEqual(summary.start_ms, 1800000)
        self.assertEqual(summary.reference.field, "payload.chapters.summary")
        self.assertLess(len(result.model_dump_json()), 6000)

    def test_maximum_literal_term_is_wholly_present_in_the_excerpt_without_copying_its_large_source(self):
        literal = "LiteralCase" + "中文" * 58 + "!"
        self.assertEqual(len(literal), 128)
        prefix = "无关前文" * 40000
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = prefix + literal + "后文" * 40000
        match = self.search(literal.lower()).results[0]
        self.assertIn(literal, match.excerpt)
        self.assertEqual(match.reference.match_offset, len(prefix))
        self.assertEqual(match.reference.excerpt_offset, len(prefix) - 64)
        self.assertLessEqual(len(match.excerpt), 322)
        self.assertTrue(match.excerpt.startswith("…"))
        self.assertTrue(match.excerpt.endswith("…"))

    def test_payload_only_key_points_and_takeaways_are_searchable_without_metadata_false_hits(self):
        with self.sessions.begin() as session:
            summary = session.get(Summary, "video-1")
            summary.markdown = ""
            summary.payload = {"one_sentence_summary": "一句话概括专有词", "core_problem": "核心问题专有词",
                "chapters": [{"id": "chapter-point", "title": "课程章节", "start_seconds": 120,
                    "end_seconds": 180, "summary": "普通摘要", "key_points": ['中文\\路径_100%!及"引号'] }],
                "key_takeaways": ["末尾收获专有词"], "private_metadata": {"secret": "元数据独有密文" * 30000}}
        for query in ("一句话概括专有词", "核心问题专有词", "末尾收获专有词", '中文\\路径_100%!及"引号'):
            with self.subTest(query=query):
                result = self.search(query)
                self.assertEqual(result.total, 1)
                self.assertIn(query, result.results[0].excerpt)
        point = self.search('中文\\路径_100%!及"引号').results[0]
        self.assertEqual(point.anchor, "chapter-point")
        self.assertEqual(point.start_ms, 120000)
        self.assertEqual(point.reference.field, "payload.chapters.key_points")
        for query in ("元数据独有密文", "private_metadata", "start_seconds", "chapter-point"):
            self.assertEqual(self.search(query).total, 0)

    def test_current_saved_chapter_projection_is_searchable_without_obsolete_chapters(self):
        with self.sessions.begin() as session:
            chapter = session.get(SummaryChapter, "saved-chapter-1")
            chapter.body = "数据库章节保存正文"
            chapter.payload = {"id": "chapter-1", "key_points": ["数据库章节保存要点"]}
        for query in ("数据库章节保存正文", "数据库章节保存要点"):
            match = self.search(query).results[0]
            self.assertEqual(match.anchor, "chapter-1")
            self.assertEqual(match.start_ms, 100000)
            self.assertTrue(match.reference.field.startswith("chapters."))
        self.assertEqual(self.search("过期不可见").total, 0)

    def test_new_edits_versions_and_deletions_are_visible_on_the_next_read_without_index_jobs(self):
        self.assertEqual(self.search("共同命中").total, 6)
        with self.sessions.begin() as session:
            note = session.get(Note, "note-1")
            note.content = "刚编辑的最新笔记"
            note.row_version += 1
            session.get(AiSummary, "video-1").content = "刚再生成的最新AI总结"
            session.get(Transcript, "video-1").content_version = 8
            session.add(TranscriptSegment(id="new-segment", video_id="video-1", content_version=8, ordinal=0,
                start_ms=300000, end_ms=310000, text="刚再生成的最新字幕"))
            summary = session.get(Summary, "video-1")
            summary.content_version = 10
            summary.markdown = "刚编辑的最新总结"
            summary.payload = {"chapters": [], "core_problem": "刚编辑的最新总结"}
        self.assertEqual(self.search("共同命中").total, 2)
        self.assertEqual(self.search("最新").total, 4)
        self.assertEqual(self.search("刚编辑的最新笔记").results[0].source_version, 2)
        self.assertEqual(self.search("最新字幕").results[0].reference.segment_id, "new-segment")
        with self.sessions.begin() as session:
            session.get(Note, "note-1").deleted_at = DELETED_AT
        self.assertEqual(self.search("最新笔记").total, 0)

    def test_saved_transcript_markdown_is_published_as_current_segments_and_its_full_tail_is_searchable(self):
        workspace = self.editing_workspace()
        body = "手动转写正文。" * 20000 + "手编Markdown尾部专有词"
        markdown = f"# 课程视频 转写稿\n\n## 原文转写\n\n### 00:10 - 00:20\n{body}\n"
        saved = workspace.update_video_transcript("series-1", "video-1", markdown=markdown)
        self.assertEqual(saved.segments[0].text, body)
        self.assertNotIn("markdown", Transcript.__table__.columns)
        result = self.search("手编Markdown尾部专有词")
        self.assertEqual(result.total, 1)
        self.assertEqual(result.results[0].source_kind, "transcript")
        self.assertEqual(result.results[0].source_version, 43)
        self.assertEqual(result.results[0].start_ms, 10000)
        self.assertGreater(result.results[0].reference.match_offset, 100000)
        self.assertIn("手编Markdown尾部专有词", result.results[0].excerpt)
        self.assertEqual(self.search("共同命中真实字幕").total, 0)
        with self.assertRaises(ValueError):
            workspace.update_video_transcript("series-1", "video-1", markdown="没有时间段的未保存转写正文")
        self.assertEqual(self.search("没有时间段的未保存转写正文").total, 0)

    def test_actual_manual_summary_and_note_edit_apis_refresh_search_without_rebuilding_a_search_index(self):
        workspace = self.editing_workspace()
        summary = {"title": "手编总结标题", "one_sentence_summary": "手编一句话专有词", "core_problem": "手编核心问题",
            "chapters": [{"id": "manual-chapter", "title": "手编章节", "start_seconds": 20, "end_seconds": 30,
                "summary": "手编摘要", "key_points": ["手编总结要点专有词"]}], "key_takeaways": ["手编收获专有词"]}
        saved = workspace.update_video_summary("series-1", "video-1", markdown=render_markdown(summary))
        self.assertEqual(saved.title, "手编总结标题")
        for query in ("手编一句话专有词", "手编总结要点专有词", "手编收获专有词"):
            self.assertEqual(self.search(query).total, 1)
        point = self.search("手编总结要点专有词").results[0]
        self.assertEqual(point.anchor, "manual-chapter")
        self.assertEqual(point.source_version, 43)
        edited_note = workspace.update_video_note("series-1", "video-1", "note-1", title="更新的手写笔记",
            content="手写Markdown专有词 **真实正文**", expected_version=1)
        self.assertEqual(edited_note.version, 2)
        self.assertEqual(self.search("手写Markdown专有词").results[0].excerpt, "手写Markdown专有词 **真实正文**")

    def test_private_deleted_unpublished_and_not_ready_material_is_not_searchable(self):
        for query in ("异空间凭证", "待发布秘密", "代理隐藏秘密", "已删秘密"):
            self.assertEqual(self.search(query).total, 0)
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").status = "pending"
        self.assertNotIn("ai_summary", {match.source_kind for match in self.search("共同命中").results})
        for model, identifier in ((Video, "video-1"), (Series, "series-1")):
            with self.subTest(model=model.__name__):
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = DELETED_AT
                kinds = {match.source_kind for match in self.search("共同命中").results}
                self.assertEqual(kinds, {"series_title"} if model is Video else set())
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None

    def test_mismatched_context_and_deleted_or_missing_workspace_are_rejected(self):
        with self.assertRaises(LookupError):
            self.search("共同命中", context=WorkspaceContext("workspace-2", "student-not-owner", "test"))
        with self.sessions.begin() as session:
            session.get(Workspace, "workspace-1").deleted_at = DELETED_AT
        with self.assertRaises(LookupError):
            self.search("共同命中")
        missing = SqlWorkspaceSearchRepository(self.sessions, workspace_id="missing")
        with self.assertRaises(LookupError):
            missing.search(WorkspaceContext("missing", "student", "test"), WorkspaceSearchQuery(query=""))

    def test_deterministic_pagination_counts_documents_without_duplicates_or_skips(self):
        with self.sessions.begin() as session:
            session.add_all([Note(id=f"page-note-{note_index:03}", video_id="video-1", title="相同标题",
                content=f"分页专有词 第{note_index}份保存笔记", source="manual") for note_index in range(70)])
        all_ids = []
        for page in range(1, 11):
            result = self.search("分页专有词", page=page, page_size=7)
            self.assertEqual(result.total, 70)
            self.assertEqual(result.has_more, page < 10)
            self.assertEqual(len(result.results), 7)
            self.assertEqual(result, self.search("分页专有词", page=page, page_size=7))
            all_ids.extend(match.id for match in result.results)
        self.assertEqual(len(set(all_ids)), 70)
        self.assertEqual(all_ids, sorted(all_ids))
        beyond = self.search("分页专有词", page=11, page_size=7)
        self.assertEqual(beyond.total, 70)
        self.assertEqual(beyond.results, [])
        self.assertFalse(beyond.has_more)

    def test_projection_and_query_count_stay_bounded_as_large_source_documents_grow(self):
        added = 0
        for count in (1, 8, 32):
            with self.sessions.begin() as session:
                for note_index in range(added, count):
                    session.add(Note(id=f"large-note-{note_index:03}", video_id="video-1", title="长笔记",
                        content="不相关前文" * 10000 + "投影成本关键字", source="manual"))
            added = count
            with self.subTest(count=count), self.captured_queries() as (statements, projections):
                result = self.search("投影成本关键字", page_size=5)
            self.assertEqual(len(statements), 3)
            self.assertEqual(result.total, count)
            self.assertEqual(len(result.results), min(5, count))
            self.assertNotIn("body", projections[-1])
            self.assertNotIn("payload", projections[-1])
            self.assertNotIn("content", projections[-1])
            self.assertIn("excerpt_raw", projections[-1])
            self.assertLess(len(result.model_dump_json()), 7000)

    def test_blank_query_does_not_enumerate_or_load_content(self):
        with self.captured_queries() as (statements, projections):
            result = self.search("  \n\t ")
        self.assertEqual(result.query, "")
        self.assertEqual(result.total, 0)
        self.assertEqual(result.results, [])
        self.assertEqual(len(statements), 1)
        self.assertEqual(projections, [("id",)])

    def test_query_limits_reject_unbounded_terms_and_pagination(self):
        for values in ({"query": "x" * 513}, {"query": "x" * 129}, {"query": "a b c d e f g h i"},
                       {"page": 0}, {"page_size": 51}, {"page": 100001}):
            with self.subTest(values=values), self.assertRaises(ValidationError):
                WorkspaceSearchQuery(**values)

    def test_mysql_query_is_compilable_and_does_not_truncate_structured_text_with_group_concat(self):
        terms = ("中文", "100%_safe!")
        ctes = _search_ctes(terms, "mysql")
        compiled = str(text(_page_query(ctes, terms, "mysql")).compile(dialect=mysql.dialect()))
        self.assertIn("JSON_TABLE", compiled)
        self.assertIn("CHAR_LENGTH(body)", compiled)
        self.assertIn("COLLATE utf8mb4_bin", compiled)
        self.assertIn("ESCAPE '!'", compiled)
        self.assertIn("LEAST(", compiled)
        self.assertNotIn("GROUP_CONCAT", compiled)
        self.assertNotIn("ILIKE", compiled)

    def test_mysql_cte_payload_keeps_json_type_for_search_and_source_preview(self):
        for source_preview in (False, True):
            with self.subTest(source_preview=source_preview):
                statement = _search_ctes(("中文",), "mysql", source_preview=source_preview)
                self.assertEqual(statement.count("JSON_TABLE(CAST(current_summary.payload AS JSON),"), 5)
                self.assertNotIn("JSON_TABLE(current_summary.payload,", statement)
                self.assertIn("point_text LONGTEXT", statement)
        self.assertNotIn("CAST(current_summary.payload AS JSON)", _search_ctes(("中文",), "mariadb"))


class WorkspaceSearchRouterTests(WorkspaceSearchFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.app = FastAPI()
        self.app.state.container = SimpleNamespace(context_provider=None)
        self.app.include_router(router)
        self.services = SimpleNamespace(search_service=self.service)
        self.app.dependency_overrides[get_workspace_services] = lambda: self.services
        self.app.dependency_overrides[get_workspace_context] = lambda: self.context
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def test_route_returns_authenticated_search_and_rejects_invalid_queries(self):
        response = self.client.get("/api/workspace/search", params={"q": "共同命中", "page_size": 3})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["total"], 6)
        self.assertEqual(response.json()["actor_id"], "student-not-owner")
        self.assertTrue(response.json()["has_more"])
        for parameters in ({"q": "a b c d e f g h i"}, {"q": "x" * 513}, {"page_size": 0}, {"page": 0}):
            with self.subTest(parameters=parameters):
                self.assertEqual(self.client.get("/api/workspace/search", params=parameters).status_code, 422)

    def test_route_refuses_missing_authentication_and_wrong_scope_without_source_leakage(self):
        self.app.dependency_overrides.pop(get_workspace_context)
        unauthenticated = self.client.get("/api/workspace/search", params={"q": "共同命中"})
        self.assertEqual(unauthenticated.status_code, 401, unauthenticated.text)
        self.app.dependency_overrides[get_workspace_context] = lambda: WorkspaceContext("workspace-2", "other-student", "test")
        wrong_scope = self.client.get("/api/workspace/search", params={"q": "共同命中"})
        self.assertEqual(wrong_scope.status_code, 404)
        self.assertNotIn("共同命中真实字幕", wrong_scope.text)

    def test_route_reports_unavailable_service_without_falling_back_to_ai(self):
        self.services.search_service = None
        response = self.client.get("/api/workspace/search", params={"q": "共同命中"})
        self.assertEqual(response.status_code, 503)

    def test_source_preview_route_is_readonly_authenticated_and_checks_reference_fields(self):
        match = next(match for match in self.search("共同命中").results if match.source_kind == "transcript")
        payload = {"result_id": match.id, "query": "共同命中", "source_version": match.source_version,
            "reference": match.reference.model_dump(), "expected_excerpt": match.excerpt}
        response = self.client.post("/api/workspace/search/source-preview", json=payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["available"])
        self.assertFalse(response.json()["changed"])
        self.assertEqual(response.json()["window_text"], "共同命中真实字幕")
        payload["reference"]["field"] = "payload.private_metadata"
        self.assertEqual(self.client.post("/api/workspace/search/source-preview", json=payload).status_code, 422)


class WorkspaceSearchSourcePreviewTests(WorkspaceSearchFixture, unittest.TestCase):
    def request_for(self, match, query):
        return WorkspaceSearchSourcePreviewRequest(result_id=match.id, query=query, source_version=match.source_version,
            reference=match.reference.model_dump(), expected_excerpt=match.excerpt)

    def preview(self, match, query):
        return self.service.source_preview(self.context, self.request_for(match, query))

    def test_all_six_current_source_documents_have_exact_readonly_windows_and_public_identity(self):
        for match in self.search("共同命中").results:
            with self.subTest(source=match.source_kind):
                result = self.preview(match, "共同命中")
                self.assertEqual(result.id, match.id)
                self.assertEqual(result.source_kind, match.source_kind)
                self.assertTrue(result.available)
                self.assertFalse(result.changed)
                self.assertIn("共同命中", result.window_text)
                self.assertEqual(result.match.reference, match.reference)
                self.assertEqual(result.window_offset, 0)
                self.assertEqual(result.field_length, len(result.window_text))
                self.assertTrue(result.window_hash.startswith("sha256:"))
                self.assertIn("不是完整全文", result.notice)

    def test_hidden_dom_fields_and_markdown_only_summary_hits_return_the_actual_saved_field(self):
        with self.sessions.begin() as session:
            summary = session.get(Summary, "video-1")
            summary.payload = {"one_sentence_summary": "未渲染的一句话全文专有词"}
            summary.markdown = "# 已保存旧Markdown\n旧Markdown全文专有词\n"
        for query, field in (("未渲染的一句话全文专有词", "payload.one_sentence_summary"),
                             ("旧Markdown全文专有词", "markdown")):
            with self.subTest(field=field):
                match = self.search(query).results[0]
                result = self.preview(match, query)
                self.assertEqual(result.match.reference.field, field)
                self.assertIn(query, result.window_text)
                self.assertIn("已保存原文的其他字段", result.notice)

    def test_large_saved_fields_are_projected_as_2500_character_windows_not_copied_wholesale(self):
        prefix, marker = "很长的保存原文" * 50000, "窗口末尾检索词"
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = prefix + marker + "后续正文" * 10000
        match = self.search(marker).results[0]
        with self.captured_queries() as (statements, projections):
            result = self.preview(match, marker)
        self.assertEqual(len(statements), 2)
        self.assertEqual(len(result.window_text), 2500)
        self.assertEqual(result.window_offset, len(prefix) - 512)
        self.assertTrue(result.has_before)
        self.assertTrue(result.has_after)
        self.assertIn(marker, result.window_text)
        self.assertGreater(result.field_length, 300000)
        self.assertNotIn("body", projections[-1])
        self.assertNotIn("payload", projections[-1])
        self.assertNotIn("content", projections[-1])
        self.assertIn("window_text", projections[-1])
        self.assertLess(len(result.model_dump_json()), 6500)

    def test_version_position_part_or_excerpt_changes_are_explicit_and_never_return_a_stale_window(self):
        match = next(match for match in self.search("共同命中").results if match.source_kind == "manual_note")
        request = self.request_for(match, "共同命中")
        with self.sessions.begin() as session:
            note = session.get(Note, "note-1")
            note.content = "新的前言。共同命中新的保存笔记正文"
            note.row_version += 1
        result = self.service.source_preview(self.context, request)
        self.assertTrue(result.changed)
        self.assertTrue(result.available)
        self.assertIn("共同命中新的保存笔记正文", result.window_text)
        self.assertNotIn("共同命中手写笔记正文", result.window_text)
        self.assertIn("来源版本或命中位置已变化", result.notice)
        self.assertEqual(result.match.source_version, 2)
        request = self.request_for(result.match, "共同命中")
        request.reference.part_id = "not-the-original-part"
        self.assertTrue(self.service.source_preview(self.context, request).changed)

    def test_a_saved_source_that_no_longer_matches_does_not_echo_the_old_excerpt(self):
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = "删除前原文独有标记"
        match = self.search("删除前原文独有标记").results[0]
        with self.sessions.begin() as session:
            session.get(Note, "note-1").content = "已编辑的其他正文"
        result = self.preview(match, "删除前原文独有标记")
        self.assertFalse(result.available)
        self.assertTrue(result.changed)
        self.assertEqual(result.window_text, "")
        self.assertNotIn("删除前原文独有标记", result.model_dump_json(exclude={"query"}))
        self.assertIn("已失效", result.notice)

    def test_source_preview_rejects_deleted_private_unpublished_missing_and_other_workspace_sources(self):
        reference = {"field": "content", "ordinal": None, "segment_id": None, "part_id": "content",
            "match_offset": 0, "excerpt_offset": 0}
        for source_id in ("private-agent-note", "deleted-note", "foreign-note", "unpublished-note", "missing"):
            request = WorkspaceSearchSourcePreviewRequest(result_id=f"manual_note:{source_id}", query="秘密", reference=reference)
            with self.subTest(source_id=source_id), self.assertRaises(LookupError):
                self.service.source_preview(self.context, request)
        match = next(match for match in self.search("共同命中").results if match.source_kind == "manual_note")
        for model, identifier in ((Note, "note-1"), (Video, "video-1"), (Series, "series-1"), (Workspace, "workspace-1")):
            with self.subTest(model=model.__name__):
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = DELETED_AT
                with self.assertRaises(LookupError):
                    self.preview(match, "共同命中")
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None
        with self.assertRaises(LookupError):
            self.service.source_preview(WorkspaceContext("workspace-2", "student", "preview"), self.request_for(match, "共同命中"))

    def test_preview_reference_whitelist_and_shape_prevent_arbitrary_json_or_sql_field_access(self):
        match = next(match for match in self.search("共同命中").results if match.source_kind == "transcript")
        payload = self.request_for(match, "共同命中").model_dump()
        corruptions = ({"result_id": "manual_note:x';DROP_TABLE!--"}, {"query": " "}, {"query": "a b c d e f g h i"},
            {"reference": {**payload["reference"], "field": "payload.private_metadata"}},
            {"reference": {**payload["reference"], "field": "content"}},
            {"reference": {**payload["reference"], "ordinal": True}},
            {"reference": {**payload["reference"], "segment_id": "x';DROP_TABLE"}},
            {"reference": {**payload["reference"], "part_id": "x';DROP_TABLE"}},
            {"reference": {**payload["reference"], "sql": "select *"}}, {"window_length": 1000000})
        for corruption in corruptions:
            with self.subTest(corruption=corruption), self.assertRaises(ValidationError):
                WorkspaceSearchSourcePreviewRequest(**{**payload, **corruption})

    def test_mysql_preview_query_restricts_source_scope_and_contains_only_bounded_text_projection(self):
        terms = ("中文",)
        ctes = _search_ctes(terms, "mysql", source_preview=True)
        compiled = str(text(_page_query(ctes, terms, "mysql", source_preview=True)).compile(dialect=mysql.dialect()))
        self.assertIn("saved_series.id = %s", compiled)
        self.assertIn("saved_video.id = %s", compiled)
        self.assertIn("saved_note.id = %s", compiled)
        self.assertIn("document_id = %s", compiled)
        self.assertIn("AS window_text", compiled)
        self.assertIn("AS window_offset", compiled)


if __name__ == "__main__":
    unittest.main()
