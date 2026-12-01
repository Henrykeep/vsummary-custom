from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
from math import isfinite
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import and_, delete, select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import aliased, defer

from backend.core.citations import CitationReference
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.models import Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import _job_payload_matches, _public_question, _record_times
from backend.video_summary.infrastructure.persistence.review_models import LearningReviewItem
from backend.video_summary.practice.review_contracts import ReviewVersionConflict, verify_expected_review_scope
from backend.video_summary.practice.reviews import bind_review_answers, describe_review_question, index_review_questions, review_question_is_readable, review_retention_eligible, review_schedule_active


def _utc(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _public_review_question(question):
    return _public_question(question) if review_question_is_readable(question) else None


def _public_review_citations(citations, *, series_id, video_id):
    if not isinstance(citations, list) or not citations:
        return []
    try:
        references = [CitationReference.model_validate(citation) for citation in citations]
    except (ValidationError, TypeError):
        return []
    for reference in references:
        if not reference.slots:
            return []
        for slot in reference.slots:
            if (slot.target_type != "video" or slot.series_id != series_id or slot.video_id != video_id
                    or not isinstance(slot.text, str) or not slot.text.strip()
                    or slot.start_seconds is None or slot.end_seconds is None
                    or not isfinite(slot.start_seconds) or not isfinite(slot.end_seconds)
                    or slot.start_seconds < 0 or slot.end_seconds < slot.start_seconds):
                return []
    return [reference.model_dump(mode="json") for reference in references]


class SqlReviewRepository:
    def __init__(self, sessions, *, workspace_id, practice_repository):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.practice = practice_repository

    @contextmanager
    def _transaction(self):
        try:
            with self.sessions.begin() as session:
                yield session
        except OperationalError as error:
            arguments = getattr(error.orig, "args", ())
            if arguments and arguments[0] in {3572, 1205, 1213}:
                raise ControlPlaneConflictError("学习记录正在更新，请重新读取最新记录后再安排复习。") from error
            raise

    def _rows(self, session, context, *, set_id=None):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到复习记录。")
        generation_job, attempt_job = aliased(Job), aliased(Job)
        latest = select(PracticeAttempt.id).where(PracticeAttempt.set_id == PracticeSet.id,
            PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id).order_by(
                PracticeAttempt.job_id.desc(), PracticeAttempt.created_at.desc(), PracticeAttempt.id.desc()).limit(1).correlate(PracticeSet).scalar_subquery()
        query = (select(PracticeSet, Video, Series, PracticeAttempt, generation_job, attempt_job)
            .join(Video, Video.id == PracticeSet.video_id).join(Series, Series.id == Video.series_id)
            .join(Workspace, Workspace.id == Series.workspace_id)
            .join(generation_job, and_(generation_job.id == PracticeSet.job_id,
                generation_job.workspace_id == context.workspace_id, generation_job.actor_id == context.actor_id,
                generation_job.resource_id == Video.id, generation_job.resource_type == "video",
                generation_job.operation == "generate_video_practice"))
            .outerjoin(PracticeAttempt, PracticeAttempt.id == latest)
            .outerjoin(attempt_job, and_(attempt_job.id == PracticeAttempt.job_id,
                attempt_job.workspace_id == context.workspace_id, attempt_job.actor_id == context.actor_id,
                attempt_job.resource_id == Video.id, attempt_job.resource_type == "video",
                attempt_job.operation == "grade_video_practice"))
            .where(PracticeSet.workspace_id == context.workspace_id, PracticeSet.actor_id == context.actor_id,
                PracticeSet.deleted_at.is_(None), Video.deleted_at.is_(None), Series.deleted_at.is_(None),
                PracticeSet.series_id == Series.id, Series.workspace_id == context.workspace_id,
                Series.import_published.is_(True), Workspace.deleted_at.is_(None),
                generation_job.status == "succeeded")
            .options(defer(PracticeSet.source_snapshot)))
        if set_id is not None:
            query = query.where(PracticeSet.id == str(set_id))
        return session.execute(query).all()

    @staticmethod
    def _evidence(practice, video, question, attempt, attempt_job):
        result = attempt.result if attempt is not None and attempt_job is not None and attempt_job.status == "succeeded" else None
        answers = bind_review_answers(practice.questions, attempt.answers, result) if attempt is not None and result is not None else None
        answer = answers.get(question.get("id")) if answers is not None else None
        stale = practice.source_version != video.content_version
        evidence = describe_review_question(question, answer, stale=stale,
            attempt_status=attempt_job.status if attempt_job is not None else None,
            grading_version=result.get("grading_version") if isinstance(result, dict) else None,
            source_version=practice.source_version)
        citations = _public_review_citations(answer.get("citations"), series_id=practice.series_id,
            video_id=video.id) if answer is not None else []
        if (not stale and (_public_review_question(question) is None
                or attempt_job is not None and attempt_job.status == "succeeded"
                    and (answers is None or evidence["assessment_status"] in {"weak", "consolidated"} and not citations))):
            evidence.update(assessment_status="needs_review", weak_points=[], score=None)
        evidence["retention_eligible"] = review_retention_eligible(question, answer, evidence,
            grading_version=result.get("grading_version") if isinstance(result, dict) else None,
            source_version=practice.source_version)
        return evidence, citations

    def list_items(self, context, *, view="queue", series_id=None, set_id=None, due="all", offset=0, limit=30, now=None):
        now = _utc(now or datetime.now(timezone.utc))
        if view not in {"queue", "weak", "retention"} or due not in {"all", "due", "upcoming"} or offset < 0 or not 1 <= limit <= 100:
            raise ValueError("复习筛选或分页参数无效。")
        with self.sessions() as session:
            rows = self._rows(session, context, set_id=set_id)
            queued = {(item.set_id, item.question_id): item for item in session.scalars(select(LearningReviewItem).where(
                LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id))}
            items, courses = [], {}
            for practice, video, series, attempt, generation_job, attempt_job in rows:
                if not _job_payload_matches(generation_job, series.id, video.id, practice.id):
                    continue
                courses[series.id] = {"id": series.id, "title": series.title}
                if series_id is not None and series.id != series_id:
                    continue
                attempt_valid = attempt is not None and attempt_job is not None and _job_payload_matches(
                    attempt_job, series.id, video.id, practice.id, attempt.id)
                for question in index_review_questions(practice.questions).values():
                    public_question = _public_review_question(question)
                    if public_question is None:
                        continue
                    saved = queued.get((practice.id, question["id"]))
                    evidence, citations = self._evidence(practice, video, question,
                        attempt if attempt_valid else None, attempt_job if attempt_valid else None)
                    if (view == "queue" and saved is None
                            or view == "weak" and evidence["assessment_status"] != "weak"
                            or view == "retention" and not evidence["retention_eligible"]
                                and (saved is None or saved.purpose != "retention")):
                        continue
                    scheduled = _utc(saved.due_at) if saved is not None else None
                    purpose = saved.purpose if saved is not None else "retention" if view == "retention" else "remediation"
                    active = saved is not None and review_schedule_active(purpose, evidence,
                        source_version=saved.source_version, practice_source_version=practice.source_version,
                        origin_attempt_id=saved.origin_attempt_id, latest_attempt_id=attempt.id if attempt_valid else None)
                    is_due = active and scheduled is not None and scheduled <= now
                    if due == "due" and not is_due or due == "upcoming" and not (active and scheduled is not None and scheduled > now):
                        continue
                    items.append({"id": saved.id if saved else None, "key": f"{practice.id}:{question['id']}",
                        "version": saved.row_version if saved else None, "queued": saved is not None,
                        "due_at": scheduled.isoformat() if scheduled else None, "is_due": is_due,
                        "purpose": purpose, "schedule_active": active,
                        "set_id": practice.id, "set_title": practice.title, "question_id": question["id"],
                        "series_id": series.id, "series_title": series.title, "video_id": video.id, "video_title": video.title,
                        "source_version": practice.source_version, "schedule_source_version": saved.source_version if saved else None,
                        "question": public_question,
                        "attempt_id": attempt.id if attempt_valid else None,
                        "submission_started_at": _record_times(attempt)["submission_started_at"] if attempt_valid else None,
                        "origin_attempt_id": saved.origin_attempt_id if saved else None,
                        "citations": citations, **evidence})
            items.sort(key=lambda item: (item["due_at"] or "9999", item["series_title"], item["video_title"], item["key"]))
            total = len(items)
            return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "items": items[offset:offset + limit], "total": total, "offset": offset, "limit": limit,
                "has_more": offset + limit < total, "courses": sorted(courses.values(), key=lambda course: (course["title"], course["id"]))}

    @staticmethod
    def _schedule_result(context, item, practice, evidence, latest_attempt_id):
        return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
            "id": item.id, "set_id": item.set_id, "question_id": item.question_id,
            "due_at": _utc(item.due_at).isoformat(), "version": item.row_version,
            "purpose": item.purpose, "origin_attempt_id": item.origin_attempt_id, "source_version": item.source_version,
            "schedule_active": review_schedule_active(item.purpose, evidence, source_version=item.source_version,
                practice_source_version=practice.source_version, origin_attempt_id=item.origin_attempt_id,
                latest_attempt_id=latest_attempt_id)}

    def _locked_practice(self, session, context, set_id):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到练习。")
        locator = session.execute(select(PracticeSet.series_id, PracticeSet.video_id).where(PracticeSet.id == set_id,
            PracticeSet.workspace_id == context.workspace_id, PracticeSet.actor_id == context.actor_id,
            PracticeSet.deleted_at.is_(None))).one_or_none()
        if locator is None:
            raise LookupError("未找到练习。")
        video = self.practice._video(session, locator.series_id, locator.video_id, lock=True)
        practice = session.scalar(select(PracticeSet).where(PracticeSet.id == set_id,
            PracticeSet.workspace_id == context.workspace_id, PracticeSet.actor_id == context.actor_id,
            PracticeSet.series_id == locator.series_id, PracticeSet.video_id == locator.video_id,
            PracticeSet.deleted_at.is_(None)).options(defer(PracticeSet.source_snapshot))
            .with_for_update().execution_options(populate_existing=True))
        if practice is None:
            raise LookupError("未找到练习。")
        return practice, video

    @staticmethod
    def _current_job(session, context, practice, job_id, operation, *, attempt_id=None):
        job = session.scalar(select(Job).where(Job.id == job_id, Job.workspace_id == context.workspace_id,
            Job.actor_id == context.actor_id, Job.resource_type == "video", Job.resource_id == practice.video_id,
            Job.operation == operation, Job.status == "succeeded").with_for_update(nowait=True)
            .execution_options(populate_existing=True))
        return job if job is not None and _job_payload_matches(job, practice.series_id,
            practice.video_id, practice.id, attempt_id) else None

    def _current_evidence(self, session, context, practice, video, question_id):
        latest = session.scalar(select(PracticeAttempt).where(PracticeAttempt.set_id == practice.id,
            PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id)
            .order_by(PracticeAttempt.job_id.desc(), PracticeAttempt.created_at.desc(), PracticeAttempt.id.desc())
            .limit(1).with_for_update().execution_options(populate_existing=True))
        generation = self._current_job(session, context, practice, practice.job_id, "generate_video_practice")
        attempt_job = self._current_job(session, context, practice, latest.job_id, "grade_video_practice",
            attempt_id=latest.id) if latest is not None and generation is not None else None
        question = index_review_questions(practice.questions).get(question_id, {})
        evidence, _citations = self._evidence(practice, video, question, latest if attempt_job is not None else None, attempt_job)
        return evidence, latest.id if latest is not None and attempt_job is not None else None

    def _eligible(self, session, context, practice, evidence, latest_attempt_id, *, purpose, attempt_id, question_id):
        if str(attempt_id) != latest_attempt_id:
            raise ControlPlaneConflictError("作答记录已经变化或尚未可靠评阅，请重新读取最新反馈后安排复习。")
        if purpose == "retention":
            if not evidence["retention_eligible"]:
                raise ControlPlaneConflictError("自愿保持只支持最新可靠完整作答；待复核、未完成或旧来源不能代替掌握证据。")
        else:
            if evidence["assessment_status"] != "weak":
                raise ControlPlaneConflictError("未作答、待复核或已经巩固的题目不能当作可信薄弱点。")
            self.practice.review_focus(session, context, practice, str(attempt_id), question_ids=[str(question_id)])

    def add(self, context, request):
        verify_expected_review_scope(context, request.expected_workspace_id, request.expected_actor_id)
        try:
            with self._transaction() as session:
                practice, video = self._locked_practice(session, context, str(request.set_id))
                if str(request.question_id) not in index_review_questions(practice.questions):
                    raise LookupError("所选题目不属于这份练习。")
                saved = session.scalar(select(LearningReviewItem).where(LearningReviewItem.workspace_id == context.workspace_id,
                    LearningReviewItem.actor_id == context.actor_id, LearningReviewItem.set_id == practice.id,
                    LearningReviewItem.question_id == str(request.question_id)).with_for_update().execution_options(populate_existing=True))
                evidence, latest_attempt_id = self._current_evidence(session, context, practice, video, str(request.question_id))
                if saved is not None:
                    if saved.purpose != request.purpose or saved.origin_attempt_id != str(request.attempt_id):
                        raise ReviewVersionConflict("这道题已有其他目的或作答基线的安排，请明确比较后更新。",
                            current=self._schedule_result(context, saved, practice, evidence, latest_attempt_id))
                    return self._schedule_result(context, saved, practice, evidence, latest_attempt_id)
                self._eligible(session, context, practice, evidence, latest_attempt_id, purpose=request.purpose,
                    attempt_id=request.attempt_id, question_id=request.question_id)
                saved = LearningReviewItem(id=str(uuid4()), workspace_id=context.workspace_id, actor_id=context.actor_id,
                    set_id=practice.id, question_id=str(request.question_id), origin_attempt_id=str(request.attempt_id),
                    source_version=practice.source_version, purpose=request.purpose,
                    due_at=_utc(request.due_at or datetime.now(timezone.utc)), row_version=1)
                session.add(saved)
                session.flush()
                session.refresh(saved)
                return self._schedule_result(context, saved, practice, evidence, latest_attempt_id)
        except IntegrityError as error:
            raise ControlPlaneConflictError("另一窗口已安排这道题，请重新读取复习队列。") from error

    def _owned(self, session, context, review_id):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到复习记录。")
        set_id = session.scalar(select(LearningReviewItem.set_id).where(LearningReviewItem.id == review_id,
            LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id))
        if set_id is None:
            raise LookupError("未找到复习记录。")
        practice, video = self._locked_practice(session, context, set_id)
        item = session.scalar(select(LearningReviewItem).where(LearningReviewItem.id == review_id,
            LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id,
            LearningReviewItem.set_id == practice.id).with_for_update().execution_options(populate_existing=True))
        if item is None:
            raise LookupError("未找到复习记录。")
        return item, practice, video

    def schedule(self, context, review_id, request):
        verify_expected_review_scope(context, request.expected_workspace_id, request.expected_actor_id)
        with self._transaction() as session:
            item, practice, video = self._owned(session, context, review_id)
            evidence, latest_attempt_id = self._current_evidence(session, context, practice, video, item.question_id)
            if item.row_version != request.expected_version:
                raise ReviewVersionConflict("复习安排已被另一窗口修改，请比较当前保存值后再安排。",
                    current=self._schedule_result(context, item, practice, evidence, latest_attempt_id))
            values = {"due_at": _utc(request.due_at), "row_version": LearningReviewItem.row_version + 1}
            if request.purpose is not None:
                self._eligible(session, context, practice, evidence, latest_attempt_id, purpose=request.purpose,
                    attempt_id=request.attempt_id, question_id=item.question_id)
                values.update(purpose=request.purpose, origin_attempt_id=str(request.attempt_id), source_version=practice.source_version)
            changed = session.execute(update(LearningReviewItem).where(LearningReviewItem.id == item.id,
                LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id,
                LearningReviewItem.row_version == request.expected_version).values(**values).execution_options(synchronize_session=False))
            if changed.rowcount != 1:
                session.refresh(item, with_for_update=True)
                raise ReviewVersionConflict("复习安排已被另一窗口修改，请比较当前保存值后再安排。",
                    current=self._schedule_result(context, item, practice, evidence, latest_attempt_id))
            session.refresh(item)
            return self._schedule_result(context, item, practice, evidence, latest_attempt_id)

    def remove(self, context, review_id, *, expected_version):
        with self._transaction() as session:
            item, practice, video = self._owned(session, context, review_id)
            removed = session.execute(delete(LearningReviewItem).where(LearningReviewItem.id == item.id,
                LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id,
                LearningReviewItem.row_version == expected_version))
            if removed.rowcount != 1:
                session.refresh(item, with_for_update=True)
                evidence, latest_attempt_id = self._current_evidence(session, context, practice, video, item.question_id)
                raise ReviewVersionConflict("复习安排已被另一窗口修改，请比较当前保存值后再移除。",
                    current=self._schedule_result(context, item, practice, evidence, latest_attempt_id))
