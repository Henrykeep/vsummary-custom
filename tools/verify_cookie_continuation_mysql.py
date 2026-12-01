"""Accept schema 27 to 28 and learning changes only in a rehearsed MySQL copy."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
from threading import Barrier, Event
import time
from uuid import uuid4

from alembic.script import ScriptDirectory
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.orm import sessionmaker

from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.local.study_pack_exports import StudyPackExportCancelled, StudyPackExportLimit, StudyPackExporter
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions, create_database_engine
from backend.video_summary.infrastructure.persistence.migrate import build_alembic_config, upgrade_to_head
from backend.video_summary.infrastructure.persistence.models import AiSummary, Job, Note, Series, Summary, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from backend.video_summary.infrastructure.persistence.reader_preference_models import ReaderPreference
from backend.video_summary.infrastructure.persistence.reader_preference_repository import SqlReaderPreferenceRepository
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.infrastructure.persistence.reading_mark_repository import SqlReadingMarkRepository
from backend.video_summary.infrastructure.persistence.review_repository import SqlReviewRepository
from backend.video_summary.learning.reader_preferences import ReaderPreferenceConflict, ReaderPreferenceScopeChanged, ReaderPreferences, ReaderPreferenceUpdate
from backend.video_summary.practice.review_contracts import AddReviewRequest, ReviewScopeChanged, ReviewVersionConflict, UpdateReviewRequest
from backend.video_summary.reading.contracts import ReadingMarkCreate, ReadingMarkExportRequest, ReadingMarkFilters, ReadingMarkQuery
from backend.video_summary.reading.service import ReadingMarkService
from tools import workspace_backup as backup_tool


ROOT = Path("D:/event/vsummary")
REPORT_ROOT = ROOT / ".cache/quality-tests/cookie-continue-20261122"
SCHEMA_BEFORE = "0027_reading_marks"
SCHEMA_AFTER = "0028_reader_preferences"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def rejects(exception, operation):
    try:
        operation()
    except exception as failure:
        return failure
    raise RuntimeError(f"Expected {exception.__name__} was not raised.")


def verify_rehearsal(manifest, rehearsal, *, restoration):
    data_root = restoration / "data"
    source = Path(manifest["receipt"]["source"]["data_root"])
    backup_tool._distinct(restoration, source, Path(manifest["receipt"]["source"]["app_root"]))
    require(manifest["receipt"]["schema_revision"] == SCHEMA_BEFORE, "Only a schema-27 cold backup can enter this acceptance.")
    require(rehearsal.get("state") == "passed" and rehearsal.get("sql_verified_before_rebinding") is True
        and rehearsal.get("manifest_sha256") == manifest["manifest_sha256"]
        and rehearsal.get("data_root") == str(data_root), "The named independent copy must have a matching successful SQL rehearsal.")
    return data_root


def migration_preserved(before, after):
    expected = {table["name"]: table for table in before["tables"] if table["name"] != "alembic_version"}
    actual = {table["name"]: table for table in after["tables"] if table["name"] != "alembic_version"}
    require(before["schema_revision"] == SCHEMA_BEFORE and after["schema_revision"] == SCHEMA_AFTER, "Unexpected source or target migration revision.")
    require(all(actual.get(name) == table for name, table in expected.items()), "Migration changed pre-existing table rows or hashes.")
    require(set(actual) - set(expected) == {"reader_preferences", "reader_preference_mutations"}, "Migration created unexpected tables.")
    require(all(actual[name]["rows"] == 0 for name in set(actual) - set(expected)), "Migration prefilled private preferences.")
    require(after["blob_references"] == before["blob_references"], "Migration changed saved Blob references or hashes.")
    return len(expected)


def seed(sessions):
    identifiers = {name: new_ulid() for name in ("workspace", "foreign_workspace", "series", "other_series", "foreign_series",
        "video", "other_video", "foreign_video", "segment", "note")}
    common = "学习要比较实际输出与目标值，再依据差异进行调节。"
    literal = "完整尾部100% path_a D:\\notes"
    long_quote = common + "完整选段不能被预览长度截断。" * 220 + literal
    with sessions.begin() as session:
        require(session.get(Workspace, identifiers["workspace"]) is None and session.get(Workspace, identifiers["foreign_workspace"]) is None,
            "Synthetic workspace IDs already exist.")
        session.add_all([Workspace(id=identifiers["workspace"], owner_scope_id="continuation-isolated-fixture", title="隔离验收空间"),
            Workspace(id=identifiers["foreign_workspace"], owner_scope_id="continuation-foreign-fixture", title="其他空间")])
        session.flush()
        session.add_all([Series(id=identifiers[name], workspace_id=identifiers["foreign_workspace" if name == "foreign_series" else "workspace"],
            title="隔离课程" if name == "series" else "另一课程", position=index, import_published=True)
            for index, name in enumerate(("series", "other_series", "foreign_series"))])
        session.flush()
        session.add_all([Video(id=identifiers[name], series_id=identifiers[parent], title="隔离课节", source_kind="video", content_version=3)
            for name, parent in (("video", "series"), ("other_video", "other_series"), ("foreign_video", "foreign_series"))])
        session.flush()
        session.add_all([AiSummary(video_id=identifiers[name], title="完整详记", content=long_quote, citations=[], status="ready")
            for name in ("video", "other_video", "foreign_video")])
        session.add_all([Note(id=identifiers["note"], video_id=identifiers["video"], title="私人笔记", content=common, source="manual", row_version=2),
            Summary(video_id=identifiers["video"], content_version=9, title="结构概览", markdown=common,
                payload={"title": "结构概览", "key_takeaways": [common], "chapters": []}, content_format_version=1),
            Transcript(video_id=identifiers["video"], content_version=7, language="zh", source_type="isolated_fixture")])
        session.flush()
        session.add(TranscriptSegment(id=identifiers["segment"], video_id=identifiers["video"], content_version=7, ordinal=0,
            start_ms=0, end_ms=60000, text=common))
    return identifiers, common, literal, long_quote


def preference_checks(sessions, context, identifiers):
    repository = SqlReaderPreferenceRepository(sessions, workspace_id=context.workspace_id)
    with sessions() as session:
        before = session.scalar(select(func.count()).select_from(ReaderPreference))
    empty = repository.get(context)
    require(empty["version"] == 0 and empty["preferences"] == {"font_size": 16, "line_height": 1.88, "line_width_px": 768}, "Private defaults changed.")
    with sessions() as session:
        require(session.scalar(select(func.count()).select_from(ReaderPreference)) == before, "Preference GET created SQL data.")
        require(session.scalar(text("SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='reader_preferences' AND COLUMN_NAME='line_height'")) == "double",
            "MySQL line-height must use double precision.")

    def request(version, *, values=None, mutation=None, actor=None):
        return ReaderPreferenceUpdate(mutation_id=mutation or uuid4(), expected_workspace_id=context.workspace_id,
            expected_actor_id=actor or context.actor_id, expected_version=version,
            preferences=ReaderPreferences(**(values or {"font_size": 18, "line_height": 1.88, "line_width_px": 720})))

    first_request = request(0)
    first = repository.update(context, first_request)
    require(first["preferences"]["line_height"] == 1.88 and repository.get(context) == {key: value for key, value in first.items() if key != "replayed"},
        "Preference precision changed on a fresh SQL round-trip.")
    no_op = repository.update(context, request(first["version"], values=first["preferences"]))
    require(no_op["version"] == first["version"] and no_op["updated_at"] == first["updated_at"], "No-op preference save changed version or time.")
    second = repository.update(context, request(first["version"], values={"font_size": 20, "line_height": 2.16, "line_width_px": 880}))
    replay = repository.update(context, first_request)
    require(replay["replayed"] is True and replay["version"] == second["version"] and replay["preferences"] == second["preferences"], "Old preference retry overwrote newer data.")
    rejects(ReaderPreferenceConflict, lambda: repository.update(context, request(0, mutation=first_request.mutation_id,
        values={"font_size": 19, "line_height": 1.88, "line_width_px": 720})))
    rejects(ReaderPreferenceScopeChanged, lambda: repository.update(context, request(second["version"], actor="other-student")))
    another = WorkspaceContext(context.workspace_id, "other-student", "isolated-preferences")
    require(repository.get(another)["version"] == 0, "Preferences leaked across actors.")
    foreign = WorkspaceContext(identifiers["foreign_workspace"], context.actor_id, "isolated-foreign-preferences")
    rejects(LookupError, lambda: repository.get(foreign))
    barrier = Barrier(2)
    payloads = [request(second["version"], values={"font_size": size, "line_height": 1.9, "line_width_px": 800}) for size in (17, 19)]

    def concurrent(payload):
        barrier.wait(timeout=10)
        try:
            return {"accepted": repository.update(context, payload)}
        except ReaderPreferenceConflict as failure:
            return {"conflict": failure.current}

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(concurrent, payloads))
    require(sum("accepted" in result for result in results) == 1 and sum("conflict" in result for result in results) == 1,
        "Same-version preference writes did not accept exactly one complete preference set.")
    current = repository.get(context)
    require(current["version"] == second["version"] + 1, "Concurrent preferences incremented more than once.")
    return {"pure_get": True, "mysql_double_round_trip": True, "no_op_stable": True, "durable_replay": True,
        "scope_isolated": True, "same_version_concurrent_winner": 1}


def mark_request(repository, context, identifiers, kind, quote, title, *, mutation=None, video="video", series="series"):
    note_id = identifiers["note"] if kind == "manual_note" else None
    source = repository.source(context, identifiers[series], identifiers[video], kind, note_id)["source"]
    return ReadingMarkCreate(mutation_id=mutation or uuid4(), expected_workspace_id=context.workspace_id, expected_actor_id=context.actor_id,
        kind="excerpt", title=title, quote=quote, reference={"source_kind": kind, "note_id": note_id,
            "source_version": source["source_version"], "content_version": source["content_version"], "anchor": "document-start"})


def snapshot_records(repository, context, filters):
    with repository.snapshot(context, filters, batch_size=7) as snapshot:
        records = list(snapshot["items"])
        require(len(records) == snapshot["total"], "Fresh full snapshot count differs.")
        return records


def verify_pack(response, expected, *, long_quote=None):
    result = response["export"]
    directory = backup_tool.checked_path(Path(result["directory"]), existing=True)
    require(result["complete"] is True and result["total"] == len(expected), "Export did not include every matched record.")
    require(not any(path.name.endswith(".partial") for path in directory.parent.iterdir()), "Export left a partial package behind.")
    for entry in result["files"].values():
        path = backup_tool.checked_path(Path(entry["path"]), existing=True)
        content = path.read_bytes()
        require(path.parent == directory and len(content) == entry["bytes"] and sha256(content).hexdigest() == entry["sha256"], "Export file size or SHA-256 differs.")
    structured = json.loads(Path(result["files"]["json"]["path"]).read_text(encoding="utf-8"))
    require(structured["marks"] == expected and structured["scope"] == response["scope"] and structured["filters"] == result["filters"], "Full export altered records, ordering, owner or filters.")
    manifest = json.loads(Path(result["files"]["manifest"]["path"]).read_text(encoding="utf-8"))
    require(manifest["total"] == len(expected) and manifest["complete"] is True and manifest["snapshot"]["consistent_read"] is True,
        "Package manifest does not describe a complete consistent snapshot.")
    markdown = Path(result["files"]["markdown"]["path"]).read_text(encoding="utf-8")
    require(all(record["quote"] in markdown for record in expected) and (long_quote is None or long_quote in markdown), "Markdown omitted a saved quote or its tail.")
    return {"directory": str(directory), "records": len(expected), "bytes": sum(entry["bytes"] for entry in result["files"].values()),
        "files_sha256_verified": 3, "original_quotes_and_full_provenance_retained": True}


def reading_checks(sessions, context, identifiers, common, literal, long_quote, *, export_root):
    repository = SqlReadingMarkRepository(sessions, workspace_id=context.workspace_id)
    service = ReadingMarkService(repository)
    for index in range(102):
        request = mark_request(repository, context, identifiers, "ai_summary", long_quote if index == 101 else common, f"阅读摘录 {index:03d}")
        repository.create(context, identifiers["series"], identifiers["video"], request)
    for kind in ("manual_note", "manual_note", "structured_summary", "transcript"):
        repository.create(context, identifiers["series"], identifiers["video"], mark_request(repository, context, identifiers, kind, common, kind))
    for _index in range(2):
        repository.create(context, identifiers["other_series"], identifiers["other_video"],
            mark_request(repository, context, identifiers, "ai_summary", common, "另一课程摘录", video="other_video", series="other_series"))
    shared_mutation = uuid4()
    another = WorkspaceContext(context.workspace_id, "other-student", "isolated-private-marks")
    repository.create(another, identifiers["series"], identifiers["video"], mark_request(repository, another, identifiers, "ai_summary", long_quote, "其他账号", mutation=shared_mutation))
    foreign = WorkspaceContext(identifiers["foreign_workspace"], context.actor_id, "isolated-foreign-marks")
    foreign_repository = SqlReadingMarkRepository(sessions, workspace_id=foreign.workspace_id)
    foreign_repository.create(foreign, identifiers["foreign_series"], identifiers["foreign_video"],
        mark_request(foreign_repository, foreign, identifiers, "ai_summary", long_quote, "其他空间", mutation=shared_mutation, video="foreign_video", series="foreign_series"))
    filters = ReadingMarkFilters(series_id=identifiers["series"])
    page = repository.list(context, ReadingMarkQuery(series_id=identifiers["series"], page_size=20))
    require(page["total"] == 106 and len(page["items"]) == 20 and page["has_more"], "Private first-page query has unexpected count or pagination.")
    require(repository.list(context, ReadingMarkQuery(q=literal))["total"] == 1
        and repository.list(context, ReadingMarkQuery(q=literal.upper()))["total"] == 1
        and repository.list(context, ReadingMarkQuery(q="path_b"))["total"] == 0, "Literal full-quote case-insensitive search or escaping failed.")
    facets = repository.list(context, ReadingMarkQuery(series_id=identifiers["series"], source_kind="ai_summary"))
    require(facets["total"] == 102 and {entry["series_id"] for entry in facets["facets"]["series"]} == {identifiers["series"], identifiers["other_series"]}
        and {entry["source_kind"] for entry in facets["facets"]["sources"]} == {"manual_note", "structured_summary", "transcript", "ai_summary"},
        "Private facets did not ignore only their own filter.")
    expected = snapshot_records(repository, context, filters)
    delete_id = next(record["id"] for record in expected if record["id"] != expected[0]["id"]
        and record["reference"]["source_kind"] == "ai_summary" and record["quote"] == common)
    require({record["reference"]["source_kind"]: record["reference"]["source_version"] for record in expected}
        == {"ai_summary": 3, "manual_note": 2, "structured_summary": 9, "transcript": 7}, "Source versions were conflated with the video version.")
    request = ReadingMarkExportRequest(expected_workspace_id=context.workspace_id, expected_actor_id=context.actor_id, filters=filters)
    exporter = StudyPackExporter(export_root)
    first_pack = verify_pack(exporter.export(service, context, request), expected, long_quote=long_quote)
    require(snapshot_records(repository, context, filters) == expected, "Export changed saved SQL marks.")
    with repository.snapshot(context, filters, batch_size=1) as snapshot:
        first = next(snapshot["items"])
        with sessions.begin() as writer:
            writer.execute(update(AiSummary).where(AiSummary.video_id == identifiers["video"]).values(content="另一窗口已改正文"))
            writer.execute(delete(Note).where(Note.id == identifiers["note"]))
            writer.execute(update(Series).where(Series.id == identifiers["series"]).values(title="另一窗口已改课程", import_published=False))
            writer.execute(update(ReadingMark).where(ReadingMark.workspace_id == context.workspace_id, ReadingMark.actor_id == context.actor_id,
                ReadingMark.id == delete_id).values(deleted_at=datetime.now(timezone.utc)))
        records = [first, *snapshot["items"]]
        require(snapshot["total"] == len(expected) and records == expected, "A separate committed writer changed an in-flight read-only snapshot.")
    require(repository.list(context, ReadingMarkQuery(series_id=identifiers["series"]))["total"] == 0, "New transaction did not observe parent visibility changes.")
    with sessions.begin() as writer:
        writer.execute(update(Series).where(Series.id == identifiers["series"]).values(import_published=True))
    changed = snapshot_records(repository, context, filters)
    require(len(changed) == 105 and any(record["source_status"] == "missing" for record in changed)
        and any(record["source_status"] == "changed" for record in changed), "Deleted or changed sources were silently dropped or relabelled current.")
    second_pack = verify_pack(exporter.export(service, context, request), changed, long_quote=long_quote)
    cancelled = Event()
    cancelled.set()
    before_directories = {path.name for path in exporter.root.iterdir()}
    rejects(StudyPackExportCancelled, lambda: exporter.export(service, context, request, cancelled=cancelled))
    rejects(StudyPackExportLimit, lambda: StudyPackExporter(export_root, max_records=1).export(service, context, request))
    rejects(StudyPackExportLimit, lambda: StudyPackExporter(export_root, max_bytes=32).export(service, context, request))
    require({path.name for path in exporter.root.iterdir()} == before_directories, "Failed exports left artifacts or removed healthy packages.")
    return {"matched_before": 106, "first_page_only": 20, "default_export_crossed_100_record_batch": True,
        "literal_search_and_private_facets": True, "separate_writer_consistent_snapshot": True, "source_versions_separate": True,
        "full_current_package": first_pack, "full_changed_or_missing_source_package": second_pack,
        "cancel_and_limit_no_partial": True, "ai_calls": 0}


def review_checks(sessions, context, identifiers):
    set_id, attempt_id, question_id = (str(uuid4()) for _index in range(3))
    generation_id, grade_id = new_ulid(), new_ulid()
    resource = {"series_id": identifiers["series"], "video_id": identifiers["video"], "set_id": set_id}
    question = {"id": question_id, "type": "single_choice", "prompt": "应比较哪个量？", "learning_objective": "比较实际输出与目标值", "max_score": 10,
        "options": [{"id": "A", "text": "实际输出与目标值"}, {"id": "B", "text": "随机数"}, {"id": "C", "text": "忽略输出"}], "correct_option_ids": ["A"]}
    result = {"grading_version": "practice-grounded-v5-independent", "answers": [{"question_id": question_id, "answer": "B", "score": 0,
        "needs_review": False, "assessment_status": "graded", "confidence": 1, "grading_method": "answer_key",
        "citations": [{"id": "isolated-transcript", "slots": [{"text": "学习要比较实际输出与目标值，再依据差异进行调节。"}]}]}]}
    with sessions.begin() as session:
        session.add_all([Job(id=identifier, workspace_id=context.workspace_id, actor_id=context.actor_id, resource_type="video", resource_id=identifiers["video"],
            operation=operation, status="succeeded", request_payload=payload)
            for identifier, operation, payload in ((generation_id, "generate_video_practice", resource),
                (grade_id, "grade_video_practice", {**resource, "attempt_id": attempt_id}))])
        session.flush()
        session.add(PracticeSet(id=set_id, workspace_id=context.workspace_id, actor_id=context.actor_id, series_id=identifiers["series"], video_id=identifiers["video"],
            request_id=str(uuid4()), request_hash="a" * 64, job_id=generation_id, title="隔离结构规则练习", source_version=3, source_snapshot={}, options={}, questions=[question]))
        session.flush()
        session.add(PracticeAttempt(id=attempt_id, set_id=set_id, workspace_id=context.workspace_id, actor_id=context.actor_id, request_id=str(uuid4()),
            request_hash="b" * 64, job_id=grade_id, answers=[{"question_id": question_id, "answer": "B"}], result=result))
    practice = SqlPracticeRepository(sessions, workspace_id=context.workspace_id, job_repository=None)
    repository = SqlReviewRepository(sessions, workspace_id=context.workspace_id, practice_repository=practice)
    scope = {"expected_workspace_id": context.workspace_id, "expected_actor_id": context.actor_id}
    require(repository.list_items(context, view="weak")["total"] == 1 and repository.list_items(context)["total"] == 0, "Weak GET changed the queue or rejected the structural objective fixture.")
    add_request = AddReviewRequest(set_id=set_id, question_id=question_id, attempt_id=attempt_id, **scope)
    saved = repository.add(context, add_request)
    require(repository.add(context, add_request) == saved, "Review add retry created a new schedule.")
    scheduled = repository.schedule(context, saved["id"], UpdateReviewRequest(expected_version=saved["version"], due_at=datetime.now(timezone.utc) + timedelta(days=1), **scope))
    other_window = repository.schedule(context, saved["id"], UpdateReviewRequest(expected_version=scheduled["version"], due_at=datetime.now(timezone.utc) + timedelta(days=7), **scope))
    conflict = rejects(ReviewVersionConflict, lambda: repository.schedule(context, saved["id"],
        UpdateReviewRequest(expected_version=scheduled["version"], due_at=datetime.fromisoformat(saved["due_at"]), **scope)))
    require(conflict.current == other_window and conflict.current["scope"] == saved["scope"], "Stale inverse save overwrote another window or exposed another owner.")
    rejects(ReviewScopeChanged, lambda: repository.add(context, AddReviewRequest(set_id=set_id, question_id=question_id,
        attempt_id=attempt_id, expected_workspace_id=context.workspace_id, expected_actor_id="other-student")))
    require(repository.list_items(WorkspaceContext(context.workspace_id, "other-student", "isolated-private-review"))["total"] == 0, "Review queue leaked across actors.")
    restored = repository.schedule(context, saved["id"], UpdateReviewRequest(expected_version=other_window["version"], due_at=datetime.fromisoformat(saved["due_at"]), **scope))
    repository.remove(context, saved["id"], expected_version=restored["version"])
    require(repository.list_items(context)["total"] == 0, "Explicit removal did not remove the schedule.")
    with sessions() as session:
        require(session.get(PracticeAttempt, attempt_id).result == result and session.get(PracticeSet, set_id).questions == [question], "Review scheduling changed the original attempt or question.")
    return {"scope_echoed": True, "pure_get": True, "retry_stable": True, "stale_undo_conflict_preserves_other_window": True,
        "actor_isolated": True, "original_attempt_retained": True, "synthetic_rule_fixture_not_ai_semantic_evidence": True}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restoration", type=Path, required=True)
    parser.add_argument("--mysql-home", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    arguments = parser.parse_args(argv)
    restoration = backup_tool.checked_path(arguments.restoration, existing=True)
    mysql_home = backup_tool.checked_path(arguments.mysql_home, existing=True)
    output = backup_tool.checked_path(arguments.output)
    require(output.is_relative_to(REPORT_ROOT) and output.suffix == ".json" and not output.exists(), "A fresh JSON below the exact D-drive report root is required.")
    manifest = backup_tool._load_json(restoration / "backup-manifest.json")
    backup_tool._validate_seal(manifest, "manifest_sha256")
    rehearsal = backup_tool._load_json(restoration / "rehearsal-report.json")
    data_root = verify_rehearsal(manifest, rehearsal, restoration=restoration)
    require(backup_tool._application(ROOT, deadline=time.monotonic() + 120) == manifest["receipt"]["application"], "Source-sensitive files changed after the cold-backup receipt.")
    report = {"state": "failed", "observed_at": datetime.now(timezone.utc).isoformat(), "production_database_writes": 0,
        "ai_calls": 0, "source_data_root": manifest["receipt"]["source"]["data_root"], "isolated_data_root": str(data_root),
        "manifest_sha256": manifest["manifest_sha256"], "acceptance_source_sha256": sha256(Path(__file__).read_bytes()).hexdigest()}
    shutdown_log = data_root / "mysql/logs/mysqld.err"
    offset = shutdown_log.stat().st_size if shutdown_log.exists() else 0
    try:
        with backup_tool.isolated_mysql(restoration=restoration, mysql_home=mysql_home, timeout_seconds=300) as connection:
            url = connection.engine.url.update_query_dict({"connect_timeout": "5", "read_timeout": "120", "write_timeout": "120"})
            options = DatabaseOptions(url=url.render_as_string(hide_password=False))
            engine = create_database_engine(options)
            try:
                with engine.connect() as verification:
                    identity = verification.execute(text("SELECT @@datadir AS data_directory, @@port AS port")).mappings().one()
                    require(backup_tool.checked_path(Path(identity["data_directory"]), existing=True) == data_root / "mysql/data"
                        and identity["port"] != manifest["receipt"]["runtime"]["port"], "The connection is not bound to the independent clone.")
                    before = backup_tool.capture_database(verification, data_root=data_root, deadline=time.monotonic() + 300, max_external_bytes=0, inspect_external=False)
                    verification.rollback()
                    require(ScriptDirectory.from_config(build_alembic_config(options)).get_heads() == [SCHEMA_AFTER], "Only the reviewed schema-28 head may be applied.")
                    require(before["schema_revision"] == SCHEMA_BEFORE, "This checker requires a fresh pre-upgrade clone.")
                    upgrade_to_head(options)
                    after = backup_tool.capture_database(verification, data_root=data_root, deadline=time.monotonic() + 300, max_external_bytes=0, inspect_external=False)
                    verification.rollback()
                report.update(schema_before=before["schema_revision"], schema_after=after["schema_revision"], mysql_version=after["mysql"]["version"],
                    isolated_port=after["mysql"]["port"], old_tables_unchanged=migration_preserved(before, after), old_blob_references_unchanged=True)
                sessions = sessionmaker(bind=engine, expire_on_commit=False)
                identifiers, common, literal, long_quote = seed(sessions)
                context = WorkspaceContext(identifiers["workspace"], "continuation-isolated-student", "isolated-acceptance")
                report["reader_preferences"] = preference_checks(sessions, context, identifiers)
                report["reading_and_exports"] = reading_checks(sessions, context, identifiers, common, literal, long_quote, export_root=restoration / "runtime")
                report["reviews"] = review_checks(sessions, context, identifiers)
            finally:
                engine.dispose()
        with shutdown_log.open("rb") as stream:
            stream.seek(offset)
            require("shutdown complete" in stream.read().decode("utf-8", errors="replace").lower(), "No fresh clean shutdown was observed for the isolated run.")
        report.update(state="passed", isolated_clean_shutdown_observed=True, completed_at=datetime.now(timezone.utc).isoformat())
    except Exception as failure:
        report.update(error_type=type(failure).__name__, message=str(failure) if type(failure) is RuntimeError else "Isolated acceptance failed; no production database was modified.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["state"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
