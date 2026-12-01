from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
from uuid import UUID, uuid4

from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import defer, load_only

from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.models import Job, Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_issue_models import PracticeIssue, PracticeIssueEvent, PracticeIssueReceipt
from backend.video_summary.infrastructure.persistence.practice_models import PracticeAttempt, PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import _job_payload_matches, _public_question, _variant_focus_ids
from backend.video_summary.practice.issue_collection_cursor import PracticeIssueCursorPosition, get_process_issue_cursor_codec
from backend.video_summary.practice.issue_contracts import PracticeIssueVersionConflict


def _fingerprint(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _time(value):
    return (value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)).isoformat()


def _next_state(state, action):
    if action == "comment" and state in {"pending", "confirmed", "dismissed"}:
        return state
    if state == "pending" and action in {"confirm", "dismiss"}:
        return "confirmed" if action == "confirm" else "dismissed"
    if state in {"confirmed", "dismissed"} and action == "reopen":
        return "pending"
    raise ControlPlaneConflictError("本人核对状态已变化，请重新读取；已结束的记录需要先重新核对。")


class SqlPracticeIssueRepository:
    """Keep personal concerns separate from grades and immutable learning evidence."""

    def __init__(self, sessions, *, workspace_id, practice_repository, collection_cursor=None):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.practice = practice_repository
        self.collection_cursor = collection_cursor if collection_cursor is not None else get_process_issue_cursor_codec()

    @contextmanager
    def _transaction(self):
        try:
            with self.sessions.begin() as session:
                yield session
        except OperationalError as error:
            arguments = getattr(error.orig, "args", ())
            if arguments and arguments[0] in {3572, 1205, 1213}:
                raise ControlPlaneConflictError("练习记录正在更新，请重新读取本人核对记录后再操作。") from error
            raise

    def _job(self, session, context, practice, job_id, operation, *, attempt_id=None, lock=False):
        query = select(Job).where(Job.id == job_id, Job.workspace_id == context.workspace_id,
            Job.actor_id == context.actor_id, Job.resource_type == "video", Job.resource_id == practice.video_id,
            Job.operation == operation)
        if lock:
            query = query.with_for_update(nowait=True).execution_options(populate_existing=True)
        job = session.scalar(query)
        if job is None or not _job_payload_matches(job, practice.series_id, practice.video_id, practice.id, attempt_id):
            raise LookupError("未找到所属练习任务。")
        return job

    def _practice(self, session, context, series_id, video_id, set_id, binding, *, lock=False, validate_binding=True):
        binding.verify_scope(context)
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到练习。")
        self.practice._video(session, series_id, video_id, lock=lock)
        query = select(PracticeSet).where(PracticeSet.id == set_id, PracticeSet.workspace_id == context.workspace_id,
            PracticeSet.actor_id == context.actor_id, PracticeSet.series_id == series_id,
            PracticeSet.video_id == video_id, PracticeSet.deleted_at.is_(None)).options(defer(PracticeSet.source_snapshot))
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        practice = session.scalar(query)
        if practice is None:
            raise LookupError("未找到练习。")
        generation = self._job(session, context, practice, practice.job_id, "generate_video_practice", lock=lock)
        if generation.status != "succeeded":
            raise ControlPlaneConflictError("题目尚未生成完成，请稍后读取。")
        return practice, self._question(practice, binding) if validate_binding else None

    @staticmethod
    def _question(practice, binding):
        if binding.source_version != practice.source_version:
            raise LookupError("未找到该来源版本的题目。")
        questions = practice.questions if isinstance(practice.questions, list) else []
        matched = [question for question in questions if isinstance(question, dict) and question.get("id") == str(binding.question_id)]
        if len(matched) != 1:
            raise LookupError("未找到该练习中的题目。")
        return matched[0]

    def _attempt(self, session, context, practice, attempt_id, *, lock=False, metadata_only=False):
        if attempt_id is None:
            return None, None
        query = select(PracticeAttempt).where(PracticeAttempt.id == str(attempt_id), PracticeAttempt.set_id == practice.id,
            PracticeAttempt.workspace_id == context.workspace_id, PracticeAttempt.actor_id == context.actor_id)
        if metadata_only:
            query = query.options(load_only(PracticeAttempt.id, PracticeAttempt.set_id, PracticeAttempt.workspace_id,
                PracticeAttempt.actor_id, PracticeAttempt.job_id))
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        attempt = session.scalar(query)
        if attempt is None:
            raise LookupError("未找到该练习的作答记录。")
        job = self._job(session, context, practice, attempt.job_id, "grade_video_practice", attempt_id=attempt.id, lock=lock)
        return attempt, job

    @staticmethod
    def _selected_answer(attempt, question_id):
        if attempt is None or not isinstance(attempt.answers, list):
            return None
        matched = [answer for answer in attempt.answers if isinstance(answer, dict) and answer.get("question_id") == question_id]
        return matched[0].get("answer") if len(matched) == 1 and isinstance(matched[0].get("answer"), str) else None

    @staticmethod
    def _selected_result(result, question_id, answer):
        rows = result.get("answers") if isinstance(result, dict) else None
        if not isinstance(rows, list) or not isinstance(answer, str) or not answer.strip():
            return None
        matched = [row for row in rows if isinstance(row, dict) and row.get("question_id") == question_id]
        if len(matched) != 1 or matched[0].get("answer") != answer:
            return None
        record = matched[0]
        has_feedback = any(isinstance(record.get(key), str) and record[key].strip() for key in ("reference_answer", "feedback"))
        has_details = any(isinstance(record.get(key), (list, dict)) and record[key] for key in ("rubric_scores", "choice_feedback"))
        method = record.get("grading_method")
        has_grade = (type(record.get("score")) in {int, float}
            or isinstance(method, str) and method in {"semantic_rubric", "answer_key"})
        return record if has_feedback or has_details or has_grade else None

    def _snapshot(self, session, context, practice, question, request, now):
        source = practice.source_snapshot
        if (not isinstance(source, dict) or source.get("series_id") != practice.series_id
                or source.get("video_id") != practice.video_id or type(source.get("source_version")) is not int
                or source["source_version"] != practice.source_version or not isinstance(source.get("segments"), list)
                or not source["segments"]):
            raise ControlPlaneConflictError("原题的完整课程依据不可核验，不能创建替代快照。")
        attempt, job = self._attempt(session, context, practice, request.attempt_id, lock=True)
        answer = self._selected_answer(attempt, question["id"])
        if attempt is not None and answer is None:
            raise LookupError("未找到这道题在该次作答中的原始回答。")
        result = self._selected_result(attempt.result, question["id"], answer) if attempt is not None else None
        result_source = attempt.result.get("source_version") if attempt is not None and isinstance(attempt.result, dict) else None
        visible = (job is not None and job.status == "succeeded" and result is not None
            and (result_source is None or type(result_source) is int and result_source == practice.source_version))
        if request.target in {"reference", "grading"} and not visible:
            raise ControlPlaneConflictError("参考回答或评分疑问必须绑定这道题真实完成的作答与评阅；未作答或评阅未完成时只能报告题面问题。")
        if request.target == "reference" and (not isinstance(result.get("reference_answer"), str) or not result["reference_answer"].strip()):
            raise ControlPlaneConflictError("这次作答没有可核验的参考回答，请选择题目或评分疑问。")
        return {"schema_version": 1, "captured_at": _time(now), "reference_visible": visible,
            "scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
            "practice": {"id": practice.id, "title": practice.title, "series_id": practice.series_id,
                "video_id": practice.video_id, "source_version": practice.source_version, "options": deepcopy(practice.options)},
            "question": deepcopy(question), "source_snapshot": deepcopy(source),
            "attempt": {"id": attempt.id, "status": job.status, "job_id": job.id,
                "answers": deepcopy(attempt.answers), "result": deepcopy(attempt.result)} if attempt is not None else None}

    @staticmethod
    def _bound(item, context, practice, binding):
        return (item.workspace_id == context.workspace_id and item.actor_id == context.actor_id
            and item.series_id == practice.series_id and item.video_id == practice.video_id and item.set_id == practice.id
            and item.question_id == str(binding.question_id) and item.source_version == binding.source_version
            and item.attempt_id == (str(binding.attempt_id) if binding.attempt_id is not None else None))

    def _issue(self, session, context, practice, binding, issue_id, *, lock=False):
        query = select(PracticeIssue).where(PracticeIssue.id == str(issue_id), PracticeIssue.workspace_id == context.workspace_id,
            PracticeIssue.actor_id == context.actor_id, PracticeIssue.set_id == practice.id)
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        item = session.scalar(query)
        if item is None or not self._bound(item, context, practice, binding):
            raise LookupError("未找到该题的本人核对记录。")
        return item

    @staticmethod
    def _events(session, context, item, *, version=None):
        version = item.row_version if version is None else version
        if type(version) is not int or not 1 <= version <= item.row_version:
            raise ControlPlaneConflictError("核对记录版本不可核验，请重新读取。")
        rows = session.scalars(select(PracticeIssueEvent).where(PracticeIssueEvent.issue_id == item.id,
            PracticeIssueEvent.workspace_id == context.workspace_id, PracticeIssueEvent.actor_id == context.actor_id,
            PracticeIssueEvent.version <= version).order_by(PracticeIssueEvent.version)).all()
        return SqlPracticeIssueRepository._validated_events(item, rows, version=version)

    @staticmethod
    def _validated_events(item, rows, *, version=None):
        version = item.row_version if version is None else version
        if type(version) is not int or not 1 <= version <= item.row_version:
            raise ControlPlaneConflictError("核对记录版本不可核验，请重新读取。")
        state = "pending"
        for sequence, row in enumerate(rows, start=1):
            if sequence == 1 and row.action != "report":
                raise ControlPlaneConflictError("本人核对历史缺少原始报告，不能用处理记录替代。")
            expected_state = "pending" if sequence == 1 and row.action == "report" else _next_state(state, row.action)
            if row.version != sequence or row.state != expected_state:
                raise ControlPlaneConflictError("本人核对历史不完整，不能用新记录覆盖。")
            state = row.state
        if len(rows) != version or version == item.row_version and state != item.state:
            raise ControlPlaneConflictError("本人核对历史与当前版本不一致，请重新读取。")
        return rows

    @staticmethod
    def _public_snapshot(context, item):
        saved = item.snapshot
        if (not isinstance(saved, dict) or _fingerprint(saved) != item.snapshot_hash
                or saved.get("schema_version") != 1
                or saved.get("scope") != {"workspace_id": context.workspace_id, "actor_id": context.actor_id}
                or not isinstance(saved.get("practice"), dict) or saved["practice"].get("id") != item.set_id
                or saved["practice"].get("series_id") != item.series_id or saved["practice"].get("video_id") != item.video_id
                or saved["practice"].get("source_version") != item.source_version
                or not isinstance(saved.get("question"), dict) or saved["question"].get("id") != item.question_id
                or type(saved.get("reference_visible")) is not bool or saved["reference_visible"] != item.reference_visible):
            raise ControlPlaneConflictError("原始核对依据不可核验，不能重新拼接课程内容。")
        visible = saved["reference_visible"]
        raw_attempt = saved.get("attempt")
        if ((raw_attempt is None) != (item.attempt_id is None)
                or raw_attempt is not None and (not isinstance(raw_attempt, dict) or raw_attempt.get("id") != item.attempt_id)):
            raise ControlPlaneConflictError("原始核对依据与作答记录不匹配。")
        answer = None
        selected_result = None
        if raw_attempt is not None:
            answers = raw_attempt.get("answers")
            matched = [row for row in answers if isinstance(row, dict) and row.get("question_id") == item.question_id] if isinstance(answers, list) else []
            answer = matched[0].get("answer") if len(matched) == 1 else None
            if not isinstance(answer, str):
                raise ControlPlaneConflictError("原始核对依据缺少该题回答，不能拼接其他作答。")
            selected_result = SqlPracticeIssueRepository._selected_result(raw_attempt.get("result"), item.question_id, answer)
        if visible and (raw_attempt is None or raw_attempt.get("status") != "succeeded" or selected_result is None):
            raise ControlPlaneConflictError("原始评阅依据不完整，不能公开隐藏参考回答。")
        options = saved["practice"].get("options")
        options = options if isinstance(options, dict) else {}
        # 保存完整私有快照，但未作答的历史接口仍只公开原页面允许看的题面。
        question = deepcopy(saved["question"]) if visible else _public_question(saved["question"],
            variant_focus_ids=_variant_focus_ids(options.get("variant_origin"), item.source_version))
        raw_result = raw_attempt.get("result") if raw_attempt is not None else None
        grading_version = raw_result.get("grading_version") if visible and isinstance(raw_result, dict) else None
        return {"schema_version": 1, "captured_at": saved["captured_at"], "reference_visible": visible,
            "practice": {"id": item.set_id, "title": saved["practice"]["title"], "source_version": item.source_version},
            "question": question, "source_snapshot": deepcopy(saved["source_snapshot"]) if visible else None,
            "attempt": {"id": item.attempt_id, "status": raw_attempt["status"], "answer": answer,
                "result": deepcopy(selected_result) if visible else None,
                "grading_version": grading_version if isinstance(grading_version, str) else None} if raw_attempt is not None else None}

    @staticmethod
    def _summary(item, events):
        first, last = events[0], events[-1]
        return {"id": item.id, "set_id": item.set_id, "series_id": item.series_id, "video_id": item.video_id,
            "question_id": item.question_id, "attempt_id": item.attempt_id, "source_version": item.source_version,
            "target": item.target, "state": last.state, "version": last.version, "reason": first.reason,
            "created_at": _time(item.created_at), "updated_at": _time(last.created_at),
            "resolution_authority": "self", "reference_visible": item.reference_visible}

    def _detail(self, session, context, item, *, version=None):
        snapshot = self._public_snapshot(context, item)
        events = self._events(session, context, item, version=version)
        return {**self._summary(item, events), "snapshot": snapshot,
            "events": [{"id": row.id, "version": row.version, "action": row.action, "state": row.state,
                "reason": row.reason, "actor_id": row.actor_id, "created_at": _time(row.created_at)} for row in events]}

    @staticmethod
    def _receipt(session, context, request_id, *, lock=False):
        query = select(PracticeIssueReceipt).where(PracticeIssueReceipt.workspace_id == context.workspace_id,
            PracticeIssueReceipt.actor_id == context.actor_id, PracticeIssueReceipt.request_id == str(request_id))
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        return session.scalar(query)

    def _receipt_result(self, session, context, practice, binding, receipt, *, operation, issue_id=None, fingerprint=None):
        if fingerprint is not None and receipt.request_hash != fingerprint:
            raise ControlPlaneConflictError("同一请求编号已用于不同内容或动作，请先核对原提交，不要覆盖请求。")
        if receipt.operation != operation or issue_id is not None and receipt.issue_id != str(issue_id):
            raise LookupError("未找到该核对请求的收据。")
        self._question(practice, binding)
        self._attempt(session, context, practice, binding.attempt_id, metadata_only=True)
        item = self._issue(session, context, practice, binding, receipt.issue_id)
        event = session.scalar(select(PracticeIssueEvent).where(PracticeIssueEvent.id == receipt.event_id,
            PracticeIssueEvent.issue_id == item.id, PracticeIssueEvent.workspace_id == context.workspace_id,
            PracticeIssueEvent.actor_id == context.actor_id, PracticeIssueEvent.version == receipt.accepted_version))
        if event is None or event.action != ("report" if operation == "create" else operation):
            raise ControlPlaneConflictError("已受理请求的收据不可核验，请重新读取记录。")
        # 重放还原原受理版本，不重复追加，也不把旧请求伪装成当前状态。
        return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
            "issue": self._detail(session, context, item, version=receipt.accepted_version),
            "receipt": {"request_id": receipt.request_id, "operation": operation, "version": receipt.accepted_version}}

    def list_issues(self, context, series_id, video_id, set_id, binding, *, offset=0, limit=20):
        if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("核对记录分页参数无效。")
        with self.sessions() as session:
            practice, _question = self._practice(session, context, series_id, video_id, set_id, binding)
            self._attempt(session, context, practice, binding.attempt_id, metadata_only=True)
            query = select(PracticeIssue).where(PracticeIssue.workspace_id == context.workspace_id,
                PracticeIssue.actor_id == context.actor_id, PracticeIssue.series_id == series_id, PracticeIssue.video_id == video_id,
                PracticeIssue.set_id == practice.id, PracticeIssue.question_id == str(binding.question_id),
                PracticeIssue.source_version == binding.source_version,
                PracticeIssue.attempt_id == (str(binding.attempt_id) if binding.attempt_id is not None else None))
            total = session.scalar(select(func.count()).select_from(query.with_only_columns(PracticeIssue.id).subquery()))
            rows = session.scalars(query.options(defer(PracticeIssue.snapshot))
                .order_by(PracticeIssue.created_at.desc(), PracticeIssue.id.desc()).offset(offset).limit(limit)).all()
            items = []
            for item in rows:
                items.append(self._summary(item, self._events(session, context, item)))
            return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "items": items, "total": total, "offset": offset, "limit": limit, "has_more": offset + limit < total}

    @staticmethod
    def _collection_before(position, *, inclusive=False):
        return or_(PracticeIssue.created_at < position.created_at,
            and_(PracticeIssue.created_at == position.created_at,
                PracticeIssue.id <= position.issue_id if inclusive else PracticeIssue.id < position.issue_id))

    @staticmethod
    def _collection_practices(session, context, rows):
        identifiers = {item.set_id for item in rows}
        query = select(PracticeSet, Series.title, Video.title, Job).join(Video,
            and_(Video.id == PracticeSet.video_id, Video.series_id == PracticeSet.series_id)).join(Series,
            Series.id == PracticeSet.series_id).join(Workspace, Workspace.id == Series.workspace_id).join(Job,
            and_(Job.id == PracticeSet.job_id, Job.workspace_id == context.workspace_id,
                Job.actor_id == context.actor_id, Job.resource_type == "video", Job.resource_id == PracticeSet.video_id,
                Job.operation == "generate_video_practice")).where(PracticeSet.id.in_(identifiers),
            PracticeSet.workspace_id == context.workspace_id, PracticeSet.actor_id == context.actor_id,
            PracticeSet.deleted_at.is_(None), Series.workspace_id == context.workspace_id,
            Series.deleted_at.is_(None), Series.import_published.is_(True),
            Video.deleted_at.is_(None), Workspace.deleted_at.is_(None)).options(
                load_only(PracticeSet.id, PracticeSet.workspace_id, PracticeSet.actor_id, PracticeSet.series_id,
                    PracticeSet.video_id, PracticeSet.job_id, PracticeSet.title, PracticeSet.source_version,
                    PracticeSet.questions, raiseload=True),
                load_only(Job.id, Job.workspace_id, Job.actor_id, Job.resource_type, Job.resource_id,
                    Job.operation, Job.status, Job.request_payload, raiseload=True))
        practices = {}
        for practice, series_title, video_title, generation in session.execute(query).all():
            if not _job_payload_matches(generation, practice.series_id, practice.video_id, practice.id):
                raise LookupError("未找到所属练习任务。")
            if generation.status != "succeeded":
                raise ControlPlaneConflictError("题目尚未生成完成，请稍后读取。")
            practices[practice.id] = (practice, series_title, video_title)
        return practices

    @staticmethod
    def _collection_attempts(session, context, rows):
        identifiers = {item.attempt_id for item in rows if item.attempt_id is not None}
        if not identifiers:
            return {}
        query = select(PracticeAttempt, Job).join(Job, Job.id == PracticeAttempt.job_id).where(
            PracticeAttempt.id.in_(identifiers), PracticeAttempt.workspace_id == context.workspace_id,
            PracticeAttempt.actor_id == context.actor_id, Job.workspace_id == context.workspace_id,
            Job.actor_id == context.actor_id, Job.resource_type == "video", Job.operation == "grade_video_practice").options(
                load_only(PracticeAttempt.id, PracticeAttempt.set_id, PracticeAttempt.workspace_id,
                    PracticeAttempt.actor_id, PracticeAttempt.job_id, raiseload=True),
                load_only(Job.id, Job.workspace_id, Job.actor_id, Job.resource_type, Job.resource_id,
                    Job.operation, Job.status, Job.request_payload, raiseload=True))
        attempts = {attempt.id: (attempt, job) for attempt, job in session.execute(query).all()}
        return attempts

    @staticmethod
    def _collection_events(session, context, rows):
        if any(type(item.row_version) is not int or item.row_version < 1 for item in rows):
            raise ControlPlaneConflictError("核对记录版本不可核验，请重新读取。")
        bounds = [and_(PracticeIssueEvent.issue_id == item.id, PracticeIssueEvent.version <= item.row_version)
            for item in rows]
        query = select(PracticeIssueEvent).where(PracticeIssueEvent.workspace_id == context.workspace_id,
            PracticeIssueEvent.actor_id == context.actor_id, or_(*bounds)).order_by(
                PracticeIssueEvent.issue_id, PracticeIssueEvent.version).options(
                    load_only(PracticeIssueEvent.id, PracticeIssueEvent.issue_id, PracticeIssueEvent.workspace_id,
                        PracticeIssueEvent.actor_id, PracticeIssueEvent.version, PracticeIssueEvent.action,
                        PracticeIssueEvent.state, PracticeIssueEvent.reason, PracticeIssueEvent.created_at, raiseload=True))
        events = {item.id: [] for item in rows}
        for record in session.scalars(query).all():
            events[record.issue_id].append(record)
        for item in rows:
            SqlPracticeIssueRepository._validated_events(item, events[item.id])
        return events

    def _collection_navigation(self, context, item, practices, attempts):
        original = practices.get(item.set_id)
        if original is None:
            return None
        practice, series_title, video_title = original
        if (item.series_id != practice.series_id or item.video_id != practice.video_id
                or type(item.source_version) is not int or item.source_version < 1):
            raise LookupError("未找到该来源版本的原始题目。")
        for identifier in (item.id, item.set_id, item.question_id, item.attempt_id):
            if identifier is not None:
                try:
                    valid = isinstance(identifier, str) and str(UUID(identifier)) == identifier
                except ValueError:
                    valid = False
                if not valid:
                    raise LookupError("未找到有效的原始核对记录。")
        question = self._question(practice, item)
        answer_status = "unsubmitted" if item.attempt_id is None else "submitted"
        if item.attempt_id is not None:
            original_attempt = attempts.get(item.attempt_id)
            if original_attempt is None:
                return None
            attempt, job = original_attempt
            if (attempt.set_id != practice.id or job.resource_id != practice.video_id
                    or not _job_payload_matches(job, practice.series_id, practice.video_id, practice.id, attempt.id)):
                raise LookupError("未找到该原始练习的作答与评阅任务。")
        prompt = question.get("prompt")
        question_type = question.get("type", "short_answer")
        if (not isinstance(prompt, str) or not prompt.strip()
                or not isinstance(question_type, str) or question_type not in {"short_answer", "single_choice", "multiple_choice"}
                or item.target not in {"question", "reference", "grading"}
                or type(item.reference_visible) is not bool
                or item.reference_visible and item.attempt_id is None
                or item.target in {"reference", "grading"} and (not item.reference_visible or item.attempt_id is None)
                or not all(isinstance(title, str) for title in (series_title, video_title, practice.title))):
            raise ControlPlaneConflictError("原题导航信息不可核验，请重新读取本人核对记录。")
        number = next(index for index, candidate in enumerate(practice.questions, start=1) if candidate is question)
        if not 1 <= number <= min(len(practice.questions), 9007199254740991):
            raise ControlPlaneConflictError("原题顺序不可核验，请重新读取。")
        excerpt = " ".join(prompt.split())
        if len(excerpt) > 240:
            excerpt = excerpt[:239] + "…"
        return {"navigation_status": "available", "answer_status": answer_status,
            "series_title": series_title, "video_title": video_title, "practice_title": practice.title,
            "question_excerpt": excerpt, "question_type": question_type, "question_number": number}

    def list_collection(self, context, query):
        """Use a created-order fence; state-filter membership remains live between pages."""
        query.verify_scope(context)
        if context.workspace_id != self.workspace_id:
            raise LookupError("未找到本人核对记录。")
        filters = query.cursor_filters()
        page = self.collection_cursor.decode(query.cursor, context=context, filters=filters) if query.cursor is not None else None
        with self.sessions() as session:
            statement = select(PracticeIssue).where(PracticeIssue.workspace_id == context.workspace_id,
                PracticeIssue.actor_id == context.actor_id)
            if query.state != "all":
                statement = statement.where(PracticeIssue.state == query.state)
            if query.series_id is not None:
                statement = statement.where(PracticeIssue.series_id == query.series_id)
            if query.target is not None:
                statement = statement.where(PracticeIssue.target == query.target)
            if query.created_from is not None:
                statement = statement.where(PracticeIssue.created_at >= query.created_from)
            if query.created_to is not None:
                statement = statement.where(PracticeIssue.created_at < query.created_to)
            if page is not None:
                statement = statement.where(self._collection_before(page.fence, inclusive=True), self._collection_before(page.last))
            rows = session.scalars(statement.order_by(PracticeIssue.created_at.desc(), PracticeIssue.id.desc())
                .limit(query.limit + 1).options(load_only(PracticeIssue.id, PracticeIssue.workspace_id,
                    PracticeIssue.actor_id, PracticeIssue.series_id, PracticeIssue.video_id, PracticeIssue.set_id,
                    PracticeIssue.question_id, PracticeIssue.attempt_id, PracticeIssue.source_version,
                    PracticeIssue.target, PracticeIssue.state, PracticeIssue.row_version, PracticeIssue.reference_visible,
                    PracticeIssue.created_at, raiseload=True))).all()
            items, next_cursor = [], None
            has_more = len(rows) > query.limit
            if rows:
                returned = rows[:query.limit]
                practices = self._collection_practices(session, context, rows)
                attempts = self._collection_attempts(session, context, rows)
                events = self._collection_events(session, context, rows)
                navigation = {}
                for item in returned:
                    try:
                        value = self._collection_navigation(context, item, practices, attempts)
                    except (LookupError, ControlPlaneConflictError):
                        value = None
                    navigation[item.id] = value or {"navigation_status": "unavailable",
                        "answer_status": "unsubmitted" if item.attempt_id is None else "unavailable"}
                items = [{**self._summary(item, events[item.id]), **navigation[item.id]} for item in returned]
                if has_more:
                    fence = page.fence if page is not None else PracticeIssueCursorPosition(rows[0].created_at, rows[0].id)
                    next_cursor = self.collection_cursor.encode(context=context, filters=filters, fence=fence,
                        last=PracticeIssueCursorPosition(returned[-1].created_at, returned[-1].id))
            return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id},
                "items": items, "limit": query.limit, "has_more": has_more, "next_cursor": next_cursor}

    def get_issue(self, context, series_id, video_id, set_id, binding, issue_id):
        with self.sessions() as session:
            practice, _question = self._practice(session, context, series_id, video_id, set_id, binding)
            self._attempt(session, context, practice, binding.attempt_id, metadata_only=True)
            item = self._issue(session, context, practice, binding, issue_id)
            return {"scope": {"workspace_id": context.workspace_id, "actor_id": context.actor_id}, "issue": self._detail(session, context, item)}

    def lookup_request(self, context, series_id, video_id, set_id, binding, request_id, *, operation, issue_id=None):
        if operation not in {"create", "comment", "confirm", "dismiss", "reopen"} or (operation == "create") != (issue_id is None):
            raise ValueError("核对请求查询必须明确原动作；核对处理动作还需要原记录编号。")
        with self.sessions() as session:
            practice, _question = self._practice(session, context, series_id, video_id, set_id, binding)
            self._attempt(session, context, practice, binding.attempt_id, metadata_only=True)
            receipt = self._receipt(session, context, request_id)
            if receipt is None:
                raise LookupError("未找到已受理的核对请求。")
            return self._receipt_result(session, context, practice, binding, receipt, operation=operation, issue_id=issue_id)

    @staticmethod
    def _new_receipt(context, request, item, event, operation, fingerprint, now):
        return PracticeIssueReceipt(id=str(uuid4()), workspace_id=context.workspace_id, actor_id=context.actor_id,
            request_id=str(request.request_id), request_hash=fingerprint, issue_id=item.id, event_id=event.id,
            operation=operation, accepted_version=event.version, created_at=now, updated_at=now)

    def _recover_receipt(self, context, series_id, video_id, set_id, request, *, operation, issue_id, fingerprint):
        with self.sessions() as session:
            practice, _question = self._practice(session, context, series_id, video_id, set_id, request)
            receipt = self._receipt(session, context, request.request_id)
            if receipt is None:
                raise ControlPlaneConflictError("核对提交与另一项写入冲突，请查询原请求后再操作。")
            return self._receipt_result(session, context, practice, request, receipt,
                operation=operation, issue_id=issue_id, fingerprint=fingerprint)

    def _check_request_hash(self, context, request, fingerprint):
        with self.sessions() as session:
            receipt = self._receipt(session, context, request.request_id)
            if receipt is not None and receipt.request_hash != fingerprint:
                raise ControlPlaneConflictError("同一请求编号已用于不同内容或动作，请先核对原提交，不要覆盖请求。")

    def create_issue(self, context, series_id, video_id, set_id, request):
        request.verify_scope(context)
        fingerprint = _fingerprint({"series_id": series_id, "video_id": video_id, "set_id": set_id,
            "operation": "create", **request.model_dump(mode="json", exclude={"request_id"})})
        self._check_request_hash(context, request, fingerprint)
        try:
            with self._transaction() as session:
                practice, _question = self._practice(session, context, series_id, video_id, set_id, request, lock=True, validate_binding=False)
                receipt = self._receipt(session, context, request.request_id, lock=True)
                if receipt is not None:
                    return self._receipt_result(session, context, practice, request, receipt, operation="create", fingerprint=fingerprint)
                question = self._question(practice, request)
                now = datetime.now(timezone.utc)
                snapshot = self._snapshot(session, context, practice, question, request, now)
                item = PracticeIssue(id=str(uuid4()), workspace_id=context.workspace_id, actor_id=context.actor_id,
                    series_id=series_id, video_id=video_id, set_id=practice.id, question_id=str(request.question_id),
                    attempt_id=str(request.attempt_id) if request.attempt_id is not None else None,
                    source_version=practice.source_version, target=request.target, state="pending", row_version=1,
                    reference_visible=snapshot["reference_visible"],
                    snapshot=snapshot, snapshot_hash=_fingerprint(snapshot), created_at=now, updated_at=now)
                event = PracticeIssueEvent(id=str(uuid4()), issue_id=item.id, workspace_id=context.workspace_id,
                    actor_id=context.actor_id, version=1, action="report", state="pending", reason=request.reason,
                    created_at=now, updated_at=now)
                session.add(item)
                session.flush()
                session.add(event)
                session.flush()
                receipt = self._new_receipt(context, request, item, event, "create", fingerprint, now)
                session.add(receipt)
                session.flush()
                return self._receipt_result(session, context, practice, request, receipt, operation="create")
        except IntegrityError:
            return self._recover_receipt(context, series_id, video_id, set_id, request,
                operation="create", issue_id=None, fingerprint=fingerprint)

    def append_event(self, context, series_id, video_id, set_id, issue_id, request):
        request.verify_scope(context)
        fingerprint = _fingerprint({"series_id": series_id, "video_id": video_id, "set_id": set_id,
            "issue_id": str(issue_id), "operation": request.action, **request.model_dump(mode="json", exclude={"request_id"})})
        self._check_request_hash(context, request, fingerprint)
        try:
            with self._transaction() as session:
                practice, _question = self._practice(session, context, series_id, video_id, set_id, request, lock=True, validate_binding=False)
                receipt = self._receipt(session, context, request.request_id, lock=True)
                if receipt is not None:
                    return self._receipt_result(session, context, practice, request, receipt,
                        operation=request.action, issue_id=issue_id, fingerprint=fingerprint)
                self._question(practice, request)
                self._attempt(session, context, practice, request.attempt_id, lock=True, metadata_only=True)
                item = self._issue(session, context, practice, request, issue_id, lock=True)
                current = self._detail(session, context, item)
                if request.expected_version != item.row_version:
                    raise PracticeIssueVersionConflict("核对记录已被另一个操作更新，请先查看最新经过；不会覆盖原记录。", current=current)
                state = _next_state(item.state, request.action)
                now = datetime.now(timezone.utc)
                item.row_version += 1
                item.state = state
                item.updated_at = now
                event = PracticeIssueEvent(id=str(uuid4()), issue_id=item.id, workspace_id=context.workspace_id,
                    actor_id=context.actor_id, version=item.row_version, action=request.action, state=state,
                    reason=request.reason, created_at=now, updated_at=now)
                session.add(event)
                session.flush()
                receipt = self._new_receipt(context, request, item, event, request.action, fingerprint, now)
                session.add(receipt)
                session.flush()
                return self._receipt_result(session, context, practice, request, receipt,
                    operation=request.action, issue_id=issue_id)
        except IntegrityError:
            return self._recover_receipt(context, series_id, video_id, set_id, request,
                operation=request.action, issue_id=issue_id, fingerprint=fingerprint)
