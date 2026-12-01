"""Offline regression for checkpoint lineage across durable job attempts.

The test exercises the real repository, worker, generation adapter and workflow
binding. Media and model ports are deterministic in-memory fakes, so no service
or provider is contacted.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image
from sqlalchemy import create_engine, event as sqlalchemy_event, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.shared.llm.litellm_gateway import LLMFirstContentTimeoutError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiNoteVisualPayload,
    AiSummaryPayload,
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.persistence.job_repository import (
    SqlJobRepository,
)
from backend.video_summary.infrastructure.persistence.job_worker import (
    SqlJobWorker,
    WorkerOptions,
)
from backend.video_summary.infrastructure.persistence.models import (
    Base,
    Job,
    JobAttempt,
    Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import (
    SqlBackedVideoSummaryGenerator,
)
from backend.video_summary.infrastructure.video_summary_workflow import (
    ConfiguredVideoSummaryWorkflow,
)
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
    VideoVisualInputFrameDTO,
)


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "tests"
NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"


def _request_text(messages):
    return "\n".join(
        message["content"]
        if isinstance(message["content"], str)
        else "\n".join(
            part["text"]
            for part in message["content"]
            if part.get("type") == "text"
        )
        for message in messages
    )


def _visual_catalog(messages):
    return re.findall(
        r"(image-\d+): 允许时间 ([\d.]+)",
        _request_text(messages),
    )


class _DeterministicGateway:
    cache_identity = "offline|checkpoint-lineage|model|high"

    def __init__(self):
        self.body_calls = 0
        self.body_timeouts_remaining = 1
        self.visual_starts = []

    @staticmethod
    def _visual_reply(messages):
        catalog = _visual_catalog(messages)
        if not catalog:
            raise AssertionError("visual request did not contain an image catalog")
        return {
            "images": [
                {
                    "image_id": image_id,
                    "facts": [{
                        "timestamp_seconds": float(timestamp),
                        "text": f"{image_id} 展示课程中的可核对步骤。",
                    }],
                    "uncertainty": "",
                }
                for image_id, timestamp in catalog
            ]
        }

    @staticmethod
    def _body_reply(messages):
        sources = re.findall(
            r"<source source_id=(\S+) source_type=(\S+) start=(\S+) "
            r"end=(\S+)>\n([\s\S]*?)\n</source>",
            _request_text(messages),
        )
        markdown = ["# 完整讲义", ""]
        citations = []
        for index, (source_id, source_type, start, _end, text) in enumerate(
            sources,
            1,
        ):
            markdown.extend([f"{text} [{index}]", ""])
            if source_type in {"transcript", "visual"}:
                citations.append({
                    "citation_id": index,
                    "source_id": source_id,
                    "source_type": source_type,
                    "timestamp_seconds": float(start),
                })
        return {
            "markdown": markdown,
            "visual_evidence": [],
            "citations": citations,
        }

    async def acomplete_structured(
        self,
        messages,
        *,
        response_model,
        request_validator,
        **_options,
    ):
        request_validator(messages, response_model)
        if response_model is AiNoteVisualPayload:
            catalog = _visual_catalog(messages)
            self.visual_starts.append(
                tuple(image_id for image_id, _ in catalog)
            )
            return response_model.model_validate(self._visual_reply(messages))

        self.body_calls += 1
        if response_model is AiSummaryPayload and self.body_timeouts_remaining:
            self.body_timeouts_remaining -= 1
            raise LLMFirstContentTimeoutError(
                "正文推理完成但没有产生首段内容"
            )
        return response_model.model_validate(self._body_reply(messages))


class _OfflineWorkspace:
    def __init__(self, *, root, sessions, job_id, source_path):
        self.cache_root = root / "generation-cache"
        self._sessions = sessions
        self._job_id = job_id
        self._source_path = source_path
        self.published_jobs = []

    def get_video_source(self, series_id, video_id):
        if (series_id, video_id) != ("series", "video"):
            return None
        return SimpleNamespace(
            source_path=self._source_path,
            source_url="",
            title="离线课程",
        )

    def get_saved_transcript_artifact(self, series_id, video_id):
        if (series_id, video_id) != ("series", "video"):
            return None
        return None

    def publish_generated_content(
        self,
        *,
        series_id,
        video_id,
        job_id,
        worker_id,
        lease_token,
        payload,
    ):
        if (series_id, video_id) != ("series", "video"):
            raise AssertionError("generation published the wrong video")
        if job_id != self._job_id or not worker_id or not lease_token:
            raise AssertionError("generation publication lost worker ownership")
        if not isinstance(payload, dict) or "transcript" not in payload:
            raise AssertionError("generation publication payload is incomplete")
        self.published_jobs.append(job_id)
        with self._sessions.begin() as session:
            session.get(Job, job_id).result_content_version = 1


class CheckpointRetryLineageTests(unittest.IsolatedAsyncioTestCase):
    async def test_retry_restores_complete_visual_groups_from_pinned_checkpoint_job(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        temporary = tempfile.TemporaryDirectory(
            dir=TEST_ROOT,
            prefix="checkpoint-lineage-",
        )
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)

        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        self.addCleanup(engine.dispose)
        sqlalchemy_event.listen(
            engine,
            "connect",
            lambda connection, _record: connection.execute(
                "PRAGMA foreign_keys=ON"
            ),
        )
        Base.metadata.create_all(engine)
        sessions = sessionmaker(engine, expire_on_commit=False)
        now = datetime.now(timezone.utc)
        predecessor_id = "01M8PT8RCNT64QCM26QBFMPK1V"
        current_id = "01M8PYXQ45F18PM9JNE39SR3KW"
        with sessions.begin() as session:
            session.add(Workspace(
                id="workspace",
                owner_scope_id="offline",
                title="离线课程",
            ))
            session.flush()
            session.add_all([
                Job(
                    id=predecessor_id,
                    workspace_id="workspace",
                    actor_id="actor",
                    resource_type="video",
                    resource_id="video",
                    operation="generate_summary",
                    request_payload={"series_id": "series"},
                    status="failed",
                    attempt_count=3,
                    max_attempts=3,
                    available_at=now - timedelta(minutes=20),
                    created_at=now - timedelta(minutes=20),
                ),
                Job(
                    id=current_id,
                    workspace_id="workspace",
                    actor_id="actor",
                    resource_type="video",
                    resource_id="video",
                    operation="generate_summary",
                    request_payload={
                        "series_id": "series",
                        "processing_mode": "summary",
                        "_execution_context": {
                            "actor_id": "actor",
                            "request_id": "offline-request",
                        },
                    },
                    status="queued",
                    attempt_count=0,
                    max_attempts=2,
                    available_at=now - timedelta(minutes=1),
                    created_at=now,
                ),
            ])

        jobs = SqlJobRepository(sessions)
        gateway = _DeterministicGateway()
        frames = []
        for index in range(5):
            image_path = root / f"frame-{index}.jpg"
            Image.new("RGB", (48, 32), (60 + index * 20, 80, 120)).save(
                image_path
            )
            timestamp = index * 10 + .125
            frames.append(VideoVisualInputFrameDTO(
                f"frame-{index}",
                timestamp,
                image_path.name,
                image_path,
                evidence_timestamps=(timestamp,),
            ))
        note_arguments = {
            "transcript": VideoTranscriptDTO(
                "series",
                "video",
                "可复现的离线课程",
                120,
                [
                    TranscriptSegmentDTO(
                        index * 10,
                        (index + 1) * 10,
                        f"第{index + 1}段独有条件。\n"
                        + "先停止旧节点，再启动新节点，记录实际输出并核对结果。"
                        * 12,
                    )
                    for index in range(12)
                ],
            ),
            "summary": None,
            "visual_context": VideoAiNoteVisualContextDTO(
                frames=frames,
                evidence_timestamps=tuple(
                    frame.timestamp_seconds for frame in frames
                ),
            ),
            "template": "detailed",
            "multimodal_enabled": True,
            "note_visual_mode": "off",
            "note_max_images": 0,
            "note_image_min_gap_seconds": 5,
        }
        generator = LiteLLMNoteGenerator(
            gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
        )
        generated_notes = []

        async def run_note_use_case(*, output_dir, **_kwargs):
            note = await generator.arun_ai_summary(**note_arguments)
            generated_notes.append(note)
            output_dir.mkdir(parents=True, exist_ok=True)
            transcript_payload = {
                "language": "zh",
                "duration_seconds": 120,
                "segments": [
                    {
                        "start_seconds": segment.start_seconds,
                        "end_seconds": segment.end_seconds,
                        "text": segment.text,
                    }
                    for segment in note_arguments["transcript"].segments
                ],
            }
            summary_payload = {
                "title": "离线课程",
                "chapters": [],
                "markdown": note.content,
            }
            (output_dir / "transcript.cleaned.json").write_text(
                json.dumps(transcript_payload, ensure_ascii=False),
                encoding="utf-8",
            )
            (output_dir / "summary.json").write_text(
                json.dumps(summary_payload, ensure_ascii=False),
                encoding="utf-8",
            )
            (output_dir / "summary.md").write_text(
                note.content,
                encoding="utf-8",
            )

        workflow = ConfiguredVideoSummaryWorkflow(root)
        workflow._get_application = lambda _enhancement_enabled: SimpleNamespace(
            settings=SimpleNamespace(
                debug=SimpleNamespace(mode=False),
            ),
            use_case=SimpleNamespace(run=run_note_use_case),
        )
        actual_workflow_run = workflow.run
        observed_checkpoint_jobs = []

        async def record_workflow_run(*args, **kwargs):
            observed_checkpoint_jobs.append(kwargs["checkpoint_job_id"])
            return await actual_workflow_run(*args, **kwargs)

        workflow.run = record_workflow_run
        source_path = root / "source.mp4"
        source_path.write_bytes(b"offline media placeholder")
        workspace = _OfflineWorkspace(
            root=root,
            sessions=sessions,
            job_id=current_id,
            source_path=source_path,
        )
        summary_generator = SqlBackedVideoSummaryGenerator(
            workspace=workspace,
            workflow=workflow,
            temp_root=root / "temporary",
        )
        worker = SqlJobWorker(
            repository=jobs,
            get_execution_services=lambda _workspace_id: SimpleNamespace(
                job_summary_generator=summary_generator,
                job_operation_handlers={},
                after_summary=None,
            ),
            options=WorkerOptions(
                worker_id="checkpoint-lineage-worker",
                operation_filter=frozenset({"generate_summary"}),
                lease_seconds=120,
                heartbeat_seconds=30,
            ),
        )
        checkpoint_root = (
            workspace.cache_root
            / "generation-stages"
            / "video"
            / "llm-checkpoints"
            / predecessor_id
        )

        with (
            patch(NOTE_MODULE + ".log_llm_event"),
            patch(
                "backend.video_summary.infrastructure.persistence.job_worker.LOGGER"
            ),
            patch(
                "backend.video_summary.infrastructure.video_summary_workflow.LOGGER"
            ),
        ):
            first_claim = jobs.claim(
                worker_id="checkpoint-lineage-worker",
                lease_seconds=120,
                operations=frozenset({"generate_summary"}),
            )
            self.assertIsNotNone(first_claim)
            self.assertEqual(first_claim.attempt_no, 1)
            await worker._execute(first_claim)

            first_snapshot = jobs.get(current_id, workspace_id="workspace")
            self.assertEqual(first_snapshot.status, "retrying")
            self.assertEqual(first_snapshot.failure_code, "provider_unavailable")
            self.assertEqual(gateway.body_calls, 1)
            self.assertEqual(
                gateway.visual_starts,
                [
                    ("image-1", "image-2"),
                    ("image-3", "image-4"),
                    ("image-5",),
                ],
            )
            fragments = json.loads(
                (
                    checkpoint_root
                    / "ai-summary-visual-fragments.json"
                ).read_text(encoding="utf-8")
            )
            self.assertEqual(fragments["job_id"], predecessor_id)
            self.assertEqual(fragments["payload"]["checkpoint_kind"],
                "ai-summary-visual-fragments")
            self.assertEqual(len(fragments["payload"]["responses"]), 3)
            self.assertTrue((checkpoint_root / "ai-summary.json").is_file())
            self.assertFalse(
                (
                    workspace.cache_root
                    / "generation-stages"
                    / "video"
                    / "llm-checkpoints"
                    / current_id
                ).exists()
            )

            with sessions.begin() as session:
                session.add(Job(
                    id="newer-terminal-job-without-checkpoints",
                    workspace_id="workspace",
                    actor_id="actor",
                    resource_type="video",
                    resource_id="video",
                    operation="generate_summary",
                    request_payload={"series_id": "series"},
                    status="failed",
                    attempt_count=3,
                    max_attempts=3,
                    available_at=now,
                    created_at=now + timedelta(seconds=1),
                ))
                session.get(Job, current_id).available_at = datetime.now(
                    timezone.utc
                ) - timedelta(seconds=1)
            with sessions() as session:
                pinned_payload = dict(session.get(Job, current_id).request_payload)
            self.assertEqual(
                pinned_payload["_checkpoint_job_id"],
                predecessor_id,
            )
            visual_starts_before_retry = list(gateway.visual_starts)
            second_claim = jobs.claim(
                worker_id="checkpoint-lineage-worker",
                lease_seconds=120,
                operations=frozenset({"generate_summary"}),
            )
            if second_claim is None:
                with sessions() as session:
                    row = session.get(Job, current_id)
                    database_now = session.scalar(select(func.now()))
                self.fail(
                    "retry job was not claimable: "
                    f"status={row.status!r}, "
                    f"available_at={row.available_at!r}, "
                    f"database_now={database_now!r}, "
                    f"cancel_requested_at={row.cancel_requested_at!r}"
                )
            self.assertEqual(second_claim.attempt_no, 2)
            await worker._execute(second_claim)

        second_snapshot = jobs.get(current_id, workspace_id="workspace")
        self.assertEqual(second_snapshot.status, "succeeded")
        self.assertEqual(second_snapshot.attempt_count, 2)
        self.assertEqual(second_snapshot.result_content_version, 1)
        self.assertEqual(observed_checkpoint_jobs, [predecessor_id, predecessor_id])
        self.assertEqual(gateway.visual_starts, visual_starts_before_retry)
        self.assertEqual(
            gateway.body_calls,
            1 + len(note_arguments["transcript"].segments),
            "retry must complete every body chunk after the first attempt "
            "timed out before its initial body response",
        )
        self.assertEqual(len(generated_notes), 1)
        self.assertEqual(len(generated_notes[0].visual_evidence), 5)
        self.assertEqual(workspace.published_jobs, [current_id])
        self.assertFalse(
            (checkpoint_root / "ai-summary-visual-fragments.json").exists()
        )
        self.assertFalse((checkpoint_root / "ai-summary.json").exists())
        with sessions() as session:
            attempts = session.scalars(
                select(JobAttempt)
                .where(JobAttempt.job_id == current_id)
                .order_by(JobAttempt.attempt_no)
            ).all()
        self.assertEqual(
            [
                (attempt.attempt_no, attempt.outcome, attempt.failure_code)
                for attempt in attempts
            ],
            [
                (1, "failed", "provider_unavailable"),
                (2, "succeeded", None),
            ],
        )


if __name__ == "__main__":
    unittest.main()
