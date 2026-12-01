from pathlib import Path
import json
import unittest

from pydantic import ValidationError

from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.schemas import (
    TranscriptEnhancementPatchPayload,
)
from backend.video_summary.infrastructure.llm.litellm_transcript_enhancer import (
    LiteLLMTranscriptEnhancer,
    _build_transcript_enhancement_prompt,
    _apply_corrections,
    _safe_corrected_text,
)


VIDEO = VideoAsset(
    source_path=Path("D:/event/vsummary/.cache/tests/transcript-enhancer/video.mp4"),
    title="ROS2 机器人课程：节点、话题与坐标变换",
    duration_seconds=120.0,
)


class _FakeGateway:
    cache_identity = "fake-transcript-enhancer-gateway"

    def __init__(self, payloads):
        self.payloads = list(payloads)
        self.calls = []

    async def acomplete_structured(self, messages, *, response_model, **kwargs):
        self.calls.append((messages, response_model))
        return self.payloads.pop(0)


class TranscriptEnhancerPromptTests(unittest.TestCase):
    def test_prompt_requires_domain_context_and_conservative_term_rules(self):
        prompt = _build_transcript_enhancement_prompt(
            VIDEO,
            "zh",
            [TranscriptSegment(0.0, 3.0, "现在发布 rose 节点，然后打开 rviz")],
            1,
            1,
        )

        self.assertIn("视频标题：ROS2 机器人课程", prompt)
        self.assertIn("结合标题与本片段判断领域", prompt)
        self.assertIn("术语改写门槛", prompt)
        self.assertIn("读音或拼写上高度接近", prompt)
        self.assertIn("不输出候选和解释", prompt)
        self.assertIn("不要把普通词、口语、同义表达强行升级成专业术语", prompt)
        self.assertIn('"reviewed_segments"', prompt)
        self.assertIn('"edits"', prompt)
        self.assertIn("rose 可能是 ROS", prompt)
        self.assertIn("不要增删、合并或拆分片段", prompt)
        self.assertIn("不要仅为了补全、统一标点或空白重写一段", prompt)
        supplied = json.loads(prompt.split("待校对转写：\n", 1)[1])["segments"]
        self.assertEqual(supplied, [{"segment_id": 1, "text": "现在发布 rose 节点，然后打开 rviz"}])

    def test_cache_identity_includes_prompt_version(self):
        enhancer = LiteLLMTranscriptEnhancer(_FakeGateway([]))

        self.assertIn("context-terms-sparse-v3", enhancer.cache_identity)


class TranscriptEnhancerParsingTests(unittest.TestCase):
    def test_patch_preserves_original_timestamps_and_rejects_generated_times(self):
        fallback = [TranscriptSegment(10.0, 12.5, "发布 rose 节点")]
        raw = {"reviewed_segments": 1, "edits": [{"segment_id": 1, "original_text": "发布 rose 节点", "text": "发布 ROS 节点"}]}
        payload = TranscriptEnhancementPatchPayload.model_validate(raw)

        parsed = _apply_corrections(payload, fallback)

        self.assertEqual(parsed, [TranscriptSegment(10.0, 12.5, "发布 ROS 节点")])
        raw["edits"][0]["start_seconds"] = 99
        with self.assertRaises(ValidationError):
            TranscriptEnhancementPatchPayload.model_validate(raw)

    def test_parse_falls_back_when_segment_count_changes(self):
        fallback = [
            TranscriptSegment(0.0, 1.0, "第一段"),
            TranscriptSegment(1.0, 2.0, "第二段"),
        ]
        payload = TranscriptEnhancementPatchPayload(reviewed_segments=1, edits=[])

        self.assertIsNone(_apply_corrections(payload, fallback))

    def test_safe_text_rejects_hallucinated_expansion_and_summary(self):
        original = "这是一段足够长的课程转写内容，用来验证模型改写后的长度保护规则。"

        self.assertEqual(_safe_corrected_text(original, ""), original)
        self.assertEqual(_safe_corrected_text(original, "短"), original)
        self.assertEqual(_safe_corrected_text(original, original + "额外补写" * 100), original)
        self.assertEqual(_safe_corrected_text(original, original.replace("课程", "本节课程")), original.replace("课程", "本节课程"))

    def test_schema_requires_explicit_noop_and_strict_counts_ids_and_strings(self):
        invalid = [
            {}, {"reviewed_segments": 1}, {"edits": []},
            {"reviewed_segments": "1", "edits": []},
            {"reviewed_segments": True, "edits": []},
            {"reviewed_segments": 1, "edits": None},
            {"reviewed_segments": 1, "edits": [{"segment_id": "1", "original_text": "源", "text": "源"}]},
            {"reviewed_segments": 1, "edits": [{"segment_id": True, "original_text": "源", "text": "源"}]},
            {"reviewed_segments": 1, "edits": [{"segment_id": 1, "original_text": 1, "text": "源"}]},
            {"reviewed_segments": 1, "edits": [{"segment_id": 1, "original_text": "源", "text": ""}]},
        ]
        for raw in invalid:
            with self.subTest(raw=raw):
                with self.assertRaises(ValidationError):
                    TranscriptEnhancementPatchPayload.model_validate(raw)
        explicit = TranscriptEnhancementPatchPayload(reviewed_segments=1, edits=[])
        source = [TranscriptSegment(1, 2, "  保留空白\n与全部正文  ")]
        self.assertEqual(_apply_corrections(explicit, source), source)

    def test_patches_apply_by_id_and_reject_whole_block_atomically(self):
        source = [TranscriptSegment(1, 2, "  发布 rose  "), TranscriptSegment(2, 3, "启动 lunch")]
        changes = [{"segment_id": 2, "original_text": source[1].text, "text": "启动 launch"},
            {"segment_id": 1, "original_text": source[0].text, "text": "  发布 ROS  "}]
        payload = TranscriptEnhancementPatchPayload(reviewed_segments=2, edits=changes)
        self.assertEqual(_apply_corrections(payload, source), [
            TranscriptSegment(1, 2, "  发布 ROS  "), TranscriptSegment(2, 3, "启动 launch")])
        for bad in (
            {**changes[1], "segment_id": 3},
            {**changes[1], "segment_id": 2},
            {**changes[1], "original_text": source[0].text.strip()},
            {**changes[1], "text": " "},
            {**changes[1], "text": "额外补充内容" * 100},
        ):
            with self.subTest(bad=bad):
                invalid = TranscriptEnhancementPatchPayload(reviewed_segments=2, edits=[changes[0], bad])
                self.assertIsNone(_apply_corrections(invalid, source))
        self.assertEqual(source[0].text, "  发布 rose  ")


class TranscriptEnhancerRunTests(unittest.IsolatedAsyncioTestCase):
    async def test_enhance_uses_each_chunk_and_keeps_raw_timestamps(self):
        transcript = Transcript(
            language="zh",
            segments=[
                TranscriptSegment(0.0, 4.0, "现在发布 rose 节点。" + "背景内容" * 1600),
                TranscriptSegment(4.0, 8.0, "接着打开 rviz 查看 word 和 rose。" + "更多内容" * 1600),
            ],
        )
        gateway = _FakeGateway([TranscriptEnhancementPatchPayload(reviewed_segments=1, edits=[{
            "segment_id": 1, "original_text": segment.text,
            "text": segment.text.replace("rose", "ROS").replace("word", "world"),
        }]) for segment in transcript.segments])
        enhancer = LiteLLMTranscriptEnhancer(gateway)

        with self.assertLogs(
            "backend.video_summary.infrastructure.llm.litellm_transcript_enhancer",
            level="INFO",
        ) as captured:
            enhanced = await enhancer.enhance(VIDEO, transcript)

        self.assertEqual(len(gateway.calls), 2)
        self.assertTrue(enhanced.cacheable)
        self.assertEqual([segment.start_seconds for segment in enhanced.transcript.segments], [0.0, 4.0])
        self.assertEqual([segment.end_seconds for segment in enhanced.transcript.segments], [4.0, 8.0])
        self.assertIn("ROS 节点", enhanced.transcript.segments[0].text)
        self.assertIn("world 和 ROS", enhanced.transcript.segments[1].text)
        self.assertTrue(any("validated=True" in line for line in captured.output))

    async def test_enhance_returns_original_segments_when_model_replies_empty(self):
        transcript = Transcript(
            language="zh",
            segments=[TranscriptSegment(0.0, 3.0, "原始文本，不应被清空。")],
        )
        gateway = _FakeGateway([TranscriptEnhancementPatchPayload(reviewed_segments=0, edits=[])])
        enhancer = LiteLLMTranscriptEnhancer(gateway)

        enhanced = await enhancer.enhance(VIDEO, transcript)

        self.assertEqual(enhanced.transcript.segments, transcript.segments)
        self.assertFalse(enhanced.cacheable)


if __name__ == "__main__":
    unittest.main()
