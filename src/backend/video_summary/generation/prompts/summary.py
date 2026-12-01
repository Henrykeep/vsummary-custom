"""视频总结相关的 LLM 提示词与文本辅助函数。

集中维护「单片段总结」「整篇总结」「转写直接总结」三套提示词模板，
以及时间格式化、片段分片、模板渲染等共用工具。提示词模板使用
`string.Template` 占位符，由同模块的 `build_*` 函数负责注入。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from string import Template

from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset


# 用于让 LLM 提取单个转写片段章节大纲的提示词。
#
# 输入一段连续转写，输出该片段的主题、要点、术语以及可用于思维
# 导图的两级层级。占位符：`$video_title`、`$chunk_index`、
# `$transcript_text`。对应 `build_chunk_prompt`。
CHUNK_SUMMARY_PROMPT_TEMPLATE = (
    "你正在整理一个中文技术视频的转写片段。\n"
    "视频标题：$video_title\n"
    "这是第 $chunk_index 个片段，请输出中文 Markdown，只保留事实，不要编造。\n"
    "如果片段中存在少量 ASR 噪声或个别句子不完整，忽略噪声并提炼可确认的信息，不要写“后文文本混乱”“文本有误”“内容不清晰”等说明性废话。\n\n"
    "输出格式：\n"
    "## 片段主题\n"
    "- 用 1 句话概括本片段在讲什么\n"
    "## 关键要点\n"
    "- 按内容密度列出要点，不为条数省略独立知识点\n"
    "- 保留关键前提、推导或操作步骤、公式及变量含义、例子、反例与适用边界，并标注原文时间\n"
    "## 重要术语\n"
    "- 列出术语及简短解释\n"
    "## 可用于思维导图的层级\n"
    "- 一级主题\n"
    "- 二级主题\n\n"
    "转写如下：\n"
    "$transcript_text"
)


# 用于让 LLM 把多个片段总结聚合成结构化总结文档的提示词。
#
# 输入已生成的片段总结列表，输出包含章节、关键结论的结构化 JSON；
# 章节必须给出秒级时间区间。占位符：`$video_title`、`$video_duration`、
# `$transcript_language`、`$chunk_summaries`。对应 `build_document_prompt`。
DOCUMENT_SUMMARY_PROMPT_TEMPLATE = (
    "请基于以下中文视频片段总结，生成结构化 JSON。\n"
    "视频标题：$video_title\n"
    "视频时长：$video_duration\n"
    "识别语言：$transcript_language\n\n"
    "要求：\n"
    "1. 只输出 JSON，不要输出额外解释。\n"
    "2. 不要编造原文没有提到的内容。\n"
    "3. 章节必须给出 start_seconds 和 end_seconds，单位为秒，并严格满足 start_seconds < end_seconds。\n"
    "4. 关键结论用于速览，通常 5 到 10 条；章节内容必须覆盖所有实质主题，不因结论条数省略知识点。\n"
    "5. 每章都必须给出 image_timestamp_seconds：选择该章节范围内最具代表性的一刻，供该章节展示图片使用；不得填 null。\n"
    "6. 不要泛泛评价转写质量；关键术语、数字或步骤无法确认时标注“待核验”及对应时间，不猜测补全。\n"
    "7. 每章保留原文确有的前提、推导或操作步骤、公式、例子、反例与适用边界；输出前按片段逐项检查遗漏。不得用一般常识补造缺失推导。\n"
    "8. 章节 id 必须唯一，章节按时间排序且互不重叠，后一章 start_seconds >= 前一章 end_seconds；"
    "同一条原文转写只能归属一个章节，按转写 start_seconds 所在的 [章节 start_seconds, 章节 end_seconds) 区间归属，"
    "章节边界尽量选择原文转写的起始时间，不要把同一条转写跨章重复使用。\n\n"
    "JSON 结构：\n"
    "{\n"
    '  "title": "视频标题",\n'
    '  "one_sentence_summary": "一句话总结",\n'
    '  "core_problem": "视频核心要解决的问题",\n'
    '  "chapters": [\n'
    "    {\n"
    '      "id": "chapter-1",\n'
    '      "title": "章节标题",\n'
    '      "start_seconds": 0,\n'
    '      "end_seconds": 120,\n'
    '      "image_timestamp_seconds": 64.5,\n'
    '      "summary": "本章完整导读：解释概念、因果或操作过程，不只是主题名和一句结论；保留材料给出的具体参数及其条件",\n'
    '      "key_points": ["按独立知识点展开，包含实例中的具体配置、对比条件与验证结果，不固定条数"]\n'
    "    }\n"
    "  ],\n"
    '  "key_takeaways": ["结论1", "结论2"]\n'
    "}\n\n"
    "片段总结如下：\n"
    "$chunk_summaries"
)


# 用于让 LLM 直接基于完整转写一次性生成结构化总结文档的提示词。
#
# 与 `DOCUMENT_SUMMARY_PROMPT_TEMPLATE` 的差别是：跳过片段总结聚合步骤，
# 直接由 LLM 在转写全文上完成总结；适合较短的视频。占位符：
# `$video_title`、`$video_duration`、`$transcript_language`、`$transcript_text`。
# 对应 `build_transcript_document_prompt`。
TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE = (
    "请基于以下中文视频转写，生成结构化 JSON。\n"
    "视频标题：$video_title\n"
    "视频时长：$video_duration\n"
    "识别语言：$transcript_language\n\n"
    "要求：\n"
    "1. 只输出 JSON，不要输出额外解释。\n"
    "2. 不要编造原文没有提到的内容。\n"
    "3. 章节必须按时间顺序组织，并给出 start_seconds 和 end_seconds，单位为秒；每章必须严格满足 start_seconds < end_seconds。\n"
    "4. 关键结论用于速览，通常 5 到 10 条；章节内容必须覆盖所有实质主题，不因结论条数省略知识点。\n"
    "5. 每章都必须给出 image_timestamp_seconds：选择该章节范围内最具代表性的一刻，供该章节展示图片使用；不得填 null。\n"
    "6. 不要泛泛评价转写质量；关键术语、数字或步骤无法确认时标注“待核验”及对应时间，不猜测补全。\n"
    "7. 每章保留原文确有的前提、推导或操作步骤、公式、例子、反例与适用边界；输出前按原文从头到尾检查主题覆盖。不得用一般常识补造缺失推导。\n"
    "8. 章节 id 必须唯一，章节按时间排序且互不重叠，后一章 start_seconds >= 前一章 end_seconds；"
    "同一条原文转写只能归属一个章节，按转写 start_seconds 所在的 [章节 start_seconds, 章节 end_seconds) 区间归属，"
    "章节边界尽量选择原文转写的起始时间，不要把同一条转写跨章重复使用。\n\n"
    "JSON 结构：\n"
    "{\n"
    '  "title": "视频标题",\n'
    '  "one_sentence_summary": "一句话总结",\n'
    '  "core_problem": "视频核心要解决的问题",\n'
    '  "chapters": [\n'
    "    {\n"
    '      "id": "chapter-1",\n'
    '      "title": "章节标题",\n'
    '      "start_seconds": 0,\n'
    '      "end_seconds": 120,\n'
    '      "image_timestamp_seconds": 64.5,\n'
    '      "summary": "本章完整导读：解释概念、因果或操作过程，不只是主题名和一句结论；保留材料给出的具体参数及其条件",\n'
    '      "key_points": ["按独立知识点展开，包含实例中的具体配置、对比条件与验证结果，不固定条数"]\n'
    "    }\n"
    "  ],\n"
    '  "key_takeaways": ["结论1", "结论2"]\n'
    "}\n\n"
    "转写如下：\n"
    "$transcript_text"
)


def format_timestamp(seconds: float) -> str:
    """把秒数格式化为 `HH:MM:SS` 或 `MM:SS` 文本。

    负数会被夹到 0；超过一小时时切换到 `HH:MM:SS` 形态。

    Args:
        seconds: 时间长度（秒）。

    Returns:
        格式化后的时间字符串。
    """
    total_seconds = max(0, int(seconds))
    minutes, remaining_seconds = divmod(total_seconds, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{remaining_seconds:02d}"
    return f"{minutes:02d}:{remaining_seconds:02d}"


def chunk_segments(
    segments: list[TranscriptSegment],
    max_chars: int | None = 12000,
    *,
    fits: Callable[[list[TranscriptSegment]], bool] | None = None,
) -> list[list[TranscriptSegment]]:
    """按字符或完整请求预算分片；超长单段保留全文及原始时间，不推算子段时间。"""
    if max_chars is not None and max_chars <= 0:
        raise ValueError("max_chars must be positive")

    def within_budget(candidate: list[TranscriptSegment]) -> bool:
        return (
            (max_chars is None or sum(len(segment.text) + 32 for segment in candidate) <= max_chars)
            and (fits is None or fits(candidate))
        )

    chunks: list[list[TranscriptSegment]] = []
    current: list[TranscriptSegment] = []
    for segment in segments:
        if not segment.text.strip():
            continue
        fragments = split_text_to_fit(
            segment.text,
            lambda text: within_budget([replace(segment, text=text)]),
        )
        for fragment in fragments:
            part = replace(segment, text=fragment)
            if current and not within_budget([*current, part]):
                chunks.append(current)
                current = []
            current.append(part)
    if current:
        chunks.append(current)
    return chunks


def split_text_to_fit(text: str, fits: Callable[[str], bool]) -> list[str]:
    """按连续行优先分割完整文本；单行过长时二分边界，保留每一个字符。"""
    if fits(text):
        return [text]
    parts: list[str] = []
    start = 0
    while start < len(text):
        lower, upper = start + 1, len(text)
        end = start
        while lower <= upper:
            middle = (lower + upper) // 2
            if fits(text[start:middle]):
                end = middle
                lower = middle + 1
            else:
                upper = middle - 1
        if end == start:
            raise ValueError("Context cannot fit a single character")
        if end < len(text):
            boundary = text.rfind("\n", start, end)
            if boundary > start:
                end = boundary + 1
        parts.append(text[start:end])
        start = end
    if not parts:
        raise ValueError("Context cannot fit the request instructions")
    return parts


def build_chunk_prompt(video: VideoAsset, chunk: list[TranscriptSegment], index: int) -> str:
    """基于「单片段总结」模板构造提示词。

    Args:
        video: 视频资产，用于提供标题。
        chunk: 单个转写分片。
        index: 分片序号（从 1 开始），会作为「第 N 个片段」注入。

    Returns:
        替换好占位符的最终提示词字符串。
    """
    return _render_template(
        CHUNK_SUMMARY_PROMPT_TEMPLATE,
        video_title=video.title,
        chunk_index=str(index),
        transcript_text=segments_to_text(chunk),
    )


def build_document_prompt(
    video: VideoAsset,
    transcript: Transcript,
    chunk_summaries: list[str],
    max_visual_frames: int = 0,
) -> str:
    """基于「整篇总结」模板构造提示词。

    Args:
        video: 视频资产，用于提供标题与时长。
        transcript: 完整转写，用于提供识别语言。
        chunk_summaries: 已生成的各片段总结文本，会用空行连接。

    Returns:
        替换好占位符的最终提示词字符串。
    """
    return _render_template(
        DOCUMENT_SUMMARY_PROMPT_TEMPLATE,
        video_title=video.title,
        video_duration=format_timestamp(video.duration_seconds),
        transcript_language=transcript.language,
        chunk_summaries="\n\n".join(chunk_summaries),
        max_visual_frames=str(max(0, max_visual_frames)),
    )


def build_transcript_document_prompt(
    video: VideoAsset,
    transcript: Transcript,
    max_visual_frames: int = 0,
) -> str:
    """基于「转写直接总结」模板构造提示词（跳过片段聚合步骤）。

    Args:
        video: 视频资产，用于提供标题与时长。
        transcript: 完整转写，用于提供语言与全部片段。

    Returns:
        替换好占位符的最终提示词字符串。
    """
    return _render_template(
        TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE,
        video_title=video.title,
        video_duration=format_timestamp(video.duration_seconds),
        transcript_language=transcript.language,
        transcript_text=segments_to_text(transcript.segments),
        max_visual_frames=str(max(0, max_visual_frames)),
    )


def segments_to_text(segments: list[TranscriptSegment]) -> str:
    """把转写片段序列化为带时间戳前缀的纯文本。

    每行形如 `[HH:MM:SS-HH:MM:SS] 文本`；片段之间用换行分隔。

    Args:
        segments: 转写片段列表。

    Returns:
        可直接注入 LLM 提示词的纯文本。
    """
    lines: list[str] = []
    for segment in segments:
        start = format_timestamp(segment.start_seconds)
        end = format_timestamp(segment.end_seconds)
        lines.append(f"[{start}-{end}] {segment.text}")
    return "\n".join(lines)


def _render_template(template: str, **values: str) -> str:
    """用 `string.Template` 的语法把占位符替换为 `values`。

    Args:
        template: 含 `$name` 风格占位符的模板字符串。
        **values: 占位符名称到字符串的映射。

    Returns:
        替换完毕的字符串。

    Raises:
        KeyError: 模板中存在 `values` 未提供的占位符。
    """
    return Template(template).substitute(values)
