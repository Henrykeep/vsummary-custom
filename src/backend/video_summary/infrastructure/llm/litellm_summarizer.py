"""基于 LiteLLM 的总结生成适配器。

把 `Summarizer` 端口绑定到 LiteLLM 入口：根据上下文窗口预算自适应选择
"直接总结"或"分片并发总结 + 文档级汇总"两套路径，并支持取消传播。
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from dataclasses import asdict

from backend.core.errors import UserVisibleError
from backend.shared.llm import LiteLLMCompletionGateway
from backend.video_summary.domain.models import SummaryDocument, Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.ports import Summarizer
from backend.video_summary.generation.cancellation import GenerationCancellationContext, cancellable_await
from backend.video_summary.generation.checkpoints import checkpoint_enabled, checkpoint_identity, implementation_fingerprint, load_checkpoint, store_checkpoint
from backend.video_summary.generation.stage_cache import video_fingerprint
from backend.video_summary.generation.prompts.summary import split_text_to_fit
from backend.video_summary.generation import (
    SummaryPayload,
    build_chunk_prompt,
    build_document_prompt,
    build_transcript_document_prompt,
    chunk_segments,
    render_markdown,
)


_SUMMARY_SCHEMA_TEXT = json.dumps(SummaryPayload.model_json_schema(), ensure_ascii=False)
_REQUEST_OVERHEAD_TOKENS = 256


class LiteLLMCompletionSummarizer(Summarizer):
    """通过 LiteLLM 异步调用 LLM 生成结构化视频总结的实现。

    业务场景：在单视频生成流程中，需要基于转写文本生成可展示的 Markdown
    总结与结构化数据。本适配器在上下文窗口允许时直接整段总结，否则退化为
    "分片并发总结 → 文档级汇总"的两阶段流程。

    实现要点：
    - 提示词构造：根据所选路径调用 `build_transcript_document_prompt` /
      `build_chunk_prompt` / `build_document_prompt`，把视频元信息、转写
      段落或分片小结注入提示词；
    - 输出约束：使用 `SummaryPayload` Pydantic schema 强制 LLM 输出结构；
    - 取消传播：每次 LLM 调用通过 `cancellable_await` 包装，循环中再轮询
      `cancellation.cancel_requested`，取消时抛 `GenerateCancelledError`；
    - 配置：依赖外部注入的 `context_window_tokens` / `reserved_output_tokens` /
      `direct_summary_threshold_ratio` / `summary_chunk_concurrency`，本类
      不读取环境或设置。
    """

    def __init__(
        self,
        gateway: LiteLLMCompletionGateway,
        *,
        context_window_tokens: int,
        reserved_output_tokens: int,
        direct_summary_threshold_ratio: float,
        summary_chunk_concurrency: int = 1,
        max_visual_frames: int = 0,
    ) -> None:
        """注入 LiteLLM 网关与上下文预算参数。

        Args:
            gateway: 提供 `acomplete_structured` / `acomplete_text` 的 LLM 网关。
            context_window_tokens: 模型上下文窗口大小（token）。
            reserved_output_tokens: 需要为输出预留的 token 数。
            direct_summary_threshold_ratio: 判定是否走"直接总结"路径的
                阈值（占可用上下文的比例）。
            summary_chunk_concurrency: 分片总结阶段的并发上限，至少为 1。
        """
        self._gateway = gateway
        self._context_window_tokens = context_window_tokens
        self._reserved_output_tokens = reserved_output_tokens
        self._direct_summary_threshold_ratio = direct_summary_threshold_ratio
        self._summary_chunk_concurrency = max(1, summary_chunk_concurrency)
        self._max_visual_frames = max(0, max_visual_frames)

    async def summarize(
        self,
        video: VideoAsset,
        transcript: Transcript,
        cancellation: GenerationCancellationContext | None = None,
    ) -> SummaryDocument:
        if cancellation is not None and cancellation.cancel_requested:
            from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
            raise GenerateCancelledError("任务已取消")
        identity = self._checkpoint_identity(video, transcript) if checkpoint_enabled() else None
        cached = load_checkpoint("summary", identity) if identity is not None else None
        if cached is not None:
            try:
                summary_data = SummaryPayload.model_validate(cached["summary_data"]).model_dump()
                if not isinstance(cached["markdown"], str):
                    raise ValueError("Invalid cached Markdown")
                return SummaryDocument(markdown=cached["markdown"], summary_data=summary_data, mindmap_data=cached.get("mindmap_data"))
            except (KeyError, ValueError, TypeError):
                pass
        document = await self._summarize_uncached(video, transcript, cancellation)
        if identity is not None and not (cancellation is not None and cancellation.cancel_requested):
            store_checkpoint("summary", identity, asdict(document))
        return document

    def _checkpoint_identity(self, video: VideoAsset, transcript: Transcript) -> str | None:
        gateway_identity = getattr(self._gateway, "cache_identity", None)
        if not isinstance(gateway_identity, str) or not gateway_identity:
            return None
        generation_dir = Path(__file__).resolve().parents[2] / "generation"
        try:
            return checkpoint_identity({
                "gateway": gateway_identity, "video": video_fingerprint(video.source_path),
                "title": video.title, "duration": video.duration_seconds, "transcript": asdict(transcript),
                "context_window": self._context_window_tokens, "reserved_output": self._reserved_output_tokens,
                "direct_threshold": self._direct_summary_threshold_ratio, "max_visual_frames": self._max_visual_frames,
                "implementation": implementation_fingerprint(tuple(str(path) for path in (
                    Path(__file__), generation_dir / "prompts" / "summary.py", generation_dir / "schemas.py", generation_dir / "renderers.py",
                ))),
            })
        except (OSError, ValueError, TypeError):
            return None

    async def _summarize_uncached(
        self,
        video: VideoAsset,
        transcript: Transcript,
        cancellation: GenerationCancellationContext | None = None,
    ) -> SummaryDocument:
        """为单个视频生成结构化总结文档。

        根据提示词 token 估算与预算的对比，自适应选择两种路径之一：
        1. 提示词能装下 → 直接调用一次结构化补全得到 `SummaryPayload`；
        2. 提示词超长 → 并发分片小结，汇总也超窗时按批生成章节并完整拼合。

        Args:
            video: 视频元信息，用于提示词构造。
            transcript: 转写结果，分片与小结的输入。
            cancellation: 可选的取消上下文；非 `None` 时每次 LLM 调用均
                包装 `cancellable_await`，并在分片循环开头检查取消信号。

        Returns:
            包含 Markdown 文本与结构化字典的 `SummaryDocument`。

        Raises:
            GenerateCancelledError: 用户取消或上下文取消信号触发时抛出。
            RuntimeError: LLM 解析失败/超时等由网关层抛出的错误会原样上抛。
        """
        _check_cancellation(cancellation)
        self._input_limit()
        if not any(segment.text.strip() for segment in transcript.segments):
            raise UserVisibleError("summary_transcript_empty", "视频转写为空，无法生成概况。")
        if _should_use_direct_summary(
            video=video,
            transcript=transcript,
            context_window_tokens=self._context_window_tokens,
            reserved_output_tokens=self._reserved_output_tokens,
            direct_summary_threshold_ratio=self._direct_summary_threshold_ratio,
            max_visual_frames=self._max_visual_frames,
        ):
            payload = await self._complete_document(
                build_transcript_document_prompt(video, transcript, self._max_visual_frames), cancellation,
            )
        else:
            self._ensure_fits(build_document_prompt(video, transcript, [], self._max_visual_frames), structured=True)
            try:
                segments = chunk_segments(
                    transcript.segments, max_chars=None,
                    fits=lambda candidate: self._fits(build_chunk_prompt(video, candidate, 999999999), structured=False),
                )
            except ValueError as error:
                raise UserVisibleError(
                    "summary_context_too_small", "模型窗口不足以容纳概况分片指令和原文；请检查窗口与输出预留，未截断材料。",
                ) from error
            chunks = list(enumerate(segments, start=1))
            for index, chunk in chunks:
                self._ensure_fits(build_document_prompt(
                    video, transcript, [_chunk_source_prefix(index, chunk) + "字"], self._max_visual_frames,
                ), structured=True)
            chunk_summaries = await self._summarize_chunks(video, chunks, cancellation)
            prompt = build_document_prompt(video, transcript, chunk_summaries, self._max_visual_frames)
            if self._fits(prompt, structured=True):
                payload = await self._complete_document(prompt, cancellation)
            else:
                prompts = self._document_batches(video, transcript, chunks, chunk_summaries)
                documents = [await self._complete_document(part, cancellation) for part in prompts]
                payload = _merge_summary_payloads(video.title, documents)
        summary_data = payload.model_dump()
        return SummaryDocument(markdown=render_markdown(summary_data), summary_data=summary_data)

    def _input_limit(self) -> int:
        return _summary_input_limit(self._context_window_tokens, self._reserved_output_tokens)

    def _fits(self, prompt: str, *, structured: bool) -> bool:
        return _request_tokens(prompt, structured=structured) <= self._input_limit()

    def _ensure_fits(self, prompt: str, *, structured: bool) -> None:
        if not self._fits(prompt, structured=structured):
            raise UserVisibleError(
                "summary_context_too_small", "概况请求超过模型窗口；请检查窗口与输出预留设置，未截断原文或分片结果。",
            )

    async def _complete_document(
        self, prompt: str, cancellation: GenerationCancellationContext | None,
    ) -> SummaryPayload:
        _check_cancellation(cancellation)
        self._ensure_fits(prompt, structured=True)
        coro = self._gateway.acomplete_structured(
            [{"role": "user", "content": prompt}], response_model=SummaryPayload,
            request_validator=self._validate_structured_request,
            stream=True,
        )
        return await cancellable_await(coro, cancellation) if cancellation else await coro

    def _validate_structured_request(self, messages, response_format) -> None:
        message_tokens = _estimate_tokens(json.dumps(messages, ensure_ascii=False))
        schema = response_format.model_json_schema() if isinstance(response_format, type) else response_format
        format_tokens = _estimate_tokens(json.dumps(schema, ensure_ascii=False)) if schema is not None else 0
        available = self._context_window_tokens - self._reserved_output_tokens
        if message_tokens + format_tokens + _REQUEST_OVERHEAD_TOKENS > available:
            raise UserVisibleError(
                "summary_context_too_small",
                "完整结构化请求或格式修复信息超过模型窗口，已停止该次发送；未截断课程材料，请检查窗口与输出预留。",
            )

    def _document_batches(
        self,
        video: VideoAsset,
        transcript: Transcript,
        chunks: list[tuple[int, list[TranscriptSegment]]],
        summaries: list[str],
    ) -> list[str]:
        """先规划全部完整小结请求；超长小结分割后仍携带其原始字幕范围。"""
        def prompt_for(parts: list[str]) -> str:
            return build_document_prompt(video, transcript, parts, self._max_visual_frames)

        batches: list[str] = []
        current: list[str] = []
        for (index, segments), summary in zip(chunks, summaries, strict=True):
            prefix = _chunk_source_prefix(index, segments)
            try:
                fragments = split_text_to_fit(
                    summary, lambda text: self._fits(prompt_for([prefix + text]), structured=True),
                )
            except ValueError as error:
                raise UserVisibleError(
                    "summary_context_too_small", "模型窗口不足以容纳带来源范围的分片小结；未裁掉已生成内容。",
                ) from error
            for fragment in fragments:
                item = prefix + fragment
                if current and not self._fits(prompt_for([*current, item]), structured=True):
                    batches.append(prompt_for(current))
                    current = []
                current.append(item)
        if current:
            batches.append(prompt_for(current))
        for prompt in batches:
            self._ensure_fits(prompt, structured=True)
        return batches

    async def _summarize_chunks(
        self,
        video: VideoAsset,
        chunks: list[tuple[int, list[TranscriptSegment]]],
        cancellation: GenerationCancellationContext | None,
    ) -> list[str]:
        """并发地逐分片生成小结，结果按分片序号排序后返回。

        Args:
            video: 视频元信息，传给 `build_chunk_prompt`。
            chunks: `(index, segments)` 元组列表；`index` 用于在提示词中
                标识当前分片编号，并保证最终结果按原顺序还原。
            cancellation: 可选的取消上下文；非 `None` 时在进入协程前先检查
                取消信号，避免白白发起 LLM 调用。

        Returns:
            与输入 `chunks` 等长、按 `index` 升序排列的分片小结文本列表。
        """
        _check_cancellation(cancellation)
        prompts = [(index, build_chunk_prompt(video, chunk, index)) for index, chunk in chunks]
        for _, prompt in prompts:
            self._ensure_fits(prompt, structured=False)
        semaphore = asyncio.Semaphore(self._summary_chunk_concurrency)
        batch_failed = asyncio.Event()

        async def summarize_chunk(index: int, prompt: str) -> tuple[int, str]:
            """单个分片的小结任务：抢信号量 → 检查取消 → 调 LLM。"""
            async with semaphore:
                if batch_failed.is_set():
                    raise asyncio.CancelledError()
                if cancellation is not None and cancellation.cancel_requested:
                    from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
                    raise GenerateCancelledError("任务已取消")
                try:
                    coro = self._gateway.acomplete_text(
                        [{"role": "user", "content": prompt}]
                    )
                    summary = await cancellable_await(coro, cancellation) if cancellation else await coro
                    return index, summary
                except BaseException:
                    batch_failed.set()
                    raise

        tasks = [asyncio.create_task(summarize_chunk(index, prompt)) for index, prompt in prompts]
        try:
            results = await asyncio.gather(*tasks)
        finally:
            batch_failed.set()
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        return [summary for _, summary in sorted(results, key=lambda item: item[0])]


def _should_use_direct_summary(
    *,
    video: VideoAsset,
    transcript: Transcript,
    context_window_tokens: int,
    reserved_output_tokens: int,
    direct_summary_threshold_ratio: float,
    max_visual_frames: int,
) -> bool:
    """判定本次总结是否可以直接在一次 LLM 调用中完成。

    判定逻辑：先用 `context_window_tokens - reserved_output_tokens` 算出
    可用于输入的预算，再按 `direct_summary_threshold_ratio` 给出"直接总结"
    的预算上限；只要"直接提示词"的 token 估算不超过该上限就走直接路径。

    Args:
        video: 视频元信息。
        transcript: 转写结果。
        context_window_tokens: 模型上下文窗口大小。
        reserved_output_tokens: 为输出预留的 token 数。
        direct_summary_threshold_ratio: 直接路径占可用输入的比例。

    Returns:
        为 `True` 表示可以走"直接总结"路径；为 `False` 表示需要分片。
    """
    if not 0 < direct_summary_threshold_ratio <= 1:
        raise UserVisibleError("summary_context_invalid", "直接概况阈值必须大于 0 且不超过 1。")
    direct_summary_budget = int(_summary_input_limit(context_window_tokens, reserved_output_tokens) * direct_summary_threshold_ratio)
    direct_prompt = build_transcript_document_prompt(video, transcript, max_visual_frames)
    return _request_tokens(direct_prompt, structured=True) <= direct_summary_budget


def _summary_input_limit(context_window_tokens: int, reserved_output_tokens: int) -> int:
    if reserved_output_tokens < 0 or context_window_tokens <= reserved_output_tokens:
        raise UserVisibleError("summary_context_invalid", "模型上下文窗口必须大于输出预留，输出预留不能为负数。")
    return int((context_window_tokens - reserved_output_tokens) * 0.85)


def _request_tokens(prompt: str, *, structured: bool) -> int:
    """估算完整消息、schema 和格式包装；15% 输入余量用于计数误差及格式重试。"""
    messages = json.dumps([{"role": "user", "content": prompt}], ensure_ascii=False)
    schema_tokens = _estimate_tokens(_SUMMARY_SCHEMA_TEXT) if structured else 0
    return _estimate_tokens(messages) + schema_tokens + _REQUEST_OVERHEAD_TOKENS


def _chunk_source_prefix(index: int, segments: list[TranscriptSegment]) -> str:
    start = min(segment.start_seconds for segment in segments)
    end = max(segment.end_seconds for segment in segments)
    return (
        f"第 {index} 片小结的连续内容，原始字幕范围 {start:g}-{end:g} 秒。"
        "超长字幕拆分仍沿用原时间，不推算子片段时间；保留本部分全部知识点。\n"
    )


def _check_cancellation(cancellation: GenerationCancellationContext | None) -> None:
    if cancellation is not None and cancellation.cancel_requested:
        from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
        raise GenerateCancelledError("任务已取消")


def _merge_summary_payloads(title: str, documents: list[SummaryPayload]) -> SummaryPayload:
    """仅拼合完整正文与要点；时间重叠的章取区间并集，不生成新的时间边界。"""
    chapters = [
        {**chapter.model_dump(), "id": f"part-{index}-{chapter.id}"}
        for index, document in enumerate(documents, start=1)
        for chapter in document.chapters
    ]
    chapters.sort(key=lambda chapter: (chapter["start_seconds"], chapter["end_seconds"]))
    merged: list[dict] = []
    sectioned_ids: set[str] = set()
    for chapter in chapters:
        if merged and chapter["start_seconds"] < merged[-1]["end_seconds"]:
            previous = merged[-1]
            if previous["id"] not in sectioned_ids:
                previous["summary"] = f"#### {previous['title']}\n\n{previous['summary']}"
                sectioned_ids.add(previous["id"])
            previous["end_seconds"] = max(previous["end_seconds"], chapter["end_seconds"])
            previous["summary"] += f"\n\n#### {chapter['title']}\n\n{chapter['summary']}"
            previous["key_points"].extend(chapter["key_points"])
            if previous["image_timestamp_seconds"] is None:
                previous["image_timestamp_seconds"] = chapter["image_timestamp_seconds"]
        else:
            merged.append(chapter)
    for chapter in merged:
        if len(chapter["title"]) > 1024:
            if chapter["id"] not in sectioned_ids:
                chapter["summary"] = f"#### {chapter['title']}\n\n{chapter['summary']}"
            chapter["title"] = chapter["title"][:1023] + "…"
    core_problem = "\n\n".join(document.core_problem for document in documents)
    if len(title) > 1024:
        core_problem = f"完整视频标题：{title}\n\n{core_problem}"
        title = title[:1023] + "…"
    return SummaryPayload.model_validate({
        "title": title,
        "one_sentence_summary": "\n\n".join(document.one_sentence_summary for document in documents),
        "core_problem": core_problem,
        "chapters": merged,
        "key_takeaways": [point for document in documents for point in document.key_takeaways],
    })


def _estimate_tokens(value: str) -> int:
    """粗略估算一段字符串的 token 数。

    采用"UTF-8 字节数 / 3"近似，仅用于在送入 LLM 之前判断是否会超窗口；
    不替代真实的 tokenizer 计数。

    Args:
        value: 待估算的字符串。

    Returns:
        估算的 token 数；空字符串返回 0，非空至少返回 1。
    """
    if not value:
        return 0
    return (len(value.encode("utf-8")) + 2) // 3
