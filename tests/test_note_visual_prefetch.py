"""Offline tests for deterministic, bounded visual prefetch."""

from __future__ import annotations

import asyncio
from collections import defaultdict
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiNoteVisualPayload,
    AiSummaryPayload,
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.llm.note_generation_progress import (
    bind_note_generation_progress,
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


class _Gateway:
    cache_identity = "offline|visual-prefetch|model|high"

    def __init__(self, *, capacity=2, delays=None, failures=None):
        self.capacity = capacity
        self._semaphore = asyncio.Semaphore(capacity)
        self.delays = dict(delays or {})
        self.failures = dict(failures or {})
        self.active = 0
        self.peak = 0
        self.visual_starts = []
        self.visual_finishes = []
        self.body_calls = 0
        self.cancelled = 0
        self.two_active = asyncio.Event()
        self.release = asyncio.Event()

    def _visual_reply(self, messages):
        catalog = _visual_catalog(messages)
        assert catalog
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

    def _body_reply(self, messages):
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
        if response_model is not AiNoteVisualPayload:
            self.body_calls += 1
            reply = self._body_reply(messages)
            return response_model.model_validate(reply)
        catalog = _visual_catalog(messages)
        key = catalog[0][0]
        async with self._semaphore:
            self.active += 1
            self.peak = max(self.peak, self.active)
            if self.active == 2:
                self.two_active.set()
            self.visual_starts.append(tuple(image_id for image_id, _ in catalog))
            try:
                await asyncio.sleep(self.delays.get(key, 0))
                failure = self.failures.get(key)
                if failure is not None:
                    raise failure
                reply = self._visual_reply(messages)
                return response_model.model_validate(reply)
            except asyncio.CancelledError:
                self.cancelled += 1
                raise
            finally:
                self.active -= 1
                if key in self.delays:
                    self.visual_finishes.append(key)

    def complete_structured(
        self,
        messages,
        *,
        response_model,
        request_validator,
        **_options,
    ):
        request_validator(messages, response_model)
        if response_model is AiNoteVisualPayload:
            self.visual_starts.append(tuple(
                image_id for image_id, _ in _visual_catalog(messages)
            ))
            reply = self._visual_reply(messages)
        else:
            self.body_calls += 1
            reply = self._body_reply(messages)
        return response_model.model_validate(reply)


class NoteVisualPrefetchTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        temporary = tempfile.TemporaryDirectory(
            dir=TEST_ROOT,
            prefix="note-visual-prefetch-",
        )
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        frames = []
        for index in range(5):
            path = self.root / f"frame-{index}.jpg"
            Image.new(
                "RGB",
                (48, 32),
                (40 + index * 20, 80, 120),
            ).save(path)
            timestamp = index * 10 + .125
            frames.append(VideoVisualInputFrameDTO(
                "frame",
                timestamp,
                path.name,
                path,
                evidence_timestamps=(timestamp,),
            ))
        self.context = VideoAiNoteVisualContextDTO(
            frames=frames,
            evidence_timestamps=tuple(
                frame.timestamp_seconds for frame in frames
            ),
        )
        self.arguments = {
            "transcript": VideoTranscriptDTO(
                "series",
                "video",
                "可复现的教学课程",
                120,
                [
                    TranscriptSegmentDTO(
                        index * 10,
                        (index + 1) * 10,
                        f"第{index + 1}段独有条件。\n"
                        + "先停止旧节点，再启动新节点，记录实际输出并核对结果。"
                        * 12
                        + "\n尾部条件必须保留。  ",
                    )
                    for index in range(12)
                ],
            ),
            "summary": None,
            "visual_context": self.context,
            "template": "detailed",
            "multimodal_enabled": True,
            "note_visual_mode": "off",
            "note_max_images": 0,
            "note_image_min_gap_seconds": 5,
        }

    def _generator(self, gateway):
        return LiteLLMNoteGenerator(
            gateway,
            context_window_tokens=24000,
            reserved_output_tokens=600,
        )

    async def _run(self, gateway, *, job="job", progress=None):
        generator = self._generator(gateway)
        with bind_generation_checkpoints(self.root, job), \
                bind_note_generation_progress(progress):
            return await generator.arun_ai_summary(**self.arguments)

    def _fragment_checkpoint(self, job="job"):
        return (
            self.root
            / "llm-checkpoints"
            / job
            / "ai-summary-visual-fragments.json"
        )

    def _main_checkpoint(self, job="job"):
        return (
            self.root
            / "llm-checkpoints"
            / job
            / "ai-summary.json"
        )

    async def test_prefetch_peak_is_two_and_slow_group_does_not_block_later_groups(self):
        gateway = _Gateway(
            capacity=3,
            delays={
                "image-1": .3,
                "image-2": .02,
                "image-3": .01,
                "image-4": .01,
                "image-5": .01,
            },
        )
        task = asyncio.create_task(self._run(gateway))
        try:
            for _ in range(100):
                if any(group[0] == "image-3" for group in gateway.visual_starts):
                    break
                await asyncio.sleep(.005)
            else:
                self.fail("later visual group never started while first group was slow")
            for _ in range(100):
                if len(gateway.visual_finishes) >= 2:
                    break
                await asyncio.sleep(.005)
            else:
                self.fail("fast groups did not complete while the slow group remained active")
            self.assertEqual(gateway.peak, 2)
            self.assertIn("image-3", gateway.visual_finishes)
            self.assertNotIn("image-1", gateway.visual_finishes)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(gateway.active, 0)

    async def test_capacity_one_creates_no_overlapping_dispatch(self):
        gateway = _Gateway(
            capacity=1,
            delays={f"image-{index}": .01 for index in range(1, 6)},
        )
        result = await self._run(gateway)
        self.assertEqual(gateway.peak, 1)
        self.assertEqual(
            gateway.visual_starts,
            [
                ("image-1", "image-2"),
                ("image-3", "image-4"),
                ("image-5",),
            ],
        )
        self.assertEqual(len(result.visual_evidence), 5)

    async def test_out_of_order_completion_keeps_evidence_citations_and_content_stable(self):
        delayed = _Gateway(
            capacity=3,
            delays={
                "image-1": .08,
                "image-2": .01,
                "image-3": .02,
                "image-4": .01,
                "image-5": .01,
            },
        )
        serial = _Gateway(capacity=1)
        unordered = await self._run(delayed, job="unordered")
        baseline = await self._run(serial, job="serial")
        self.assertEqual(unordered.content, baseline.content)
        self.assertEqual(
            [(item.timestamp_seconds, item.text) for item in unordered.visual_evidence],
            [(item.timestamp_seconds, item.text) for item in baseline.visual_evidence],
        )
        self.assertEqual(
            [
                (
                    citation.source_type,
                    citation.slots[0].start_seconds,
                    citation.slots[0].text,
                )
                for citation in unordered.citations
            ],
            [
                (
                    citation.source_type,
                    citation.slots[0].start_seconds,
                    citation.slots[0].text,
                )
                for citation in baseline.citations
            ],
        )
        self.assertEqual(
            gateway_starts := serial.visual_starts,
            [("image-1", "image-2"), ("image-3", "image-4"), ("image-5",)],
        )
        self.assertNotEqual(delayed.visual_finishes[:2], ["image-1", "image-2"])
        self.assertTrue(gateway_starts)

    async def test_progress_is_monotonic_when_groups_finish_out_of_order(self):
        gateway = _Gateway(
            capacity=3,
            delays={
                "image-1": .06,
                "image-2": .01,
                "image-3": .02,
                "image-4": .01,
                "image-5": .01,
            },
        )
        progress = []
        await self._run(
            gateway,
            progress=lambda stage, detail, value: progress.append(
                (stage, detail, value)
            ),
        )
        values = [
            value
            for stage, _detail, value in progress
            if stage == "understand_frames" and value is not None
        ]
        self.assertEqual(values, sorted(values))
        self.assertEqual(values[-1], 100.0)

    async def test_partial_failure_keeps_validated_groups_and_retry_only_misses(self):
        gateway = _Gateway(
            capacity=2,
            delays={
                "image-1": .01,
                "image-2": .01,
                "image-3": .1,
                "image-4": .01,
                "image-5": .01,
            },
            failures={"image-3": TimeoutError("offline visual group timeout")},
        )
        with self.assertRaisesRegex(TimeoutError, "visual group timeout"):
            await self._run(gateway, job="retry")
        self.assertEqual(gateway.body_calls, 0)
        self.assertFalse(self._main_checkpoint("retry").exists())
        checkpoint = json.loads(
            self._fragment_checkpoint("retry").read_text(encoding="utf-8")
        )
        self.assertEqual(
            checkpoint["payload"]["checkpoint_kind"],
            "ai-summary-visual-fragments",
        )
        self.assertEqual(len(checkpoint["payload"]["responses"]), 2)

        gateway.failures.clear()
        gateway.visual_starts.clear()
        with patch(
            NOTE_MODULE + ".implementation_fingerprint",
            return_value="changed-orchestration-source",
        ):
            result = await self._run(gateway, job="retry")
        self.assertEqual(
            gateway.visual_starts,
            [("image-3", "image-4")],
            "already validated groups 1 and the final group must not be billed again",
        )
        self.assertEqual(len(result.visual_evidence), 5)
        self.assertTrue(self._main_checkpoint("retry").is_file())

    async def test_cancellation_closes_every_in_flight_group_without_publication(self):
        gateway = _Gateway(
            capacity=2,
            delays={f"image-{index}": 60 for index in range(1, 6)},
        )
        task = asyncio.create_task(self._run(gateway, job="cancel"))
        try:
            await asyncio.wait_for(gateway.two_active.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertEqual(gateway.active, 0)
        self.assertEqual(gateway.cancelled, 2)
        self.assertEqual(gateway.body_calls, 0)
        self.assertFalse(self._main_checkpoint("cancel").exists())

    async def test_fragment_checkpoint_is_written_only_by_parent_task(self):
        gateway = _Gateway(capacity=2)
        writer_tasks = set()
        original_store = __import__(
            "backend.video_summary.generation.checkpoints",
            fromlist=["store_checkpoint"],
        ).store_checkpoint

        def record_writer(stage, identity, payload):
            if stage == "ai-summary-visual-fragments":
                writer_tasks.add(asyncio.current_task())
            return original_store(stage, identity, payload)

        with patch(NOTE_MODULE + ".store_checkpoint", side_effect=record_writer):
            await self._run(gateway, job="single-writer")
        self.assertEqual(len(writer_tasks), 1)

    async def test_sync_runner_consumes_plan_sequentially_and_keeps_source_order(self):
        gateway = _Gateway(capacity=1)
        generator = self._generator(gateway)
        result = generator.run_ai_summary(**self.arguments)
        self.assertEqual(len(result.visual_evidence), 5)
        self.assertEqual(
            gateway.visual_starts,
            [("image-1", "image-2"), ("image-3", "image-4"), ("image-5",)],
        )


if __name__ == "__main__":
    unittest.main()
