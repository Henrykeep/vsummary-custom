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

_NEGATED_PREFIX = re.compile(
    r"(?:不要|不能|不得|不可|不应|不该|无需|无须|不必|禁止|切勿|请勿|别|勿|并非|不是|没有|未|没|不)"
    r"(?:再|擅自|随意|自行|额外)?"
    r"(?:要求|允许|假定|假设|认为|把|将|默认|预设|推断|当成|当作|视为)?$"
)
_NEGATED_SUFFIX = re.compile(
    r"^(?:并)?(?:不|非|未|没)"
    r"(?:再|是|会|能|可|应|被)?"
    r"(?:成立|正确|真实|事实|给定|适用|对|采用|假定|假设)?"
)


def _premise_text(value) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", value))


def explicit_premise_reason(assumption, prompt) -> str | None:
    """Return why a literal span is not a usable question premise."""
    if not isinstance(assumption, str) or not isinstance(prompt, str):
        return None
    normalized_assumption = _premise_text(assumption).strip()
    if not normalized_assumption:
        return None
    normalized_prompt = _premise_text(prompt)
    start = 0
    occurrence = normalized_prompt.find(normalized_assumption, start)
    if occurrence < 0:
        return "假设必须逐字摘自题干中的明确条件。"
    while occurrence >= 0:
        prefix = normalized_prompt[max(0, occurrence - 24):occurrence]
        suffix_end = occurrence + len(normalized_assumption)
        suffix = normalized_prompt[suffix_end:suffix_end + 24]
        if not _NEGATED_PREFIX.search(prefix) and not _NEGATED_SUFFIX.search(suffix):
            return None
        start = occurrence + 1
        occurrence = normalized_prompt.find(normalized_assumption, start)
    return "题干只是在否定或取消该条件，不能把字面片段当作真实前提。"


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

