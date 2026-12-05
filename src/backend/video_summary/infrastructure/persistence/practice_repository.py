from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
from uuid import uuid4

from sqlalchemy import and_, delete, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import defer, load_only

from backend.core.errors import UserVisibleError
from backend.core.ids import ulid_created_at
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.execution_context import observe_video_version, require_execution_lease
from backend.video_summary.infrastructure.persistence.models import Job, Series, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue
from backend.video_summary.infrastructure.persistence.practice_submission import submit_practice_transaction
from backend.video_summary.infrastructure.persistence.review_models import LearningReviewItem
from backend.video_summary.practice.contracts import PRACTICE_QUESTION_TYPE_ORDER, PracticeVariantRequest
from backend.video_summary.practice.service import normalize_practice_answer


ACTIVE = {"queued", "running", "retrying", "cancelling", "waiting_children"}


def _request_hash(payload):
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def _record_times(item):
    started = ulid_created_at(item.job_id)
    return {"created_at": item.created_at.isoformat(),
        "submission_started_at": started.isoformat() if started is not None else None,
        "submission_time_source": "job_id" if started is not None else None}


def _envelope(job, *, set_id, attempt_id=None):
    result = {"job_id": job.id, "status": job.status, "set_id": set_id,
              "status_url": f"/api/jobs/{job.id}", "events_url": f"/api/jobs/{job.id}/events"}
    if attempt_id is not None:
        result["attempt_id"] = attempt_id
    return result


def _variant_focus_ids(origin, source_version):
    if (not isinstance(origin, dict) or type(origin.get("source_version")) is not int
            or origin["source_version"] != source_version):
        return ()
    points = origin.get("points")
    if not isinstance(points, list) or not 1 <= len(points) <= 3:
        return ()
    identifiers = []
    for point in points:
        if (not isinstance(point, dict)
                or any(not isinstance(point.get(key), str) or not point[key].strip()
                    for key in ("focus_id", "question_id", "point_id"))
                or point["focus_id"] != f"{point['question_id']}:{point['point_id']}"
                or len(point["focus_id"]) > 64):
            return ()
        identifiers.append(point["focus_id"])
    return tuple(identifiers) if len(set(identifiers)) == len(identifiers) else ()


def _public_question(question, *, variant_focus_ids=()):
    result = {key: question[key] for key in ("id", "prompt", "learning_objective", "max_score")}
    result["type"] = question.get("type", "short_answer")
    if result["type"] in {"single_choice", "multiple_choice"}:
        result["options"] = [{"id": option["id"], "text": option["text"]} for option in question["options"]]
    variant = question.get("variant")
    if isinstance(variant, dict):
        identifiers, scenario = variant.get("focus_ids"), variant.get("scenario")
        # Only publish neutral links already allowed by this set's saved origin.
        if (isinstance(identifiers, list) and 1 <= len(identifiers) <= 3
                and all(isinstance(identifier, str) and identifier in variant_focus_ids for identifier in identifiers)
                and len(set(identifiers)) == len(identifiers)
                and isinstance(scenario, str) and 5 <= len(scenario) <= 1500
                and scenario in question["prompt"]):
            result["variant"] = {"focus_ids": list(identifiers), "scenario": scenario}
    return result


def _read_job_join(record, context, video_id, operation):
    return and_(Job.id == record.job_id, Job.workspace_id == context.workspace_id,
        Job.actor_id == context.actor_id, Job.resource_type == "video",
        Job.resource_id == video_id, Job.operation == operation)


def _job_payload_matches(job, series_id, video_id, set_id, attempt_id=None):
    payload = job.request_payload
    return (isinstance(payload, dict) and payload.get("series_id") == series_id
        and payload.get("video_id") == video_id and payload.get("set_id") == set_id
        and (attempt_id is None or payload.get("attempt_id") == attempt_id))


class SqlPracticeRepository:
    """Own both private practice rows and job submission within one SQL transaction."""

    def __init__(self, sessions, *, workspace_id, job_repository):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.jobs = job_repository

    def _video(self, session, series_id, video_id, *, lock=False):
        if lock:
            workspace = session.scalar(select(Workspace).where(Workspace.id == self.workspace_id,
                Workspace.deleted_at.is_(None)).with_for_update(read=True).execution_options(populate_existing=True))
            if workspace is None:
                raise LookupError("未找到视频。")
            series = session.scalar(select(Series).where(Series.id == series_id,
                Series.workspace_id == self.workspace_id, Series.deleted_at.is_(None),
                Series.import_published.is_(True)).with_for_update().execution_options(populate_existing=True))
            if series is None:
                raise LookupError("未找到视频。")
            query = select(Video).where(Video.id == video_id, Video.series_id == series_id,
                Video.deleted_at.is_(None)).with_for_update().execution_options(populate_existing=True)
        else:
            query = select(Video).join(Series, Series.id == Video.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(
                Video.id == video_id, Video.series_id == series_id, Series.workspace_id == self.workspace_id,
                Video.deleted_at.is_(None), Series.deleted_at.is_(None), Workspace.deleted_at.is_(None),
                Series.import_published.is_(True),
            )
        video = session.scalar(query)
        if video is None:
            raise LookupError("未找到视频。")
        return video

    def _owned_set(self, session, context, series_id, video_id, set_id, *, lock=False):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到练习。")
        self._video(session, series_id, video_id)
        query = select(PracticeSet).where(
            PracticeSet.id == set_id, PracticeSet.workspace_id == context.workspace_id,
            PracticeSet.actor_id == context.actor_id, PracticeSet.series_id == series_id,
            PracticeSet.video_id == video_id, PracticeSet.deleted_at.is_(None),
        ).options(defer(PracticeSet.source_snapshot))
        item = session.scalar(query.with_for_update().execution_options(populate_existing=True) if lock else query)
        if item is None:
            raise LookupError("未找到练习。")
        return item

    def _source(self, session, video, options):
        transcript = session.get(Transcript, video.id)
        if transcript is None:
            raise UserVisibleError("practice_transcript_required", "请先获取视频字幕，再生成学习检验。")
        start = options.get("start_seconds") or 0
        end = options.get("end_seconds")
        duration = (transcript.duration_ms or video.duration_ms or 0) / 1000
        if duration and (start >= duration or (end is not None and end > duration + 0.001)):
            raise ValueError("所选时间范围超出视频时长。")
        query = select(TranscriptSegment).where(TranscriptSegment.video_id == video.id,
            TranscriptSegment.content_version == transcript.content_version,
            TranscriptSegment.end_ms > round(start * 1000))
        if end is not None:
            query = query.where(TranscriptSegment.start_ms < round(end * 1000))
        rows = session.scalars(query.order_by(TranscriptSegment.ordinal)).all()
        segments = [{"id": row.id, "start_seconds": row.start_ms / 1000,
                     "end_seconds": row.end_ms / 1000, "text": row.text} for row in rows if row.text.strip()]
        if not segments or sum(len(segment["text"].strip()) for segment in segments) < 30:
            raise UserVisibleError("practice_source_too_short", "所选范围的字幕不足以生成可靠练习，请扩大范围或检查字幕。")
        return {"title": video.title, "series_id": video.series_id, "video_id": video.id,
                "source_version": video.content_version, "transcript_version": transcript.content_version,
                "segments": segments, "range_includes_boundary_segments": True}

    def submit_generation(self, context, series_id, video_id, request):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到视频。")
        variant = isinstance(request, PracticeVariantRequest)
        options = request.model_dump(mode="json", exclude={"request_id", "origin_set_id", "origin_attempt_id", "focus_points"})
        if options.get("question_types") is None:
            options.pop("question_types", None)
        if variant:
            options["variant_request"] = request.model_dump(mode="json", include={"origin_set_id", "origin_attempt_id", "focus_points"})
        fingerprint = _request_hash({"series_id": series_id, "video_id": video_id, **options})
        with self.sessions() as session:
            self._video(session, series_id, video_id)
            existing = self._generation_receipt(session, context, video_id, request.request_id, fingerprint)
            if existing is not None:
                return existing
        def find_receipt(session):
            self._video(session, series_id, video_id)
            return self._generation_receipt(session, context, video_id, request.request_id, fingerprint)

        def write(session, submit_job):
            video = self._video(session, series_id, video_id, lock=True)
            existing = self._generation_receipt(session, context, video_id, request.request_id, fingerprint)
            if existing is not None:
                return existing
            self._ensure_no_active(session, video_id, "generate_video_practice")
            saved_options = deepcopy(options)
            if variant:
                origin = self._owned_set(session, context, series_id, video_id, str(request.origin_set_id), lock=True)
                question_ids = list(dict.fromkeys(str(point.question_id) for point in request.focus_points))
                available = self.review_focus(session, context, origin, str(request.origin_attempt_id), question_ids=question_ids)
                by_id = {point["focus_id"]: point for point in available}
                requested = [f"{point.question_id}:{point.point_id}" for point in request.focus_points]
                if not set(requested) <= set(by_id):
                    raise ControlPlaneConflictError("所选评分点不是当前可核验的薄弱点，请重新查看作答反馈。")
                original_questions = {question["id"]: question for question in origin.questions}
                saved_options["variant_origin"] = {"set_id": origin.id, "attempt_id": str(request.origin_attempt_id),
                    "title": origin.title, "source_version": origin.source_version,
                    "points": [{**by_id[identifier], "original_prompt": original_questions[by_id[identifier]["question_id"]]["prompt"]}
                        for identifier in requested]}
                snapshot = deepcopy(origin.source_snapshot)
                if not snapshot.get("segments"):
                    raise ControlPlaneConflictError("原题完整来源已不可用，不能只用摘录生成变式题。")
            else:
                snapshot = self._source(session, video, options)
            set_id = str(uuid4())
            job = submit_job(workspace_id=self.workspace_id, resource_type="video", resource_id=video_id,
                operation="generate_video_practice", request_payload={"series_id": series_id, "video_id": video_id, "set_id": set_id},
                active_key=f"video:{video_id}:generate_video_practice", idempotency_scope_id=None, idempotency_key=None)
            session.add(PracticeSet(id=set_id, workspace_id=self.workspace_id, actor_id=context.actor_id,
                series_id=series_id, video_id=video_id, request_id=str(request.request_id), request_hash=fingerprint,
                job_id=job.id, title=f"{video.title[:490]} · {'薄弱点变式练习' if variant else '学习检验'}", source_version=video.content_version,
                source_snapshot=snapshot, options=saved_options, questions=[]))
            return _envelope(job, set_id=set_id)

        return submit_practice_transaction(self.sessions, self.jobs, context, video_id=video_id,
            operation="generate_video_practice", write=write, find_receipt=find_receipt,
            find_receipt_job=lambda session: self._request_job(session, context, request.request_id, kind="generate"))

    def submit_variant_generation(self, context, series_id, video_id, request):
        if not isinstance(request, PracticeVariantRequest):
            raise ValueError("变式练习必须明确选择来源作答与薄弱点。")
        return self.submit_generation(context, series_id, video_id, request)

    def review_focus(self, session, context, practice, attempt_id, *, question_ids):
        from backend.video_summary.practice.reviews import bind_review_answers, describe_review_question, index_review_questions

        video = self._video(session, practice.series_id, practice.video_id, lock=True)
        generation = self._completed_review_job(session, context, practice.job_id, practice.video_id, "generate_video_practice")
        if not _job_payload_matches(generation, practice.series_id, practice.video_id, practice.id):
            raise LookupError("练习请求与任务不匹配。")
        if practice.source_version != video.content_version:
            raise ControlPlaneConflictError("原字幕已更新，历史题目不能当作当前可信薄弱点。")
        latest = session.scalar(select(PracticeAttempt).where(PracticeAttempt.set_id == practice.id,
            PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id)
            .order_by(PracticeAttempt.job_id.desc(), PracticeAttempt.created_at.desc(), PracticeAttempt.id.desc()).limit(1)
            .with_for_update().execution_options(populate_existing=True))
        if generation.status != "succeeded" or latest is None or latest.id != attempt_id:
            raise ControlPlaneConflictError("作答记录已经变化，请重新读取最新反馈后选择薄弱点。")
        job = self._completed_review_job(session, context, latest.job_id, practice.video_id, "grade_video_practice")
        if (job.status != "succeeded" or not _job_payload_matches(job, practice.series_id, practice.video_id, practice.id, latest.id)
                or not isinstance(latest.result, dict)):
            raise ControlPlaneConflictError("作答尚未可靠评阅，不能当作可信薄弱点。")
        answers = bind_review_answers(practice.questions, latest.answers, latest.result)
        questions = index_review_questions(practice.questions)
        if answers is None or not questions:
            raise ControlPlaneConflictError("作答与评分记录无法完整核对，请先复核原始回答和题目。")
        if not set(question_ids) <= set(questions):
            raise LookupError("所选题目不属于这份练习。")
        points = []
        for question_id in question_ids:
            evidence = describe_review_question(questions[question_id], answers.get(question_id), attempt_status=job.status,
                grading_version=latest.result.get("grading_version"), source_version=practice.source_version)
            if evidence["assessment_status"] != "weak":
                raise ControlPlaneConflictError("未作答、待复核或已经巩固的题目不能当作可信薄弱点。")
            points.extend(evidence["weak_points"])
        return points

    def get_review_focus(self, context, series_id, video_id, set_id, attempt_id):
        from backend.video_summary.practice.reviews import bind_review_answers, describe_review_question, index_review_questions

        with self.sessions() as session:
            practice = self._owned_set(session, context, series_id, video_id, set_id)
            generation = self._generation_job(session, context, practice)
            latest = session.scalar(select(PracticeAttempt).where(PracticeAttempt.set_id == set_id,
                PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id)
                .order_by(PracticeAttempt.job_id.desc(), PracticeAttempt.created_at.desc(), PracticeAttempt.id.desc()).limit(1))
            if latest is None or latest.id != attempt_id:
                return {"points": [], "reason": "请切换到最新作答记录后选择当前薄弱点。",
                    "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                    "set_id": set_id, "attempt_id": attempt_id, "source_version": practice.source_version}
            job = self._receipt_job(session, context, latest.job_id, video_id, "grade_video_practice")
            stale = practice.source_version != self._video(session, series_id, video_id).content_version
            if generation.status != "succeeded" or not _job_payload_matches(job, series_id, video_id, set_id, latest.id):
                raise LookupError("作答与练习任务不匹配。")
            result = latest.result if job.status == "succeeded" and isinstance(latest.result, dict) else {}
            answers = bind_review_answers(practice.questions, latest.answers, result)
            questions = index_review_questions(practice.questions)
            if answers is None or not questions:
                return {"points": [], "reason": "作答与评分记录无法完整核对，暂不作为可信薄弱点。",
                    "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                    "set_id": set_id, "attempt_id": latest.id, "source_version": practice.source_version}
            queue = {item.question_id: item for item in session.scalars(select(LearningReviewItem).where(
                LearningReviewItem.workspace_id == context.workspace_id, LearningReviewItem.actor_id == context.actor_id,
                LearningReviewItem.set_id == set_id))}
            points = []
            for index, question in enumerate(practice.questions, 1):
                evidence = describe_review_question(question, answers.get(question["id"]), stale=stale, attempt_status=job.status,
                    grading_version=result.get("grading_version"), source_version=practice.source_version)
                saved = queue.get(question["id"])
                points.extend({**point, "question_number": index, "question_prompt": question["prompt"],
                    "queued": saved is not None, "queued_purpose": saved.purpose if saved is not None else None,
                    "queued_origin_attempt_id": saved.origin_attempt_id if saved is not None else None} for point in evidence["weak_points"])
            return {"points": points, "reason": "原字幕已更新，历史题目不作为当前薄弱点。" if stale else "",
                "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "set_id": set_id, "attempt_id": latest.id, "source_version": practice.source_version}

    @staticmethod
    def _completed_review_job(session, context, job_id, video_id, operation):
        query = select(Job).where(Job.id == job_id, Job.workspace_id == context.workspace_id,
            Job.actor_id == context.actor_id, Job.resource_type == "video", Job.resource_id == video_id,
            Job.operation == operation, Job.status == "succeeded").with_for_update(nowait=True).execution_options(populate_existing=True)
        try:
            job = session.scalar(query)
        except DBAPIError as error:
            if getattr(error.orig, "args", ()) and error.orig.args[0] in {3572, 1205, 1213}:
                raise ControlPlaneConflictError("练习记录正在另一任务中更新，请重新读取后再选择薄弱点。") from error
            raise
        if job is None:
            raise ControlPlaneConflictError("作答或出题尚未可靠完成，请先读取当前反馈。")
        return job

    def _generation_receipt(self, session, context, video_id, request_id, fingerprint):
        existing = session.scalar(select(PracticeSet).where(PracticeSet.workspace_id == context.workspace_id,
            PracticeSet.actor_id == context.actor_id, PracticeSet.request_id == str(request_id)))
        if existing is None:
            return None
        if existing.request_hash != fingerprint or existing.video_id != video_id:
            raise ControlPlaneConflictError("此请求标识已用于其他练习，请使用新的请求标识。")
        job = self._receipt_job(session, context, existing.job_id, video_id, "generate_video_practice")
        if not _job_payload_matches(job, existing.series_id, existing.video_id, existing.id):
            raise LookupError("练习请求与任务不匹配。")
        if existing.deleted_at is not None and not (
                job.status in {"failed", "cancelled"} and not existing.questions):
            raise ControlPlaneConflictError("此请求标识已用于其他练习，请使用新的请求标识。")
        return _envelope(job, set_id=existing.id)

    @staticmethod
    def _receipt_job(session, context, job_id, video_id, operation):
        job = session.get(Job, job_id)
        if (job is None or job.workspace_id != context.workspace_id or job.actor_id != context.actor_id
                or job.resource_type != "video" or job.resource_id != video_id or job.operation != operation):
            raise LookupError("未找到已提交的练习请求。")
        return job

    def _generation_job(self, session, context, practice):
        job = self._receipt_job(session, context, practice.job_id, practice.video_id, "generate_video_practice")
        if not _job_payload_matches(job, practice.series_id, practice.video_id, practice.id):
            raise LookupError("练习请求与任务不匹配。")
        return job

    def _attempt_receipt(self, session, context, video_id, set_id, request_id, fingerprint):
        existing = session.scalar(select(PracticeAttempt).where(PracticeAttempt.workspace_id == context.workspace_id,
            PracticeAttempt.actor_id == context.actor_id, PracticeAttempt.request_id == str(request_id)))
        if existing is None:
            return None
        if existing.request_hash != fingerprint or existing.set_id != set_id:
            raise ControlPlaneConflictError("此请求标识已用于其他答案，请使用新的请求标识。")
        job = self._receipt_job(session, context, existing.job_id, video_id, "grade_video_practice")
        practice = session.get(PracticeSet, set_id)
        if practice is None or not _job_payload_matches(job, practice.series_id, practice.video_id, set_id, existing.id):
            raise LookupError("作答请求与任务不匹配。")
        return _envelope(job, set_id=set_id, attempt_id=existing.id)

    def _request_job(self, session, context, request_id, *, kind):
        model = PracticeSet if kind == "generate" else PracticeAttempt
        record = session.scalar(select(model).where(model.workspace_id == context.workspace_id,
            model.actor_id == context.actor_id, model.request_id == str(request_id)))
        if record is None:
            return None
        practice = record if kind == "generate" else session.get(PracticeSet, record.set_id)
        if practice is None or practice.workspace_id != context.workspace_id or practice.actor_id != context.actor_id:
            raise LookupError("练习请求与课程记录不匹配。")
        operation = "generate_video_practice" if kind == "generate" else "grade_video_practice"
        job = self._receipt_job(session, context, record.job_id, practice.video_id, operation)
        if not _job_payload_matches(job, practice.series_id, practice.video_id, practice.id, record.id if kind == "grade" else None):
            raise LookupError("练习请求与任务不匹配。")
        return job

    @staticmethod
    def _normalized_answers(practice, request):
        answers = [answer.model_dump(mode="json") for answer in request.answers]
        answers.sort(key=lambda answer: answer["question_id"])
        questions = {question["id"]: question for question in practice.questions}
        if {answer["question_id"] for answer in answers} != set(questions):
            raise ValueError("请为本组全部题目提交答案，不能包含其他题号。")
        for answer in answers:
            answer["answer"] = normalize_practice_answer(questions[answer["question_id"]], answer["answer"])
        return answers

    def _ensure_no_active(self, session, video_id, operation):
        active = session.scalar(select(Job.id).where(Job.workspace_id == self.workspace_id,
            Job.resource_id == video_id, Job.operation == operation, Job.status.in_(ACTIVE)))
        if active is not None:
            raise ControlPlaneConflictError("该视频已有同类学习检验任务正在执行，请等待完成后再提交。")

    def submit_attempt(self, context, series_id, video_id, set_id, request):
        with self.sessions() as session:
            practice = self._owned_set(session, context, series_id, video_id, set_id)
            answers = self._normalized_answers(practice, request)
            fingerprint = _request_hash({"set_id": set_id, "answers": answers})
            existing = self._attempt_receipt(session, context, video_id, set_id, request.request_id, fingerprint)
            if existing is not None:
                return existing
        def find_receipt(session):
            self._owned_set(session, context, series_id, video_id, set_id)
            return self._attempt_receipt(session, context, video_id, set_id, request.request_id, fingerprint)

        def write(session, submit_job):
            video = self._video(session, series_id, video_id, lock=True)
            practice = self._owned_set(session, context, series_id, video_id, set_id, lock=True)
            answers = self._normalized_answers(practice, request)
            fingerprint = _request_hash({"set_id": set_id, "answers": answers})
            existing = self._attempt_receipt(session, context, video_id, set_id, request.request_id, fingerprint)
            if existing is not None:
                return existing
            if practice.source_version != video.content_version:
                raise ControlPlaneConflictError("原字幕内容已更新，旧题已停止评阅；已保留历史记录，请基于最新内容重新出题。")
            generation_job = self._generation_job(session, context, practice)
            if generation_job.status != "succeeded" or not practice.questions:
                raise ControlPlaneConflictError("练习尚未生成完成，暂时不能提交答案。")
            self._ensure_no_active(session, video_id, "grade_video_practice")
            attempt_id = str(uuid4())
            job = submit_job(workspace_id=self.workspace_id, resource_type="video", resource_id=video_id,
                operation="grade_video_practice", request_payload={"series_id": series_id, "video_id": video_id,
                    "set_id": set_id, "attempt_id": attempt_id},
                active_key=f"video:{video_id}:grade_video_practice", idempotency_scope_id=None, idempotency_key=None)
            session.add(PracticeAttempt(id=attempt_id, set_id=set_id, workspace_id=self.workspace_id,
                actor_id=context.actor_id, request_id=str(request.request_id), request_hash=fingerprint,
                job_id=job.id, answers=answers, result=None))
            return _envelope(job, set_id=set_id, attempt_id=attempt_id)

        return submit_practice_transaction(self.sessions, self.jobs, context, video_id=video_id,
            operation="grade_video_practice", write=write, find_receipt=find_receipt,
            find_receipt_job=lambda session: self._request_job(session, context, request.request_id, kind="grade"))

    def lookup_request(self, context, series_id, video_id, request_id, *, kind):
        if context.workspace_id != self.workspace_id or kind not in {"generate", "grade"}:
            raise LookupError("未找到已提交的练习请求。")
        with self.sessions() as session:
            self._video(session, series_id, video_id)
            query = select(PracticeSet).where(PracticeSet.workspace_id == context.workspace_id,
                PracticeSet.actor_id == context.actor_id, PracticeSet.series_id == series_id,
                PracticeSet.video_id == video_id)
            attempt = None
            if kind == "generate":
                practice = session.scalar(query.where(PracticeSet.request_id == str(request_id)))
                if practice is None:
                    raise LookupError("未找到已提交的练习请求。")
                job_id = practice.job_id
            else:
                attempt = session.scalar(select(PracticeAttempt).where(
                    PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id,
                    PracticeAttempt.request_id == str(request_id)))
                practice = session.scalar(query.where(PracticeSet.id == attempt.set_id,
                    PracticeSet.deleted_at.is_(None))) if attempt is not None else None
                if practice is None or attempt is None:
                    raise LookupError("未找到已提交的练习请求。")
                job_id = attempt.job_id
            operation = "generate_video_practice" if kind == "generate" else "grade_video_practice"
            job = self._receipt_job(session, context, job_id, video_id, operation)
            if not _job_payload_matches(job, series_id, video_id, practice.id, attempt.id if attempt is not None else None):
                raise LookupError("未找到已提交的练习请求。")
            if (kind == "generate" and practice.deleted_at is not None
                    and not (job.status in {"failed", "cancelled"} and not practice.questions)):
                raise LookupError("未找到已提交的练习请求。")
            return _envelope(job, set_id=practice.id, attempt_id=attempt.id if attempt is not None else None)

    def list_sets(self, context, series_id, video_id):
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到视频。")
        with self.sessions() as session:
            video = self._video(session, series_id, video_id)
            rows = session.execute(select(PracticeSet, Job).join(Job,
                _read_job_join(PracticeSet, context, video_id, "generate_video_practice")).where(PracticeSet.workspace_id == context.workspace_id,
                PracticeSet.actor_id == context.actor_id, PracticeSet.series_id == series_id,
                PracticeSet.video_id == video_id, PracticeSet.deleted_at.is_(None)).options(
                    load_only(PracticeSet.id, PracticeSet.title, PracticeSet.created_at, PracticeSet.job_id,
                        PracticeSet.source_version, PracticeSet.options, PracticeSet.questions),
                    load_only(Job.id, Job.status, Job.failure_detail, Job.request_payload),
                ).order_by(PracticeSet.job_id.desc(), PracticeSet.created_at.desc())).all()
            result = []
            active_job_id = None
            for row, job in rows:
                if not _job_payload_matches(job, series_id, video_id, row.id):
                    continue
                if job.status in {"failed", "cancelled"} and not row.questions:
                    continue
                if job.status in ACTIVE:
                    active_job_id = job.id
                result.append({"id": row.id, "title": row.title, **_record_times(row),
                    "question_count": len(row.questions) or row.options["question_count"], "source_version": row.source_version,
                    "question_types": row.options.get("question_types") or ["short_answer"],
                    "stale": row.source_version != video.content_version, "status": job.status,
                    "job_id": job.id, "error": job.failure_detail if job.status == "failed" else None,
                    "is_variant": bool(row.options.get("variant_origin"))})
            return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "sets": result, "active_job_id": active_job_id,
                "supported_question_types": list(PRACTICE_QUESTION_TYPE_ORDER), "supports_request_lookup": True}

    def get_set(self, context, series_id, video_id, set_id):
        with self.sessions() as session:
            row = self._owned_set(session, context, series_id, video_id, set_id)
            video = self._video(session, series_id, video_id)
            job = self._generation_job(session, context, row)
            if job.status in {"failed", "cancelled"} and not row.questions:
                raise LookupError("未找到练习。")
            variant_focus_ids = _variant_focus_ids(row.options.get("variant_origin"), row.source_version)
            attempts = session.execute(select(PracticeAttempt, Job).join(Job,
                _read_job_join(PracticeAttempt, context, video_id, "grade_video_practice")).where(PracticeAttempt.set_id == row.id,
                PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id).options(
                    load_only(PracticeAttempt.id, PracticeAttempt.created_at, PracticeAttempt.job_id, PracticeAttempt.result),
                    load_only(Job.id, Job.status, Job.failure_detail, Job.request_payload),
                ).order_by(PracticeAttempt.job_id.desc(), PracticeAttempt.created_at.desc())).all()
            return {"id": row.id, "title": row.title, **_record_times(row), "source_version": row.source_version,
                "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "stale": row.source_version != video.content_version, "status": job.status,
                "job_id": job.id, "difficulty": row.options["difficulty"],
                "question_types": row.options.get("question_types") or ["short_answer"],
                "variant_origin": deepcopy(row.options.get("variant_origin")),
                "error": job.failure_detail if job.status == "failed" else None,
                "questions": [_public_question(question, variant_focus_ids=variant_focus_ids)
                    for question in row.questions] if job.status == "succeeded" else [],
                "attempts": [self._attempt_summary(item, attempt_job, row.source_version != video.content_version)
                    for item, attempt_job in attempts if _job_payload_matches(attempt_job, series_id, video_id, row.id, item.id)]}

    @staticmethod
    def _attempt_summary(item, job, stale=False):
        result = item.result if job.status == "succeeded" and item.result else {}
        answers = result.get("answers")
        needs_review = bool(stale or (
            any(
                isinstance(answer, dict)
                and isinstance(answer.get("answer"), str)
                and bool(answer["answer"].strip())
                and bool(answer.get("needs_review"))
                for answer in answers
            )
            if isinstance(answers, list)
            else result.get("needs_review", False)
        ))
        return {"id": item.id, **_record_times(item), "status": job.status,
            "job_id": job.id, "score": None if stale else result.get("score"), "max_score": result.get("max_score"),
            "needs_review": needs_review,
            "error": job.failure_detail if job.status == "failed" else None}

    def get_attempt(self, context, series_id, video_id, set_id, attempt_id):
        with self.sessions() as session:
            practice = self._owned_set(session, context, series_id, video_id, set_id)
            self._generation_job(session, context, practice)
            attempt = session.scalar(select(PracticeAttempt).where(PracticeAttempt.id == attempt_id,
                PracticeAttempt.set_id == set_id, PracticeAttempt.workspace_id == context.workspace_id,
                PracticeAttempt.actor_id == context.actor_id))
            if attempt is None:
                raise LookupError("未找到作答记录。")
            job = self._receipt_job(session, context, attempt.job_id, video_id, "grade_video_practice")
            if not _job_payload_matches(job, series_id, video_id, set_id, attempt.id):
                raise LookupError("作答请求与任务不匹配。")
            stale = practice.source_version != self._video(session, series_id, video_id).content_version
            summary = self._attempt_summary(attempt, job, stale)
            result = deepcopy(attempt.result) if summary["status"] == "succeeded" and attempt.result else {}
            if stale:
                for answer in result.get("answers", []):
                    answer["needs_review"] = bool(answer.get("answer", "").strip())
                    answer["score"] = None
                    for point in answer.get("rubric_scores", []):
                        point["needs_review"] = True
                        point["earned_points"] = None
            for answer in result.get("answers", []):
                if not isinstance(answer.get("answer"), str) or not answer["answer"].strip():
                    answer.update(score=None, needs_review=False, assessment_status="unanswered")
                else:
                    answer["assessment_status"] = ("needs_review" if stale or answer.get("needs_review", False)
                        else "graded" if isinstance(answer.get("score"), (int, float)) and not isinstance(answer.get("score"), bool)
                        else "not_ready")
            return {**result, **summary, "attempt_id": attempt.id, "set_id": set_id, "stale": stale,
                "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "answers": result.get("answers", deepcopy(attempt.answers))}

    def execution_data(self, claim):
        with self.sessions() as session:
            require_execution_lease(session, self.workspace_id)
            job = session.get(Job, claim.id)
            if job is None or job.workspace_id != self.workspace_id:
                raise LookupError("未找到学习检验任务。")
            payload = job.request_payload
            practice = session.scalar(select(PracticeSet).where(PracticeSet.id == payload["set_id"],
                PracticeSet.workspace_id == self.workspace_id, PracticeSet.actor_id == job.actor_id,
                PracticeSet.video_id == claim.resource_id, PracticeSet.deleted_at.is_(None)))
            if practice is None:
                raise LookupError("未找到练习。")
            video = self._video(session, practice.series_id, practice.video_id)
            observe_video_version(video.id, video.content_version)
            data = {"set_id": practice.id, "title": practice.title, "source_version": practice.source_version,
                "stale": practice.source_version != video.content_version, "source": deepcopy(practice.source_snapshot),
                "options": deepcopy(practice.options), "questions": deepcopy(practice.questions)}
            if claim.operation == "generate_video_practice":
                if practice.job_id != job.id:
                    raise LookupError("练习与任务不匹配。")
                return data
            attempt = session.scalar(select(PracticeAttempt).where(PracticeAttempt.id == payload["attempt_id"],
                PracticeAttempt.set_id == practice.id, PracticeAttempt.actor_id == job.actor_id,
                PracticeAttempt.workspace_id == self.workspace_id, PracticeAttempt.job_id == job.id))
            if attempt is None:
                raise LookupError("未找到作答记录。")
            return {**data, "attempt_id": attempt.id, "answers": deepcopy(attempt.answers), "result": deepcopy(attempt.result)}

    def save_questions(self, claim, *, title, questions):
        with self.sessions.begin() as session:
            require_execution_lease(session, self.workspace_id)
            item = session.scalar(select(PracticeSet).where(PracticeSet.id == claim.request_payload["set_id"],
                PracticeSet.workspace_id == self.workspace_id, PracticeSet.job_id == claim.id,
                PracticeSet.deleted_at.is_(None)).with_for_update())
            if item is None:
                raise LookupError("练习已删除或任务失效。")
            if not item.questions:
                item.title = title
                item.questions = questions

    def save_result(self, claim, result):
        with self.sessions.begin() as session:
            require_execution_lease(session, self.workspace_id)
            practice = session.scalar(select(PracticeSet).where(PracticeSet.id == claim.request_payload["set_id"],
                PracticeSet.workspace_id == self.workspace_id, PracticeSet.deleted_at.is_(None)).with_for_update())
            item = session.scalar(select(PracticeAttempt).where(PracticeAttempt.id == claim.request_payload["attempt_id"],
                PracticeAttempt.workspace_id == self.workspace_id, PracticeAttempt.job_id == claim.id,
                PracticeAttempt.set_id == claim.request_payload["set_id"]).with_for_update())
            if practice is None or item is None:
                raise LookupError("练习已删除或任务失效。")
            if item.result is None:
                item.result = result

    def delete_set(self, context, series_id, video_id, set_id):
        with self.sessions.begin() as session:
            self._video(session, series_id, video_id, lock=True)
            item = self._owned_set(session, context, series_id, video_id, set_id, lock=True)
            job_ids = [item.job_id, *session.scalars(select(PracticeAttempt.job_id).where(PracticeAttempt.set_id == set_id)).all()]
            if session.scalar(select(Job.id).where(Job.id.in_(job_ids), Job.status.in_(ACTIVE))) is not None:
                raise ControlPlaneConflictError("请先取消或等待该练习的任务完成，再删除练习。")
            item.deleted_at = datetime.now(timezone.utc)
            session.execute(delete(LearningReviewItem).where(LearningReviewItem.set_id == set_id))
            session.execute(delete(PracticeIssue).where(PracticeIssue.set_id == set_id,
                PracticeIssue.workspace_id == context.workspace_id, PracticeIssue.actor_id == context.actor_id))
            item.source_snapshot = {}
            item.questions = []
            item.options = {key: value for key, value in item.options.items() if key not in {"variant_request", "variant_origin"}}
            for attempt in session.scalars(select(PracticeAttempt).where(PracticeAttempt.set_id == set_id)):
                attempt.answers = []
                attempt.result = None
