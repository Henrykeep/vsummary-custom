import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from backend.core.citations import CitationReference, CitationSlot
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import SqlBackedVideoSummaryGenerator
from backend.video_summary.library.models import (
    AiSummaryVisualEvidenceDTO,
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "test-temp"


def _citation():
    return CitationReference(id="1", label="课程", source_type="visual", search_scope="visual",
        slots=[CitationSlot(slot=1, target_type="video", video_id="video", start_seconds=12.25,
            end_seconds=12.25, text="原画面事实")])


def _generated(evidence=()):
    return GeneratedVideoAiNoteDTO(content="# 完整概括\n\n正文与原画面一致 [1]", note_visual_mode="off",
        note_max_images=10, note_image_min_gap_seconds=5.0, visual_evidence=tuple(evidence), citations=(_citation(),))


class GenerateAiSummaryPublishTests(unittest.IsolatedAsyncioTestCase):
    def application(self, generated):
        transcript = VideoTranscriptDTO("series", "video", "课程", 60, [TranscriptSegmentDTO(0, 60, "原字幕")])
        workspace = Mock()
        workspace.get_video_source.return_value = None
        workspace.get_video_transcript.return_value = transcript
        published = SimpleNamespace(title="完整概括", content="正文与原画面一致 [1]")
        workspace.save_video_ai_summary.return_value = published
        generator = Mock(run_ai_summary=Mock(return_value=generated), arun_ai_summary=AsyncMock(return_value=generated))
        refresher = Mock()
        application = GenerateVideoAiSummary(workspace, generator, refresher, multimodal_enabled=False)
        return application, workspace, generator, refresher, published

    async def invoke(self, application, asynchronous):
        if asynchronous:
            return await application.arun("series", "video", template="detailed")
        return application.run("series", "video", template="detailed")

    async def test_sync_and_async_publish_body_citations_and_evidence_in_one_save(self):
        evidence = AiSummaryVisualEvidenceDTO(12.25, "原画面事实")
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                application, workspace, generator, refresher, published = self.application(_generated((evidence,)))
                events = []
                workspace.save_video_ai_summary.side_effect = lambda *args, **kwargs: events.append("save") or published
                refresher.upsert_video.side_effect = lambda *args: events.append("refresh")
                result = await self.invoke(application, asynchronous)
                self.assertIs(result, published)
                workspace.save_video_ai_summary.assert_called_once_with("series", "video", title="完整概括",
                    content="正文与原画面一致 [1]", citations=[_citation()], visual_evidence=[evidence])
                workspace.save_video_ai_summary_visual_evidence.assert_not_called()
                refresher.upsert_video.assert_called_once_with("series", "video")
                self.assertEqual(events, ["save", "refresh"])
                if asynchronous:
                    generator.arun_ai_summary.assert_awaited_once()
                    generator.run_ai_summary.assert_not_called()
                else:
                    generator.run_ai_summary.assert_called_once()
                    generator.arun_ai_summary.assert_not_awaited()

    async def test_sync_and_async_pass_explicit_empty_evidence_to_replace_old_frames(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                application, workspace, _generator, _refresher, _published = self.application(_generated())
                await self.invoke(application, asynchronous)
                workspace.save_video_ai_summary.assert_called_once()
                self.assertEqual(workspace.save_video_ai_summary.call_args.kwargs["visual_evidence"], [])
                workspace.save_video_ai_summary_visual_evidence.assert_not_called()

    async def test_save_failure_never_refreshes_or_calls_a_second_save(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                application, workspace, _generator, refresher, _published = self.application(_generated())
                failure = RuntimeError("atomic save rolled back")
                workspace.save_video_ai_summary.side_effect = failure
                with self.assertRaises(RuntimeError) as caught:
                    await self.invoke(application, asynchronous)
                self.assertIs(caught.exception, failure)
                workspace.save_video_ai_summary.assert_called_once()
                workspace.save_video_ai_summary_visual_evidence.assert_not_called()
                refresher.upsert_video.assert_not_called()

    async def test_bad_evidence_rejection_is_not_retried_without_evidence(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                invalid = AiSummaryVisualEvidenceDTO(float("nan"), "无合法时间")
                application, workspace, _generator, refresher, _published = self.application(_generated((invalid,)))
                def reject(*args, **kwargs):
                    self.assertIs(kwargs["visual_evidence"][0], invalid)
                    raise ValueError("invalid visual evidence")

                workspace.save_video_ai_summary.side_effect = reject
                with self.assertRaisesRegex(ValueError, "invalid visual evidence"):
                    await self.invoke(application, asynchronous)
                workspace.save_video_ai_summary.assert_called_once()
                workspace.save_video_ai_summary_visual_evidence.assert_not_called()
                refresher.upsert_video.assert_not_called()

    async def test_missing_video_result_does_not_refresh(self):
        for asynchronous in (False, True):
            with self.subTest(asynchronous=asynchronous):
                application, workspace, _generator, refresher, _published = self.application(_generated())
                workspace.save_video_ai_summary.return_value = None
                self.assertIsNone(await self.invoke(application, asynchronous))
                workspace.save_video_ai_summary.assert_called_once()
                refresher.upsert_video.assert_not_called()


class SqlAiSummaryPublishTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="ai-publish-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.output_paths = []
        self.workspace = Mock(cache_root=self.root / "cache")
        self.workspace.get_saved_transcript_artifact.return_value = None
        self.workspace.get_video_source.return_value = SimpleNamespace(source_path=self.root / "not-read.mp4",
            source_url="", title="课程", output_dir=self.root / "source-output")
        self.transcript = {"language": "zh", "duration_seconds": 60,
            "segments": [{"start_seconds": 0, "end_seconds": 60, "text": "原字幕"}]}
        self.summary = {"title": "原整理稿", "chapters": []}
        self.ai_summary = {"title": "完整概括", "content": "正文与原画面一致 [1]",
            "citations": [_citation().model_dump(mode="json")]}

    def application(self, evidence_text=None, *, include_ai_summary=True):
        async def run(_source_path, output_dir, **kwargs):
            output_dir.mkdir(parents=True, exist_ok=True)
            self.output_paths.append(output_dir)
            (output_dir / "transcript.cleaned.json").write_text(json.dumps(self.transcript), encoding="utf-8")
            (output_dir / "summary.json").write_text(json.dumps(self.summary), encoding="utf-8")
            if include_ai_summary:
                (output_dir / "ai_summary.json").write_text(json.dumps(self.ai_summary), encoding="utf-8")
            if evidence_text is not None:
                (output_dir / "ai_summary.visual_evidence.json").write_text(evidence_text, encoding="utf-8")

        workflow = SimpleNamespace(run=AsyncMock(side_effect=run))
        return SqlBackedVideoSummaryGenerator(workspace=self.workspace, workflow=workflow, temp_root=self.root)

    async def test_artifact_caller_parses_evidence_before_its_single_atomic_save(self):
        evidence = {"frames": [{"timestamp_seconds": 12.25, "text": " 原画面事实\n"}]}
        application = self.application(json.dumps(evidence))
        events = []
        self.workspace.save_video_ai_summary.side_effect = lambda *args, **kwargs: events.append("save")
        with patch("backend.video_summary.infrastructure.persistence.sql_generation_adapters.clear_generation_checkpoints") as clear:
            clear.side_effect = lambda *args: events.append("clear")
            await application.run(series_id="series", video_id="video")
        self.workspace.save_video_ai_summary.assert_called_once_with("series", "video", title="完整概括",
            content="正文与原画面一致 [1]", citations=[_citation()], visual_evidence=[AiSummaryVisualEvidenceDTO(12.25, " 原画面事实\n")])
        self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()
        clear.assert_called_once()
        self.assertEqual(events, ["save", "clear"])
        self.assertFalse(self.output_paths[0].exists())

    async def test_absent_or_empty_evidence_file_explicitly_clears_previous_evidence(self):
        for evidence in (None, json.dumps({"frames": []})):
            with self.subTest(evidence=evidence):
                self.workspace.reset_mock()
                await self.application(evidence).run(series_id="series", video_id="video")
                self.workspace.save_video_ai_summary.assert_called_once()
                self.assertEqual(self.workspace.save_video_ai_summary.call_args.kwargs["visual_evidence"], [])
                self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()

    async def test_malformed_json_evidence_does_not_publish_ai_body_or_clear_checkpoint(self):
        application = self.application("{broken-json")
        with patch("backend.video_summary.infrastructure.persistence.sql_generation_adapters.clear_generation_checkpoints") as clear:
            with self.assertRaises(ValueError):
                await application.run(series_id="series", video_id="video")
        self.workspace.save_video_ai_summary.assert_not_called()
        self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()
        clear.assert_not_called()
        self.assertFalse(self.output_paths[0].exists())

    async def test_invalid_evidence_entries_are_not_silently_discarded_before_publish(self):
        invalid_payloads = [
            None,
            [],
            {},
            {"frames": [{"timestamp_seconds": "bad-time", "text": "不可验证"}]},
            {"frames": [{"timestamp_seconds": 1, "text": "  "}]},
            {"frames": [{"timestamp_seconds": -1, "text": "负数时间"}]},
            {"frames": [{"timestamp_seconds": float("inf"), "text": "无限时间"}]},
            {"frames": [{"timestamp_seconds": float("nan"), "text": "非数字时间"}]},
            {"frames": [{"timestamp_seconds": True, "text": "布尔时间"}]},
            {"frames": ["not-an-object"]},
            {"frames": "not-an-array"},
        ]
        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                self.workspace.reset_mock()
                with patch("backend.video_summary.infrastructure.persistence.sql_generation_adapters.clear_generation_checkpoints") as clear:
                    with self.assertRaises((ValueError, TypeError)):
                        await self.application(json.dumps(payload)).run(series_id="series", video_id="video")
                self.workspace.save_video_ai_summary.assert_not_called()
                self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()
                clear.assert_not_called()
                self.assertFalse(self.output_paths[-1].exists())

    async def test_atomic_save_failure_does_not_clear_checkpoint_or_save_evidence_separately(self):
        failure = RuntimeError("atomic publish failed")
        self.workspace.save_video_ai_summary.side_effect = failure
        with patch("backend.video_summary.infrastructure.persistence.sql_generation_adapters.clear_generation_checkpoints") as clear:
            with self.assertRaises(RuntimeError) as caught:
                await self.application(json.dumps({"frames": []})).run(series_id="series", video_id="video")
        self.assertIs(caught.exception, failure)
        self.workspace.save_video_ai_summary.assert_called_once()
        self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()
        clear.assert_not_called()
        self.assertFalse(self.output_paths[0].exists())

    async def test_no_ai_artifact_never_publishes_an_empty_ai_summary(self):
        await self.application(include_ai_summary=False).run(series_id="series", video_id="video")
        self.workspace.save_video_ai_summary.assert_not_called()
        self.workspace.save_video_ai_summary_visual_evidence.assert_not_called()

    async def test_visual_pool_publishes_images_from_grids_subdirectory(self):
        application = self.application(include_ai_summary=False)
        original_run = application._workflow.run.side_effect
        saved = []

        async def run(source, output_dir, **kwargs):
            await original_run(source, output_dir, **kwargs)
            pool_dir = output_dir / "visual_frame_pool" / "grid-v2-1"
            grid_dir = pool_dir / "grids"
            grid_dir.mkdir(parents=True)
            (grid_dir / "grid-01.jpg").write_bytes(b"actual-grid-data")
            (pool_dir / "manifest.json").write_text(json.dumps({"version": 2, "images": ["grid-01.jpg"]}), encoding="utf-8")

        def save_artifact(*, video_id, kind, source_path, media_type):
            saved.append((kind, source_path, source_path.read_bytes()))

        application._workflow.run.side_effect = run
        self.workspace.save_generated_artifact.side_effect = save_artifact
        await application.run(series_id="series", video_id="video")
        frames = [item for item in saved if item[0] == "visual_frame"]
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0][1].parent.name, "grids")
        self.assertEqual(frames[0][2], b"actual-grid-data")
        self.assertEqual([item[0] for item in saved], ["visual_frame", "visual_frame_manifest"])

    async def test_visual_pool_rejects_relative_traversal_before_artifact_read(self):
        application = self.application(include_ai_summary=False)
        original_run = application._workflow.run.side_effect

        async def run(source, output_dir, **kwargs):
            await original_run(source, output_dir, **kwargs)
            pool_dir = output_dir / "visual_frame_pool" / "grid-v2-1"
            pool_dir.mkdir(parents=True)
            (pool_dir / "manifest.json").write_text(json.dumps({"version": 2, "images": ["../outside.jpg"]}), encoding="utf-8")

        application._workflow.run.side_effect = run
        with self.assertRaisesRegex(ValueError, "Invalid visual frame-pool filename"):
            await application.run(series_id="series", video_id="video")
        self.workspace.save_generated_artifact.assert_not_called()


if __name__ == "__main__":
    unittest.main()
