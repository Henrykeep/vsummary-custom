"""完整输入、稀疏修正、有界并发的字幕校正，并保留原始顺序与时间戳。"""

from __future__ import annotations

import asyncio
from dataclasses import asdict
import json
import logging
import math
from pathlib import Path
from typing import Callable

from backend.shared.llm import LiteLLMCompletionGateway
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.schemas import TranscriptEnhancementPatchPayload
from backend.video_summary.generation.cancellation import GenerationCancellationContext, cancellable_await
from backend.video_summary.generation.checkpoints import checkpoint_enabled, checkpoint_identity, implementation_fingerprint, load_checkpoint, store_checkpoint
from backend.video_summary.generation.ports import TranscriptEnhancementResult


LOGGER = logging.getLogger(__name__)
TRANSCRIPT_ENHANCER_PROMPT_VERSION = "context-terms-sparse-v3"
_REQUEST_TIMEOUT_SECONDS = 600.0
_CHECKPOINT_STAGE = "transcript-enhance"


class LiteLLMTranscriptEnhancer:
    """只输出必要修正，最多两块并行，成功块可在同一任务内恢复。

    每个分块仍提供全部原文。模型返回段号、精确源文本和修正文，不重写
    未改动的字幕与时间戳。修正先整块校验再应用，任一非法项都保留该块
    原文且禁止缓存为成功。进度只反映实际完成块数，不依赖完成顺序。
    """

    def __init__(
        self,
        gateway: LiteLLMCompletionGateway,
        *,
        chunk_timeout_seconds: float = 600.0,
        chunk_concurrency: int = 2,
    ) -> None:
        """注入 LiteLLM 网关实例并构造缓存身份字符串。

        Args:
            gateway: 提供 `acomplete_structured` 能力的 LLM 网关。
            chunk_timeout_seconds: 包含结构化修复与重试的一块总等待上限。
            chunk_concurrency: 并行块数，限 1 或 2；仍受共享网关限流器约束。
        """
        if not math.isfinite(chunk_timeout_seconds) or chunk_timeout_seconds <= 0:
            raise ValueError("chunk_timeout_seconds must be finite and positive")
        if type(chunk_concurrency) is not int or chunk_concurrency not in (1, 2):
            raise ValueError("chunk_concurrency must be 1 or 2")
        self._gateway = gateway
        self._chunk_timeout_seconds = chunk_timeout_seconds
        self._chunk_concurrency = chunk_concurrency
        gateway_identity = getattr(gateway, "cache_identity", type(gateway).__qualname__)
        self.cache_identity = "|".join([
            type(self).__module__,
            type(self).__qualname__,
            str(gateway_identity),
            TRANSCRIPT_ENHANCER_PROMPT_VERSION,
        ])

    async def enhance(
        self,
        video: VideoAsset,
        transcript: Transcript,
        cancellation: GenerationCancellationContext | None = None,
        *,
        on_progress: Callable[[float, str], None] | None = None,
    ) -> TranscriptEnhancementResult:
        """校正完整字幕，只有全部块通过校验时允许整段成功缓存。

        Args:
            video: 视频元信息，用于提示词中的标题。
            transcript: 原始转写文本。
            cancellation: 可选的取消上下文；非 `None` 时在每个分块前检查
                取消信号，并使用 `cancellable_await` 包装 LLM 调用。
            on_progress: 已完成分块的百分比与当前块说明；等待模型期间不
                推算进度。回调异常直接传播，以保留取消与任务租约保护。

        Returns:
            增强后的转写及整段缓存资格，沿用原始 `language`；若所有分块
            都被 LLM 清空则退回原始 `segments`，避免输出空转写。仅全部
            分块均通过安全校验时 `cacheable` 才为 True。

        Raises:
            GenerateCancelledError: 取消信号触发时抛出。
            TimeoutError: 当前块超过总等待上限；已经完成的块仍可恢复。
        """
        _check_cancellation(cancellation)
        chunks = _chunk_segments(transcript.segments)
        identity = self._checkpoint_identity(video, transcript, chunks) if checkpoint_enabled() else None
        chunk_identities = {
            index: checkpoint_identity({
                "source": identity, "index": index,
                "segments": [asdict(segment) for segment in chunk],
            })
            for index, chunk in enumerate(chunks, start=1)
        } if identity is not None else {}
        cached = load_checkpoint(_CHECKPOINT_STAGE, identity) if identity is not None else None
        entries = cached.get("chunks") if cached is not None and cached.get("total_chunks") == len(chunks) else None
        entries = entries if isinstance(entries, dict) else {}
        cached_chunks: dict[int, TranscriptEnhancementPatchPayload] = {}
        completed_chunks = {}
        for index, chunk in enumerate(chunks, start=1):
            restored = _validated_checkpoint_chunk(entries.get(str(index)), chunk_identities.get(index), chunk)
            if restored is not None:
                cached_chunks[index] = restored
                completed_chunks[str(index)] = {
                    "identity": chunk_identities[index], "result": restored.model_dump(mode="json"),
                }
        results: dict[int, list[TranscriptSegment]] = {}
        completed_count = 0
        cacheable = True
        next_index = 1
        stopped = False
        workers: list[asyncio.Task] = []

        def report(detail: str) -> None:
            _check_cancellation(cancellation)
            if on_progress is not None:
                on_progress(completed_count * 100.0 / len(chunks), detail)
            _check_cancellation(cancellation)

        async def worker() -> None:
            nonlocal next_index, completed_count, cacheable, stopped
            try:
                while next_index <= len(chunks) and not stopped:
                    _check_cancellation(cancellation)
                    index = next_index
                    next_index += 1
                    chunk = chunks[index - 1]
                    corrected_payload = cached_chunks.get(index)
                    restored = corrected_payload is not None
                    if not restored:
                        report(f"正在校正字幕第 {index}/{len(chunks)} 块，等待模型返回；已完成 {completed_count}/{len(chunks)} 块")
                        LOGGER.info("transcript enhancement chunk started: chunk=%d total=%d", index, len(chunks))
                        corrected_payload = await self._complete_chunk(video, transcript.language, chunk, index, len(chunks), cancellation)
                    _check_cancellation(cancellation)
                    if stopped:
                        return
                    normalized = _apply_corrections(corrected_payload, chunk)
                    valid = normalized is not None
                    cacheable = cacheable and valid
                    completed_count += 1
                    if restored:
                        detail = f"已恢复字幕校正第 {index}/{len(chunks)} 块；已完成 {completed_count}/{len(chunks)} 块"
                    elif not valid:
                        detail = f"字幕第 {index}/{len(chunks)} 块结果未通过校验，已保留原文；已处理 {completed_count}/{len(chunks)} 块"
                    else:
                        detail = f"已完成字幕校正 {completed_count}/{len(chunks)} 块（当前第 {index}/{len(chunks)} 块）"
                    report(detail)
                    # This section has no await: results, callbacks and the shared
                    # envelope update commit in one event-loop turn, with no lost writes.
                    if identity is not None and valid and not restored:
                        completed_chunks[str(index)] = {
                            "identity": chunk_identities[index], "result": corrected_payload.model_dump(mode="json"),
                        }
                        store_checkpoint(_CHECKPOINT_STAGE, identity, {"total_chunks": len(chunks), "chunks": completed_chunks})
                    results[index] = normalized if valid else chunk
                    LOGGER.info(
                        "transcript enhancement chunk completed: chunk=%d total=%d completed=%d restored=%s validated=%s",
                        index, len(chunks), completed_count, restored, valid,
                    )
            except BaseException:
                stopped = True
                current = asyncio.current_task()
                for sibling in workers:
                    if sibling is not current and not sibling.done():
                        sibling.cancel()
                raise

        workers = [asyncio.create_task(worker()) for _ in range(min(self._chunk_concurrency, len(chunks)))]
        try:
            await asyncio.gather(*workers)
        except BaseException:
            stopped = True
            for worker_task in workers:
                if not worker_task.done():
                    worker_task.cancel()
            await asyncio.gather(*workers, return_exceptions=True)
            _check_cancellation(cancellation)
            raise
        _check_cancellation(cancellation)

        return TranscriptEnhancementResult(
            transcript=Transcript(
                language=transcript.language,
                segments=[segment for index in range(1, len(chunks) + 1) for segment in results[index]] if chunks else transcript.segments,
            ),
            cacheable=cacheable,
        )

    async def _complete_chunk(
        self, video: VideoAsset, language: str, chunk: list[TranscriptSegment],
        index: int, total: int, cancellation: GenerationCancellationContext | None,
    ) -> TranscriptEnhancementPatchPayload:
        deadline = asyncio.timeout(self._chunk_timeout_seconds)
        try:
            async with deadline:
                coro = self._gateway.acomplete_structured(
                    [{"role": "user", "content": _build_transcript_enhancement_prompt(video, language, chunk, index, total)}],
                    response_model=TranscriptEnhancementPatchPayload,
                    timeout=_REQUEST_TIMEOUT_SECONDS,
                )
                return await cancellable_await(coro, cancellation) if cancellation is not None else await coro
        except TimeoutError as error:
            _check_cancellation(cancellation)
            if deadline.expired():
                raise TimeoutError(
                    f"字幕校正第 {index}/{total} 块超过 {self._chunk_timeout_seconds:g} 秒等待上限；本块未保存。"
                ) from error
            raise

    def input_cache_identity(self, video: VideoAsset, transcript: Transcript) -> str | None:
        """整段缓存与分块恢复使用相同的精确输入和实现身份。"""
        return self._checkpoint_identity(video, transcript, _chunk_segments(transcript.segments))

    def _checkpoint_identity(
        self, video: VideoAsset, transcript: Transcript, chunks: list[list[TranscriptSegment]],
    ) -> str | None:
        gateway_identity = getattr(self._gateway, "cache_identity", None)
        if not isinstance(gateway_identity, str) or not gateway_identity:
            return None
        source = Path(__file__).resolve()
        try:
            return checkpoint_identity({
                "gateway": gateway_identity, "enhancer": self.cache_identity,
                "prompt_version": TRANSCRIPT_ENHANCER_PROMPT_VERSION,
                "source_path": str(video.source_path), "title": video.title, "duration": video.duration_seconds,
                "transcript": asdict(transcript),
                "chunks": [[asdict(segment) for segment in chunk] for chunk in chunks],
                "implementation": implementation_fingerprint(tuple(str(path) for path in (
                    source, source.parents[2] / "generation" / "schemas.py",
                    source.parents[3] / "shared" / "llm" / "litellm_gateway.py",
                    source.parents[3] / "shared" / "llm" / "gateway_support.py",
                ))),
            })
        except (OSError, ValueError, TypeError):
            return None


def _check_cancellation(cancellation: GenerationCancellationContext | None) -> None:
    if cancellation is not None and cancellation.cancel_requested:
        from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
        raise GenerateCancelledError("任务已取消")


def _apply_corrections(
    payload: TranscriptEnhancementPatchPayload, chunk: list[TranscriptSegment],
) -> list[TranscriptSegment] | None:
    """Validate every edit against exact source before applying any of them."""
    try:
        payload = TranscriptEnhancementPatchPayload.model_validate(payload)
    except (TypeError, ValueError):
        return None
    if payload.reviewed_segments != len(chunk):
        return None
    edits: dict[int, str] = {}
    for edit in payload.edits:
        index = edit.segment_id - 1
        if index < 0 or index >= len(chunk) or index in edits:
            return None
        source = chunk[index]
        if edit.original_text != source.text or not source.text.strip() or not edit.text.strip():
            return None
        if _safe_corrected_text(source.text, edit.text) != edit.text.strip():
            return None
        edits[index] = edit.text
    return [
        TranscriptSegment(segment.start_seconds, segment.end_seconds, edits[index]) if index in edits else segment
        for index, segment in enumerate(chunk)
    ]


def _validated_checkpoint_chunk(
    entry: object, identity: str | None, chunk: list[TranscriptSegment],
) -> TranscriptEnhancementPatchPayload | None:
    if identity is None or not isinstance(entry, dict) or entry.get("identity") != identity:
        return None
    try:
        payload = TranscriptEnhancementPatchPayload.model_validate(entry["result"])
        return payload if _apply_corrections(payload, chunk) is not None else None
    except (KeyError, TypeError, ValueError):
        return None


def _build_transcript_enhancement_prompt(
    video: VideoAsset,
    language: str,
    segments: list[TranscriptSegment],
    index: int,
    total_chunks: int,
) -> str:
    """渲染与转写语言匹配的纠错提示词。

    Args:
        video: 视频元信息。
        language: 转写识别出的语言代码。
        segments: 当前分块内的转写段落。
        index: 当前分块序号（从 1 开始）。
        total_chunks: 分块总数。

    Returns:
        渲染完成的提示词字符串（含任务要求与待纠正 JSON）。
    """
    language_label = "中文" if language == "zh" else "原始识别语言" if language == "auto" else language.upper()
    title = video.title.strip() or "（未知）"
    return (
        f"你是一名课程字幕校对编辑，正在处理{language_label}视频的 ASR/字幕转写。\n"
        f"视频标题：{title}\n"
        f"当前片段块：{index}/{total_chunks}\n\n"
        "阅读全部段落，只做明确的 ASR 错字和专业术语纠错。结合标题与本片段判断领域，"
        "标题可能含糊，以本片段实际内容为准。重点检查英文术语、缩写、库名/包名/API 名、模型名、"
        "产品名、公式/符号、人名/公司名，以及专业课中的近音术语。\n\n"
        "术语改写门槛（必须同时满足，缺一不可）：\n"
        "1. 原词与候选术语在读音或拼写上高度接近，像是 ASR 的近音/同音误识别；\n"
        "2. 当前片段有明确语义线索支持候选，例如相邻句在讲同一概念、步骤或对象；\n"
        "3. 候选是该领域公认写法，而不是更高级、更专业的同义词；\n"
        "4. 改写不改变讲话人的事实、步骤、数字或观点。\n"
        "只有满足条件且很有把握才输出修正。上下文不足或不确定时保留原文，不输出候选和解释。\n\n"
        "禁止事项：\n"
        "- 不要把普通词、口语、同义表达强行升级成专业术语；\n"
        "- 不要翻译、总结、扩写、润色、同义改写或补写视频没说过的事实；\n"
        "- 不要仅为了补全、统一标点或空白重写一段；未必需修改的段落不输出；\n"
        "- 不要因为标题里出现某个词，就在无关句子里替换成该词；\n"
        "- 不要增删、合并或拆分片段。时间戳由程序保留，不输出时间戳。\n\n"
        "示例（不要照搬）：机器人课程讲节点、话题、rviz 时，rose 可能是 ROS；普通花名语境保留 rose。"
        "讲程序启动时 lunch 可能是 launch；讲吃饭时保留 lunch。"
        "讲坐标变换库时 transformers3d 可能是 transforms3d；无上下文则不改。\n\n"
        "只输出 JSON，必须显式包含 reviewed_segments 和 edits：\n"
        "{\n"
        f'  "reviewed_segments": {len(segments)},\n'
        '  "edits": [\n'
        '    {"segment_id": 1, "original_text": "这一段原始 text 的逐字复制", "text": "仅必要纠错后的完整这一段"}\n'
        "  ]\n"
        "}\n\n"
        f"reviewed_segments 必须等于本块完整段数 {len(segments)}。segment_id 使用输入中的编号，"
        "每个编号最多出现一次；original_text 必须与对应输入 text 完全一致，包括空白。"
        "edits 只列确需修正的段，不复制未改动段。全部正确时明确返回 edits: []，不要省略字段。\n\n"
        "待校对转写：\n"
        f"{_segments_to_json(segments)}"
    )


def _safe_corrected_text(original: str, corrected: str) -> str:
    """校验模型返回的正文，避免空文本、误删或整段扩写。

    规则：
    - 空输出回退原文；
    - 明显超长（疑似模型补写解释）回退原文；
    - 长片段被压缩到原文 35% 以下（疑似摘要化）回退原文。

    术语纠错通常只改变少量字符，因此这些阈值不会拦截正常纠错。
    """
    original_text = original.strip()
    corrected_text = corrected.strip()
    if not corrected_text:
        return original_text
    if not original_text:
        return corrected_text
    max_length = max(len(original_text) * 2 + 80, len(original_text) + 160)
    if len(corrected_text) > max_length:
        return original_text
    if len(original_text) >= 20 and len(corrected_text) < max(4, int(len(original_text) * 0.35)):
        return original_text
    return corrected_text


def _chunk_segments(segments: list[TranscriptSegment], max_chars: int = 10000) -> list[list[TranscriptSegment]]:
    """按字符上限把转写段落切成多个分块。

    算法：累加段落文本长度（每段预留 64 字符的元数据/分隔开销），超过上限
    时闭合当前块并开新块；保留空白段的位置、原文与时间戳。

    Args:
        segments: 原始转写段落列表。
        max_chars: 单个分块的近似字符数上限，默认 10000。

    Returns:
        分块后的分段列表，每个子列表是若干连续的 `TranscriptSegment`。
    """
    chunks: list[list[TranscriptSegment]] = []
    current_chunk: list[TranscriptSegment] = []
    current_size = 0

    for segment in segments:
        text = segment.text
        candidate_size = current_size + len(text) + 64
        if current_chunk and candidate_size > max_chars:
            chunks.append(current_chunk)
            current_chunk = []
            current_size = 0
        current_chunk.append(segment)
        current_size += len(text) + 64

    if current_chunk:
        chunks.append(current_chunk)
    return chunks


def _segments_to_json(segments: list[TranscriptSegment]) -> str:
    """把一组转写段落序列化为供 LLM 阅读的 JSON 字符串。

    Args:
        segments: 待序列化的转写段落列表。

    Returns:
        形如 `{"segments": [...]}` 的 JSON 文本，使用 `ensure_ascii=False`
        保留中文。
    """
    return json.dumps(
        {"segments": [{"segment_id": index, "text": segment.text}
            for index, segment in enumerate(segments, start=1)]},
        ensure_ascii=False,
        separators=(",", ":"),
    )
