"""Offline coverage of admission, transcript selection and linked retry reuse."""

import ast
import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
import json
import tempfile
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.video_summary.domain.models import ManualTranscriptInput, SummaryDocument, Transcript, TranscriptSegment
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.generation.schemas import SummaryPayload
from backend.video_summary.generation.stage_cache import GenerationStageCache
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError, GenerateVideoSummary
from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import FasterWhisperTranscriber
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer
from backend.video_summary.infrastructure.persistence.job_repository import ClaimedJob, SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import Base, Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.storage.temporary_generation_artifact_store import TemporaryGenerationArtifactStore
from backend.video_summary.library.usecases.linked_videos import DownloadLinkedVideo


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "tests"


class TranscriptSelectionLatencyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=TEST_ROOT)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.video = self.root / "source.wav"
        self.video.write_bytes(b"offline audio boundary")
        self.model_dir = self.root / "model"
        self.model_dir.mkdir()
        for name in ("model.bin", "config.json", "tokenizer.json"):
            (self.model_dir / name).write_bytes(b"offline native boundary")
        self.transcript = Transcript("en", [
            TranscriptSegment(.125, 3.875, "Keep the complete first condition."),
            TranscriptSegment(4.125, 9.875, "Then verify the complete second step."),
        ])
        self.summary = Mock(summarize=AsyncMock(return_value=SummaryDocument(
            markdown="# Offline lesson", summary_data={"title": "Offline lesson", "chapters": []})))
        self.media = Mock(probe_duration=Mock(return_value=10.0))
        self.media.extract_audio.side_effect = lambda source, target, cancellation: target.write_bytes(b"audio")
        self.store = AsyncMock()
        self.native = Mock()
        self.native.transcribe.return_value = (
            [SimpleNamespace(start=s.start_seconds, end=s.end_seconds, text=s.text) for s in self.transcript.segments],
            SimpleNamespace(language="en", duration=10.0),
        )

    def application(self, source):
        transcriber = FasterWhisperTranscriber(str(self.model_dir), "cpu", "int8", "accurate", language="en")
        options = {}
        if source == "saved":
            options["saved_transcript_provider"] = Mock(load=Mock(return_value=self.transcript))
        elif source == "embedded":
            options["subtitle_provider"] = Mock(cache_identity="offline-subtitle", load=Mock(return_value=self.transcript))
        if source == "cache":
            GenerationStageCache(self.root / "cache", self.video).store_transcript(
                "whisper", self.transcript, identity=transcriber.cache_identity)
        return GenerateVideoSummary(media_processor=self.media, transcriber=transcriber,
            transcript_enhancer=None, summarizer=self.summary, artifact_store=self.store,
            chapter_screenshots_enabled=False, **options)

    async def test_saved_manual_embedded_and_cached_transcripts_never_construct_native_model(self):
        for source in ("saved", "manual", "embedded", "cache"):
            with self.subTest(source=source), patch("faster_whisper.WhisperModel", return_value=self.native) as constructor:
                application = self.application(source)
                options = {"manual_transcript": ManualTranscriptInput(self.transcript, "offline srt", "lesson.srt")} if source == "manual" else {}
                await application.run(self.video, self.root / source, cache_dir=self.root / "cache", **options)
                constructor.assert_not_called()
                self.native.transcribe.assert_not_called()
                self.media.extract_audio.assert_not_called()
                self.assertEqual(self.summary.summarize.call_args.args[1], self.transcript)

    async def test_asr_runs_once_then_new_application_uses_complete_cached_transcript(self):
        with patch("faster_whisper.WhisperModel", return_value=self.native) as constructor:
            application = self.application("asr")
            await application.run(self.video, self.root / "first", cache_dir=self.root / "cache")
            self.assertEqual(constructor.call_count, 1)
            self.assertEqual(self.native.transcribe.call_count, 1)
            self.assertEqual(self.summary.summarize.call_args.args[1], self.transcript)
            application = self.application("asr")
            await application.run(self.video, self.root / "second", cache_dir=self.root / "cache")
            self.assertEqual(constructor.call_count, 1)
            self.assertEqual(self.native.transcribe.call_count, 1)
            self.assertEqual(self.media.extract_audio.call_count, 1)
            self.assertEqual(self.summary.summarize.call_args.args[1], self.transcript)

    async def test_cancel_before_processing_never_loads_model_or_publishes(self):
        with patch("faster_whisper.WhisperModel", return_value=self.native) as constructor:
            application = self.application("asr")
            cancellation = GenerationCancellationContext("cancelled")
            cancellation.request_cancel()
            with self.assertRaises(GenerateCancelledError):
                await application.run(self.video, self.root / "cancelled", cancellation=cancellation)
            constructor.assert_not_called()
            self.store.save_summary_document.assert_not_awaited()


class LinkedRetryLatencyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=TEST_ROOT)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="workspace", owner_scope_id="offline", title="Offline"),
                Workspace(id="other", owner_scope_id="other", title="Other")])
        self.jobs = SqlJobRepository(self.sessions)
        self.now = datetime.now(timezone.utc)
        self.serial = 0

    def job(self, job_id, *, status="running", payload=None, **overrides):
        self.serial += 1
        values = dict(id=job_id, workspace_id="workspace", actor_id="actor", resource_type="video",
            resource_id="video", operation="process_agent_video", request_payload=payload or {"series_id": "series"},
            status=status, attempt_count=1, max_attempts=3, created_at=self.now + timedelta(seconds=self.serial))
        values.update(overrides)
        with self.sessions.begin() as session:
            session.add(Job(**values))
        return ClaimedJob(job_id, values["workspace_id"], values["resource_type"], values["resource_id"],
            values["operation"], values["request_payload"], 1, "worker", "lease", self.now + timedelta(minutes=10),
            actor_id=values["actor_id"])

    def finish(self, claim, status="failed"):
        with self.sessions.begin() as session:
            session.get(Job, claim.id).status = status

    def handler(self, workspace, generator, downloader, download_use_case=DownloadLinkedVideo):
        module = ast.parse((ROOT / "src/backend/api/di/bootstrap.py").read_text(encoding="utf-8"))
        node = next(node for node in ast.walk(module) if isinstance(node, ast.AsyncFunctionDef) and node.name == "run_agent_video_job")
        namespace = {"workspace": workspace, "resolved_generator": generator, "job_repository": self.jobs,
            "asyncio": asyncio, "DownloadLinkedVideo": download_use_case, "durable_linked_downloader": downloader}
        exec(compile(ast.Module(body=[node], type_ignores=[]), "production-run_agent_video_job", "exec"), namespace)
        return namespace["run_agent_video_job"]

    async def test_download_then_two_manual_retries_and_automatic_attempt_reuse_successful_summary(self):
        transcript = Transcript("en", [TranscriptSegment(.125, 9.875, "Preserve all source content.")])
        gateway = Mock(cache_identity="offline|model|high", acomplete_structured=AsyncMock(return_value=SummaryPayload(
            title="Lesson", chapters=[{"id": "one", "title": "Lesson", "start_seconds": 0, "end_seconds": 10,
                "summary": "Preserve all source content."}])))
        summarizer = LiteLLMCompletionSummarizer(gateway, context_window_tokens=100000,
            reserved_output_tokens=10000, direct_summary_threshold_ratio=.8)
        with self.engine.begin() as connection:
            connection.execute(text("CREATE TABLE linked_series_metadata (series_id VARCHAR(26) PRIMARY KEY, payload JSON NOT NULL)"))
        with self.sessions.begin() as session:
            session.add(Series(id="series", workspace_id="workspace", title="Offline", position=0))
            session.flush()
            session.add(Video(id="video", series_id="series", title="Offline", source_kind="bilibili", external_source_id="BVoffline"))
            session.execute(text("INSERT INTO linked_series_metadata VALUES (:series,:payload)"), {
                "series": "series", "payload": json.dumps({"videos": [{"source_id": "BVoffline", "item_index": 1,
                    "title": "Offline", "cover_url": "", "duration_seconds": 10, "source_url": "https://example.invalid/video"}]})})
        workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=FileBlobStore(self.root / "blobs"),
            cache_root=self.root / "cache", workspace_id="workspace", media_preview_enabled=False)
        store = TemporaryGenerationArtifactStore()
        save_summary = store.save_summary_document
        failures_remaining = 3

        async def save_or_fail(**kwargs):
            nonlocal failures_remaining
            if failures_remaining:
                failures_remaining -= 1
                raise OSError("artifact write failed")
            await save_summary(**kwargs)

        store.save_summary_document = AsyncMock(side_effect=save_or_fail)
        media = Mock(cache_identity="offline-media", probe_duration=Mock(return_value=10.0))
        media.extract_audio.side_effect = lambda source, target, cancellation: target.write_bytes(b"audio")
        transcriber = Mock(cache_identity="offline-asr", transcribe=Mock(return_value=transcript))
        application = GenerateVideoSummary(media_processor=media, transcriber=transcriber, transcript_enhancer=None,
            summarizer=summarizer, artifact_store=store, chapter_screenshots_enabled=False)
        checkpoint_ids = []
        source_paths = []

        async def generate(**kwargs):
            checkpoint_id = kwargs.get("checkpoint_job_id", kwargs["job_id"])
            checkpoint_ids.append(checkpoint_id)
            self.assertEqual((kwargs["worker_id"], kwargs["lease_token"]), ("worker", "lease"))
            source = workspace.get_video_source("series", "video").source_path
            source_paths.append(source)
            with bind_generation_checkpoints(self.root / "cache", checkpoint_id):
                await application.run(source, self.root / kwargs["job_id"], cache_dir=self.root / "stages")

        def download(**kwargs):
            path = self.root / "download.mp4"
            path.write_bytes(b"offline downloaded media")
            return path

        downloader = Mock()
        downloader.download.side_effect = download
        generator = SimpleNamespace(run=AsyncMock(side_effect=generate))
        handler = self.handler(workspace, generator, downloader)
        first = self.job("first")
        with self.assertRaises(OSError):
            await handler(first, Mock())
        self.finish(first)
        retry_one = self.job("retry-one")
        with self.assertRaises(OSError):
            await handler(retry_one, Mock())
        self.finish(retry_one, "cancelled")
        retry_two = self.job("retry-two")
        with self.assertRaises(OSError):
            await handler(retry_two, Mock())
        self.job("newer-terminal", status="failed")
        await handler(replace(retry_two, attempt_no=2), Mock())
        self.assertEqual(checkpoint_ids, ["first"] * 4)
        self.assertEqual(gateway.acomplete_structured.await_count, 1)
        self.assertEqual(store.save_summary_document.await_count, 4)
        self.assertEqual(downloader.download.call_count, 1)
        self.assertEqual(transcriber.transcribe.call_count, 1)
        self.assertEqual(media.extract_audio.call_count, 1)
        self.assertEqual(len(set(source_paths)), 1)
        self.assertIsNotNone(workspace.get_linked_video_for_download("series", "video"))
        output = json.loads((self.root / retry_two.id / "transcript.cleaned.json").read_text(encoding="utf-8"))
        self.assertEqual(output["segments"], [{"start_seconds": .125, "end_seconds": 9.875, "text": "Preserve all source content."}])
        source_paths[-1].unlink()
        with self.assertLogs("backend.video_summary.infrastructure.persistence.sql_video_workspace", level="ERROR"):
            await handler(replace(retry_two, attempt_no=3), Mock())
        self.assertEqual(downloader.download.call_count, 2)
        self.assertEqual(transcriber.transcribe.call_count, 2)
        self.assertEqual(gateway.acomplete_structured.await_count, 2)
        stored = workspace.get_video_source("series", "video").source_path
        original = stored.read_bytes()
        stored.write_bytes(b"X" + original[1:])
        with self.assertLogs("backend.video_summary.infrastructure.persistence.sql_video_workspace", level="ERROR"):
            await handler(replace(retry_two, attempt_no=4), Mock())
        self.assertEqual(downloader.download.call_count, 3)
        self.assertEqual(transcriber.transcribe.call_count, 3)
        self.assertEqual(gateway.acomplete_structured.await_count, 3)
        self.assertEqual(workspace.get_video_source("series", "video").source_path.read_bytes(), original)

    async def test_download_failure_does_not_start_generation(self):
        claim = self.job("download-failure")
        downloader = Mock()
        downloader.download.side_effect = OSError("offline download failed")
        generator = SimpleNamespace(run=AsyncMock())
        workspace = Mock()
        workspace.get_video_source.return_value = None
        handler = self.handler(workspace, generator, downloader)
        with self.assertRaisesRegex(OSError, "offline download failed"):
            await handler(claim, Mock())
        generator.run.assert_not_awaited()

    async def test_cancel_during_source_validation_never_downloads_or_generates(self):
        entered, release, finished = Event(), Event(), Event()

        def source_check(*args):
            entered.set()
            try:
                if not release.wait(timeout=5):
                    raise AssertionError("source check was not released")
                return None
            finally:
                finished.set()

        workspace = Mock(get_video_source=Mock(side_effect=source_check))
        generator = SimpleNamespace(run=AsyncMock())
        downloader = Mock()
        handler = self.handler(workspace, generator, downloader)
        task = asyncio.create_task(handler(self.job("cancel-source-check"), Mock()))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 5))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            downloader.download.assert_not_called()
            generator.run.assert_not_awaited()
            with self.sessions() as session:
                self.assertNotIn("_checkpoint_job_id", session.get(Job, "cancel-source-check").request_payload)
        finally:
            release.set()
            self.assertTrue(await asyncio.to_thread(finished.wait, 5))

    def test_inherited_pin_respects_owner_video_operation_terminal_and_publication(self):
        invalid = [{"workspace_id": "other"}, {"actor_id": "other"}, {"resource_id": "other"},
            {"resource_type": "series"}, {"operation": "generate_summary"}, {"result_content_version": 1},
            *({"status": status} for status in ("running", "queued", "retrying", "succeeded"))]
        for index, changes in enumerate(invalid):
            with self.subTest(changes=changes):
                target = self.job(f"target-{index}", **{"status": "failed", **changes})
                previous = self.job(f"previous-{index}", status="failed", payload={"_checkpoint_job_id": target.id})
                current = self.job(f"current-{index}")
                self.assertEqual(self.jobs.checkpoint_job_id_for(current), previous.id)

    def test_direct_pin_is_inherited_without_recursively_changing_legacy_directory(self):
        original = self.job("original", status="failed")
        middle = self.job("middle", status="failed", payload={"_checkpoint_job_id": original.id})
        self.job("latest", status="failed", payload={"_checkpoint_job_id": middle.id})
        self.assertEqual(self.jobs.checkpoint_job_id_for(self.job("current")), middle.id)

    def test_invalid_or_missing_pin_falls_back_to_previous_job(self):
        for index, pin in enumerate((None, "", 9, [], "missing", "../outside")):
            with self.subTest(pin=pin):
                previous = self.job(f"previous-{index}", status="failed", payload={"_checkpoint_job_id": pin})
                self.assertEqual(self.jobs.checkpoint_job_id_for(self.job(f"current-{index}")), previous.id)
