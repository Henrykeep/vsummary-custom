"""Offline card generation: validated streams, visible batches and job-local resume."""

import asyncio
from dataclasses import replace
import json
from pathlib import Path
import re
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from PIL import Image

from backend.core.errors import UserVisibleError
from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.litellm_gateway import LLMOutputTruncatedError, LLMStreamIncompleteError, clear_structured_mode_cache
from backend.video_summary.generation.artifact_generation_progress import bind_artifact_generation_progress
from backend.video_summary.generation.checkpoints import bind_generation_checkpoints, load_checkpoint, store_checkpoint
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    KnowledgeCardCollectionPayload, KnowledgeCardVisualPayload, LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.knowledge_cards import GenerateVideoKnowledgeCards


ROOT = Path(__file__).resolve().parents[1]
MODULE = "backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator"


def prompt_text(messages):
    return "\n".join(message["content"] if isinstance(message["content"], str)
        else "\n".join(part["text"] for part in message["content"] if part.get("type") == "text") for message in messages)


def response_payload(messages, visual):
    text = prompt_text(messages)
    if visual:
        return {"images": [{"image_id": image_id, "facts": f"{image_id} 的已确认完整步骤", "uncertainty": ""}
            for image_id in re.findall(r"image_id: (image-\d+)", text)]}
    sources = re.findall(r"<source source_id=(\S+) type=(\S+)>\n([\s\S]*?)\n</source>", text)
    return {"cards": [{"title": identifier, "kind": "concept", "summary": "已确认知识点",
        "details": ["### 原理与步骤", "", content, "", "保留全部条件和验证结果。"], "source_ids": [identifier],
        "tags": [], "keywords": []} for identifier, _, content in sources], "excluded_sources": []}


class FakeGateway:
    cache_identity = "offline|model|high"

    def __init__(self):
        self.calls = []
        self.fail_at = None
        self.invalid_visual = False
        self.invalid_body = False
        self.invalid_body_once = False
        self.cancel_after = False

    async def acomplete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls.append((response_model, messages, kwargs))
        if self.fail_at == len(self.calls):
            raise RuntimeError("offline provider interrupted")
        kwargs["stream_phase_callback"]("first_reasoning")
        kwargs["stream_phase_callback"]("first_content")
        payload = response_payload(messages, response_model is KnowledgeCardVisualPayload)
        if response_model is KnowledgeCardVisualPayload and self.invalid_visual:
            payload["images"] = []
        if response_model is KnowledgeCardCollectionPayload and self.invalid_body:
            payload["cards"] = []
        if response_model is KnowledgeCardCollectionPayload and self.invalid_body_once:
            payload["cards"] = []
            self.invalid_body_once = False
        result = response_model.model_validate(payload)
        if self.cancel_after:
            asyncio.current_task().cancel()
        return result


class CardCheckpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        target = ROOT / ".cache/tests"
        target.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=target, prefix="cards-stream-")
        self.addCleanup(directory.cleanup)
        self.cache = Path(directory.name)
        self.frames = []
        for index in range(3):
            path = self.cache / f"frame-{index}.jpg"
            Image.new("RGB", (32, 24), (index * 50, 30, 40)).save(path)
            self.frames.append(path)
        self.transcript = VideoTranscriptDTO("series", "video", "完整课程", 70, [
            TranscriptSegmentDTO(.25, 30, "  第一部分定义和操作\n保留原句空白。  "),
            TranscriptSegmentDTO(30, 70, "末尾不能遗漏的验证结果与反例。"),
        ])
        self.gateway = FakeGateway()
        self.generator = LiteLLMKnowledgeCardGenerator(self.gateway, context_window_tokens=50000, reserved_output_tokens=4096)
        self.arguments = dict(title=self.transcript.title, transcript=self.transcript, visual_frame_paths=self.frames, visual_mode="frames")

    def checkpoint_file(self, job="job-one"):
        return self.cache / "llm-checkpoints" / job / "knowledge-cards.json"

    async def generate(self, job="job-one", **changes):
        with bind_generation_checkpoints(self.cache, job):
            return await self.generator.arun(**{**self.arguments, **changes})

    async def test_async_uses_stream_budgets_and_reports_each_validated_visual_and_body_batch(self):
        events = []
        with bind_artifact_generation_progress(lambda *event: events.append(event)):
            cards = await self.generate()
        self.assertTrue(cards)
        self.assertEqual([call[0] for call in self.gateway.calls], [KnowledgeCardVisualPayload] * 3 + [KnowledgeCardCollectionPayload])
        for _, _, kwargs in self.gateway.calls:
            self.assertTrue(kwargs["stream"])
            self.assertEqual((kwargs["timeout"], kwargs["first_chunk_timeout"], kwargs["first_content_timeout"]), (600, 180, 360))
        self.assertTrue(any("第 1/3 批画面" in event[1] and "已完成" in event[1] for event in events))
        self.assertTrue(any("第 3/3 批画面" in event[1] and "已完成" in event[1] for event in events))
        self.assertTrue(any("第 1/1 批知识卡正文" in event[1] and "已完成" in event[1] for event in events))
        self.assertTrue(any("已收到首段内容" in event[1] for event in events))
        self.assertNotIn(self.transcript.segments[0].text, json.dumps(events, ensure_ascii=False))
        for segment in self.transcript.segments:
            self.assertTrue(any(segment.text in card.details for card in cards))

    async def test_later_failure_reuses_only_validated_same_job_batches(self):
        self.gateway.fail_at = 2
        with self.assertRaises(RuntimeError):
            await self.generate()
        self.assertEqual(len(json.loads(self.checkpoint_file().read_text(encoding="utf-8"))["payload"]["responses"]), 1)
        self.gateway.fail_at = None
        events = []
        with bind_artifact_generation_progress(lambda *event: events.append(event)):
            result = await self.generate()
        self.assertEqual(len(self.gateway.calls), 5)
        self.assertTrue(any("复用" in event[1] and "第 1/3" in event[1] for event in events))
        self.assertEqual(await self.generate(), result)
        self.assertEqual(len(self.gateway.calls), 5)
        self.assertEqual(await self.generate("job-two"), result)
        self.assertEqual(len(self.gateway.calls), 9)

    async def test_invalid_cached_visual_replays_only_that_batch_and_preserves_other_successes(self):
        await self.generate()
        identity = self.generator._checkpoint_identity(self.arguments)
        with bind_generation_checkpoints(self.cache, "job-one"):
            stored = load_checkpoint("knowledge-cards", identity)
            for payload in stored["responses"].values():
                if payload.get("images", [{}])[0].get("image_id") == "image-2":
                    payload["images"] = []
            store_checkpoint("knowledge-cards", identity, stored)
        await self.generate()
        self.assertEqual(len(self.gateway.calls), 5)
        self.assertEqual(self.gateway.calls[-1][0], KnowledgeCardVisualPayload)
        self.assertIn("image_id: image-2", prompt_text(self.gateway.calls[-1][1]))

    async def test_invalid_visual_never_caches_and_invalid_body_keeps_only_prior_visual_batches(self):
        self.gateway.invalid_visual = True
        with self.assertRaises(UserVisibleError):
            await self.generate()
        self.assertFalse(self.checkpoint_file().exists())
        self.gateway.invalid_visual = False
        self.gateway.invalid_body = True
        with self.assertRaises(UserVisibleError):
            await self.generate()
        cached = json.loads(self.checkpoint_file().read_text(encoding="utf-8"))["payload"]["responses"]
        self.assertEqual(len(cached), 3)
        self.assertTrue(all("images" in value for value in cached.values()))
        before = len(self.gateway.calls)
        self.gateway.invalid_body = False
        await self.generate()
        self.assertEqual(len(self.gateway.calls), before + 1)

    async def test_post_return_cancel_is_observed_before_cache_or_publish(self):
        self.gateway.cancel_after = True
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.create_task(self.generate())
        self.assertFalse(self.checkpoint_file().exists())

    async def test_valid_body_after_coverage_repair_is_reused_without_repeating_the_failed_draft(self):
        self.gateway.invalid_body_once = True
        cards = await self.generate()
        self.assertEqual(len(self.gateway.calls), 5)
        cached = json.loads(self.checkpoint_file().read_text(encoding="utf-8"))["payload"]["responses"]
        self.assertEqual(len(cached), 4)
        self.assertEqual(await self.generate(), cards)
        self.assertEqual(len(self.gateway.calls), 5)

    async def test_all_source_model_image_and_implementation_changes_invalidate_cache(self):
        await self.generate()
        original = self.generator._checkpoint_identity(self.arguments)
        mutations = [
            {"transcript": replace(self.transcript, segments=[replace(self.transcript.segments[0], text="改动的首句"), self.transcript.segments[1]])},
            {"transcript": replace(self.transcript, segments=[self.transcript.segments[0], replace(self.transcript.segments[1], start_seconds=31)])},
            {"visual_evidence_text": "新增已确认画面事实"},
        ]
        for mutation in mutations:
            self.assertNotEqual(original, self.generator._checkpoint_identity({**self.arguments, **mutation}))
        self.gateway.cache_identity = "offline|other-model|low"
        self.assertNotEqual(original, self.generator._checkpoint_identity(self.arguments))
        self.gateway.cache_identity = "offline|model|high"
        Image.new("RGB", (32, 24), (255, 255, 255)).save(self.frames[-1])
        self.assertNotEqual(original, self.generator._checkpoint_identity(self.arguments))
        with patch(MODULE + ".implementation_fingerprint", return_value="new-implementation"):
            self.assertNotEqual(original, self.generator._checkpoint_identity(self.arguments))

    async def test_persistent_response_cache_reuses_only_validated_cards(self):
        generator = LiteLLMKnowledgeCardGenerator(self.gateway, context_window_tokens=50000,
            reserved_output_tokens=4096, response_cache_dir=self.cache)
        cards = await generator.arun(**self.arguments)
        self.assertGreater(len(self.gateway.calls), 0)

        cached_gateway = FakeGateway()
        cached_generator = LiteLLMKnowledgeCardGenerator(cached_gateway, context_window_tokens=50000,
            reserved_output_tokens=4096, response_cache_dir=self.cache)
        self.assertEqual(await cached_generator.arun(**self.arguments), cards)
        self.assertEqual(len(cached_gateway.calls), 0)

        identity = generator._checkpoint_identity(self.arguments)
        cache_file = self.cache / "llm-response-cache" / "knowledge-cards" / f"{identity}.json"
        envelope = json.loads(cache_file.read_text(encoding="utf-8"))
        for response in envelope["payload"]["responses"].values():
            if "cards" in response:
                response["cards"] = []
        cache_file.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")
        replay_gateway = FakeGateway()
        replay_generator = LiteLLMKnowledgeCardGenerator(replay_gateway, context_window_tokens=50000,
            reserved_output_tokens=4096, response_cache_dir=self.cache)
        await replay_generator.arun(**self.arguments)
        self.assertGreater(len(replay_gateway.calls), 0)

        changed_gateway = FakeGateway()
        changed_gateway.cache_identity = "offline|other-model|low"
        changed_generator = LiteLLMKnowledgeCardGenerator(changed_gateway, context_window_tokens=50000,
            reserved_output_tokens=4096, response_cache_dir=self.cache)
        await changed_generator.arun(**self.arguments)
        self.assertGreater(len(changed_gateway.calls), 0)

    async def test_without_job_or_gateway_identity_does_not_cache(self):
        await self.generator.arun(**self.arguments)
        self.assertFalse((self.cache / "llm-checkpoints").exists())
        self.gateway.cache_identity = None
        await self.generate()
        self.assertFalse((self.cache / "llm-checkpoints").exists())

    async def test_retry_after_publish_failure_reuses_all_validated_batches_and_writes_only_complete_cards(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="课程", summary={})
        workspace.get_video_transcript.return_value = self.transcript
        workspace.get_video_source.return_value = None
        workspace.save_video_knowledge_cards.side_effect = [OSError("disk full"), None]
        usecase = GenerateVideoKnowledgeCards(workspace, self.generator, visual_input="frames", max_visual_input_images=3,
            saved_visual_paths=lambda *_: self.frames)
        with bind_generation_checkpoints(self.cache, "job-one"):
            with self.assertRaises(OSError):
                await usecase.arun("series", "video")
            before = len(self.gateway.calls)
            await usecase.arun("series", "video")
        self.assertEqual(len(self.gateway.calls), before)
        self.assertEqual(workspace.save_video_knowledge_cards.call_count, 2)
        self.assertTrue(workspace.save_video_knowledge_cards.call_args.kwargs["cards"])


class ActualCardStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_gateway_preserves_stream_content_and_rejects_truncation_without_publish_or_checkpoint(self):
        root = ROOT / ".cache/tests"
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root, prefix="cards-real-stream-") as directory:
            cache = Path(directory)
            transcript = VideoTranscriptDTO("s", "v", "完整课程", 30, [TranscriptSegmentDTO(0, 30, "完整的操作、参数和实际观察结果。")])
            requests, mode = [], ["length"]

            async def provider(**kwargs):
                requests.append(kwargs)
                self.assertTrue(kwargs["stream"])
                payload = response_payload(kwargs["messages"], False)

                async def stream():
                    yield {"choices": [{"delta": {"reasoning_content": "推理不应成为卡片正文"}, "finish_reason": None}]}
                    content = json.dumps(payload, ensure_ascii=False)
                    for index in range(0, len(content), 29):
                        yield {"choices": [{"delta": {"content": content[index:index + 29]}, "finish_reason": None}]}
                    yield {"choices": [{"delta": {}, "finish_reason": mode[0]}]}
                return stream()

            gateway = LiteLLMCompletionGateway(provider="openai", model="offline-cards-model", base_url="https://offline.invalid/v1",
                api_key="offline-key", acompletion_fn=provider, completion_fn=Mock(side_effect=AssertionError("sync called")))
            generator = LiteLLMKnowledgeCardGenerator(gateway)
            workspace = Mock()
            workspace.get_video_summary.return_value = SimpleNamespace(title="完整课程", summary={})
            workspace.get_video_transcript.return_value = transcript
            usecase = GenerateVideoKnowledgeCards(workspace, generator)
            clear_structured_mode_cache()
            with bind_generation_checkpoints(cache, "job"):
                for terminal, error in [("length", LLMOutputTruncatedError), (None, LLMStreamIncompleteError)]:
                    mode[0] = terminal
                    with self.assertRaises(error):
                        await usecase.arun("s", "v")
                    workspace.save_video_knowledge_cards.assert_not_called()
                    self.assertFalse((cache / "llm-checkpoints/job/knowledge-cards.json").exists())
                mode[0] = "stop"
                await usecase.arun("s", "v")
                workspace.save_video_knowledge_cards.assert_called_once()
                cards = workspace.save_video_knowledge_cards.call_args.kwargs["cards"]
                self.assertIn(transcript.segments[0].text, cards[0].details)
                self.assertNotIn("推理不应", cards[0].details)
                before = len(requests)
                await usecase.arun("s", "v")
                self.assertEqual(len(requests), before)
            clear_structured_mode_cache()

class KnowledgeCardEventLoopTests(unittest.IsolatedAsyncioTestCase):
    async def test_slow_frame_pool_preparation_runs_off_the_event_loop(self):
        workspace = Mock()
        workspace.get_video_summary.return_value = SimpleNamespace(title="完整课程", summary={})
        workspace.get_video_transcript.return_value = VideoTranscriptDTO(
            "series", "video", "完整课程", 30,
            [TranscriptSegmentDTO(0, 30, "完整的操作、参数和实际观察结果。")],
        )
        workspace.get_video_source.return_value = SimpleNamespace(
            source_path=Path("D:/video.mp4"),
            output_dir=Path("D:/course"),
        )
        workspace.save_video_knowledge_cards.return_value = None
        workspace.get_video_knowledge_cards.return_value = SimpleNamespace(cards=[])

        started = threading.Event()
        release = threading.Event()
        timed_out = threading.Event()
        frame_paths = [Path("D:/frame.jpg")]

        def blocking_frame_pool(**_kwargs):
            started.set()
            if not release.wait(2.0):
                timed_out.set()
            return SimpleNamespace(image_paths=frame_paths)

        class Generator:
            async def arun(self, **arguments):
                return [SimpleNamespace(title="卡片")]

        usecase = GenerateVideoKnowledgeCards(
            workspace,
            Generator(),
            visual_settings_policy=lambda: ("frames", 3),
            frame_pool_builder=blocking_frame_pool,
        )
        task = asyncio.create_task(usecase.arun("series", "video"))

        self.assertTrue(await asyncio.to_thread(started.wait, 1.0))
        release.set()
        await asyncio.wait_for(task, 2.0)

        self.assertFalse(timed_out.is_set())
        workspace.save_video_knowledge_cards.assert_called_once()


if __name__ == "__main__":
    unittest.main()
