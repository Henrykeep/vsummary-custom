from __future__ import annotations

import re
import unicodedata


_SOURCE_META_PATTERNS = (
    re.compile(r"(?:结合|依据|根据|按照|参照|利用|基于|围绕|针对|通过|从)\s*"
        r"(?:这段|本段|上述|以上|以下|相关|所给|提供|给出的?|课程|视频|本课|本节|这段视频的?)*"
        r"(?:原|原始|课程|视频|讲解|内容|材料|文本|文字|转写|字幕){0,3}字幕"),
    re.compile(r"字幕\s*(?:中|里|内)?\s*(?:提出|提到|描述|介绍|所说|所述|给出|讲述|展示|呈现|表达|认为|指出|说明|解释|评价|分析|讨论|建议|演示)"),
    re.compile(r"(?:评价|分析|讨论|解释|说明|比较|概括|总结|判断)\s*(?:这段|本段|上述|课程|视频|原)?字幕"),
    re.compile(r"(?:结合|依据|根据|按照|参照|基于)\s*(?:这段|本段|上述|以上|以下|相关|所给|提供的?|本课|本节|课程|视频|原)?"
        r"(?:视频|讲解|内容|材料|文本|转写)(?:中|里|内|中的|里的|内的)?(?:提出|提到|描述|介绍|所说|所述|给出|讲述|展示|呈现|表达|认为|指出|说明|解释|评价|分析|讨论|建议|演示)?"),
)


def source_meta_reason(text) -> str | None:
    """Reject source-handling instructions, not subtitles as a technical topic."""
    if not isinstance(text, str):
        return None
    normalized = unicodedata.normalize("NFKC", text)
    normalized = re.sub(r"\s+", "", normalized)
    return "题目应直接描述学习对象与任务，不要要求学习者依据或评价字幕本身。" if any(
        pattern.search(normalized) for pattern in _SOURCE_META_PATTERNS) else None


def validate_learner_facing_questions(questions) -> None:
    for question in questions:
        for field in (question.prompt, question.learning_objective):
            reason = source_meta_reason(field)
            if reason:
                raise ValueError(f"{question.id}：{reason}")

