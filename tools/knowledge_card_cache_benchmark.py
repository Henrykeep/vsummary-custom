"""Offline benchmark for knowledge-card batching and cross-job response reuse.

Synthetic provider latency only; this makes no network or model calls. Run from
the repository root with the bundle Python and ``PYTHONPATH=src``.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
import re
import tempfile
import time

from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    KnowledgeCardCollectionPayload, LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO


ROOT = Path(__file__).resolve().parents[1]
LATENCY_SECONDS = 0.2
SEGMENTS = 5


class TimedGateway:
    cache_identity = "offline|benchmark|high"

    def __init__(self, latency):
        self.latency = latency
        self.calls = 0

    async def acomplete_structured(self, messages, *, response_model, request_validator, **kwargs):
        request_validator(messages, response_model)
        self.calls += 1
        await asyncio.sleep(self.latency)
        text = messages[0]["content"]
        sources = re.findall(r"<source source_id=(\S+) type=\S+>\n([\s\S]*?)\n</source>", text)
        payload = {"cards": [{"title": identifier, "kind": "concept", "summary": "已确认知识点",
            "details": ["### 原理", "", content, "", "保留条件和验证结果。"], "source_ids": [identifier],
            "tags": [], "keywords": []} for identifier, content in sources], "excluded_sources": []}
        return KnowledgeCardCollectionPayload.model_validate(payload)


def transcript():
    text = "长" * 6000
    return VideoTranscriptDTO("series", "video", "完整课程", 150, [
        TranscriptSegmentDTO(index * 30, (index + 1) * 30, text) for index in range(SEGMENTS)])


async def timed(generator, arguments):
    started = time.perf_counter()
    cards = await generator.arun(**arguments)
    return time.perf_counter() - started, len(cards)


async def main():
    target = ROOT / ".cache/tests"
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target, prefix="cards-benchmark-") as directory:
        cache = Path(directory)
        data = transcript()
        arguments = {"title": data.title, "transcript": data, "visual_mode": "none"}
        report = {"segments": SEGMENTS, "synthetic_latency_seconds": LATENCY_SECONDS}

        cold_gateway = TimedGateway(LATENCY_SECONDS)
        cold = LiteLLMKnowledgeCardGenerator(cold_gateway, context_window_tokens=50000,
            reserved_output_tokens=20000, response_cache_dir=cache)
        cold_elapsed, cold_cards = await timed(cold, arguments)
        report.update({"cold_model_calls": cold_gateway.calls, "cold_elapsed_seconds": round(cold_elapsed, 4),
            "serialized_expected_seconds": round(cold_gateway.calls * LATENCY_SECONDS, 4), "cards": cold_cards})

        warm_gateway = TimedGateway(LATENCY_SECONDS)
        warm = LiteLLMKnowledgeCardGenerator(warm_gateway, context_window_tokens=50000,
            reserved_output_tokens=20000, response_cache_dir=cache)
        warm_elapsed, warm_cards = await timed(warm, arguments)
        report.update({"warm_model_calls": warm_gateway.calls, "warm_elapsed_seconds": round(warm_elapsed, 4),
            "warm_cards": warm_cards,
            "cold_speedup_vs_serialized": round(cold_gateway.calls * LATENCY_SECONDS / cold_elapsed, 2),
            "warm_speedup_vs_serialized": round(cold_gateway.calls * LATENCY_SECONDS / warm_elapsed, 1)})
        report["same_cards"] = cold_cards == warm_cards
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
