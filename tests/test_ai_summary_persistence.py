from datetime import datetime, timezone
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from sqlalchemy import create_engine, event, func, select
from sqlalchemy.dialects import mysql
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

from backend.core.citations import CitationReference, CitationSlot
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError
from backend.video_summary.infrastructure.persistence.models import (
    AiSummary, AiSummaryVisualEvidence, Base, OutboxEvent, Series, Video, Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO


class AiSummaryPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        self.addCleanup(self.engine.dispose)
        event.listen(self.engine, "connect", lambda connection, _record: connection.execute("PRAGMA foreign_keys=ON"))
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine)
        with self.sessions.begin() as session:
            session.add(Workspace(id="workspace", title="课程", owner_scope_id="test"))
            session.flush()
            session.add(Series(id="series", title="系列", workspace_id="workspace", position=0))
            session.flush()
            session.add(Video(id="video", title="视频", series_id="series", source_kind="video"))
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=Mock(),
            cache_root=Path(__file__).resolve().parents[1] / ".cache/test-temp/atomic-summary",
            workspace_id="workspace", media_processor=Mock())
        self.citations = [CitationReference(id=str(identifier), label="视频", source_type="transcript",
            search_scope="transcript", slots=[CitationSlot(slot=1, target_type="video", series_id="series",
                video_id="video", start_seconds=float(identifier), text=f"来源{identifier}")])
            for identifier in (1, 2)]
        self.frames = [AiSummaryVisualEvidenceDTO(timestamp_seconds=1.25, text="原始画面事实")]

    def save(self, **changes):
        arguments = {"title": "原标题", "content": "概念 [1] 与边界 [2]", "citations": self.citations,
            "visual_evidence": self.frames}
        arguments.update(changes)
        return self.workspace.save_video_ai_summary("series", "video", **arguments)

    def snapshot(self):
        with self.sessions() as session:
            summary = session.get(AiSummary, "video")
            evidence = session.scalars(select(AiSummaryVisualEvidence).order_by(AiSummaryVisualEvidence.ordinal)).all()
            return {
                "summary": None if summary is None else (summary.title, summary.content, summary.citations,
                    summary.status, summary.created_at.isoformat(), summary.updated_at.isoformat()),
                "frames": [(frame.id, frame.ordinal, frame.timestamp_ms, frame.text) for frame in evidence],
                "events": session.scalar(select(func.count()).select_from(OutboxEvent)),
            }

    def test_body_references_evidence_and_one_index_event_publish_together(self):
        result = self.save()
        self.assertEqual(result.citations, self.citations)
        self.assertEqual(result.content, "概念 [1] 与边界 [2]")
        self.assertEqual(self.workspace.get_video_ai_summary("series", "video").content, result.content)
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, self.frames)
        self.assertEqual(self.snapshot()["events"], 1)
        replacement = [AiSummaryVisualEvidenceDTO(timestamp_seconds=10.125, text="新画面")]
        replaced = self.save(content="新概念 [1]", citations=self.citations[:1], visual_evidence=replacement)
        self.assertEqual(replaced.created_at, result.created_at)
        self.assertEqual(replaced.citations, self.citations[:1])
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, replacement)
        self.assertEqual(self.snapshot()["events"], 2)

    def test_failed_evidence_insert_rolls_back_new_and_existing_summary(self):
        def fail_evidence(_connection, _cursor, statement, _parameters, _context, _many):
            if statement.startswith("INSERT INTO ai_summary_visual_evidence"):
                raise RuntimeError("injected evidence write failure")

        for existing in (False, True):
            with self.subTest(existing=existing):
                if existing:
                    self.save()
                before = self.snapshot()
                event.listen(self.engine, "before_cursor_execute", fail_evidence)
                try:
                    with self.assertRaisesRegex(RuntimeError, "injected evidence"):
                        self.save(title="不能发布的新标题", content="不能发布的新正文", citations=[])
                finally:
                    event.remove(self.engine, "before_cursor_execute", fail_evidence)
                self.assertEqual(self.snapshot(), before)

    def test_failed_index_event_rolls_back_complete_candidate(self):
        self.save()
        before = self.snapshot()

        def fail_outbox(_connection, _cursor, statement, _parameters, _context, _many):
            if statement.startswith("INSERT INTO outbox_events"):
                raise RuntimeError("injected outbox failure")

        event.listen(self.engine, "before_cursor_execute", fail_outbox)
        try:
            with self.assertRaisesRegex(RuntimeError, "injected outbox"):
                self.save(content="新正文", citations=[], visual_evidence=[])
        finally:
            event.remove(self.engine, "before_cursor_execute", fail_outbox)
        self.assertEqual(self.snapshot(), before)

    def test_text_only_generation_explicitly_clears_previous_visual_evidence(self):
        self.save()
        result = self.save(content="纯文字 [1]", citations=self.citations[:1], visual_evidence=[])
        self.assertEqual(result.content, "纯文字 [1]")
        self.assertEqual(self.snapshot()["frames"], [])

    def test_omitted_evidence_argument_keeps_legacy_evidence(self):
        self.save()
        before = self.snapshot()["frames"]
        self.workspace.save_video_ai_summary("series", "video", title="兼容旧调用", content="文字")
        self.assertEqual(self.snapshot()["frames"], before)

    def test_title_only_edit_preserves_citations_evidence_and_creation_time(self):
        original = self.save()
        before = self.snapshot()
        result = self.workspace.update_video_ai_summary("series", "video", title="改标题", content=original.content)
        self.assertEqual(result.title, "改标题")
        self.assertEqual(result.citations, original.citations)
        self.assertEqual(result.created_at, original.created_at)
        self.assertEqual(self.snapshot()["frames"], before["frames"])
        self.assertEqual(self.snapshot()["events"], before["events"] + 1)

    def test_edit_drops_removed_metadata_and_does_not_invent_unknown_citations(self):
        self.save()
        content = "保留来源 [2]，新写的未知数字 [99]。\n\n`arr[1]` 和 $x[1]$ 与 [1](https://example.com)"
        result = self.workspace.update_video_ai_summary("series", "video", title="编辑", content=content)
        self.assertEqual([citation.id for citation in result.citations], ["2"])
        self.assertEqual(result.content, content)
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames, self.frames)

    def test_literal_markers_alone_never_keep_citation_metadata(self):
        self.save()
        content = "```python\nvalue[1]\n```\n\n$matrix[2]$ 与 ![1](image.png) 和 \\[2] 与 arr[1]"
        result = self.workspace.update_video_ai_summary("series", "video", title="仅保留代码", content=content)
        self.assertEqual(result.citations, [])
        self.assertEqual(result.content, content)

    def test_edit_missing_or_not_ready_summary_does_not_create_or_publish(self):
        self.assertIsNone(self.workspace.update_video_ai_summary("series", "video", title="编辑", content="正文"))
        self.assertIsNone(self.snapshot()["summary"])
        self.save()
        with self.sessions.begin() as session:
            session.get(AiSummary, "video").status = "stale"
        before = self.snapshot()
        self.assertIsNone(self.workspace.update_video_ai_summary("series", "video", title="编辑", content="正文"))
        self.assertIsNone(self.workspace.get_video_ai_summary("series", "video"))
        self.assertEqual(self.snapshot(), before)

    def test_wrong_workspace_series_and_deleted_resource_cannot_read_or_mutate(self):
        self.save()
        other_workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=Mock(),
            cache_root=self.workspace.cache_root, workspace_id="other-workspace", media_processor=Mock())
        for workspace, series_id in ((other_workspace, "series"), (self.workspace, "other-series")):
            with self.subTest(series=series_id, workspace=workspace.workspace_id):
                before = self.snapshot()
                self.assertIsNone(workspace.get_video_ai_summary(series_id, "video"))
                self.assertIsNone(workspace.save_video_ai_summary(series_id, "video", title="wrong", content="wrong", visual_evidence=[]))
                self.assertIsNone(workspace.update_video_ai_summary(series_id, "video", title="wrong", content="wrong"))
                with self.assertRaisesRegex(ValueError, "does not exist"):
                    workspace.save_video_ai_summary_visual_evidence(series_id, "video", frames=[])
                self.assertEqual(self.snapshot(), before)
        for model, identifier in ((Video, "video"), (Series, "series")):
            with self.subTest(deleted=model.__name__):
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = datetime.now(timezone.utc)
                before = self.snapshot()
                self.assertIsNone(self.workspace.get_video_ai_summary("series", "video"))
                self.assertIsNone(self.save())
                self.assertIsNone(self.workspace.update_video_ai_summary("series", "video", title="wrong", content="wrong"))
                self.assertEqual(self.snapshot(), before)
                with self.sessions.begin() as session:
                    session.get(model, identifier).deleted_at = None

    def test_lost_lease_prevents_body_evidence_and_edit_writes(self):
        self.save()
        before = self.snapshot()
        target = "backend.video_summary.infrastructure.persistence.sql_video_workspace.require_execution_lease"
        with patch(target, side_effect=JobLeaseLostError("lost lease")):
            for mutation in (lambda: self.save(content="不能发布"),
                    lambda: self.workspace.update_video_ai_summary("series", "video", title="编辑", content="不能发布"),
                    lambda: self.workspace.save_video_ai_summary_visual_evidence("series", "video", frames=[])):
                with self.assertRaises(JobLeaseLostError):
                    mutation()
                self.assertEqual(self.snapshot(), before)

    def test_invalid_visual_fact_never_publishes_body_or_discards_old_evidence(self):
        self.save()
        before = self.snapshot()
        for timestamp, content in ((-1, "事实"), (float("nan"), "事实"), (float("inf"), "事实"),
                (True, "事实"), ("1", "事实"), (1, " "), (1, None)):
            with self.subTest(timestamp=timestamp, content=content), self.assertRaises(ValueError):
                self.save(content="不能发布", visual_evidence=[AiSummaryVisualEvidenceDTO(timestamp, content)])
            self.assertEqual(self.snapshot(), before)

    def test_owned_video_lock_does_not_add_a_series_lock_after_the_lease_video_lock(self):
        session = Mock()
        session.scalar.return_value = "video"
        self.assertTrue(self.workspace._lock_ai_summary_video(session, "series", "video"))
        statement = str(session.scalar.call_args.args[0].compile(dialect=mysql.dialect(),
            compile_kwargs={"literal_binds": True}))
        self.assertNotIn("JOIN", statement)
        self.assertEqual(statement.count("FOR UPDATE"), 1)
        self.assertTrue(statement.endswith(") AND videos.deleted_at IS NULL FOR UPDATE"))
        self.assertIn("series.workspace_id = 'workspace'", statement)

    def test_long_body_and_visual_facts_are_saved_without_truncation(self):
        content = "完整中文课程🙂\n" * 10000 + "正文末尾"
        evidence = "完整画面事实🙂\n" * 10000 + "画面末尾"
        self.assertGreater(len(content.encode()), 65535)
        self.assertGreater(len(evidence.encode()), 65535)
        result = self.save(content=content, citations=[], visual_evidence=[AiSummaryVisualEvidenceDTO(4.5, evidence)])
        self.assertEqual(result.content, content)
        self.assertEqual(self.workspace.get_video_ai_summary("series", "video").content, content)
        self.assertEqual(self.workspace.get_video_ai_summary_visual_evidence("series", "video").frames[0].text, evidence)

    def test_lock_conflict_retries_only_the_rolled_back_write_with_a_new_session_and_lease_check(self):
        self.save()
        for code in (1205, 1213):
            with self.subTest(code=code):
                before = self.snapshot()
                failed = False
                lease_sessions = []

                def conflict_once(_connection, _cursor, statement, parameters, _context, _many):
                    nonlocal failed
                    if not failed and statement.startswith("INSERT INTO ai_summary_visual_evidence"):
                        failed = True
                        raise OperationalError(statement, parameters, Exception(code, "injected lock conflict"))

                def check_lease(session, workspace_id):
                    self.assertEqual(workspace_id, "workspace")
                    lease_sessions.append(session)

                def verify_rollback(_delay):
                    self.assertEqual(self.snapshot(), before)

                event.listen(self.engine, "before_cursor_execute", conflict_once)
                try:
                    module = "backend.video_summary.infrastructure.persistence.sql_video_workspace"
                    with patch(f"{module}.require_execution_lease", side_effect=check_lease), patch(f"{module}.sleep", side_effect=verify_rollback) as pause:
                        result = self.save(title=f"恢复{code}", content=f"完整正文{code} [1]", citations=self.citations[:1])
                finally:
                    event.remove(self.engine, "before_cursor_execute", conflict_once)
                self.assertEqual(result.title, f"恢复{code}")
                self.assertEqual(len(lease_sessions), 2)
                self.assertIsNot(lease_sessions[0], lease_sessions[1])
                pause.assert_called_once_with(0.05)
                self.assertEqual(self.snapshot()["events"], before["events"] + 1)
                self.assertEqual(len(self.snapshot()["frames"]), 1)

    def test_lock_retry_stops_if_the_execution_lease_is_lost(self):
        self.save()
        before = self.snapshot()
        module = "backend.video_summary.infrastructure.persistence.sql_video_workspace"
        conflict = OperationalError("write", {}, Exception(1213, "deadlock"))
        with (patch(f"{module}.require_execution_lease", side_effect=[None, JobLeaseLostError("cancelled")]) as lease,
                patch.object(self.workspace, "_replace_ai_summary_visual_evidence", side_effect=conflict) as replace,
                patch(f"{module}.sleep")):
            with self.assertRaises(JobLeaseLostError):
                self.save(content="不能发布")
        self.assertEqual(lease.call_count, 2)
        replace.assert_called_once()
        self.assertEqual(self.snapshot(), before)

    def test_lock_retry_is_bounded_and_never_retries_unknown_commit_or_other_errors(self):
        self.save()
        before = self.snapshot()
        module = "backend.video_summary.infrastructure.persistence.sql_video_workspace"
        for code, invalidated, attempts in ((1213, False, 3), (1205, False, 3),
                (1213, True, 1), (2006, True, 1), (2013, False, 1), (1040, False, 1)):
            with self.subTest(code=code, invalidated=invalidated):
                failure = OperationalError("write", {}, Exception(code, "simulated"), connection_invalidated=invalidated)
                with (patch.object(self.workspace, "_replace_ai_summary_visual_evidence", side_effect=failure) as replace,
                        patch(f"{module}.sleep") as pause):
                    with self.assertRaises(OperationalError) as caught:
                        self.save(content="不能发布")
                self.assertIs(caught.exception, failure)
                self.assertEqual(replace.call_count, attempts)
                self.assertEqual(pause.call_count, attempts - 1)
                self.assertEqual(self.snapshot(), before)

    def test_edit_lock_retry_retains_metadata_and_emits_one_event(self):
        self.save()
        before = self.snapshot()
        enqueue = self.workspace._enqueue_index_change
        attempts = 0

        def conflict_once(session, **kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise OperationalError("outbox", {}, Exception(1213, "deadlock"))
            return enqueue(session, **kwargs)

        with (patch.object(self.workspace, "_enqueue_index_change", side_effect=conflict_once),
                patch("backend.video_summary.infrastructure.persistence.sql_video_workspace.sleep")):
            result = self.workspace.update_video_ai_summary("series", "video", title="改标题", content="保留 [2]")
        self.assertEqual([citation.id for citation in result.citations], ["2"])
        self.assertEqual(self.snapshot()["frames"], before["frames"])
        self.assertEqual(self.snapshot()["events"], before["events"] + 1)


if __name__ == "__main__":
    unittest.main()
