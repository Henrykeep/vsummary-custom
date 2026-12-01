import unittest
import json
from datetime import datetime, timezone
from types import SimpleNamespace

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.api.adapters.job_status import JobProgressAccumulator, durable_status, normalize_stage_progress, stage_progress_value
from backend.video_summary.infrastructure.llm.note_generation_progress import bind_note_generation_progress
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.job_worker import SqlJobProgressReporter
from backend.video_summary.infrastructure.persistence.models import Base, Job, JobEvent, Workspace


NOW = datetime(2026, 11, 18, tzinfo=timezone.utc)


def _event(stage: str, progress: float | None, *, detail: str | None = None, sequence: int = 1):
    return SimpleNamespace(
        sequence=sequence,
        status=stage if stage in {"succeeded", "failed", "cancelled", "retrying"} else "running",
        stage=stage,
        progress=progress,
        detail=detail,
        occurred_at=NOW,
        started_at=NOW,
    )


def _job(status: str):
    return SimpleNamespace(
        id="parent",
        resource_id="series-1",
        operation="generate_series_batch",
        status=status,
        cancel_requested=False,
        attempt_count=2,
        max_attempts=3,
        result_content_version=7,
        failure_detail=None,
        started_at=NOW,
    )


def _child(child_id: str, status: str):
    return SimpleNamespace(
        id=child_id,
        resource_id=f"video-{child_id}",
        status=status,
        failure_detail=None,
    )


class _FakeRepository:
    def __init__(self, job, children, histories):
        self.job = job
        self.child_items = list(children)
        self.histories = histories
        self.parent_events = [_event("queue", 100.0, detail="正在创建 21 个视频子任务")]
        self.event_reads = []

    def get(self, job_id: str, *, workspace_id: str, actor_id: str | None = None):
        return self.job if job_id == self.job.id else None

    def children(self, job_id: str, *, workspace_id: str):
        return list(self.child_items)

    def compact_event_histories(self, child_ids, *, workspace_id: str):
        return {child_id: list(self.histories.get(child_id, ())) for child_id in child_ids}

    def events(self, job_id: str, *, after_sequence: int, workspace_id: str, actor_id: str | None = None):
        self.event_reads.append(job_id)
        events = self.parent_events if job_id == self.job.id else self.histories.get(job_id, ())
        return [event for event in events if event.sequence > after_sequence]


class DurableBatchStatusTests(unittest.TestCase):
    def _status(self, repository):
        return durable_status(
            repository,
            workspace_id="workspace-1",
            resource_id="series-1",
            operations=("generate_series_batch",),
            batch=True,
            job_id="parent",
        )

    def test_creation_phase_does_not_regress_as_children_are_added(self):
        repository = _FakeRepository(
            _job("running"),
            [_child("video-1", "running")],
            {"video-1": [_event("download", 50.0)]},
        )

        first = self._status(repository)
        repository.child_items.append(_child("video-2", "running"))
        repository.histories["video-2"] = [_event("download", 25.0)]
        second = self._status(repository)

        self.assertEqual(first["progress"], 0.0)
        self.assertEqual(second["progress"], 0.0)
        self.assertEqual(first["total"], 1)
        self.assertEqual(second["total"], 2)

    def test_waiting_batch_aggregates_the_complete_child_set(self):
        repository = _FakeRepository(
            _job("waiting_children"),
            [_child("video-1", "succeeded"), _child("video-2", "running")],
            {"video-2": [_event("download", 50.0)]},
        )

        snapshot = self._status(repository)

        self.assertEqual(snapshot["status"], "running")
        self.assertEqual(snapshot["progress"], 55.25)
        self.assertEqual(snapshot["finished"], 1)
        self.assertEqual(snapshot["total"], 2)

    def test_finished_early_child_does_not_finish_a_batch_still_creating_children(self):
        repository = _FakeRepository(_job("running"), [_child("early", "succeeded")], {})

        snapshot = self._status(repository)

        self.assertEqual(snapshot["status"], "running")
        self.assertEqual(snapshot["progress"], 0.0)

    def test_retry_history_keeps_current_stage_without_reusing_old_lane_completion(self):
        history = [
            _event("parallel_generation", None, sequence=1),
            _event("ai_summary_completed", 100.0, sequence=2),
            _event("retrying", None, sequence=3),
            _event("claimed", 0.0, sequence=4),
            _event("parallel_generation", None, sequence=5),
            _event("finalize_ai_summary", None, detail="等待本次概括", sequence=6),
        ]
        repository = _FakeRepository(_job("waiting_children"), [_child("active", "running")], {"active": history})

        snapshot = self._status(repository)

        self.assertEqual(snapshot["progress"], 75.0)
        self.assertEqual(snapshot["active_jobs"][0]["sequence"], 6)
        self.assertEqual(snapshot["active_jobs"][0]["stage"], "finalize_ai_summary")
        self.assertIsNone(snapshot["active_jobs"][0]["stage_progress"])
        self.assertEqual(snapshot["focus_detail"], "等待本次概括")


    def test_only_active_children_need_full_histories(self):
        repository = _FakeRepository(
            _job("waiting_children"),
            [_child("done", "succeeded"), _child("failed", "failed"), _child("waiting", "queued"), _child("active", "retrying")],
            {"active": [_event("download", 50.0)]},
        )

        snapshot = self._status(repository)

        self.assertEqual(repository.event_reads, ["active"])
        self.assertEqual(snapshot["failed"], 1)
        self.assertEqual(snapshot["progress"], 52.625)

    def test_finished_failures_count_as_queue_completion_not_success(self):
        repository = _FakeRepository(
            _job("waiting_children"),
            [_child("done", "succeeded"), _child("failed", "failed")],
            {},
        )

        snapshot = self._status(repository)

        self.assertEqual(snapshot["status"], "failed")
        self.assertEqual(snapshot["progress"], 100.0)
        self.assertEqual(snapshot["succeeded"], 1)
        self.assertEqual(snapshot["failed"], 1)


class JobProgressTests(unittest.TestCase):
    def test_transcription_is_mapped_only_once(self):
        self.assertEqual(normalize_stage_progress("transcribe", 0.0), 32.0)
        self.assertEqual(normalize_stage_progress("transcribe", 50.0), 43.5)
        self.assertEqual(normalize_stage_progress("transcribe", 100.0), 55.0)

    def test_unknown_llm_progress_does_not_parse_incidental_counts(self):
        self.assertIsNone(stage_progress_value("summarize", None, "正在整理第1/2部分"))
        self.assertEqual(stage_progress_value("sample_frames", None, "已选取画面（1/2）"), 50.0)

    def test_status_exposes_execution_and_commit_metadata(self):
        job = _job("running")
        job.operation = "generate_summary"
        repository = _FakeRepository(job, [], {})
        repository.parent_events = [_event("finalize_ai_summary", None)]

        snapshot = durable_status(
            repository,
            workspace_id="workspace-1",
            resource_id="series-1",
            operations=(job.operation,),
            job_id="parent",
        )

        self.assertEqual(snapshot["attempt_count"], 2)
        self.assertEqual(snapshot["max_attempts"], 3)
        self.assertEqual(snapshot["result_content_version"], 7)
        self.assertFalse(snapshot["cancel_requested"])

    def test_fast_ai_lane_does_not_complete_main_lane(self):
        progress = JobProgressAccumulator()
        self.assertEqual(progress.advance("parallel_generation", None), 60.0)
        self.assertEqual(progress.advance("ai_summary_completed", 100.0), 75.0)
        self.assertEqual(progress.advance("summarize", None), 75.0)
        self.assertEqual(progress.advance("finalize_ai_summary", None), 90.0)

    def test_fast_main_lane_does_not_complete_ai_lane(self):
        progress = JobProgressAccumulator()
        progress.advance("parallel_generation", None)
        self.assertEqual(progress.advance("finalize_ai_summary", None), 75.0)
        self.assertEqual(progress.advance("generate_ai_summary", None), 78.0)
        self.assertEqual(progress.advance("ai_summary_completed", 100.0), 90.0)

    def test_retry_resets_lane_completion_without_regressing_display(self):
        progress = JobProgressAccumulator()
        progress.advance("parallel_generation", None)
        progress.advance("ai_summary_completed", 100.0)
        self.assertEqual(progress.advance("retrying", None), 75.0)
        progress.advance("claimed", 0.0)
        progress.advance("parallel_generation", None)
        self.assertEqual(progress.advance("finalize_ai_summary", None), 75.0)
        self.assertEqual(progress.advance("generate_ai_summary", None), 78.0)

    def test_regressing_stage_readings_and_terminal_state(self):
        progress = JobProgressAccumulator()
        self.assertEqual(progress.advance("transcribe", 70.0), 48.1)
        self.assertEqual(progress.advance("transcribe", 30.0), 48.1)
        self.assertEqual(progress.advance("complete", 100.0), 99.0)
        self.assertEqual(progress.advance("succeeded", 100.0, terminal=True), 100.0)

    def test_model_download_does_not_use_video_bands(self):
        progress = JobProgressAccumulator("prepare_rag_model")
        self.assertEqual(progress.advance("download", 50.0), 50.0)
        self.assertEqual(progress.advance("download", 100.0), 99.0)

    def test_failed_or_cancelled_jobs_preserve_partial_progress(self):
        for status in ("failed", "cancelled"):
            with self.subTest(status=status):
                job = _job(status)
                job.operation = "generate_summary"
                repository = _FakeRepository(job, [], {})
                repository.parent_events = [_event("transcribe", 50.0), _event(status, None, sequence=2)]

                snapshot = durable_status(repository, workspace_id="workspace-1", resource_id="series-1", operations=(job.operation,), job_id="parent")

                self.assertEqual(snapshot["status"], status)
                self.assertEqual(snapshot["progress"], 43.5)


class ProgressSseConsistencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_stream_and_polling_agree_across_parallel_retry_and_resume(self):
        from backend.api.routes.jobs import stream_job_events

        stages = [
            ("transcribe", 50.0), ("parallel_generation", None),
            ("ai_summary_completed", 100.0), ("retrying", None),
            ("claimed", 0.0), ("parallel_generation", None),
            ("finalize_ai_summary", None), ("generate_ai_summary", None),
            ("ai_summary_completed", 100.0), ("publish", None),
            ("complete", 100.0), ("succeeded", 100.0),
        ]
        history = [_event(stage, value, sequence=index) for index, (stage, value) in enumerate(stages, start=1)]
        job = _job("succeeded")
        job.operation = "generate_video_summary"
        repository = _FakeRepository(job, [], {})
        repository.parent_events = history
        context = SimpleNamespace(workspace_id="workspace-1", actor_id="actor-1")

        async def payloads(after_sequence):
            response = await stream_job_events("parent", repository, context, after_sequence)
            chunks = [chunk async for chunk in response.body_iterator]
            return [json.loads(next(line[6:] for line in chunk.splitlines() if line.startswith("data: "))) for chunk in chunks]

        streamed = await payloads(0)
        resumed = await payloads(6)
        self.assertEqual(resumed, streamed[6:])
        for index, payload in enumerate(streamed, start=1):
            repository.parent_events = history[:index]
            job.status = "succeeded" if index == len(history) else "running"
            polled = durable_status(repository, workspace_id="workspace-1", resource_id="series-1", operations=(job.operation,), job_id="parent")
            self.assertEqual(payload["job_progress"], polled["job_progress"])
            self.assertEqual(payload["stage_progress"], polled["stage_progress"])
        self.assertEqual(streamed[6]["job_progress"], 75.0)
        self.assertIsNone(streamed[7]["stage_progress"])
        self.assertEqual(streamed[-1]["job_progress"], 100.0)

    async def test_note_batch_progress_reaches_sse_through_real_sql_repository(self):
        from backend.api.routes.jobs import stream_job_events

        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        sessions = sessionmaker(engine, expire_on_commit=False)
        repository = SqlJobRepository(sessions)
        workspace_id = "workspace-sse"
        job_id = "job-sse-note-progress"

        with sessions.begin() as session:
            session.add(Workspace(id=workspace_id, owner_scope_id="owner-sse", title="SSE 测试"))
            session.flush()
            session.add(Job(
                id=job_id,
                workspace_id=workspace_id,
                resource_type="video",
                resource_id="video-sse",
                operation="generate_video_summary",
                status="queued",
                request_payload={},
                active_key="video-sse:generate_video_summary",
            ))
            session.add(JobEvent(
                id="event-queued",
                job_id=job_id,
                sequence=1,
                stage="queued",
                progress=0.0,
                detail="任务已进入队列",
            ))

        claim = repository.claim(
            worker_id="worker-sse",
            lease_seconds=60,
            operations=frozenset({"generate_video_summary"}),
        )
        self.assertIsNotNone(claim)
        reporter = SqlJobProgressReporter(repository, claim)
        understanding = (0.0, 25.0, 50.0, 75.0, 100.0)
        body = (0.0, 33.0, 66.0, 100.0)

        async def fake_generator():
            reporter.update("parallel_generation", None, "开始并发生成")
            reporter.update("llm_queue_interrupted", None, "队列中断（1/2）")
            reporter.update("llm_request_interrupted", None, "请求中断（1/2）")
            with bind_note_generation_progress(
                lambda stage, detail, progress: reporter.update(stage, progress, detail)
            ):
                for progress in understanding:
                    reporter.update("understand_frames", progress, f"视觉批次 {progress:g}%")
                for progress in body:
                    reporter.update("generate_ai_summary", progress, f"正文批次 {progress:g}%")

        await fake_generator()
        repository.succeed(claim, detail="生成完成")
        context = SimpleNamespace(workspace_id=workspace_id, actor_id=None)
        response = await stream_job_events(job_id, repository, context, 0)
        chunks = [chunk async for chunk in response.body_iterator]
        streamed = [
            json.loads(next(line[6:] for line in chunk.splitlines() if line.startswith("data: ")))
            for chunk in chunks
        ]

        batch_events = [
            event for event in streamed
            if event["stage"] in {"understand_frames", "generate_ai_summary"}
        ]
        self.assertEqual(
            [event["stage"] for event in batch_events],
            ["understand_frames"] * len(understanding)
            + ["generate_ai_summary"] * len(body),
        )
        self.assertEqual(
            [event["stage_progress"] for event in batch_events],
            [*understanding, *body],
        )
        self.assertEqual(
            {event["stage"] for event in batch_events},
            {"understand_frames", "generate_ai_summary"},
        )

        interruptions = [
            event for event in streamed
            if event["stage"] in {"llm_queue_interrupted", "llm_request_interrupted"}
        ]
        self.assertEqual(
            [(event["stage"], event["stage_progress"]) for event in interruptions],
            [
                ("llm_queue_interrupted", None),
                ("llm_request_interrupted", None),
            ],
        )

        sequences = [event["sequence"] for event in streamed]
        self.assertEqual(sequences, sorted(sequences))
        overall_progress = [event["job_progress"] for event in streamed]
        self.assertEqual(overall_progress, sorted(overall_progress))


if __name__ == "__main__":
    unittest.main()
