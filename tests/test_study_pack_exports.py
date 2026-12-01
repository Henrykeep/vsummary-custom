from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
import stat
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

import test_reading_marks as reading_fixtures
from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.local.routes.study_packs import export_reading_study_pack, router
from backend.local.study_pack_exports import StudyPackExportCancelled, StudyPackExportError, StudyPackExporter, StudyPackExportLimit, StudyPackResponse
from backend.video_summary.infrastructure.persistence.models import AiSummary, Video
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.infrastructure.persistence.reading_mark_repository import SqlReadingMarkRepository
from backend.video_summary.reading.contracts import ReadingMarkExportRequest, ReadingMarkFilters, ReadingMarkQuery, ReadingMarkScopeChanged
from backend.video_summary.reading.service import ReadingMarkService


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "quality-tests" / "reading-study-packs"


class StudyPackExportTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="pack-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.fixture = reading_fixtures.ReadingMarksTests()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()
        self.context = self.fixture.context
        self.service = ReadingMarkService(self.fixture.repository)
        self.request = ReadingMarkExportRequest(expected_workspace_id=self.context.workspace_id, expected_actor_id=self.context.actor_id)

    def exporter(self, **limits):
        return StudyPackExporter(self.root, **limits)

    def create_marks(self, count):
        return [self.fixture.create(self.fixture.request(kind="bookmark", quote="", title=f"复习 {ordinal}")) for ordinal in range(count)]

    def assert_unpublished(self):
        output = self.root / "data" / "exports" / "study-packs"
        self.assertEqual(list(output.iterdir()) if output.exists() else [], [])

    def test_complete_pack_contains_more_than_twenty_records_and_unmodified_snapshots(self):
        marks = self.create_marks(25)
        quote = "保留   空格\n```\n尾部中文与 <tag>，100% path_a。"
        with self.fixture.sessions.begin() as session:
            row = session.scalar(select(ReadingMark).where(ReadingMark.id == marks[0]["id"]))
            row.quote = quote
            row.reference = {**row.reference, "anchor_label": "保存时小节"}
            session.get(AiSummary, "video-1").content = "当前正文已变化。"
        response = self.exporter().export(self.service, self.context, self.request)
        result = response["export"]
        self.assertEqual((result["total"], result["complete"], result["format_version"]), (25, True, 1))
        self.assertEqual(response["scope"], {"workspace_id": self.context.workspace_id, "actor_id": self.context.actor_id})
        self.assertEqual(Path(result["directory"]).parent, self.root / "data" / "exports" / "study-packs")
        for info in result["files"].values():
            content = Path(info["path"]).read_bytes()
            self.assertEqual((len(content), sha256(content).hexdigest()), (info["bytes"], info["sha256"]))
            self.assertEqual(Path(info["path"]).parent, Path(result["directory"]))
        structured = json.loads(Path(result["files"]["json"]["path"]).read_text(encoding="utf-8"))
        markdown = Path(result["files"]["markdown"]["path"]).read_text(encoding="utf-8")
        manifest = json.loads(Path(result["files"]["manifest"]["path"]).read_text(encoding="utf-8"))
        self.assertEqual({record["id"] for record in structured["marks"]}, {mark["id"] for mark in marks})
        self.assertEqual(len(structured["marks"]), 25)
        saved = next(record for record in structured["marks"] if record["id"] == marks[0]["id"])
        self.assertEqual(saved["quote"], quote)
        self.assertEqual(saved["reference"]["anchor_label"], "保存时小节")
        self.assertEqual(saved["reference"]["content_version"], marks[0]["reference"]["content_version"])
        self.assertEqual(saved["source_status"], "changed")
        self.assertEqual((saved["workspace_id"], saved["actor_id"], saved["version"]), (self.context.workspace_id, self.context.actor_id, 1))
        self.assertRegex(saved["mutation_hash"], r"^[0-9a-f]{64}$")
        self.assertIn(quote, markdown)
        self.assertIn("````text\n" + quote, markdown)
        self.assertIn("课程：机器人", markdown)
        self.assertEqual(manifest["total"], 25)
        self.assertTrue(manifest["snapshot"]["consistent_read"])
        self.assertFalse(manifest["canonical_backup"])
        self.assertEqual(set(manifest["files"]), {"markdown", "json"})
        self.assertEqual(self.fixture.count(), 25)
        self.assertFalse(any(path.name.endswith(".partial") for path in Path(result["directory"]).parent.iterdir()))

    def test_filters_use_all_matches_not_page_items_and_empty_export_is_complete(self):
        self.create_marks(45)
        request = self.request.model_copy(update={"filters": ReadingMarkFilters(series_id="series-1", video_id="video-1",
            kind="bookmark", source_kind="ai_summary", q="复习")})
        response = self.exporter().export(self.service, self.context, request)
        self.assertEqual(response["export"]["total"], 45)
        self.assertEqual(response["export"]["filters"], request.filters.model_dump())
        empty = self.exporter().export(self.service, self.context, self.request.model_copy(update={"filters": ReadingMarkFilters(q="未匹配") }))["export"]
        self.assertEqual((empty["total"], empty["complete"]), (0, True))
        self.assertEqual(json.loads(Path(empty["files"]["json"]["path"]).read_text(encoding="utf-8"))["marks"], [])
        self.assertEqual(self.fixture.count(), 45)

    def test_missing_source_is_exported_with_saved_reference_not_skipped(self):
        mark = self.fixture.create(self.fixture.request(source_kind="manual_note", note_id="note-1", quote="记录了发现节点"))
        with self.fixture.sessions.begin() as session:
            session.get(reading_fixtures.Note, "note-1").deleted_at = self.fixture.now
        result = self.exporter().export(self.service, self.context, self.request)["export"]
        records = json.loads(Path(result["files"]["json"]["path"]).read_text(encoding="utf-8"))["marks"]
        self.assertEqual(len(records), 1)
        self.assertEqual((records[0]["source_status"], records[0]["quote"], records[0]["reference"]), ("missing", mark["quote"], mark["reference"]))

    def test_corrupt_saved_reference_fails_whole_pack_without_mutating_or_skipping(self):
        mark = self.create_marks(2)[0]
        with self.fixture.sessions.begin() as session:
            row = session.scalar(select(ReadingMark).where(ReadingMark.id == mark["id"]))
            row.reference = {**row.reference, "source_version": "3"}
        with self.assertRaises(ValidationError):
            self.exporter().export(self.service, self.context, self.request)
        self.assert_unpublished()
        self.assertEqual(self.fixture.count(), 2)

    def test_scope_and_redirected_or_system_paths_are_rejected_before_files_are_created(self):
        with self.assertRaises(ReadingMarkScopeChanged):
            self.exporter().export(self.service, self.context, self.request.model_copy(update={"expected_actor_id": "another"}))
        for root in (Path("relative"), self.root / ".." / "other"):
            with self.subTest(root=root), self.assertRaises(StudyPackExportError):
                StudyPackExporter(root)
        if os.name == "nt":
            with self.assertRaises(StudyPackExportError):
                StudyPackExporter(Path("C:/event/vsummary"))
        original_lstat = Path.lstat

        def redirected(path, *args, **kwargs):
            metadata = original_lstat(path, *args, **kwargs)
            return SimpleNamespace(st_mode=metadata.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT) if path == self.root else metadata

        with patch.object(Path, "lstat", redirected), self.assertRaises(ValueError):
            self.exporter()
        self.assert_unpublished()

    def test_midstream_failure_and_failed_snapshot_commit_do_not_publish_partial_files(self):
        self.create_marks(3)
        original = self.fixture.repository._snapshot_items

        def broken(*arguments):
            yield next(original(*arguments))
            raise OSError("simulated write or record failure")

        with patch.object(self.fixture.repository, "_snapshot_items", broken), self.assertRaises(OSError):
            self.exporter().export(self.service, self.context, self.request)
        self.assert_unpublished()

        @contextmanager
        def uncommitted(context, filters):
            with self.fixture.repository.snapshot(context, filters) as snapshot:
                yield snapshot
                raise OSError("simulated transaction completion failure")

        with patch.object(self.service, "snapshot", uncommitted), self.assertRaises(OSError):
            self.exporter().export(self.service, self.context, self.request)
        self.assert_unpublished()

    def test_limits_and_midstream_cancellation_are_explicit_and_cleanup_owned_staging(self):
        self.create_marks(3)
        for limits in ({"max_records": 2}, {"max_bytes": 500}, {"timeout_seconds": 0.000000001}):
            with self.subTest(limits=limits), self.assertRaises(StudyPackExportLimit):
                self.exporter(**limits).export(self.service, self.context, self.request)
            self.assert_unpublished()
        cancelled = Event()
        original = self.fixture.repository._snapshot_items

        def cancel_between_records(*arguments):
            for ordinal, record in enumerate(original(*arguments)):
                if ordinal == 1:
                    cancelled.set()
                yield record

        with patch.object(self.fixture.repository, "_snapshot_items", cancel_between_records), self.assertRaises(StudyPackExportCancelled):
            self.exporter().export(self.service, self.context, self.request, cancelled=cancelled)
        self.assert_unpublished()
        self.assertEqual(self.fixture.count(), 3)

    def test_snapshot_count_mismatch_is_not_labelled_complete(self):
        self.create_marks(2)
        original = self.fixture.repository._snapshot_items

        def truncated(*arguments):
            yield next(original(*arguments))

        with patch.object(self.fixture.repository, "_snapshot_items", truncated), self.assertRaises(StudyPackExportError):
            self.exporter().export(self.service, self.context, self.request)
        self.assert_unpublished()

    def test_concurrent_exports_publish_unique_paths_without_overwriting(self):
        self.create_marks(2)
        with self.service.snapshot(self.context, self.request.filters) as snapshot:
            metadata = {key: value for key, value in snapshot.items() if key != "items"}
            records = list(snapshot["items"])

        @contextmanager
        def frozen_snapshot(_context, _filters):
            yield {**deepcopy(metadata), "items": iter(deepcopy(records))}

        service = SimpleNamespace(snapshot=frozen_snapshot, assert_actor=self.service.assert_actor)
        with ThreadPoolExecutor(max_workers=2) as workers:
            exports = list(workers.map(lambda _ordinal: self.exporter().export(service, self.context, self.request), range(2)))
        directories = {result["export"]["directory"] for result in exports}
        self.assertEqual(len(directories), 2)
        for directory in directories:
            self.assertEqual({path.name for path in Path(directory).iterdir()}, {"study-pack.md", "study-pack.json", "manifest.json"})

    def test_file_sqlite_snapshot_survives_concurrent_parent_and_source_changes(self):
        marks = self.create_marks(3)
        engine = create_engine("sqlite:///" + (self.root / "snapshot.sqlite").as_posix(), connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        with self.fixture.engine.connect() as source, engine.connect() as target:
            source.connection.dbapi_connection.backup(target.connection.dbapi_connection)
            target.exec_driver_sql("PRAGMA journal_mode=WAL")
        sessions = sessionmaker(engine, expire_on_commit=False)
        repository = SqlReadingMarkRepository(sessions, workspace_id=self.context.workspace_id, clock=lambda: self.fixture.now)
        with repository.snapshot(self.context, ReadingMarkFilters(), batch_size=1) as snapshot:
            self.assertEqual(snapshot["total"], 3)
            iterator = iter(snapshot["items"])
            first = next(iterator)
            with sessions.begin() as writer:
                writer.get(Video, "video-1").deleted_at = self.fixture.now
                writer.get(AiSummary, "video-1").content = "并发改版"
                row = writer.scalar(select(ReadingMark).where(ReadingMark.id == marks[1]["id"]))
                row.deleted_at = self.fixture.now
            saved = [first, *iterator]
        self.assertEqual({record["id"] for record in saved}, {mark["id"] for mark in marks})
        self.assertEqual({record["source_status"] for record in saved}, {"current"})
        self.assertEqual(repository.list(self.context, ReadingMarkQuery())["total"], 0)

    def test_local_http_request_is_strict_and_common_route_has_no_export_surface(self):
        self.create_marks(2)
        application = FastAPI()
        application.state.container = SimpleNamespace(root_dir=self.root)
        application.include_router(router)
        services = SimpleNamespace(reading_mark_service=self.service)
        application.dependency_overrides[get_workspace_services] = lambda: services
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        body = self.request.model_dump(mode="json")
        with TestClient(application) as client:
            response = client.post("/api/local/study-packs/reading-marks", json=body)
            self.assertEqual(response.status_code, 200, response.text)
            result = StudyPackResponse.model_validate(response.json())
            self.assertEqual((result.export.total, result.export.complete), (2, True))
            self.assertEqual(result.export.files.json_file.name, "study-pack.json")
            for changed in ({**body, "path": "C:/temp"}, {**body, "format": "json"}, {**body, "page": 2},
                {**body, "filters": {"page_size": 20}}, {**body, "filters": {"q": True}}, {**body, "filters": {"actor_id": "another"}}):
                with self.subTest(body=changed):
                    self.assertEqual(client.post("/api/local/study-packs/reading-marks", json=changed).status_code, 422)
            self.assertEqual(client.post("/api/local/study-packs/reading-marks", json={**body, "expected_actor_id": "another"}).status_code, 403)
            services.reading_mark_service = None
            self.assertEqual(client.post("/api/local/study-packs/reading-marks", json=body).status_code, 503)
        common = FastAPI()
        with TestClient(common) as client:
            self.assertEqual(client.post("/api/local/study-packs/reading-marks", json=body).status_code, 404)

    def test_local_route_disconnect_cancels_worker_before_returning_an_unconfirmed_pack(self):
        finished = Event()

        def waiting_export(_exporter, _service, _context, _body, *, cancelled):
            try:
                if not cancelled.wait(2):
                    raise AssertionError("route did not forward client disconnection")
                raise StudyPackExportCancelled("cancelled for test")
            finally:
                finished.set()

        async def disconnected():
            return True

        with patch.object(StudyPackExporter, "export", waiting_export), self.assertRaises(HTTPException) as failure:
            asyncio.run(export_reading_study_pack(self.request, SimpleNamespace(is_disconnected=disconnected), SimpleNamespace(root_dir=self.root),
                SimpleNamespace(reading_mark_service=self.service), self.context))
        self.assertEqual(failure.exception.status_code, 409)
        self.assertTrue(finished.is_set())
        self.assert_unpublished()

    def test_cancelled_http_task_waits_for_worker_cleanup(self):
        started = Event()
        finished = Event()

        def waiting_export(_exporter, _service, _context, _body, *, cancelled):
            started.set()
            try:
                if not cancelled.wait(2):
                    raise AssertionError("cancelled route left a live worker")
                raise StudyPackExportCancelled("cancelled for test")
            finally:
                finished.set()

        async def connected():
            return False

        async def cancel_route():
            task = asyncio.create_task(export_reading_study_pack(self.request, SimpleNamespace(is_disconnected=connected), SimpleNamespace(root_dir=self.root),
                SimpleNamespace(reading_mark_service=self.service), self.context))
            for _attempt in range(400):
                if started.is_set():
                    break
                await asyncio.sleep(0.005)
            self.assertTrue(started.is_set())
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertTrue(finished.is_set())

        with patch.object(StudyPackExporter, "export", waiting_export):
            asyncio.run(cancel_route())
        self.assert_unpublished()

    def test_failed_disconnect_probe_also_stops_and_joins_worker(self):
        finished = Event()

        def waiting_export(_exporter, _service, _context, _body, *, cancelled):
            try:
                if not cancelled.wait(2):
                    raise AssertionError("failed disconnect probe left an export running")
                raise StudyPackExportCancelled("cancelled for test")
            finally:
                finished.set()

        async def failed_probe():
            raise OSError("simulated disconnect inspection error")

        with patch.object(StudyPackExporter, "export", waiting_export), self.assertRaises(HTTPException) as failure:
            asyncio.run(export_reading_study_pack(self.request, SimpleNamespace(is_disconnected=failed_probe), SimpleNamespace(root_dir=self.root),
                SimpleNamespace(reading_mark_service=self.service), self.context))
        self.assertEqual(failure.exception.status_code, 409)
        self.assertTrue(finished.is_set())
        self.assert_unpublished()

    def test_response_validation_rejects_wrong_file_bindings_or_partial_metadata(self):
        valid = self.exporter().export(self.service, self.context, self.request)
        for field, value in (("complete", False), ("complete", 1), ("format_version", True), ("total", True),
            ("directory", "C:/downloads/study-pack"), ("created_at", "2026-11-22T02:00:00+08:00")):
            payload = deepcopy(valid)
            payload["export"][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValidationError):
                StudyPackResponse.model_validate(payload)
        for field, value in (("path", str(self.root / "elsewhere.json")), ("name", "other.json"), ("sha256", "bad"), ("bytes", True)):
            payload = deepcopy(valid)
            payload["export"]["files"]["json"][field] = value
            with self.subTest(field=field), self.assertRaises(ValidationError):
                StudyPackResponse.model_validate(payload)


if __name__ == "__main__":
    unittest.main()
