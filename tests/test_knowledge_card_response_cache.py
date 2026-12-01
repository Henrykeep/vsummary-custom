"""Cross-job cache reuse and bounded concurrency for knowledge card generation.

These tests exercise only validated model responses: a later job may reuse an
exactly matching response, but a changed source, model identity, implementation
or corrupt cache entry must fall back to a fresh request instead of publishing
unverified content.
"""

import asyncio
from dataclasses import replace
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from backend.video_summary.generation.checkpoints import bind_generation_checkpoints
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    KnowledgeCardCollectionPayload, KnowledgeCardVisualPayload, LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO

try:
    from backend.video_summary.generation import response_cache
    from backend.video_summary.generation.response_cache import load_response_cache, store_response_cache
except ImportError:  # The cache ships separately from the base card generator.
    response_cache = None
    load_response_cache = store_response_cache = None

CACHE_AVAILABLE = response_cache is not None


ROOT = Path(__file__).resolve().parents[1]
MODULE = "backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator"


def prompt_text(messages):
    return "\n".join(message["content"] if isinstance(message["content"], str)
        else "\n".join(part["text"] for part in message["content"] if part.get("type") == "text") for message in messages)


def response_payload(messages, visual):
    text = prompt_text(messages)
    if visual:
        return {"images": [{"image_id": image_id, "facts": f"{image_id} 的已确认步骤", "uncertainty": ""}
            for image_id in re.findall(r"image_id: (image-\d+)", text)]}
    sources = re.findall(r"<source source_id=(\S+) type=(\S+)>\n([\s\S]*?)\n</source>", text)
    return {"cards": [{"title": identifier, "kind": "concept", "summary": "已确认知识点",
        "details": ["### 原理", "", content, "", "保留条件和验证结果。"], "source_ids": [identifier],
        "tags": [], "keywords": []} for identifier, _, content in sources], "excluded_sources": []}


class FakeGateway:
    cache_identity = "offline|model|high"

    def __init__(self, *, delay=0.0):
        self.calls = []
        self.delay = delay
        self.active = 0
        self.peak = 0
        self.invalid_body_once = False

    async def acomplete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((response_model, messages, kwargs))
        self.active += 1
        self.peak = max(self.peak, self.active)
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
            payload = response_payload(messages, response_model is KnowledgeCardVisualPayload)
            if response_model is KnowledgeCardCollectionPayload and self.invalid_body_once:
                payload["cards"] = []
                self.invalid_body_once = False
            return response_model.model_validate(payload)
        finally:
            self.active -= 1


@unittest.skipUnless(CACHE_AVAILABLE, "knowledge card response cache is not present")
class ResponseCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        target = ROOT / ".cache/tests"
        target.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=target, prefix="cards-response-cache-")
        self.addCleanup(directory.cleanup)
        self.cache = Path(directory.name)
        self.transcript = VideoTranscriptDTO("series", "video", "完整课程", 30, [
            TranscriptSegmentDTO(0, 30, "第一部分定义和操作，保留原句与验证结果。"),
        ])
        self.gateway = FakeGateway()
        self.generator = LiteLLMKnowledgeCardGenerator(self.gateway, context_window_tokens=50000,
            reserved_output_tokens=20000, response_cache_dir=self.cache)
        self.arguments = {"title": self.transcript.title, "transcript": self.transcript, "visual_mode": "none"}

    async def generate(self, job="job-one", *, generator=None, **changes):
        with bind_generation_checkpoints(self.cache, job):
            return await (generator or self.generator).arun(**{**self.arguments, **changes})

    def identity(self, **changes):
        return self.generator._checkpoint_identity({**self.arguments, **changes})

    def cache_path(self, identity=None):
        return self.cache / "llm-response-cache" / "knowledge-cards" / f"{identity or self.identity()}.json"

    def read_cache(self):
        envelope = json.loads(self.cache_path().read_text(encoding="utf-8"))
        return envelope

    def rewrite_cache(self, **changes):
        envelope = self.read_cache()
        self.cache_path().write_text(json.dumps({**envelope, **changes}, ensure_ascii=False), encoding="utf-8")

    async def test_a_later_job_reuses_every_validated_response_without_model_calls(self):
        first = await self.generate()
        self.assertEqual(len(self.gateway.calls), 1)
        self.assertTrue(self.cache_path().is_file())
        second = await self.generate("job-two")
        self.assertEqual(len(self.gateway.calls), 1)
        self.assertEqual(second, first)
        third = await self.generate("job-three")
        self.assertEqual(len(self.gateway.calls), 1)
        self.assertEqual(third, first)

    async def test_without_cache_directory_or_model_identity_nothing_is_reused_or_written(self):
        plain = LiteLLMKnowledgeCardGenerator(FakeGateway(), context_window_tokens=50000, reserved_output_tokens=20000)
        await self.generate(generator=plain)
        await self.generate("job-two", generator=plain)
        self.assertFalse((self.cache / "llm-response-cache").exists())
        self.gateway.cache_identity = None
        await self.generate("job-three")
        await self.generate("job-four")
        self.assertFalse((self.cache / "llm-response-cache").exists())

    async def test_changed_transcript_model_mode_implementation_or_frame_invalidates_the_cache(self):
        await self.generate()
        original = self.identity()
        changed_transcript = replace(self.transcript, segments=[
            replace(self.transcript.segments[0], text="改动后的首句。")])
        self.assertNotEqual(self.identity(transcript=changed_transcript), original)
        await self.generate("job-two", transcript=changed_transcript)
        calls = len(self.gateway.calls)
        self.assertEqual(calls, 2)

        self.gateway.cache_identity = "offline|other-model|low"
        self.assertNotEqual(self.identity(), original)
        await self.generate("job-three")
        self.assertEqual(len(self.gateway.calls), calls + 1)
        self.gateway.cache_identity = "offline|model|high"

        await self.generate("job-four", visual_mode="evidence", visual_evidence_text="已确认画面事实")
        self.assertEqual(len(self.gateway.calls), calls + 2)

        with patch(MODULE + ".implementation_fingerprint", return_value="new-implementation"):
            await self.generate("job-five")
        self.assertEqual(len(self.gateway.calls), calls + 3)

        from PIL import Image
        frame = self.cache / "frame.jpg"
        Image.new("RGB", (32, 24), (10, 20, 30)).save(frame)
        frame_arguments = {"visual_mode": "frames", "visual_frame_paths": [frame]}
        await self.generate("job-six", **frame_arguments)
        self.assertEqual(len(self.gateway.calls), calls + 4)
        await self.generate("job-seven", **frame_arguments)
        self.assertEqual(len(self.gateway.calls), calls + 4)
        Image.new("RGB", (32, 24), (200, 210, 220)).save(frame)
        await self.generate("job-eight", **frame_arguments)
        self.assertEqual(len(self.gateway.calls), calls + 5)

    async def test_corrupt_expired_or_mismatched_cache_envelopes_are_ignored_and_replaced(self):
        await self.generate()
        baseline = len(self.gateway.calls)
        valid = self.read_cache()
        variants = [
            ("not json", "{"),
            ("array", "[]"),
            ("wrong identity", json.dumps({**valid, "identity": "other"})),
            ("wrong payload hash", json.dumps({**valid, "payload_hash": "0" * 64})),
            ("wrong version", json.dumps({**valid, "version": 2})),
            ("expired", json.dumps({**valid, "created_at": 0})),
            ("future", json.dumps({**valid, "created_at": 10**12})),
            ("payload not object", json.dumps({**valid, "payload": []})),
            ("responses not object", json.dumps({**valid, "payload": {"version": 1, "responses": []}})),
        ]
        for index, (name, text) in enumerate(variants):
            with self.subTest(name=name):
                self.cache_path().write_text(text, encoding="utf-8")
                cards = await self.generate(f"job-retry-{index}")
                self.assertTrue(cards)
                self.assertEqual(len(self.gateway.calls), baseline + 1)
                baseline += 1
                self.assertEqual(self.read_cache()["identity"], self.identity())

    async def test_oversized_cache_is_neither_written_nor_trusted(self):
        with patch.object(response_cache, "MAX_RESPONSE_CACHE_BYTES", 64):
            await self.generate()
        self.assertFalse(self.cache_path().exists())
        self.assertEqual(len(self.gateway.calls), 1)
        await self.generate("job-two")
        self.assertEqual(len(self.gateway.calls), 2)

    async def test_partial_and_invalid_entries_only_replay_the_affected_request(self):
        long = "长" * 6000
        transcript = VideoTranscriptDTO("series", "video", "完整课程", 90, [
            TranscriptSegmentDTO(0, 30, long), TranscriptSegmentDTO(30, 60, long), TranscriptSegmentDTO(60, 90, long)])
        arguments = {"title": transcript.title, "transcript": transcript, "visual_mode": "none"}
        with bind_generation_checkpoints(self.cache, "job-one"):
            await self.generator.arun(**arguments)
        self.assertEqual(len(self.gateway.calls), 3)
        identity = self.generator._checkpoint_identity(arguments)
        cached = load_response_cache(self.cache, "knowledge-cards", identity)
        keys = sorted(cached)
        dropped = keys[0]
        cached.pop(dropped)
        store_response_cache(self.cache, "knowledge-cards", identity, cached)
        with bind_generation_checkpoints(self.cache, "job-two"):
            await self.generator.arun(**arguments)
        self.assertEqual(len(self.gateway.calls), 4)
        self.assertEqual(len(load_response_cache(self.cache, "knowledge-cards", identity)), 3)

        cached = load_response_cache(self.cache, "knowledge-cards", identity)
        cached[keys[1]]["cards"] = []
        store_response_cache(self.cache, "knowledge-cards", identity, cached)
        with bind_generation_checkpoints(self.cache, "job-three"):
            await self.generator.arun(**arguments)
        self.assertEqual(len(self.gateway.calls), 5)
        self.assertTrue(load_response_cache(self.cache, "knowledge-cards", identity)[keys[1]]["cards"])

    async def test_unvalidated_draft_is_never_cached_but_the_repaired_answer_is(self):
        self.gateway.invalid_body_once = True
        cards = await self.generate()
        self.assertTrue(cards)
        self.assertEqual(len(self.gateway.calls), 2)
        cached = load_response_cache(self.cache, "knowledge-cards", self.identity())
        self.assertEqual(len(cached), 1)
        self.assertTrue(next(iter(cached.values()))["cards"])
        await self.generate("job-two")
        self.assertEqual(len(self.gateway.calls), 2)

    async def test_concurrent_jobs_share_a_valid_cache_without_corruption(self):
        second_gateway = FakeGateway()
        second_generator = LiteLLMKnowledgeCardGenerator(second_gateway, context_window_tokens=50000,
            reserved_output_tokens=20000, response_cache_dir=self.cache)
        first = self.generate("job-a")
        second = self.generate("job-b", generator=second_generator)
        first_cards, second_cards = await asyncio.gather(first, second)
        self.assertEqual(first_cards, second_cards)
        envelope = self.read_cache()
        self.assertEqual(envelope["identity"], self.identity())
        self.assertEqual(envelope["payload_hash"],
            __import__("hashlib").sha256(json.dumps(envelope["payload"], ensure_ascii=False,
                sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest())
        self.assertEqual(len(envelope["payload"]["responses"]), 1)

    async def test_visual_batches_remain_bounded_and_cached_across_jobs(self):
        from PIL import Image
        frames = []
        for index in range(6):
            path = self.cache / f"frame-{index}.jpg"
            Image.new("RGB", (32, 24), (index * 40, 30, 40)).save(path)
            frames.append(path)
        arguments = {**self.arguments, "visual_mode": "frames", "visual_frame_paths": frames}
        with bind_generation_checkpoints(self.cache, "job-one"):
            cards = await self.generator.arun(**arguments)
        self.assertTrue(cards)
        calls = len(self.gateway.calls)
        self.assertGreaterEqual(calls, 3)
        identity = self.generator._checkpoint_identity(arguments)
        with bind_generation_checkpoints(self.cache, "job-two"):
            self.assertEqual(await self.generator.arun(**arguments), cards)
        self.assertEqual(len(self.gateway.calls), calls)
        self.assertEqual(len(load_response_cache(self.cache, "knowledge-cards", identity)), calls)


@unittest.skipUnless(CACHE_AVAILABLE, "knowledge card parallel batching is not present")
class ConcurrencyTests(unittest.IsolatedAsyncioTestCase):
    async def test_three_body_batches_are_requested_concurrently(self):
        target = ROOT / ".cache/tests"
        target.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target, prefix="cards-concurrency-") as directory:
            long = "长" * 6000
            transcript = VideoTranscriptDTO("series", "video", "完整课程", 90, [
                TranscriptSegmentDTO(0, 30, long), TranscriptSegmentDTO(30, 60, long), TranscriptSegmentDTO(60, 90, long)])
            gateway = FakeGateway(delay=0.05)
            generator = LiteLLMKnowledgeCardGenerator(gateway, context_window_tokens=50000, reserved_output_tokens=20000)
            await generator.arun(title=transcript.title, transcript=transcript, visual_mode="none")
            self.assertEqual(len(gateway.calls), 3)
            self.assertEqual(gateway.peak, 3)


if __name__ == "__main__":
    unittest.main()
