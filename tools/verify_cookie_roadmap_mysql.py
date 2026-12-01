"""Verify the iteration only in a previously rehearsed, independent MySQL copy."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import time
from threading import Barrier
from uuid import uuid4

from alembic.script import ScriptDirectory
from sqlalchemy import func, select, text
from sqlalchemy.orm import sessionmaker

from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions, create_database_engine
from backend.video_summary.infrastructure.persistence.learning_progress_models import LearningProgress, LearningProgressMutation
from backend.video_summary.infrastructure.persistence.learning_progress_repository import SqlLearningProgressRepository
from backend.video_summary.infrastructure.persistence.migrate import build_alembic_config, upgrade_to_head
from backend.video_summary.infrastructure.persistence.models import AiSummary, Job, Note, Series, Summary, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from backend.video_summary.infrastructure.persistence.reading_mark_repository import SqlReadingMarkRepository
from backend.video_summary.infrastructure.persistence.review_repository import SqlReviewRepository
from backend.video_summary.infrastructure.persistence.workspace_search_repository import SqlWorkspaceSearchRepository
from backend.video_summary.learning.contracts import LearningProgressConflict, LearningProgressUpdate
from backend.video_summary.practice.review_contracts import AddReviewRequest, UpdateReviewRequest
from backend.video_summary.reading.contracts import ReadingMarkCreate, ReadingMarkQuery
from backend.video_summary.search.contracts import WorkspaceSearchQuery, WorkspaceSearchSourcePreviewRequest
from workspace_backup import _validate_seal, capture_database, checked_path, isolated_mysql


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def rejects(exception, operation):
    try:
        operation()
    except exception:
        return
    raise RuntimeError(f"Expected {exception.__name__} was not raised.")


def fixture(sessions):
    identifiers = {name: new_ulid() for name in ("workspace", "foreign_workspace", "series", "foreign_series", "video", "foreign_video", "segment", "note")}
    token = "隔离验收" + uuid4().hex[:8]
    tail = "全文尾部" + uuid4().hex[:8]
    literal = "条件100%_精确匹配"
    with sessions.begin() as session:
        session.add_all([Workspace(id=identifiers["workspace"], owner_scope_id="roadmap-fixture", title=token),
            Workspace(id=identifiers["foreign_workspace"], owner_scope_id="roadmap-foreign", title="不可见空间")])
        session.flush()
        session.add_all([Series(id=identifiers["series"], workspace_id=identifiers["workspace"], title=token, position=0),
            Series(id=identifiers["foreign_series"], workspace_id=identifiers["foreign_workspace"], title="另一门课", position=0)])
        session.flush()
        session.add_all([Video(id=identifiers["video"], series_id=identifiers["series"], title=token, source_kind="video", content_version=42),
            Video(id=identifiers["foreign_video"], series_id=identifiers["foreign_series"], title="其他视频", source_kind="video", content_version=1)])
        session.flush()
        session.add_all([Transcript(video_id=identifiers["video"], content_version=7, language="zh", source_type="isolated_fixture"),
            Summary(video_id=identifiers["video"], content_version=9, title="结构化概览", markdown="# 概览\n" + token,
                payload={"title": "结构化概览", "key_takeaways": [token], "chapters": [{"id": "chapter-json", "title": "条件", "summary": token,
                    "key_points": ["前文" * 20000 + tail], "start_seconds": 390, "end_seconds": 402}]}, content_format_version=1),
            AiSummary(video_id=identifiers["video"], title="详记", content=token + "\n" + literal, citations=[], status="ready"),
            Note(id=identifiers["note"], video_id=identifiers["video"], title="个人观察", content=token + "\n" + literal, source="manual", row_version=2)])
        session.flush()
        session.add(TranscriptSegment(id=identifiers["segment"], video_id=identifiers["video"], content_version=7, ordinal=0,
            start_ms=390000, end_ms=402000, text=token + " 原文依据"))
    return identifiers, token, tail, literal


def search_checks(sessions, context, identifiers, token, tail, literal):
    repository = SqlWorkspaceSearchRepository(sessions, workspace_id=context.workspace_id)
    result = repository.search(context, WorkspaceSearchQuery(query=token, page_size=20))
    require(result.total == 6, "MySQL search did not return all six saved source kinds.")
    require({item.source_kind for item in result.results} == {"series_title", "video_title", "transcript", "structured_summary", "ai_summary", "manual_note"}, "Saved source kinds differ.")
    first_page = repository.search(context, WorkspaceSearchQuery(query=token, page_size=2))
    second_page = repository.search(context, WorkspaceSearchQuery(query=token, page=2, page_size=2))
    require(first_page.has_more and not {item.id for item in first_page.results} & {item.id for item in second_page.results}, "Search pagination overlaps.")
    require(repository.search(context, WorkspaceSearchQuery(query=literal)).total == 2, "Literal percent/underscore escaping failed.")
    match = repository.search(context, WorkspaceSearchQuery(query=tail)).results[0]
    require(match.source_kind == "structured_summary" and match.reference.match_offset > 39000, "Full JSON tail was not searched.")
    preview = repository.source_preview(context, WorkspaceSearchSourcePreviewRequest(result_id=match.id, query=tail,
        source_version=match.source_version, reference=match.reference.model_dump(), expected_excerpt=match.excerpt))
    require(preview.available and not preview.changed and tail in preview.window_text and len(preview.window_text) <= 2500,
        "Actual MySQL source preview did not recover the saved JSON window.")
    foreign = WorkspaceContext(identifiers["foreign_workspace"], context.actor_id, "foreign-scope")
    rejects(LookupError, lambda: repository.search(foreign, WorkspaceSearchQuery(query=token)))
    return {"source_kinds": 6, "json_tail_offset": match.reference.match_offset, "preview_characters": len(preview.window_text),
        "pagination_disjoint": True, "literal_escaping": True, "workspace_isolated": True}


def progress_checks(sessions, context, identifiers):
    repository = SqlLearningProgressRepository(sessions, workspace_id=context.workspace_id)
    series_id, video_id = identifiers["series"], identifiers["video"]
    with sessions() as session:
        before = session.scalar(select(func.count()).select_from(LearningProgress).where(LearningProgress.workspace_id == context.workspace_id))
    require(repository.get(context, series_id, video_id)["progress"]["version"] == 0 and repository.resume(context)["progress"] is None, "Empty GET/resume changed progress.")
    with sessions() as session:
        require(session.scalar(select(func.count()).select_from(LearningProgress).where(LearningProgress.workspace_id == context.workspace_id)) == before, "Progress GET created a row.")
    def request(version=0, mutation=None, **changes):
        return LearningProgressUpdate(mutation_id=mutation or uuid4(), expected_workspace_id=context.workspace_id,
            expected_actor_id=context.actor_id, expected_version=version, source_version=42, **changes)
    def save(payload):
        return repository.update(context, series_id, video_id, payload)["progress"]
    first_request = request(position_seconds=390, last_tool="preview")
    first = save(first_request)
    second = save(request(version=first["version"], completed=True))
    replay = save(first_request)
    require(replay["version"] == second["version"] and replay["completed"] and replay["position_seconds"] == 390,
        "Old mutation replay changed newer progress.")
    rejects(LearningProgressConflict, lambda: save(request(mutation=first_request.mutation_id, last_tool="overview")))
    updates = [request(version=second["version"], position_seconds=402), request(version=second["version"], last_tool="overview")]
    barrier = Barrier(2)
    def save_concurrently(payload):
        barrier.wait(timeout=10)
        return save(payload)
    with ThreadPoolExecutor(max_workers=2) as executor:
        list(executor.map(save_concurrently, updates))
    current = repository.get(context, series_id, video_id)["progress"]
    require(current["version"] == second["version"] + 2 and current["position_seconds"] == 402 and current["last_tool"] == "overview" and current["completed"], "Concurrent independent fields did not merge.")
    with sessions() as session:
        require(session.scalar(select(func.count()).select_from(LearningProgressMutation).where(LearningProgressMutation.workspace_id == context.workspace_id,
            LearningProgressMutation.actor_id == context.actor_id, LearningProgressMutation.series_id == series_id, LearningProgressMutation.video_id == video_id)) == 4,
            "Concurrent accepted mutations were not durably recorded exactly once.")
    rejects(LearningProgressConflict, lambda: save(request(version=second["version"], position_seconds=403)))
    another = WorkspaceContext(context.workspace_id, "another-student", "private-progress")
    require(repository.get(another, series_id, video_id)["progress"]["version"] == 0, "Progress leaked across actors.")
    return {"pure_get": True, "durable_replay": True, "request_reuse_rejected": True, "concurrent_fields_merged": True, "actor_isolated": True}


def mark_checks(sessions, context, identifiers, token):
    repository = SqlReadingMarkRepository(sessions, workspace_id=context.workspace_id)
    series_id, video_id = identifiers["series"], identifiers["video"]
    require(repository.source(context, series_id, video_id, "transcript")["source"]["source_version"] == 7, "Transcript source version was replaced by Video version.")
    require(repository.source(context, series_id, video_id, "structured_summary")["source"]["source_version"] == 9, "Summary source version was replaced by Video version.")
    source = repository.source(context, series_id, video_id, "manual_note", identifiers["note"])["source"]
    request = ReadingMarkCreate(mutation_id=uuid4(), expected_workspace_id=context.workspace_id, expected_actor_id=context.actor_id,
        kind="excerpt", title="验收摘录", quote=token, reference={"source_kind": "manual_note", "note_id": identifiers["note"],
            "source_version": source["source_version"], "content_version": source["content_version"], "anchor": "document-start", "anchor_label": "个人观察", "ordinal": 0})
    mark = repository.create(context, series_id, video_id, request)["mark"]
    require(repository.create(context, series_id, video_id, request)["mark"]["id"] == mark["id"], "Mark retry created another record.")
    require(repository.list(context, ReadingMarkQuery())["total"] == 1, "Excerpt was not persisted.")
    another = WorkspaceContext(context.workspace_id, "another-student", "private-mark")
    require(repository.list(another, ReadingMarkQuery())["total"] == 0, "Private excerpts leaked across actors.")
    with sessions.begin() as session:
        note = session.get(Note, identifiers["note"])
        note.content += "\n新版正文"
        note.row_version += 1
    current = repository.list(context, ReadingMarkQuery())["items"][0]
    require(current["source_status"] == "changed" and current["quote"] == token, "Updated source destroyed the saved excerpt or pretended it was current.")
    return {"source_versions_separate": True, "saved_once": True, "actor_isolated": True, "changed_source_snapshot_retained": True}


def review_checks(sessions, context, identifiers):
    set_id, attempt_id, question_id = (str(uuid4()) for _ in range(3))
    generation_id, grade_id = new_ulid(), new_ulid()
    resource = {"series_id": identifiers["series"], "video_id": identifiers["video"], "set_id": set_id}
    question = {"id": question_id, "type": "single_choice", "prompt": "哪些通信条件符合给定情景？", "learning_objective": "区分发现与匹配", "max_score": 10,
        "options": [{"id": "A", "text": "发现和通信需要分别验证"}, {"id": "B", "text": "发现即通信完成"}, {"id": "C", "text": "忽略兼容条件"}], "correct_option_ids": ["A"]}
    answer = {"question_id": question_id, "answer": "B", "score": 0, "needs_review": False, "grading_method": "answer_key", "citations": [{"id": "synthetic-source"}]}
    with sessions.begin() as session:
        session.add_all([Job(id=generation_id, workspace_id=context.workspace_id, actor_id=context.actor_id, resource_type="video", resource_id=identifiers["video"],
                operation="generate_video_practice", status="succeeded", request_payload=resource),
            Job(id=grade_id, workspace_id=context.workspace_id, actor_id=context.actor_id, resource_type="video", resource_id=identifiers["video"],
                operation="grade_video_practice", status="succeeded", request_payload={**resource, "attempt_id": attempt_id})])
        session.flush()
        session.add(PracticeSet(id=set_id, workspace_id=context.workspace_id, actor_id=context.actor_id, series_id=identifiers["series"], video_id=identifiers["video"],
            request_id=str(uuid4()), request_hash="a" * 64, job_id=generation_id, title="隔离复习练习", source_version=42, source_snapshot={}, options={}, questions=[question]))
        session.flush()
        session.add(PracticeAttempt(id=attempt_id, set_id=set_id, workspace_id=context.workspace_id, actor_id=context.actor_id, request_id=str(uuid4()),
            request_hash="b" * 64, job_id=grade_id, answers=[{"question_id": question_id, "answer": "B"}], result={"answers": [answer]}))
    practice = SqlPracticeRepository(sessions, workspace_id=context.workspace_id, job_repository=None)
    repository = SqlReviewRepository(sessions, workspace_id=context.workspace_id, practice_repository=practice)
    require(repository.list_items(context, view="weak")["total"] == 1 and repository.list_items(context)["total"] == 0, "Weak reading modified queue or MySQL review query failed.")
    saved = repository.add(context, AddReviewRequest(set_id=set_id, question_id=question_id, attempt_id=attempt_id))
    require(repository.list_items(context)["total"] == 1, "Manual review scheduling did not persist.")
    request = UpdateReviewRequest(expected_version=saved["version"], due_at=datetime.now(timezone.utc) + timedelta(days=2))
    scheduled = repository.schedule(context, saved["id"], request)
    rejects(ControlPlaneConflictError, lambda: repository.schedule(context, saved["id"], request))
    require(repository.list_items(WorkspaceContext(context.workspace_id, "another-student", "private-review"))["total"] == 0, "Review queue leaked across actors.")
    repository.remove(context, saved["id"], expected_version=scheduled["version"])
    require(repository.list_items(context)["total"] == 0 and repository.list_items(context, view="weak")["total"] == 1,
        "Explicit removal did not remove only the review schedule.")
    with sessions() as session:
        require(session.get(PracticeAttempt, attempt_id).result == {"answers": [answer]} and session.get(PracticeSet, set_id).questions == [question],
            "Review scheduling changed original question or attempt feedback.")
    return {"mysql_query_executed": True, "pure_read": True, "manual_schedule": True, "version_conflict_rejected": True, "actor_isolated": True,
        "synthetic_storage_fixture_not_ai_quality_evidence": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--restoration", type=Path, required=True)
    parser.add_argument("--mysql-home", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    restoration = checked_path(args.restoration, existing=True)
    mysql_home = checked_path(args.mysql_home, existing=True)
    output = checked_path(args.output)
    require(not output.exists(), "Acceptance output must be a new file.")
    manifest = json.loads((restoration / "backup-manifest.json").read_text(encoding="utf-8"))
    _validate_seal(manifest, "manifest_sha256")
    rehearsal = json.loads((restoration / "rehearsal-report.json").read_text(encoding="utf-8"))
    source = checked_path(Path(manifest["receipt"]["source"]["data_root"]), existing=True)
    data_root = checked_path(restoration / "data", existing=True)
    report_root = checked_path(Path(manifest["receipt"]["source"]["app_root"]) / ".cache/quality-tests", existing=True)
    require(report_root in output.parents, "Acceptance reports must stay in the application's D-drive quality-test directory.")
    require(rehearsal["state"] == "passed" and rehearsal["sql_verified_before_rebinding"] and data_root != source
        and rehearsal["manifest_sha256"] == manifest["manifest_sha256"] and checked_path(Path(rehearsal["data_root"]), existing=True) == data_root
        and source not in data_root.parents and data_root not in source.parents, "Only a successfully rehearsed independent copy may be modified.")
    report = {"state": "failed", "production_database_writes": 0, "ai_calls": 0, "source_data_root": str(source), "isolated_data_root": str(data_root)}
    shutdown_log = checked_path(data_root / "mysql/logs/mysqld.err")
    log_offset = shutdown_log.stat().st_size if shutdown_log.is_file() else 0
    try:
        with isolated_mysql(restoration=restoration, mysql_home=mysql_home, timeout_seconds=300) as connection:
            url = connection.engine.url.update_query_dict({"connect_timeout": "5", "read_timeout": "90", "write_timeout": "90"})
            options = DatabaseOptions(url=url.render_as_string(hide_password=False))
            engine = create_database_engine(options)
            try:
                with engine.connect() as verification:
                    before = capture_database(verification, data_root=data_root, deadline=time.monotonic() + 300, max_external_bytes=0, inspect_external=False)
                    verification.rollback()
                    require(before["schema_revision"] == "0024_durable_submission_keys", "Migration acceptance needs a fresh pre-upgrade restored copy.")
                    require(ScriptDirectory.from_config(build_alembic_config(options)).get_heads() == ["0027_reading_marks"],
                        "Only the reviewed 0027 migration head may be applied by this acceptance.")
                    upgrade_to_head(options)
                    after = capture_database(verification, data_root=data_root, deadline=time.monotonic() + 300, max_external_bytes=0, inspect_external=False)
                    verification.rollback()
                expected = {table["name"]: table for table in before["tables"] if table["name"] != "alembic_version"}
                actual = {table["name"]: table for table in after["tables"]}
                require(all(actual.get(name) == table for name, table in expected.items()), "Migration changed pre-existing user table contents.")
                require(after["schema_revision"] == "0027_reading_marks", "Unexpected Alembic migration head.")
                report.update(mysql_version=after["mysql"]["version"], isolated_port=after["mysql"]["port"], schema_before=before["schema_revision"],
                    schema_after=after["schema_revision"], old_tables_unchanged=len(expected))
                sessions = sessionmaker(bind=engine, expire_on_commit=False)
                identifiers, token, tail, literal = fixture(sessions)
                context = WorkspaceContext(identifiers["workspace"], "roadmap-student", "isolated-acceptance")
                report["search"] = search_checks(sessions, context, identifiers, token, tail, literal)
                report["progress"] = progress_checks(sessions, context, identifiers)
                report["marks"] = mark_checks(sessions, context, identifiers, token)
                report["reviews"] = review_checks(sessions, context, identifiers)
            finally:
                engine.dispose()
        with shutdown_log.open("rb") as log:
            log.seek(log_offset)
            suffix = log.read().decode("utf-8", errors="replace")
        require("shutdown complete" in suffix.lower(), "No new clean-shutdown log was observed for this isolated MySQL run.")
        report["isolated_clean_shutdown_observed"] = True
        report["state"] = "passed"
    except Exception as failure:
        report.update(error_type=type(failure).__name__, message=str(failure))
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as target:
        target.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["state"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
