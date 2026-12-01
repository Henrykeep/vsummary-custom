from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import and_, select
from sqlalchemy.orm import defer, load_only

from backend.video_summary.infrastructure.persistence.models import Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.learning_progress_models import LearningProgress
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue
from backend.video_summary.infrastructure.persistence.practice_repository import _job_payload_matches, _variant_focus_ids
from backend.video_summary.learning_evidence.cursor import EvidenceCursorPosition, get_process_evidence_cursor_codec
from backend.video_summary.learning_evidence.timeline import build_timeline


def _utc(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _key(target):
    return (_utc(datetime.fromisoformat(target["first_seen_at"])), target["target_id"])


class SqlLearningEvidenceRepository:
    """Read-only aggregation over rows that already exist; it never repairs or generates evidence."""

    def __init__(self, sessions, *, workspace_id, cursor=None):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.cursor = cursor if cursor is not None else get_process_evidence_cursor_codec()

    def timeline(self, context, query):
        query.verify_scope(context)
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到学习证据。")
        filters = query.cursor_filters()
        page = self.cursor.decode(query.cursor, context=context, filters=filters) if query.cursor is not None else None
        with self.sessions() as session:
            rows = session.execute(select(PracticeSet, Video, Series, Job)
                .join(Video, Video.id == PracticeSet.video_id)
                .join(Series, and_(Series.id == Video.series_id, Series.workspace_id == context.workspace_id))
                .join(Workspace, Workspace.id == Series.workspace_id)
                .join(Job, and_(Job.id == PracticeSet.job_id, Job.workspace_id == context.workspace_id,
                    Job.actor_id == context.actor_id, Job.resource_type == "video", Job.resource_id == Video.id,
                    Job.operation == "generate_video_practice", Job.status == "succeeded"))
                .where(PracticeSet.workspace_id == context.workspace_id, PracticeSet.actor_id == context.actor_id,
                    PracticeSet.deleted_at.is_(None), Video.deleted_at.is_(None), Series.deleted_at.is_(None),
                    Workspace.deleted_at.is_(None), Series.import_published.is_(True),
                    PracticeSet.series_id == Series.id)
                .options(defer(PracticeSet.source_snapshot),
                    load_only(PracticeSet.id, PracticeSet.series_id, PracticeSet.video_id, PracticeSet.job_id,
                        PracticeSet.title, PracticeSet.source_version, PracticeSet.options, PracticeSet.questions,
                        PracticeSet.created_at, PracticeSet.workspace_id, PracticeSet.actor_id),
                    load_only(Video.id, Video.title, Video.content_version, Video.series_id),
                    load_only(Series.id, Series.title), load_only(Job.id, Job.status, Job.request_payload))
            ).all()

            practices, video_versions, set_ids = [], {}, set()
            for practice, video, series, job in rows:
                if query.series_id is not None and series.id != query.series_id:
                    continue
                if not _job_payload_matches(job, series.id, video.id, practice.id):
                    continue
                origin = practice.options.get("variant_origin") if isinstance(practice.options, dict) else None
                if _variant_focus_ids(origin, practice.source_version) == ():
                    origin = None
                practices.append({"set_id": practice.id, "set_title": practice.title,
                    "series_id": series.id, "series_title": series.title,
                    "video_id": video.id, "video_title": video.title,
                    "set_created_at": practice.created_at, "source_version": practice.source_version,
                    "current_source_version": video.content_version, "questions": practice.questions,
                    "variant_origin": origin})
                video_versions[video.id] = video.content_version
                set_ids.add(practice.id)

            attempts = self._attempts(session, context, set_ids, practices)
            for practice in practices:
                practice["attempts"] = attempts.get(practice["set_id"], [])

            issues = self._issues(session, context, set_ids)
            marks = self._reading_marks(session, context, set(video_versions))
            progress = self._learning_progress(session, context, video_versions)

        targets = build_timeline(practices=practices, reading_marks=marks, progress=progress, issues=issues)
        if query.state != "all":
            targets = [target for target in targets if target["states"][query.state]]
        if query.created_from is not None:
            targets = [target for target in targets if _key(target)[0] >= query.created_from]
        if query.created_to is not None:
            targets = [target for target in targets if _key(target)[0] < query.created_to]
        targets.sort(key=_key, reverse=True)
        if page is not None:
            fence = (_utc(page.fence.first_seen_at), page.fence.target_id)
            last = (_utc(page.last.first_seen_at), page.last.target_id)
            targets = [target for target in targets if _key(target) <= fence and _key(target) < last]
        has_more = len(targets) > query.limit
        returned = targets[:query.limit]
        next_cursor = None
        if has_more and returned:
            fence = page.fence if page is not None else EvidenceCursorPosition(_key(returned[0])[0], returned[0]["target_id"])
            next_cursor = self.cursor.encode(context=context, filters=filters, fence=fence,
                last=EvidenceCursorPosition(_key(returned[-1])[0], returned[-1]["target_id"]))
        return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
            "items": returned, "limit": query.limit, "has_more": has_more, "next_cursor": next_cursor}

    @staticmethod
    def _attempts(session, context, set_ids, practices):
        if not set_ids:
            return {}
        by_set = {practice["set_id"]: practice for practice in practices}
        rows = session.execute(select(PracticeAttempt, Job)
            .join(Job, and_(Job.id == PracticeAttempt.job_id, Job.workspace_id == context.workspace_id,
                Job.actor_id == context.actor_id, Job.resource_type == "video",
                Job.operation == "grade_video_practice", Job.status == "succeeded"))
            .where(PracticeAttempt.workspace_id == context.workspace_id,
                PracticeAttempt.actor_id == context.actor_id, PracticeAttempt.set_id.in_(set_ids))
            .options(load_only(PracticeAttempt.id, PracticeAttempt.set_id, PracticeAttempt.job_id,
                    PracticeAttempt.answers, PracticeAttempt.result, PracticeAttempt.created_at),
                load_only(Job.id, Job.status, Job.request_payload, Job.resource_id))
        ).all()
        result = {}
        for attempt, job in rows:
            practice = by_set.get(attempt.set_id)
            if (practice is None or job.resource_id != practice["video_id"]
                    or not _job_payload_matches(job, practice["series_id"], practice["video_id"],
                        attempt.set_id, attempt.id)):
                continue
            result.setdefault(attempt.set_id, []).append({"id": attempt.id, "job_id": attempt.job_id,
                "created_at": attempt.created_at, "answers": attempt.answers, "result": attempt.result})
        for items in result.values():
            items.sort(key=lambda item: (_utc(item["created_at"]) or datetime.min.replace(tzinfo=timezone.utc), item["id"]))
        return result

    @staticmethod
    def _issues(session, context, set_ids):
        if not set_ids:
            return []
        rows = session.scalars(select(PracticeIssue).where(PracticeIssue.workspace_id == context.workspace_id,
            PracticeIssue.actor_id == context.actor_id, PracticeIssue.set_id.in_(set_ids),
            PracticeIssue.state == "pending").options(load_only(PracticeIssue.id, PracticeIssue.set_id,
                PracticeIssue.question_id, PracticeIssue.attempt_id, PracticeIssue.target, PracticeIssue.state,
                PracticeIssue.source_version, PracticeIssue.created_at))
        ).all()
        return [{"id": row.id, "set_id": row.set_id, "question_id": row.question_id, "attempt_id": row.attempt_id,
            "target": row.target, "state": row.state, "source_version": row.source_version,
            "created_at": _utc(row.created_at)} for row in rows]

    @staticmethod
    def _reading_marks(session, context, video_ids):
        if not video_ids:
            return []
        rows = session.scalars(select(ReadingMark).where(ReadingMark.workspace_id == context.workspace_id,
            ReadingMark.actor_id == context.actor_id, ReadingMark.video_id.in_(video_ids),
            ReadingMark.deleted_at.is_(None)).options(load_only(ReadingMark.id, ReadingMark.video_id,
                ReadingMark.kind, ReadingMark.title, ReadingMark.quote, ReadingMark.reference, ReadingMark.created_at))
        ).all()
        marks = []
        for row in rows:
            reference = row.reference if isinstance(row.reference, dict) else {}
            start, end = reference.get("start_seconds"), reference.get("end_seconds")
            marks.append({"id": row.id, "video_id": row.video_id, "kind": row.kind, "title": row.title,
                "quote": row.quote, "start_seconds": start if type(start) in (int, float) else None,
                "end_seconds": end if type(end) in (int, float) else None,
                "source_kind": reference.get("source_kind"), "source_version": reference.get("source_version"),
                "created_at": _utc(row.created_at)})
        return marks

    @staticmethod
    def _learning_progress(session, context, video_versions):
        if not video_versions:
            return []
        rows = session.scalars(select(LearningProgress).where(
            LearningProgress.workspace_id == context.workspace_id, LearningProgress.actor_id == context.actor_id,
            LearningProgress.video_id.in_(video_versions)).options(load_only(LearningProgress.video_id,
                LearningProgress.position_seconds, LearningProgress.completed, LearningProgress.last_studied_at,
                LearningProgress.source_version))
        ).all()
        return [{"video_id": row.video_id, "position_seconds": row.position_seconds, "completed": row.completed,
            "last_studied_at": _utc(row.last_studied_at), "source_version": row.source_version,
            "current_source_version": video_versions[row.video_id]} for row in rows]
