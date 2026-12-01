from __future__ import annotations

from contextlib import nullcontext

from sqlalchemy.exc import IntegrityError, OperationalError

from backend.core.job_queue import JobQueueFull
from backend.core.request_context import bind_workspace_context
from backend.video_summary.infrastructure.persistence.control_plane_repository import ControlPlaneConflictError
from backend.video_summary.infrastructure.persistence.models import Job


class _SubmissionSessions:
    def __init__(self, session):
        self.session = session

    def __call__(self):
        return nullcontext(self.session)

    def begin(self):
        return nullcontext(self.session)


def submit_practice_transaction(sessions, jobs, context, *, video_id, operation,
        write, find_receipt, find_receipt_job):
    """Commit the practice receipt with its job before retaining a quota reservation."""
    reservation = None
    submitted = None
    writing_receipt = False

    class SubmissionQuota:
        def reserve_job(_quota, *args, **kwargs):
            nonlocal reservation
            reservation = jobs._quota_guard.reserve_job(*args, **kwargs)
            return reservation

        def release(_quota, _reservation_id, _reason):
            return None

    try:
        with jobs.admission(context, 1), sessions.begin() as session:
            transactional_jobs = jobs.in_transaction(_SubmissionSessions(session))
            if jobs._quota_guard is not None:
                transactional_jobs._quota_guard = SubmissionQuota()

            def submit_job(**arguments):
                nonlocal submitted
                with bind_workspace_context(context):
                    candidate = transactional_jobs.submit(**arguments)
                if not candidate.created:
                    raise ControlPlaneConflictError("该视频已有同类学习检验任务正在执行，请等待完成后再提交。")
                submitted = candidate
                return candidate

            result = write(session, submit_job)
            writing_receipt = True
            session.flush()
            writing_receipt = False
        return result
    except Exception as submission_error:
        driver_arguments = getattr(getattr(submission_error, "orig", None), "args", ())
        lock_conflict = (isinstance(submission_error, OperationalError)
            and not submission_error.connection_invalidated and driver_arguments
            and driver_arguments[0] in {1205, 1213})
        recover_receipt = (isinstance(submission_error, JobQueueFull)
            or (writing_receipt and isinstance(submission_error, IntegrityError)) or lock_conflict)
        recovered = None
        recovery_conflict = None
        releasable_reservation = reservation
        if submitted is not None or reservation is not None or recover_receipt:
            try:
                with sessions() as recovery:
                    own_job = recovery.get(Job, submitted.id) if submitted is not None else None
                    if own_job is not None:
                        _require_job_owner(own_job, context, operation)
                        if own_job.resource_id != video_id:
                            raise RuntimeError("Committed practice job does not match its video.")
                        receipt = find_receipt(recovery)
                        if receipt is None or receipt.get("job_id") != own_job.id:
                            raise RuntimeError("Committed practice job is missing its matching submission receipt.")
                        return receipt
                    winner = find_receipt_job(recovery)
                    if winner is not None:
                        _require_job_owner(winner, context, operation)
                        winner_reservation = winner.request_payload.get("_quota_reservation", {})
                        if reservation is not None and winner_reservation.get("id") == reservation.id:
                            releasable_reservation = None
                    if recover_receipt:
                        try:
                            recovered = find_receipt(recovery)
                        except ControlPlaneConflictError as error:
                            recovery_conflict = error
            except Exception:
                raise submission_error
        jobs._release_reservation(releasable_reservation, "practice submission transaction failed")
        if recovery_conflict is not None:
            raise recovery_conflict from submission_error
        if recovered is not None:
            return recovered
        raise


def _require_job_owner(job, context, operation):
    if (job.workspace_id != context.workspace_id or job.actor_id != context.actor_id
            or job.resource_type != "video" or job.operation != operation):
        raise RuntimeError("Recovered practice receipt has inconsistent job ownership.")
