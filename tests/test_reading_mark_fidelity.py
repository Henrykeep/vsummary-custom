from datetime import datetime, timezone
from types import SimpleNamespace
import unittest
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.dependencies import get_workspace_context, get_workspace_services
from backend.api.routes.reading_marks import router
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import AiSummary, Base, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.infrastructure.persistence.reading_mark_repository import SqlReadingMarkRepository
from backend.video_summary.reading.contracts import ReadingMarkCreate, ReadingMarkFilters
from backend.video_summary.reading.service import ReadingMarkService


ORIGINAL = '    if ready:\r\n        run()\r\n    else:\r\n\tstop()  \r\n\r\n'


class ReadingMarkFidelityTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        self.context = WorkspaceContext("workspace", "student", "offline-fidelity")
        self.repository = SqlReadingMarkRepository(self.sessions, workspace_id="workspace",
            clock=lambda: datetime(2026, 11, 26, tzinfo=timezone.utc))
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", owner_scope_id="owner", title="课程库"))
            session.flush()
            session.add(Series(id="course", workspace_id="workspace", title="代码课程", position=0))
            session.flush()
            session.add(Video(id="lesson", series_id="course", title="代码", content_version=1, source_kind="video"))
            session.flush()
            session.add(AiSummary(video_id="lesson", title="代码课程", content=ORIGINAL, citations=[], status="ready"))
        self.source = self.repository.source(self.context, "course", "lesson", "ai_summary")["source"]
        application = FastAPI()
        application.include_router(router)
        application.dependency_overrides[get_workspace_context] = lambda: self.context
        application.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(reading_mark_service=ReadingMarkService(self.repository))
        self.client = self.enterContext(TestClient(application))

    def request(self, **changes):
        return {"mutation_id": str(uuid4()), "expected_workspace_id": "workspace", "expected_actor_id": "student",
            "kind": "excerpt", "title": "  代码位置  ", "quote": ORIGINAL, "reference": {"source_kind": "ai_summary",
                "source_version": self.source["source_version"], "content_version": self.source["content_version"],
                "anchor": "document-start", "anchor_label": "  代码课程  "}, **changes}

    def test_quote_overrides_only_its_own_whitespace_rule(self):
        request = ReadingMarkCreate.model_validate(self.request())
        self.assertEqual(request.quote, ORIGINAL)
        self.assertEqual(request.title, "代码位置")
        self.assertEqual(request.reference.anchor_label, "代码课程")
        self.assertEqual(ReadingMarkCreate.model_validate_json(request.model_dump_json()).quote, ORIGINAL)

    def test_http_save_list_database_and_export_snapshot_preserve_every_selected_character(self):
        for kind in ("excerpt", "bookmark"):
            with self.subTest(kind=kind):
                response = self.client.post("/api/videos/course/lesson/reading-marks", json=self.request(kind=kind))
                self.assertEqual(response.status_code, 200, response.text)
                mark = response.json()["mark"]
                self.assertEqual(mark["quote"], ORIGINAL)
                listing = self.client.get("/api/learning/reading-marks", params={"kind": kind})
                self.assertEqual(listing.status_code, 200, listing.text)
                self.assertEqual(listing.json()["items"][0]["quote"], ORIGINAL)
                with self.sessions() as session:
                    stored = session.scalar(select(ReadingMark).where(ReadingMark.id == mark["id"]))
                    self.assertEqual(stored.quote, ORIGINAL)
                with self.repository.snapshot(self.context, ReadingMarkFilters(kind=kind)) as snapshot:
                    self.assertEqual(list(snapshot["items"])[0]["quote"], ORIGINAL)

    def test_idempotent_retry_keeps_exact_snapshot_and_rejects_whitespace_replacement(self):
        request = self.request()
        first = self.client.post("/api/videos/course/lesson/reading-marks", json=request)
        repeated = self.client.post("/api/videos/course/lesson/reading-marks", json=request)
        self.assertEqual((first.status_code, repeated.status_code), (200, 200))
        self.assertEqual(repeated.json()["mark"]["id"], first.json()["mark"]["id"])
        self.assertEqual(repeated.json()["mark"]["quote"], ORIGINAL)
        changed = self.client.post("/api/videos/course/lesson/reading-marks", json={**request, "quote": ORIGINAL.strip()})
        self.assertEqual(changed.status_code, 409, changed.text)
        self.assertEqual(self.client.get("/api/learning/reading-marks").json()["total"], 1)

    def test_whitespace_only_excerpt_is_invalid_and_the_full_snapshot_length_is_bounded(self):
        for quote in ("", " \t\r\n ", "x" + " " * 4000):
            with self.subTest(quote_length=len(quote)), self.assertRaises(ValidationError):
                ReadingMarkCreate.model_validate(self.request(quote=quote))
        bookmark = ReadingMarkCreate.model_validate(self.request(kind="bookmark", quote=""))
        self.assertEqual(bookmark.quote, "")


if __name__ == "__main__":
    unittest.main()
