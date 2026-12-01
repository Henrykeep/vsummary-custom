"""Tests for the class_notes summary mode and its structured content contract."""

from __future__ import annotations

import importlib
import shutil
from pathlib import Path
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.schemas.contracts import (
    GenerateVideoAiSummaryPipelineRequest,
    GenerateVideoAiSummaryRequest,
)
from backend.api.schemas.responses import VideoAiSummaryResponse
from backend.core.citations import CitationReference, CitationSlot
from backend.core.preferences import VALID_AI_SUMMARY_TEMPLATES
from backend.video_summary.infrastructure.llm.prompts.notes import (
    NOTE_TEMPLATES,
    build_ai_note_prompt,
)
from backend.video_summary.infrastructure.persistence.models import (
    Base,
    Series,
    Video,
    Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.classroom_notes import build_classroom_notes_structure
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoAiSummaryDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "tests"


def _citation() -> CitationReference:
    return CitationReference(
        id="1",
        label="原始转写",
        source_type="transcript",
        search_scope="video",
        slots=[
            CitationSlot(
                slot=1,
                target_type="video",
                series_id="series-1",
                video_id="video-1",
                start_seconds=83.0,
                end_seconds=95.0,
                text="特征值与特征向量的定义。",
            )
        ],
    )


def _classroom_markdown() -> str:
    return "\n".join(
        [
            "## 1. 特征值与特征向量",
            "",
            "**特征向量**是在矩阵作用下方向不变的向量。==特征向量不能为零向量==。",
            "",
            "> **重点**：特征值可以为负数。",
            "> **易错提醒**：零向量没有定义的方向。",
            "",
            "[[IMG:01:23]] 图 1：特征向量示意",
            "",
            "$$",
            "A v = \\lambda v",
            "$$",
            "",
            "```python",
            "import numpy as np",
            "print(np.linalg.eigvals(A))",
            "```",
            "",
            "### 1.1 计算步骤",
            "",
            "先求特征多项式，再解方程。",
        ]
    )


class ClassNotesContractTests(unittest.TestCase):
    def test_class_notes_is_a_valid_summary_template(self):
        request = GenerateVideoAiSummaryRequest(template="class_notes")
        pipeline_request = GenerateVideoAiSummaryPipelineRequest(template="class_notes")
        self.assertEqual(request.template, "class_notes")
        self.assertEqual(pipeline_request.template, "class_notes")
        self.assertIn("class_notes", VALID_AI_SUMMARY_TEMPLATES)
        self.assertIn("class_notes", NOTE_TEMPLATES)
        self.assertEqual(NOTE_TEMPLATES["class_notes"]["label"], "课堂笔记")

    def test_class_notes_prompt_requests_headings_highlights_images_formulas_and_code(self):
        prompt = build_ai_note_prompt(
            title="线性代数",
            transcript_text="[00:00] 讲解特征值与特征向量。",
            template="class_notes",
            note_visual_mode="screenshots",
            note_max_images=6,
        )
        for fragment in ("课堂笔记", "==重点内容==", "[[IMG:mm:ss]]", "$$", "```python", "**重点**"):
            with self.subTest(fragment=fragment):
                self.assertIn(fragment, prompt)

    def test_structure_contains_heading_hierarchy_highlights_images_formulas_code_and_references(self):
        document = build_classroom_notes_structure(
            title="线性代数课堂笔记",
            markdown=_classroom_markdown(),
            citations=[_citation()],
        )
        self.assertEqual(document["mode"], "class_notes")
        self.assertEqual(document["version"], 1)
        self.assertEqual(document["title"], "线性代数课堂笔记")
        self.assertEqual(document["sections"][0]["id"], "section-1")
        self.assertEqual(document["sections"][1]["title"], "1. 特征值与特征向量")
        self.assertEqual(document["sections"][1]["level"], 2)
        self.assertEqual(document["sections"][1]["parent_id"], "section-1")
        self.assertEqual(document["sections"][2]["title"], "1.1 计算步骤")
        self.assertEqual(document["sections"][2]["parent_id"], document["sections"][1]["id"])

        block_types = {
            block["type"]
            for section in document["sections"]
            for block in section["blocks"]
        }
        self.assertTrue({"paragraph", "highlight", "image", "formula", "code"} <= block_types)
        self.assertGreaterEqual(len(document["highlights"]), 3)
        self.assertEqual(document["images"][0]["timestamp_seconds"], 83.0)
        self.assertEqual(document["images"][0]["image_filename"], "83.jpg")
        self.assertIn("特征向量示意", document["images"][0]["caption"] or "")
        self.assertEqual(document["formulas"][0]["text"], "A v = \\lambda v")
        self.assertEqual(document["code_blocks"][0]["language"], "python")
        self.assertIn("np.linalg.eigvals", document["code_blocks"][0]["text"])
        self.assertEqual(document["references"][0]["timestamp_seconds"], 83.0)
        self.assertEqual(document["references"][0]["source_type"], "transcript")
        self.assertEqual(document["stats"]["image_count"], 1)
        self.assertEqual(document["stats"]["formula_count"], 1)
        self.assertEqual(document["stats"]["code_block_count"], 1)
        self.assertEqual(document["stats"]["reference_count"], 1)

    def test_single_line_display_formula_does_not_swallow_following_blocks(self):
        document = build_classroom_notes_structure(
            title="公式",
            markdown="## 1. 公式\n\n$$E = mc^2$$\n\n后面还有正文。",
        )
        self.assertEqual([item["text"] for item in document["formulas"]], ["E = mc^2"])
        self.assertEqual(document["sections"][1]["blocks"][-1]["text"], "后面还有正文。")


class ClassNotesPersistenceTests(unittest.TestCase):
    def setUp(self) -> None:
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        self.cache_root = TEST_ROOT / f"class-notes-{uuid4().hex}"
        self.cache_root.mkdir()
        self.addCleanup(shutil.rmtree, self.cache_root, True)

        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(self.engine.dispose)
        event.listen(
            self.engine,
            "connect",
            lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"),
        )
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace-1", owner_scope_id="test", title="课程"))
            session.flush()
            session.add(Series(id="series-1", workspace_id="workspace-1", title="线性代数", position=0))
            session.flush()
            session.add(
                Video(
                    id="video-1",
                    series_id="series-1",
                    title="第一讲",
                    source_kind="video",
                    content_version=1,
                )
            )
        self.workspace = SqlVideoWorkspace(
            session_factory=self.sessions,
            blob_store=Mock(),
            cache_root=self.cache_root,
            workspace_id="workspace-1",
        )

    def test_structured_content_round_trips_and_manual_edit_clears_it(self):
        document = build_classroom_notes_structure(
            title="线性代数课堂笔记",
            markdown=_classroom_markdown(),
            citations=[_citation()],
        )
        self.workspace.save_video_ai_summary(
            "series-1",
            "video-1",
            title="线性代数课堂笔记",
            content=_classroom_markdown(),
            citations=[_citation()],
            structured_content=document,
        )
        loaded = self.workspace.get_video_ai_summary("series-1", "video-1")
        self.assertIsNotNone(loaded)
        self.assertEqual(loaded.structured_content, document)
        response = VideoAiSummaryResponse.from_model(loaded)
        self.assertEqual(response.model_dump(mode="json")["structured_content"], document)

        updated = self.workspace.update_video_ai_summary(
            "series-1",
            "video-1",
            title="手动笔记",
            content="## 手动标题\n\n手动正文 [1]",
        )
        self.assertIsNotNone(updated)
        self.assertIsNone(updated.structured_content)
        self.assertIsNone(
            self.workspace.get_video_ai_summary("series-1", "video-1").structured_content
        )

    def test_migration_adds_and_drops_structured_content(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            connection.execute(text("CREATE TABLE ai_summaries (video_id VARCHAR(32) PRIMARY KEY)"))
        migration = importlib.import_module(
            "backend.video_summary.infrastructure.persistence.migrations.versions."
            "0031_ai_summary_structured_content"
        )
        with engine.begin() as connection:
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                migration.upgrade()
        self.assertIn(
            "structured_content",
            {column["name"] for column in inspect(engine).get_columns("ai_summaries")},
        )
        with engine.begin() as connection:
            with patch.object(migration, "op", Operations(MigrationContext.configure(connection))):
                migration.downgrade()
        self.assertNotIn(
            "structured_content",
            {column["name"] for column in inspect(engine).get_columns("ai_summaries")},
        )


class FakeSummaryWorkspace:
    def __init__(self) -> None:
        self.saved: dict[str, object] | None = None

    def get_video_transcript(self, series_id: str, video_id: str) -> VideoTranscriptDTO:
        return VideoTranscriptDTO(
            series_id,
            video_id,
            "线性代数",
            120,
            [TranscriptSegmentDTO(0, 120, "原始转写内容。")],
        )

    def save_video_ai_summary(self, series_id: str, video_id: str, **kwargs):
        self.saved = kwargs
        return VideoAiSummaryDTO(
            series_id,
            video_id,
            kwargs["title"],
            kwargs["content"],
            "2026-12-02T10:00:00+00:00",
            "2026-12-02T10:00:00+00:00",
            list(kwargs.get("citations", [])),
            kwargs.get("structured_content"),
        )


class FakeSummaryGenerator:
    async def arun_ai_summary(self, **kwargs):
        return GeneratedVideoAiNoteDTO(
            content="# 线性代数课堂笔记\n\n## 1. 特征值\n\n==重点==\n\n[[IMG:01:00]] 图",
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=0,
            citations=(_citation(),),
        )


class ClassNotesGenerationTests(unittest.IsolatedAsyncioTestCase):
    async def test_generation_builds_structure_only_for_class_notes(self):
        for template, expected_mode in (("class_notes", "class_notes"), ("detailed", None)):
            with self.subTest(template=template):
                workspace = FakeSummaryWorkspace()
                use_case = GenerateVideoAiSummary(
                    workspace,
                    FakeSummaryGenerator(),
                    multimodal_enabled=False,
                )
                await use_case.arun("series-1", "video-1", template=template)
                self.assertIsNotNone(workspace.saved)
                structured = workspace.saved.get("structured_content")
                if expected_mode is None:
                    self.assertIsNone(structured)
                else:
                    self.assertEqual(structured["mode"], expected_mode)
                    self.assertEqual(structured["title"], "线性代数课堂笔记")
                    self.assertEqual(len(structured["sections"]), 2)
                    # Visual markers are intentionally suppressed when image
                    # capture is off, while provenance references remain.
                    self.assertEqual(structured["images"], [])
                    self.assertEqual(structured["references"][0]["timestamp_seconds"], 83.0)


if __name__ == "__main__":
    unittest.main()
