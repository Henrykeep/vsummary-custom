from datetime import datetime, timezone
from io import StringIO
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.reading_marks import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import AiSummary, Base, Note, Series, Summary, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.infrastructure.persistence.reading_mark_repository import SqlReadingMarkRepository, _digest
from backend.video_summary.reading.contracts import ReadingMarkConflict, ReadingMarkCreate, ReadingMarkFilters, ReadingMarkQuery, ReadingMarkScopeChanged
from backend.video_summary.reading.service import ReadingMarkService


class ReadingMarksTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.addCleanup(self.engine.dispose)
        self.context = WorkspaceContext("workspace-1", "student", "reading-test")
        self.now = datetime(2026, 11, 22, 2, 0, tzinfo=timezone.utc)
        self.repository = SqlReadingMarkRepository(self.sessions, workspace_id="workspace-1", clock=lambda: self.now)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace-1", owner_scope_id="owner", title="课程库"),
                Workspace(id="workspace-2", owner_scope_id="another-owner", title="另一个库")])
            session.flush()
            session.add_all([Series(id="series-1", workspace_id="workspace-1", title="机器人", position=0),
                Series(id="series-2", workspace_id="workspace-1", title="网络", position=1),
                Series(id="series-3", workspace_id="workspace-2", title="其他库", position=0)])
            session.flush()
            session.add_all([Video(id="video-1", series_id="series-1", title="DDS", content_version=3, source_kind="video"),
                Video(id="video-2", series_id="series-2", title="网络层", content_version=2, source_kind="video"),
                Video(id="video-3", series_id="series-3", title="另一课程", content_version=1, source_kind="video")])
            session.flush()
            session.add_all([AiSummary(video_id="video-1", title="DDS概括", content="## DDS\n发现 **节点**，交换数据。\n\n## 可靠性\n重试不是盲目重发。", citations=[], status="ready"),
                Note(id="note-1", video_id="video-1", title="我的观察", content="## 实验\n我记录了发现节点的过程。", source="manual", row_version=2),
                Note(id="note-ai", video_id="video-1", title="AI笔记", content="不是手动来源", source="agent", row_version=1),
                Summary(video_id="video-1", content_version=3, title="DDS", markdown="正文", content_format_version=1,
                    payload={"title": "DDS", "core_problem": "如何发现节点？", "key_takeaways": ["区别传输和发现"],
                        "chapters": [{"id": "chapter-1", "title": "节点发现", "summary": "节点需要发现彼此。", "key_points": ["发现不等于通信"]}]}),
                Transcript(video_id="video-1", content_version=3, language="zh", source_type="generated")])
            session.flush()
            session.add_all([TranscriptSegment(id="segment-1", video_id="video-1", content_version=3, ordinal=0, start_ms=0, end_ms=5000, text="首先发现节点。"),
                TranscriptSegment(id="segment-2", video_id="video-1", content_version=3, ordinal=1, start_ms=5000, end_ms=10000, text="然后交换数据。")])

    def source(self, kind="ai_summary", note_id=None):
        return self.repository.source(self.context, "series-1", "video-1", kind, note_id)["source"]

    def request(self, *, kind="excerpt", source_kind="ai_summary", note_id=None, quote="发现 节点", mutation_id=None, **changes):
        source = self.source(source_kind, note_id)
        reference = {"source_kind": source_kind, "note_id": note_id, "source_version": source["source_version"],
            "content_version": source["content_version"], "anchor": "document-start"}
        reference.update(changes.pop("reference", {}))
        return ReadingMarkCreate(mutation_id=mutation_id or uuid4(), expected_workspace_id="workspace-1", expected_actor_id="student",
            kind=kind, quote=quote, reference=reference, **changes)

    def create(self, request=None):
        return self.repository.create(self.context, "series-1", "video-1", request or self.request())["mark"]

    def delete(self, mark, **changes):
        return self.repository.delete(self.context, "series-1", "video-1", mark["id"], expected_workspace_id="workspace-1",
            expected_actor_id=changes.pop("actor", "student"), expected_version=changes.pop("version", mark["version"]))

    def count(self):
        with self.sessions() as session:
            return session.scalar(select(func.count()).select_from(ReadingMark))

    def test_initial_reads_do_not_create_records_or_expose_saved_full_content(self):
        source = self.source()
        self.assertEqual(source["content_version"], _digest(["DDS概括", "## DDS\n发现 **节点**，交换数据。\n\n## 可靠性\n重试不是盲目重发。"]))
        self.assertNotIn("content", source)
        self.assertNotIn("payload", source)
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery())["items"], [])
        self.assertEqual(self.count(), 0)

    def test_excerpt_and_bookmark_persist_in_sql_and_another_browser(self):
        excerpt = self.create()
        bookmark = self.create(self.request(kind="bookmark", quote="", title="回看节点发现", reference={"anchor": "ai-summary-outline-1", "anchor_label": "DDS", "ordinal": 0}))
        other_repository = SqlReadingMarkRepository(self.sessions, workspace_id="workspace-1")
        restored = ReadingMarkService(other_repository).list(WorkspaceContext("workspace-1", "student", "browser-2"), ReadingMarkQuery(video_id="video-1"))
        self.assertEqual({item["id"] for item in restored["items"]}, {excerpt["id"], bookmark["id"]})
        self.assertEqual({item["source_status"] for item in restored["items"]}, {"current"})
        self.assertEqual(self.count(), 2)

    def test_scope_isolation_and_stale_account_requests(self):
        request = self.request()
        self.create(request)
        another_actor = WorkspaceContext("workspace-1", "another", "different-user")
        self.assertEqual(self.repository.list(another_actor, ReadingMarkQuery())["items"], [])
        with self.assertRaises(ReadingMarkScopeChanged):
            self.repository.create(another_actor, "series-1", "video-1", request)
        with self.assertRaises(ReadingMarkScopeChanged):
            self.delete({"id": str(request.mutation_id), "version": 1}, actor="another")
        for series, video in [("series-2", "video-1"), ("series-3", "video-3")]:
            with self.subTest(series=series), self.assertRaises(LookupError):
                self.repository.create(self.context, series, video, request)
        with self.assertRaises(LookupError):
            self.repository.list(WorkspaceContext("workspace-2", "student", "other-workspace"), ReadingMarkQuery())
        self.assertEqual(self.count(), 1)

    def test_lost_response_replays_once_even_if_source_changes_later(self):
        request = self.request()
        first = self.create(request)
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").content += "\n正文尾部改版。"
        replay = self.create(request)
        self.assertEqual(first["id"], replay["id"])
        self.assertEqual(replay["source_status"], "changed")
        self.assertEqual(self.count(), 1)

    def test_reused_mutation_cannot_replace_quote_or_move_to_another_resource(self):
        request = self.request()
        saved = self.create(request)
        changed = request.model_copy(update={"quote": "交换数据"})
        with self.assertRaises(ReadingMarkConflict):
            self.create(changed)
        with self.assertRaises(ReadingMarkConflict):
            self.repository.create(self.context, "series-2", "video-2", request)
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery())["items"][0]["quote"], saved["quote"])

    def test_full_content_digest_detects_same_video_version_body_edits(self):
        request = self.request()
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").content += "\n这是正文后半部分的变化。"
        with self.assertRaises(ReadingMarkConflict) as failure:
            self.create(request)
        self.assertEqual(failure.exception.code, "reading_source_changed")
        self.assertNotEqual(failure.exception.current["source"]["content_version"], request.reference.content_version)
        self.assertEqual(self.count(), 0)

    def test_quotes_must_belong_to_the_selected_section_not_another_heading(self):
        request = self.request(reference={"anchor": "ai-summary-outline-4", "anchor_label": "可靠性"})
        with self.assertRaises(ReadingMarkConflict):
            self.create(request)
        with self.assertRaises(ReadingMarkConflict):
            self.create(self.request(quote="原文没有的结论"))
        self.assertEqual(self.count(), 0)

    def test_structured_and_transcript_references_are_verified_against_source(self):
        structured = self.create(self.request(source_kind="structured_summary", quote="发现不等于通信", reference={"anchor": "chapter-1", "anchor_label": "节点发现"}))
        transcript = self.create(self.request(source_kind="transcript", quote="然后交换数据", reference={"anchor": "segment-2", "start_seconds": 5.0, "end_seconds": 10.0}))
        self.assertEqual(structured["reference"]["source_kind"], "structured_summary")
        self.assertEqual(transcript["reference"]["start_seconds"], 5.0)
        for reference in [{"anchor": "segment-1", "start_seconds": 5.0, "end_seconds": 10.0},
            {"anchor": None, "start_seconds": 4.0, "end_seconds": 10.0}]:
            with self.subTest(reference=reference), self.assertRaises(ReadingMarkConflict):
                self.create(self.request(source_kind="transcript", quote="然后交换数据", reference=reference))

    def test_source_specific_versions_and_selected_transcript_digest_do_not_use_video_version(self):
        with self.sessions.begin() as session:
            session.get(Video, "video-1").content_version = 42
            session.get(Summary, "video-1").content_version = 9
            session.get(Transcript, "video-1").content_version = 7
            for segment in session.scalars(select(TranscriptSegment)):
                segment.content_version = 7
        self.assertEqual(self.source("structured_summary")["source_version"], 9)
        self.assertEqual(self.source("transcript")["source_version"], 7)
        self.assertEqual(self.source("manual_note", "note-1")["source_version"], 2)
        self.assertEqual(self.source("ai_summary")["source_version"], 42)
        selected = self.repository.source(self.context, "series-1", "video-1", "transcript", start_seconds=5.0, end_seconds=10.0)["source"]
        self.assertEqual(selected["selected_content_version"], _digest(["5000", "10000", "然后交换数据。"]))
        self.assertNotIn("segments", selected)
        mark = self.create(self.request(source_kind="transcript", quote="然后交换数据", reference={"anchor": "segment-2", "start_seconds": 5.0, "end_seconds": 10.0}))
        self.assertEqual(mark["reference"]["source_version"], 7)

    def test_literal_operators_are_not_removed_when_verifying_a_quotation(self):
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").content = "## 运算\n2*3 不等于 23。std::vector<T> 保留模板参数。"
        self.create(self.request(quote="2*3", reference={"anchor": "ai-summary-outline-1"}))
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").content = "## 运算\n2*3。"
        with self.assertRaises(ReadingMarkConflict):
            self.create(self.request(quote="23"))

    def test_manual_note_revision_and_deleted_source_preserve_excerpt_snapshots(self):
        request = self.request(source_kind="manual_note", note_id="note-1", quote="记录了发现节点")
        saved = self.create(request)
        with self.sessions.begin() as session:
            note = session.get(Note, "note-1")
            note.row_version = 3
            note.content = "新版本已改变。"
        listing = self.repository.list(self.context, ReadingMarkQuery())
        self.assertEqual(listing["items"][0]["source_status"], "changed")
        self.assertEqual(listing["items"][0]["quote"], saved["quote"])
        with self.sessions.begin() as session:
            session.get(Note, "note-1").deleted_at = self.now
        self.assertEqual(self.create(request)["source_status"], "missing")
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery())["items"][0]["source_status"], "missing")
        with self.assertRaises(LookupError):
            self.source("manual_note", "note-ai")

    def test_delete_is_explicit_versioned_idempotent_and_create_retry_never_revives_it(self):
        request = self.request()
        mark = self.create(request)
        with self.assertRaises(ReadingMarkConflict):
            self.delete(mark, version=2)
        self.assertEqual(self.delete(mark)["deleted_id"], mark["id"])
        self.assertEqual(self.delete(mark)["deleted_id"], mark["id"])
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery())["items"], [])
        with self.assertRaises(ReadingMarkConflict):
            self.create(request)
        self.assertEqual(self.count(), 1)

    def test_deleted_unpublished_resources_do_not_leak_into_mark_lists(self):
        self.create()
        for model, identity, field in [(Series, "series-1", "import_published"), (Series, "series-1", "deleted_at"),
            (Video, "video-1", "deleted_at"), (Workspace, "workspace-1", "deleted_at")]:
            with self.subTest(model=model, field=field):
                with self.sessions.begin() as session:
                    row = session.get(model, identity)
                    old = getattr(row, field)
                    setattr(row, field, False if field == "import_published" else self.now)
                if model is Workspace:
                    with self.assertRaises(LookupError):
                        self.repository.list(self.context, ReadingMarkQuery())
                else:
                    self.assertEqual(self.repository.list(self.context, ReadingMarkQuery())["items"], [])
                with self.sessions.begin() as session:
                    setattr(session.get(model, identity), field, old)

    def test_pagination_and_type_filters_are_stable_without_writes(self):
        for ordinal in range(23):
            self.create(self.request(kind="bookmark", quote="", title=f"书签{ordinal}"))
        first = self.repository.list(self.context, ReadingMarkQuery(page_size=10, kind="bookmark"))
        second = self.repository.list(self.context, ReadingMarkQuery(page=2, page_size=10, kind="bookmark"))
        last = self.repository.list(self.context, ReadingMarkQuery(page=3, page_size=10, kind="bookmark"))
        self.assertEqual([len(page["items"]) for page in [first, second, last]], [10, 10, 3])
        self.assertEqual(len({item["id"] for page in [first, second, last] for item in page["items"]}), 23)
        self.assertFalse(last["has_more"])
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery(kind="excerpt"))["total"], 0)
        self.assertEqual(self.count(), 23)

    def test_searches_saved_title_and_entire_quote_with_literal_wildcards(self):
        quote = "中文开头 " + "正文" * 1200 + " 尾部百分号100% path_a D:\\notes\\course"
        with self.sessions.begin() as session:
            session.get(AiSummary, "video-1").content = quote
        saved = self.create(self.request(quote=quote, title="学习DDS标题"))
        self.create(self.request(kind="bookmark", quote="", title="100X pathXa course"))
        for query in ("中文开头", "尾部百分号", "100%", "path_a", "D:\\notes\\course", "dds标题"):
            with self.subTest(query=query):
                listing = self.repository.list(self.context, ReadingMarkQuery(q=query))
                self.assertEqual([item["id"] for item in listing["items"]], [saved["id"]])
                self.assertEqual(listing["items"][0]["quote"], quote)
        self.assertEqual(self.repository.list(self.context, ReadingMarkQuery(q="原文不存在"))["total"], 0)
        self.assertEqual(self.count(), 2)

    def test_private_facets_ignore_only_their_own_filter(self):
        ai_mark = self.create(self.request(kind="bookmark", quote="", title="复习DDS"))
        self.create(self.request(kind="bookmark", source_kind="manual_note", note_id="note-1", quote="", title="复习实验"))
        self.create(self.request(source_kind="manual_note", note_id="note-1", quote="记录了发现节点", title="其他选段"))
        with self.sessions.begin() as session:
            session.add(AiSummary(video_id="video-2", title="网络概括", content="网络正文", citations=[], status="ready"))
        source = self.repository.source(self.context, "series-2", "video-2", "ai_summary")["source"]
        request = self.request(kind="bookmark", quote="", title="复习网络").model_copy(update={"reference": self.request().reference.model_copy(
            update={"source_version": source["source_version"], "content_version": source["content_version"]})})
        network = self.repository.create(self.context, "series-2", "video-2", request)["mark"]
        another = WorkspaceContext("workspace-1", "another", "private-facets")
        self.repository.create(another, "series-1", "video-1", self.request(kind="bookmark", quote="", title="复习私人").model_copy(
            update={"expected_actor_id": "another"}))
        query = ReadingMarkQuery(series_id="series-1", source_kind="ai_summary", kind="bookmark", q="复习")
        listing = self.repository.list(self.context, query)
        self.assertEqual([item["id"] for item in listing["items"]], [ai_mark["id"]])
        self.assertEqual(listing["facets"], {"series": [{"series_id": "series-1", "series_title": "机器人", "total": 1},
            {"series_id": "series-2", "series_title": "网络", "total": 1}],
            "sources": [{"source_kind": "ai_summary", "total": 1}, {"source_kind": "manual_note", "total": 1}]})
        with self.sessions.begin() as session:
            session.get(Series, "series-2").import_published = False
        self.assertEqual(self.repository.list(self.context, query)["facets"]["series"],
            [{"series_id": "series-1", "series_title": "机器人", "total": 1}])
        self.assertNotEqual(network["id"], ai_mark["id"])

    def test_snapshot_uses_all_batches_and_preserves_saved_provenance(self):
        for ordinal in range(105):
            self.create(self.request(kind="bookmark", quote="", title=f"书签{ordinal}"))
        saved = self.create(self.request(source_kind="manual_note", note_id="note-1", quote="记录了发现节点"))
        with self.sessions.begin() as session:
            session.get(Note, "note-1").deleted_at = self.now
        with self.repository.snapshot(self.context, ReadingMarkFilters(), batch_size=7) as snapshot:
            self.assertEqual(snapshot["total"], 106)
            items = list(snapshot["items"])
        self.assertEqual(len(items), 106)
        self.assertEqual(len({item["id"] for item in items}), 106)
        missing = next(item for item in items if item["id"] == saved["id"])
        self.assertEqual(missing["source_status"], "missing")
        self.assertEqual(missing["quote"], saved["quote"])
        self.assertEqual(missing["reference"], saved["reference"])
        self.assertEqual(missing["workspace_id"], self.context.workspace_id)
        self.assertEqual(missing["actor_id"], self.context.actor_id)
        self.assertRegex(missing["mutation_hash"], r"^[0-9a-f]{64}$")
        self.assertEqual(self.count(), 106)

    def test_contracts_reject_unknown_fields_empty_excerpts_and_bad_boundaries(self):
        valid = self.request().model_dump(mode="json")
        cases = [{**valid, "quote": ""}, {**valid, "kind": "highlight"}, {**valid, "completed": True},
            {**valid, "reference": {**valid["reference"], "source_version": True}},
            {**valid, "reference": {**valid["reference"], "note_id": "note-1"}},
            {**valid, "reference": {**valid["reference"], "start_seconds": 20.0, "end_seconds": 10.0}},
            {**valid, "reference": {**valid["reference"], "content_version": "unknown"}}]
        for payload in cases:
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                ReadingMarkCreate.model_validate(payload)

    def test_query_contract_keeps_strict_types_ranges_and_private_fields(self):
        cases = [{field: value} for field in ("page", "page_size") for value in (True, False, "1", 1.0, 0, -1)]
        cases.extend([{"page": 100001}, {"page_size": 51}, {"kind": "highlight"},
            {"series_id": True}, {"video_id": False}, {"series_id": " "}, {"video_id": " "},
            {"series_id": "x" * 27}, {"video_id": "x" * 27}, {"workspace_id": "workspace-2"},
            {"actor_id": "another"}, {"query": "DDS"}, {"source_kind": "agent_note"}, {"q": True}, {"q": "x" * 257}])
        for payload in cases:
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                ReadingMarkQuery.model_validate(payload)
        query = ReadingMarkQuery(series_id="series-1", video_id="video-1", kind="bookmark", page=2, page_size=10)
        self.assertEqual(query.model_dump(), {"series_id": "series-1", "video_id": "video-1", "kind": "bookmark", "source_kind": None,
            "q": "", "page": 2, "page_size": 10})
        self.assertEqual(ReadingMarkQuery(q="  DDS  ").q, "DDS")

    def test_http_query_adapter_parses_explicit_pagination_and_forwards_all_filters(self):
        for ordinal in range(3):
            self.create(self.request(kind="bookmark", quote="", title=f"书签{ordinal}"))
        self.create()
        calls = []
        service = ReadingMarkService(self.repository)

        def listing(context, query):
            calls.append((context, query))
            return service.list(context, query)

        application = FastAPI()
        application.include_router(router)
        services = SimpleNamespace(reading_mark_service=SimpleNamespace(list=listing))
        application.dependency_overrides[get_workspace_services] = lambda: services
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        with TestClient(application) as client:
            for suffix, page, page_size in [("", 1, 20), ("?page=1&page_size=20", 1, 20), ("?page=100000&page_size=50", 100000, 50)]:
                with self.subTest(suffix=suffix):
                    response = client.get("/api/learning/reading-marks" + suffix)
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual((response.json()["page"], response.json()["page_size"], response.json()["total"]), (page, page_size, 4))
                    self.assertIsInstance(calls[-1][1], ReadingMarkQuery)
                    self.assertIs(type(calls[-1][1].page), int)
                    self.assertIs(type(calls[-1][1].page_size), int)
            response = client.get("/api/learning/reading-marks?page=2&page_size=1&series_id=series-1&video_id=video-1&kind=bookmark")
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(calls[-1][0], self.context)
            self.assertEqual(calls[-1][1].model_dump(), {"series_id": "series-1", "video_id": "video-1", "kind": "bookmark", "source_kind": None,
                "q": "", "page": 2, "page_size": 1})
            self.assertEqual((response.json()["page"], response.json()["page_size"], response.json()["total"]), (2, 1, 3))
            self.assertEqual(len(response.json()["items"]), 1)
            self.assertEqual(response.json()["items"][0]["kind"], "bookmark")
            self.assertTrue(response.json()["has_more"])
            response = client.get("/api/learning/reading-marks?page=1&page_size=20&source_kind=ai_summary&q=%20%E4%B9%A6%E7%AD%BE%20")
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual((calls[-1][1].source_kind, calls[-1][1].q), ("ai_summary", "书签"))
            self.assertEqual(response.json()["total"], 3)
        self.assertEqual(self.count(), 4)

    def test_http_query_adapter_rejects_invalid_values_before_service_reads(self):
        calls = []
        application = FastAPI()
        application.include_router(router)
        services = SimpleNamespace(reading_mark_service=SimpleNamespace(list=lambda context, query: calls.append((context, query))))
        application.dependency_overrides[get_workspace_services] = lambda: services
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        cases = [(field, value) for field in ("page", "page_size") for value in ("true", "false", "abc", "1.5", "", "0", "-1")]
        cases.extend([("page", "100001"), ("page_size", "51"), ("kind", "highlight"),
            ("series_id", ""), ("video_id", ""), ("series_id", "%20"), ("video_id", "%20"),
            ("series_id", "x" * 27), ("video_id", "x" * 27), ("source_kind", "agent_note"), ("q", "x" * 257)])
        with TestClient(application) as client:
            for field, value in cases:
                with self.subTest(field=field, value=value):
                    response = client.get(f"/api/learning/reading-marks?{field}={value}")
                    self.assertEqual(response.status_code, 422, response.text)
                    self.assertEqual(response.json()["detail"][0]["loc"], ["query", field])
        self.assertEqual(calls, [])
        self.assertEqual(self.count(), 0)

    def test_http_query_adapter_cannot_override_private_scope_or_expose_foreign_filters(self):
        saved = self.create()
        another_context = WorkspaceContext("workspace-1", "another", "another-reading-test")
        another_request = self.request().model_copy(update={"expected_actor_id": "another"})
        self.repository.create(another_context, "series-1", "video-1", another_request)
        application = FastAPI()
        application.include_router(router)
        services = SimpleNamespace(reading_mark_service=ReadingMarkService(self.repository))
        application.dependency_overrides[get_workspace_services] = lambda: services
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        with TestClient(application) as client:
            response = client.get("/api/learning/reading-marks?page=1&page_size=20&workspace_id=workspace-2&actor_id=another")
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["scope"], {"workspace_id": "workspace-1", "actor_id": "student"})
            self.assertEqual([item["id"] for item in response.json()["items"]], [saved["id"]])
            for suffix in ("series_id=series-3&video_id=video-3", "series_id=series-2&video_id=video-1"):
                with self.subTest(suffix=suffix):
                    response = client.get("/api/learning/reading-marks?page=1&page_size=20&" + suffix)
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(response.json()["items"], [])
                    self.assertEqual(response.json()["total"], 0)
        self.assertEqual(self.count(), 2)

    def test_http_routes_preserve_conflicts_and_never_fallback_to_mutation_on_read(self):
        application = FastAPI()
        application.include_router(router)
        services = SimpleNamespace(reading_mark_service=ReadingMarkService(self.repository))
        application.dependency_overrides[get_workspace_services] = lambda: services
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        client = TestClient(application)
        self.assertEqual(client.get("/api/learning/reading-marks").status_code, 200)
        self.assertEqual(client.get("/api/videos/series-1/video-1/reading-source?source_kind=ai_summary").status_code, 200)
        self.assertEqual(self.count(), 0)
        request = self.request().model_dump(mode="json")
        first = client.post("/api/videos/series-1/video-1/reading-marks", json=request)
        self.assertEqual(first.status_code, 200, first.text)
        conflict = client.post("/api/videos/series-1/video-1/reading-marks", json={**request, "quote": "另一段"})
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["detail"]["code"], "reading_mark_conflict")
        another = {**request, "mutation_id": str(uuid4()), "reference": {**request["reference"], "source_version": 0}}
        self.assertEqual(client.post("/api/videos/series-1/video-1/reading-marks", json=another).json()["detail"]["code"], "reading_source_changed")
        services.reading_mark_service = None
        self.assertEqual(client.get("/api/learning/reading-marks").status_code, 503)
        self.assertEqual(self.count(), 1)

    def test_mysql_migration_is_only_rendered_offline_and_downgrade_refuses_user_data_loss(self):
        migration_path = Path(__file__).parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0027_reading_marks.py"
        spec = importlib.util.spec_from_file_location("reading_marks_migration", migration_path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        output = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": output})
        with Operations.context(context):
            module.upgrade()
        ddl = output.getvalue()
        self.assertIn("CREATE TABLE reading_marks", ddl)
        self.assertIn("quote LONGTEXT", ddl)
        self.assertIn("PRIMARY KEY (workspace_id, actor_id, id)", ddl)
        self.assertEqual(module.down_revision, "0026_learning_review")
        with self.assertRaises(RuntimeError):
            module.downgrade()


if __name__ == "__main__":
    unittest.main()
