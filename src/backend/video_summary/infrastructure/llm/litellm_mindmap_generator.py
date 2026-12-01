"""基于 LiteLLM 的思维导图生成适配器。

把 `MindmapGenerator` 端口绑定到 LiteLLM 入口：使用总结数据 + 视频元信息
构造中文提示词，调用 LLM 输出非递归的节点表，再还原为前端使用的树结构。
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Literal

from backend.agent.context.budget import estimate_tokens
from backend.core.errors import UserVisibleError
from backend.shared.llm import LiteLLMCompletionGateway, build_multimodal_user_content
from backend.video_summary.generation.checkpoints import (
    checkpoint_enabled,
    checkpoint_identity,
    file_digest,
    load_checkpoint,
    store_checkpoint,
)
from backend.video_summary.generation.ports import MindmapGenerator
from backend.video_summary.generation.artifact_generation_progress import report_artifact_generation_progress
from backend.video_summary.infrastructure.llm.prompts import MINDMAP_PROMPT_TEMPLATE
from backend.video_summary.generation import FlatMindmapPayload, MindmapNodePayload
from backend.video_summary.infrastructure.visual_frame_pool import prepare_model_input_image


MindmapOutputEncoding = Literal["tree", "flat"]


class LiteLLMMindmapGenerator(MindmapGenerator):
    """通过 LiteLLM 异步调用 LLM 生成思维导图的实现。

    业务场景：在单视频生成流程结束后，基于已生成的 `summary_data` 让 LLM
    提炼出层级化的思维导图节点/边数据，供前端可视化展示。

    实现要点：
    - 提示词构造：把 `title` / `duration_seconds` / `summary_data`（JSON）
      注入到 `MINDMAP_PROMPT_TEMPLATE` 模板；
    - 输出约束：使用非递归 `FlatMindmapPayload` Pydantic schema 强制 LLM 输出结构，
      失败时由 `LiteLLMCompletionGateway` 自动重试最多 3 次；
    - 错误处理：LLM 解析失败、网关超时等异常由网关层抛出，本适配器
      不做静默兜底。
    """

    def __init__(
        self,
        gateway: LiteLLMCompletionGateway,
        *,
        output_encoding: MindmapOutputEncoding = "flat",
        context_window_tokens: int = 1_000_000,
        reserved_output_tokens: int = 20_000,
    ) -> None:
        """注入 LiteLLM 网关实例。

        Args:
            gateway: 提供 `acomplete_structured` 能力的 LLM 网关。
        """
        if output_encoding not in {"tree", "flat"}:
            raise ValueError(f"Unsupported mindmap output encoding: {output_encoding}")
        self._gateway = gateway
        self._output_encoding = output_encoding
        self._context_window_tokens = context_window_tokens
        self._reserved_output_tokens = reserved_output_tokens

    async def generate(
        self,
        *,
        title: str,
        duration_seconds: float,
        summary_data: dict[str, object],
        transcript_text: str = "",
        visual_evidence_text: str = "",
        visual_frame_paths: list[Path] | None = None,
        max_depth: int | None = None,
    ) -> dict[str, object]:
        """生成一次思维导图节点/边字典。

        Args:
            title: 视频标题，用于在提示词中给 LLM 上下文。
            duration_seconds: 视频时长（秒），仅取整后传入提示词。
            summary_data: 已生成的总结数据字典，会被 JSON 序列化后注入提示词。
            transcript_text: 完整转写；超出模型窗口时分段覆盖，不截断尾部。

        Returns:
            `MindmapNodePayload.model_dump()` 的纯字典结果，便于跨层传输
            与持久化。

        Raises:
            RuntimeError: LLM 返回无法通过 schema 校验且重试仍失败时抛出。
        """
        prompt = build_mindmap_prompt(
            title=title,
            duration_seconds=duration_seconds,
            summary_data=summary_data,
            transcript_text=transcript_text,
            visual_evidence_text=visual_evidence_text,
            output_encoding=self._output_encoding,
            max_depth=max_depth,
        )
        frames = list(visual_frame_paths or [])
        input_limit = self._input_limit()
        if self._request_tokens(prompt, frames) <= input_limit and len(frames) <= _MAX_IMAGES_PER_REQUEST:
            return await self._generate_part(prompt, frames, duration_seconds, progress_label="课程材料")

        source = (
            "完整概况 JSON：\n" + json.dumps(summary_data, ensure_ascii=False, indent=2)
            + "\n完整转写：\n" + transcript_text
            + "\n已验证画面证据：\n" + visual_evidence_text
        )
        part_depth = max_depth - 1 if max_depth is not None else None
        empty_prompt = self._part_prompt(title, duration_seconds, "", part_depth, 999999)
        text_budget = input_limit - self._request_tokens(empty_prompt, []) - 128
        if text_budget <= 0:
            raise UserVisibleError("mindmap_context_too_small", "模型上下文窗口不足以容纳导图指令，请检查模型窗口与输出预留设置。")
        parts = _split_complete_text(source, text_budget)
        branches = []
        for index, part in enumerate(parts, start=1):
            part_prompt = self._part_prompt(title, duration_seconds, part, part_depth, index)
            branches.append(await self._generate_part(part_prompt, [], duration_seconds,
                progress_label=f"文字材料 {index}/{len(parts)}"))
        if frames:
            image_prompt = self._part_prompt(
                title, duration_seconds,
                "本组为视频画面输入。只整理实际可见内容；无法确认时间时不要猜测时间，不把画面推断为讲者原话。",
                part_depth, len(parts) + 1,
            )
            images_per_request = min(
                _MAX_IMAGES_PER_REQUEST,
                (input_limit - self._request_tokens(image_prompt, [])) // _IMAGE_TOKEN_ALLOWANCE,
            )
            if images_per_request < 1:
                raise UserVisibleError("mindmap_context_too_small", "模型窗口不足以容纳导图图片输入，请增大窗口或改用文字视觉证据。")
            for offset in range(0, len(frames), images_per_request):
                batch = offset // images_per_request + 1
                batches = math.ceil(len(frames) / images_per_request)
                branches.append(await self._generate_part(image_prompt, frames[offset:offset + images_per_request], duration_seconds,
                    progress_label=f"画面材料 {batch}/{batches}"))
        return _merge_complete_maps(title, duration_seconds, branches)

    def _input_limit(self) -> int:
        available = self._context_window_tokens - self._reserved_output_tokens
        if available <= 0:
            raise UserVisibleError("mindmap_context_too_small", "模型上下文窗口必须大于输出预留空间。")
        return int(available * 0.85)

    def _request_tokens(self, prompt: str, frames: list[Path]) -> int:
        response_model = FlatMindmapPayload if self._output_encoding == "flat" else MindmapNodePayload
        return estimate_tokens(prompt) + estimate_tokens(response_model.model_json_schema()) + len(frames) * _IMAGE_TOKEN_ALLOWANCE

    def _part_prompt(self, title: str, duration: float, part: str, depth: int | None, index: int) -> str:
        prompt = build_mindmap_prompt(
            title=title, duration_seconds=duration, summary_data={}, transcript_text=part,
            output_encoding=self._output_encoding, max_depth=depth if depth is not None and depth >= 2 else None,
        )
        prompt += f"\n这是完整材料的连续第 {index} 部分；覆盖这部分的全部实质内容，根节点标题概括本部分主题。不要猜测缺失上下文。\n"
        if depth == 1:
            prompt += "本部分只输出一个根节点，无子节点；在 summary 中完整保留要点、条件与步骤，不限制正文长度。\n"
        return prompt

    async def _generate_part(self, prompt: str, frames: list[Path], duration: float, *, progress_label: str = "课程材料") -> dict[str, object]:
        if self._request_tokens(prompt, frames) > self._input_limit():
            raise UserVisibleError("mindmap_context_too_small", "导图输入超过模型窗口，请检查窗口设置；未截断课程材料。")
        response_model = FlatMindmapPayload if self._output_encoding == "flat" else MindmapNodePayload
        checkpoint_identity_value = self._part_checkpoint_identity(prompt, frames, response_model)
        if checkpoint_identity_value is not None:
            stored = load_checkpoint("mindmap", checkpoint_identity_value)
            if isinstance(stored, dict) and stored.get("version") == 1 and isinstance(stored.get("result"), dict):
                report_artifact_generation_progress("generate", f"{progress_label}已从断点恢复。")
                return stored["result"]
        prepared_frames = self._prepare_model_images(frames)
        message_content = build_multimodal_user_content(text=prompt, image_paths=prepared_frames) if prepared_frames else prompt
        report_artifact_generation_progress("generate", f"正在整理{progress_label}，等待模型响应。")

        def report_phase(phase: str) -> None:
            if phase == "first_reasoning":
                report_artifact_generation_progress("generate", f"模型正在梳理{progress_label}的知识关系。")
            elif phase == "first_content":
                report_artifact_generation_progress("generate", f"正在接收{progress_label}的导图节点，完整校验后保存。")

        payload = await self._gateway.acomplete_structured(
            [{"role": "user", "content": message_content}],
            response_model=response_model,
            retries=3,
            stream=True,
            timeout=600,
            first_chunk_timeout=180,
            first_content_timeout=360,
            stream_phase_callback=report_phase,
        )
        if isinstance(payload, FlatMindmapPayload):
            result = payload.to_tree().model_dump()
        else:
            result = payload.model_dump()
        _validate_map_times(result, duration)
        if checkpoint_identity_value is not None:
            store_checkpoint("mindmap", checkpoint_identity_value, {"version": 1, "result": result})
        report_artifact_generation_progress("generate", f"{progress_label}的导图节点已接收并校验。")
        return result

    def _part_checkpoint_identity(self, prompt: str, frames: list[Path], response_model) -> str | None:
        """Key one mindmap part by its exact prompt, schema, gateway and images."""

        if not checkpoint_enabled():
            return None
        gateway_identity = getattr(self._gateway, "cache_identity", None)
        if not isinstance(gateway_identity, str) or not gateway_identity:
            return None
        frame_digests = []
        for frame in frames:
            try:
                frame_digests.append(file_digest(frame))
            except OSError:
                return None
        return checkpoint_identity({
            "checkpoint_kind": "mindmap-part",
            "identity_version": 1,
            "gateway": gateway_identity,
            "output_encoding": self._output_encoding,
            "context_window": self._context_window_tokens,
            "reserved_output": self._reserved_output_tokens,
            "response_model": f"{response_model.__module__}.{response_model.__qualname__}",
            "response_schema": response_model.model_json_schema(),
            "prompt_sha256": checkpoint_identity(prompt),
            "frame_digests": frame_digests,
        })

    @staticmethod
    def _prepare_model_images(frames: list[Path]) -> list[Path]:
        prepared: list[Path] = []
        for frame in frames:
            try:
                prepared.append(prepare_model_input_image(frame))
            except (OSError, ValueError) as error:
                raise UserVisibleError(
                    "mindmap_image_prepare_failed",
                    "无法准备思维导图所需的模型输入图片；未改用原始大图。",
                ) from error
        return prepared


def build_mindmap_prompt(
    *,
    title: str,
    duration_seconds: float,
    summary_data: dict[str, object],
    transcript_text: str = "",
    visual_evidence_text: str = "",
    output_encoding: MindmapOutputEncoding = "flat",
    max_depth: int | None = None,
) -> str:
    """渲染思维导图提示词模板。

    Args:
        title: 视频标题。
        duration_seconds: 视频时长（秒），在模板中取整展示。
        summary_data: 总结数据字典，使用 ensure_ascii=False 以保留中文。
        transcript_text: 完整转写或已按模型窗口划分的连续片段。

    Returns:
        渲染完成的提示词字符串。
    """
    prompt = MINDMAP_PROMPT_TEMPLATE.format(
        title=title,
        duration_seconds=int(duration_seconds),
        summary_json=json.dumps(summary_data, ensure_ascii=False, indent=2),
        transcript_text=transcript_text or "",
    )
    if visual_evidence_text.strip():
        prompt = f"{prompt}\n画面证据：\n{visual_evidence_text.strip()}\n"
    if max_depth is not None:
        _validate_max_depth(max_depth)
        prompt = (
            f"{prompt}\n"
            f"本次导图应尽可能使用 {max_depth} 层（根节点为第 1 层），不得超过该层数。"
            "仅在内容不足时允许少于该层数，不要为凑层级添加空泛节点。\n"
        )
    if output_encoding == "flat":
        return (
            f"{prompt}\n"
            "输出格式使用非递归节点表：顶层只包含 nodes 数组。"
            "nodes 中每项必须包含 id、parent_id、title、summary、start_seconds、end_seconds。"
            "根节点的 parent_id 必须为 null；其它节点的 parent_id 必须是其父节点 id。"
            "不要输出 children 字段。\n"
        )
    return prompt


def _validate_max_depth(max_depth: int) -> None:
    if not 2 <= max_depth <= 5:
        raise ValueError("思维导图最大层级必须在 2 到 5 之间。")


_IMAGE_TOKEN_ALLOWANCE = 4096
_MAX_IMAGES_PER_REQUEST = 8
_REQUEST_TIMEOUT_SECONDS = 180.0


def _split_complete_text(text: str, token_budget: int) -> list[str]:
    """按连续行优先分段；单行过长时分割文本，但不丢弃任何字符。"""
    if token_budget <= 0:
        raise ValueError("token_budget must be positive")
    parts: list[str] = []
    start = 0
    while start < len(text):
        lower, upper = start + 1, len(text)
        end = start
        while lower <= upper:
            middle = (lower + upper) // 2
            if estimate_tokens(text[start:middle]) <= token_budget:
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
    return parts


def _merge_complete_maps(title: str, duration: float, branches: list[dict[str, object]]) -> dict[str, object]:
    """保留每个分段生成的全部节点与正文，不再做可能丢细节的二次摘要。"""
    def renamed(node: dict[str, object], prefix: str) -> dict[str, object]:
        return {**node, "id": prefix + str(node["id"]),
                "children": [renamed(child, prefix) for child in node.get("children", [])]}
    return {
        "id": "mindmap-root", "title": title,
        "summary": "材料超过单次模型窗口，已按连续片段完整处理；各分支保留原始知识点，未裁掉后半部分。",
        "start_seconds": 0.0, "end_seconds": duration,
        "children": [renamed(branch, f"part-{index}-") for index, branch in enumerate(branches, start=1)],
    }


def _validate_map_times(node: dict[str, object], duration: float) -> None:
    start, end = float(node.get("start_seconds", 0)), float(node.get("end_seconds", 0))
    if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end < start or end > duration:
        raise ValueError("导图节点时间必须位于视频时长内，且结束时间不早于开始时间。")
    for child in node.get("children", []):
        _validate_map_times(child, duration)
