"""Offline regression for SQL regeneration reusing the committed transcript.

The SQL read, generation workflow, temporary artifact store and content publish
are real. Media/model ports are fakes; no production database or network is used.
"""

import json
from datetime import datetime, timedelta
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import create_engine, delete, event, func, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.video_summary.domain.models import (
    ManualTranscriptInput, SummaryDocument, Transcript, TranscriptSegment,
)
from backend.video_summary.generation.usecases.generate_summary import GenerateVideoSummary
from backend.video_summary.infrastructure.persistence.execution_context import (
    ContentVersionConflictError, bind_execution_claim, require_execution_lease,
)
from backend.video_summary.infrastructure.persistence.job_repository import ClaimedJob
from backend.video_summary.infrastructure.persistence.models import (
    Base, ExternalMediaReference, Job, JobContentStaging, OutboxEvent, Series,
    Summary, Transcript as SqlTranscript, TranscriptSegment as SqlSegment,
    Video, Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import SqlBackedVideoSummaryGenerator
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.storage.temporary_generation_artifact_store import TemporaryGenerationArtifactStore
from backend.video_summary.infrastructure.subtitle_transcripts import CleanedTranscriptProvider
from backend.video_summary.infrastructure.video_summary_workflow import ConfiguredVideoSummaryWorkflow


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "test-temp"
SAVED_SEGMENTS = [
    TranscriptSegment(0.125, 4.789, "  第一段保留前后空格  \n完整第二行\t"),
    TranscriptSegment(5.5, 10.25, "\t原始术语 STM32、中文和 emoji 🧭\n"),
    TranscriptSegment(20.001, 23.345, "末尾完整文字  \n"),
]


class SavedTranscriptRegenerationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="saved-transcript-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.video_path = self.root / "source.mp4"
        self.video_path.write_bytes(b"offline media fixture; media tools must not run for saved source")
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        # This existing table is migration-managed, not part of ORM metadata.
        with self.engine.begin() as connection:
            connection.execute(text("CREATE TABLE linked_series_metadata (series_id VARCHAR(26) PRIMARY KEY, payload JSON NOT NULL)"))
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        now = datetime.now()
        self.claim = ClaimedJob("job", "workspace", "video", "video", "generate_summary", {},
            1, "offline-worker", "offline-lease", now + timedelta(hours=1))
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace", owner_scope_id="test", title="本工作区"),
                Workspace(id="other-workspace", owner_scope_id="other", title="其他工作区")])
            session.flush()
            session.add_all([Series(id="series", workspace_id="workspace", title="课程", position=0),
                Series(id="wrong-series", workspace_id="workspace", title="另一课程", position=1),
                Series(id="deleted-series", workspace_id="workspace", title="已删课程", position=2, deleted_at=now),
                Series(id="other-series", workspace_id="other-workspace", title="外部课程", position=0)])
            session.flush()
            session.add_all([Video(id="video", series_id="series", title="完整课程", source_kind="video", duration_ms=23345, content_version=7),
                Video(id="deleted-video", series_id="series", title="已删视频", source_kind="video", content_version=7, deleted_at=now),
                Video(id="deleted-parent", series_id="deleted-series", title="父级已删", source_kind="video", content_version=7),
                Video(id="other-video", series_id="other-series", title="外部视频", source_kind="video", content_version=7)])
            session.flush()
            for video_id in ["video", "deleted-video", "deleted-parent", "other-video"]:
                session.add(SqlTranscript(video_id=video_id, content_version=3, language="zh-Hans",
                    source_type="manual_srt", duration_ms=23345))
                for ordinal in [2, 0, 1]:
                    segment = SAVED_SEGMENTS[ordinal]
                    session.add(SqlSegment(id=f"{video_id}-{ordinal}", video_id=video_id, content_version=3,
                        ordinal=ordinal, start_ms=round(segment.start_seconds * 1000), end_ms=round(segment.end_seconds * 1000), text=segment.text))
            # Historical and stray-version rows must never enter regeneration.
            session.add_all([SqlSegment(id="historical", video_id="video", content_version=2, ordinal=0,
                start_ms=0, end_ms=999, text="过时字幕不能复用"),
                SqlSegment(id="future", video_id="video", content_version=8, ordinal=1,
                start_ms=0, end_ms=999, text="未发布版本不能复用")])
            session.add(ExternalMediaReference(video_id="video", source_path=str(self.video_path)))
            session.add(Summary(video_id="video", content_version=7, title="已发布旧概括", markdown="# 旧概括\n旧内容保持完整",
                payload={"title": "已发布旧概括", "chapters": []}, content_format_version=1))
            session.add(Job(id=self.claim.id, workspace_id=self.claim.workspace_id, resource_type="video", resource_id="video",
                operation="generate_summary", request_payload={}, status="running", attempt_count=1,
                claimed_by=self.claim.worker_id, lease_token=self.claim.lease_token, lease_expires_at=self.claim.lease_expires_at))
        self.blobs = Mock()
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs,
            cache_root=self.root / "cache", workspace_id="workspace", media_processor=Mock())
        self.saved = Transcript("zh-Hans", list(SAVED_SEGMENTS))

    def snapshot(self):
        with self.sessions() as session:
            return {model.__tablename__: [dict(row) for row in session.execute(select(model.__table__)).mappings()]
                for model in [Video, SqlTranscript, SqlSegment, Summary, JobContentStaging, OutboxEvent]}

    def application(self, *, failure=None, fresh=None, concurrent_edit=False):
        self.media = SimpleNamespace(cache_identity="offline-media", probe_duration=Mock(return_value=23.345),
            extract_audio=Mock(side_effect=lambda _source, target, _cancel: target.write_bytes(b"offline audio")))
        self.subtitles = SimpleNamespace(cache_identity="offline-subtitles", load=Mock(return_value=None))
        self.asr = SimpleNamespace(cache_identity="offline-asr", transcribe=Mock(return_value=fresh))
        self.enhancer = SimpleNamespace(cache_identity="offline-enhancer", enhance=AsyncMock(return_value=fresh))
        self.saved_provider = CleanedTranscriptProvider()
        self.saved_provider.load = Mock(wraps=self.saved_provider.load)
        self.artifacts = TemporaryGenerationArtifactStore()
        self.artifacts.save_cleaned_transcript = AsyncMock(wraps=self.artifacts.save_cleaned_transcript)

        async def summarize(video, transcript, _cancellation):
            if failure:
                raise failure
            if concurrent_edit:
                with self.sessions.begin() as session:
                    session.get(Video, "video").content_version += 1
            return SummaryDocument("# 新概括\n\n完整说明", {"title": "新概括", "chapters": []})

        self.summarizer = SimpleNamespace(summarize=AsyncMock(side_effect=summarize))
        use_case = GenerateVideoSummary(media_processor=self.media, transcriber=self.asr,
            transcript_enhancer=self.enhancer, summarizer=self.summarizer, artifact_store=self.artifacts,
            subtitle_provider=self.subtitles, saved_transcript_provider=self.saved_provider,
            chapter_screenshots_enabled=False)
        self.workflow = ConfiguredVideoSummaryWorkflow(self.root)
        self.workflow._get_application = Mock(return_value=SimpleNamespace(use_case=use_case,
            settings=SimpleNamespace(debug=SimpleNamespace(mode=False))))
        actual_run = self.workflow.run
        self.outputs, self.seeded = [], []

        async def run(source, output_dir, **kwargs):
            self.outputs.append(output_dir)
            seed = output_dir / "transcript.cleaned.json"
            self.seeded.append(json.loads(seed.read_text(encoding="utf-8")) if seed.exists() else None)
            return await actual_run(source, output_dir, **kwargs)

        self.workflow.run = AsyncMock(side_effect=run)
        return SqlBackedVideoSummaryGenerator(workspace=self.workspace, workflow=self.workflow, temp_root=self.root / "temporary")

    async def invoke(self, application, **kwargs):
        # This unrelated blob cleanup uses MySQL DELETE JOIN. No image artifacts
        # exist in this SQLite fixture; the actual SQL transcript publish is real.
        with bind_execution_claim(self.claim), patch.object(self.workspace, "clear_generated_artifacts") as clear:
            await application.run(series_id="series", video_id="video", ai_summary_template="detailed",
                job_id=self.claim.id, worker_id=self.claim.worker_id, lease_token=self.claim.lease_token, **kwargs)
        return clear

    async def test_checkpoint_resume_job_is_separate_from_current_publish_job(self):
        application = self.application()
        await self.invoke(application, checkpoint_job_id="previous-failed-job")
        workflow_kwargs = self.workflow.run.await_args.kwargs
        self.assertEqual(workflow_kwargs["checkpoint_job_id"], "previous-failed-job")
        self.assertNotEqual(workflow_kwargs["checkpoint_job_id"], self.claim.id)

    def assert_no_retranscription(self):
        self.subtitles.load.assert_not_called()
        self.media.probe_duration.assert_not_called()
        self.media.extract_audio.assert_not_called()
        self.asr.transcribe.assert_not_called()
        self.enhancer.enhance.assert_not_awaited()

    def assert_temporary_cleaned(self):
        self.assertTrue(self.outputs)
        for output in self.outputs:
            self.assertFalse(output.exists())
            self.assertFalse(list(output.parent.glob(f".{output.name}.generation-*.tmp")))
        self.assertFalse(list((self.root / "temporary").rglob("transcript.cleaned.json")))

    def test_current_scoped_transcript_is_read_once_in_ordinal_order_and_exactly_preserved(self):
        reads = []
        def record(_connection, _cursor, statement, _parameters, _context, _many):
            if statement.lstrip().upper().startswith("SELECT"):
                reads.append(statement)
        event.listen(self.engine, "before_cursor_execute", record)
        try:
            artifact = self.workspace.get_saved_transcript_artifact("series", "video")
        finally:
            event.remove(self.engine, "before_cursor_execute", record)
        self.assertEqual(len(reads), 1)
        self.assertEqual(artifact, {"title": "完整课程", "language": "zh-Hans", "source_type": "manual_srt",
            "duration_seconds": 23.345, "segments": [vars(segment) for segment in SAVED_SEGMENTS]})
        with self.sessions() as session:
            self.assertEqual(session.get(Video, "video").content_version, 7)
            self.assertEqual(session.get(SqlTranscript, "video").content_version, 3)

    def test_read_cannot_cross_workspace_series_or_deleted_parent_child(self):
        for series, video in [("wrong-series", "video"), ("other-series", "other-video"),
                ("series", "deleted-video"), ("deleted-series", "deleted-parent"), ("series", "missing")]:
            with self.subTest(series=series, video=video):
                self.assertIsNone(self.workspace.get_saved_transcript_artifact(series, video))
        other = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs,
            cache_root=self.root / "other-cache", workspace_id="other-workspace", media_processor=Mock())
        self.assertIsNone(other.get_saved_transcript_artifact("series", "video"))
        self.assertIsNotNone(other.get_saved_transcript_artifact("other-series", "other-video"))

    def test_saved_read_records_the_video_version_for_worker_publish_guard(self):
        with bind_execution_claim(self.claim):
            self.assertIsNotNone(self.workspace.get_saved_transcript_artifact("series", "video"))
            with self.sessions() as session:
                require_execution_lease(session, "workspace")
            with self.sessions.begin() as session:
                session.get(Video, "video").content_version = 8
            with self.sessions() as session, self.assertRaises(ContentVersionConflictError):
                require_execution_lease(session, "workspace")

    def test_unknown_duration_uses_current_segment_end_not_historical_rows(self):
        with self.sessions.begin() as session:
            session.get(SqlTranscript, "video").duration_ms = None
        self.assertEqual(self.workspace.get_saved_transcript_artifact("series", "video")["duration_seconds"], 23.345)

    async def test_invalid_saved_source_fails_closed_without_workflow_or_sql_mutation(self):
        with self.sessions.begin() as session:
            session.get(SqlSegment, "video-1").text = " \n\t"
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, "已有转写不完整"):
            self.workspace.get_saved_transcript_artifact("series", "video")
        self.assertEqual(self.snapshot(), before)
        application = self.application()
        with self.assertRaisesRegex(ValueError, "已有转写不完整"):
            await self.invoke(application)
        self.workflow.run.assert_not_awaited()
        self.assert_no_retranscription()
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(list((self.root / "temporary").rglob("transcript.cleaned.json")))

    def test_all_blank_source_is_rejected_without_inventing_or_dropping_segments(self):
        with self.sessions.begin() as session:
            for row in session.scalars(select(SqlSegment).where(SqlSegment.video_id == "video", SqlSegment.content_version == 3)):
                row.text = " \t\n"
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, "已有转写不完整"):
            self.workspace.get_saved_transcript_artifact("series", "video")
        self.assertEqual(self.snapshot(), before)

    def test_blank_metadata_and_missing_or_invalid_current_segments_are_not_reused(self):
        for model, row_id, field, value in [
            (SqlTranscript, "video", "language", " "),
            (SqlTranscript, "video", "source_type", " "),
            (SqlSegment, "video-0", "ordinal", 4),
            (SqlSegment, "video-1", "start_ms", -1),
            (SqlSegment, "video-1", "end_ms", 0),
        ]:
            with self.subTest(field=field, value=value):
                with self.sessions.begin() as session:
                    row = session.get(model, row_id)
                    original = getattr(row, field)
                    setattr(row, field, value)
                with self.assertRaisesRegex(ValueError, "已有转写不完整"):
                    self.workspace.get_saved_transcript_artifact("series", "video")
                with self.sessions.begin() as session:
                    setattr(session.get(model, row_id), field, original)
        with self.sessions.begin() as session:
            session.execute(delete(SqlSegment).where(SqlSegment.video_id == "video", SqlSegment.content_version == 3))
        with self.assertRaisesRegex(ValueError, "已有转写不完整"):
            self.workspace.get_saved_transcript_artifact("series", "video")

    async def test_regeneration_skips_subtitles_asr_and_enhancement_and_publishes_exact_saved_text(self):
        application = self.application()
        clear = await self.invoke(application)
        self.assert_no_retranscription()
        self.assertEqual(self.seeded[0]["segments"], [vars(segment) for segment in SAVED_SEGMENTS])
        self.saved_provider.load.assert_called_once_with(self.outputs[0])
        self.summarizer.summarize.assert_awaited_once()
        video, transcript, _cancel = self.summarizer.summarize.await_args.args
        self.assertEqual(transcript, self.saved)
        self.assertEqual((video.title, video.duration_seconds), ("完整课程", 23.345))
        self.assertEqual(self.artifacts.save_cleaned_transcript.await_args.kwargs["transcript"], self.saved)
        saved = self.workspace.get_saved_transcript_artifact("series", "video")
        self.assertEqual(saved["segments"], [vars(segment) for segment in SAVED_SEGMENTS])
        self.assertEqual((saved["language"], saved["source_type"], saved["duration_seconds"]), ("zh-Hans", "manual_srt", 23.345))
        with self.sessions() as session:
            self.assertEqual(session.get(Video, "video").content_version, 8)
            self.assertEqual(session.get(SqlTranscript, "video").content_version, 8)
            self.assertEqual(session.get(Summary, "video").title, "新概括")
            self.assertEqual(session.get(JobContentStaging, self.claim.id).state, "published")
            self.assertEqual(session.scalar(select(func.count()).select_from(SqlSegment).where(SqlSegment.video_id == "video")), 3)
        clear.assert_called_once_with("video")
        self.assert_temporary_cleaned()
        self.assertEqual(self.blobs.mock_calls, [])

    async def test_regeneration_keeps_saved_duration_beyond_the_last_spoken_segment(self):
        with self.sessions.begin() as session:
            session.get(SqlTranscript, "video").duration_ms = 80000
        await self.invoke(self.application())
        self.assertEqual(self.seeded[0]["duration_seconds"], 80.0)
        self.assertEqual(self.summarizer.summarize.await_args.args[1], self.saved)
        self.assert_no_retranscription()
        with self.sessions() as session:
            self.assertEqual(session.get(SqlTranscript, "video").duration_ms, 80000)
            staged = session.get(JobContentStaging, self.claim.id)
            self.assertEqual(staged.payload["transcript"]["duration_ms"], 80000)
        self.assert_temporary_cleaned()

    async def test_absent_saved_transcript_preserves_the_normal_fresh_generation_path(self):
        with self.sessions.begin() as session:
            session.delete(session.get(SqlTranscript, "video"))
        fresh = Transcript("en", [TranscriptSegment(0, 23.345, "fresh source when no saved transcript exists")])
        await self.invoke(self.application(fresh=fresh))
        self.assertEqual(self.seeded, [None])
        self.saved_provider.load.assert_called_once()
        self.subtitles.load.assert_called_once()
        self.asr.transcribe.assert_called_once()
        self.enhancer.enhance.assert_awaited_once()
        self.assertEqual(self.summarizer.summarize.await_args.args[1], fresh)
        self.assertEqual(self.workspace.get_saved_transcript_artifact("series", "video")["segments"], [vars(segment) for segment in fresh.segments])
        self.assert_temporary_cleaned()

    async def test_explicit_manual_transcript_bypasses_sql_seed_and_wins_over_saved_source(self):
        manual_text = Transcript("en", [TranscriptSegment(1.25, 8.75, "  supplied replacement\nkept intact  ")])
        manual = ManualTranscriptInput(manual_text, "1\n00:00:01,250 --> 00:00:08,750\nsupplied replacement\n", "manual.srt")
        application = self.application()
        with patch.object(self.workspace, "get_saved_transcript_artifact", wraps=self.workspace.get_saved_transcript_artifact) as read:
            await self.invoke(application, manual_transcript=manual)
            read.assert_not_called()
        self.assertEqual(self.seeded, [None])
        self.saved_provider.load.assert_not_called()
        self.assert_no_retranscription()
        self.assertEqual(self.summarizer.summarize.await_args.args[1], manual_text)
        saved = self.workspace.get_saved_transcript_artifact("series", "video")
        self.assertEqual(saved["segments"], [vars(segment) for segment in manual_text.segments])
        self.assertEqual(saved["language"], "en")
        self.assert_temporary_cleaned()

    async def test_transcript_mode_deliberately_bypasses_saved_content_and_runs_fresh_path(self):
        fresh = Transcript("ja", [TranscriptSegment(0.5, 23.345, "新しい自動字幕")])
        application = self.application(fresh=fresh)
        with patch.object(self.workspace, "get_saved_transcript_artifact", wraps=self.workspace.get_saved_transcript_artifact) as read:
            await self.invoke(application, processing_mode="transcript")
            read.assert_not_called()
        self.assertEqual(self.seeded, [None])
        self.saved_provider.load.assert_not_called()
        self.subtitles.load.assert_called_once()
        self.asr.transcribe.assert_called_once()
        self.enhancer.enhance.assert_awaited_once()
        self.summarizer.summarize.assert_not_awaited()
        self.assertEqual(self.workspace.get_saved_transcript_artifact("series", "video")["segments"], [vars(segment) for segment in fresh.segments])
        with self.sessions() as session:
            self.assertIsNone(session.get(Summary, "video"))
        self.assert_temporary_cleaned()

    async def test_restore_auto_false_bypasses_saved_sql_and_replaces_it_with_new_automatic_source(self):
        fresh = Transcript("en", [TranscriptSegment(2.001, 23.345, "fresh automatic transcript")])
        application = self.application(fresh=fresh)
        with patch.object(self.workspace, "get_saved_transcript_artifact", wraps=self.workspace.get_saved_transcript_artifact) as read:
            await self.invoke(application, use_saved_manual_transcript=False)
            read.assert_not_called()
        self.assertEqual(self.seeded, [None])
        self.saved_provider.load.assert_not_called()
        self.subtitles.load.assert_called_once()
        self.asr.transcribe.assert_called_once()
        self.enhancer.enhance.assert_awaited_once()
        self.assertEqual(self.summarizer.summarize.await_args.args[1], fresh)
        saved = self.workspace.get_saved_transcript_artifact("series", "video")
        self.assertEqual(saved["segments"], [vars(segment) for segment in fresh.segments])
        self.assertEqual((saved["language"], saved["source_type"]), ("en", "generated"))
        self.assert_temporary_cleaned()

    async def test_failure_keeps_authoritative_old_sql_untouched_and_removes_seed_and_staging(self):
        before = self.snapshot()
        application = self.application(failure=RuntimeError("offline simulated model failure"))
        with self.assertLogs("backend.video_summary.infrastructure.video_summary_workflow", level="ERROR"), self.assertRaisesRegex(RuntimeError, "offline simulated model failure"):
            await self.invoke(application)
        self.assertEqual(self.snapshot(), before)
        self.assert_no_retranscription()
        self.assertEqual(self.summarizer.summarize.await_args.args[1], self.saved)
        self.assertIsNotNone(self.seeded[0])
        self.assert_temporary_cleaned()

    async def test_concurrent_source_edit_rejects_stale_generated_publish(self):
        before = self.snapshot()
        application = self.application(concurrent_edit=True)
        with self.assertRaises(ContentVersionConflictError):
            await self.invoke(application)
        after = self.snapshot()
        for table in ["transcripts", "transcript_segments", "summaries", "job_content_staging", "outbox_events"]:
            self.assertEqual(after[table], before[table])
        self.assert_no_retranscription()
        self.assert_temporary_cleaned()


if __name__ == "__main__":
    unittest.main()
