"""知识卡生成与落盘的用例。

知识卡是基于完整课程原文整理出的"卡片式"知识条目，区别于总结本身，
更偏问答/概念粒度；本模块把"调用生成器 → 写回制品 → 触发索引刷新"封装为
单一用例，供 API 路由直接调用。
"""

from __future__ import annotations

from collections.abc import Callable

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.artifact_generation_progress import report_artifact_generation_progress
from backend.video_summary.library.models import VideoKnowledgeCardsDTO
from backend.video_summary.library.ports import KnowledgeCardGenerator, VideoKnowledgeCardStore, VisualFramePoolBuilder, WorkspaceIndexRefresher


class GenerateVideoKnowledgeCards:
    """基于完整课程原文生成知识卡并落盘。

    业务场景：在视频已经完成总结后，用户希望进一步获得"问答/概念卡"形式的
    可记忆知识；本用例读取完整原文 → 调用生成器 → 写回制品目录 → 视情况触发
    RAG 索引刷新，使得后续 Agent 检索能即时看到新增的知识卡。

    前置条件：课程处理已完成且完整原文存在。缺少总结时返回 `None`；
    缺原文或精细模式缺画面时明确报错，避免发布来源不完整的卡片。
    """

    def __init__(
        self,
        workspace: VideoKnowledgeCardStore,
        generator: KnowledgeCardGenerator,
        index_refresher: WorkspaceIndexRefresher | None = None,
        *,
        visual_input: str = "none",
        max_visual_input_images: int | None = None,
        frame_pool_builder: VisualFramePoolBuilder | None = None,
        saved_visual_paths=None,
        visual_settings_policy: Callable[[], tuple[str, int | None]] | None = None,
    ) -> None:
        """注入读/写知识卡的复合端口、生成器与可选的索引刷新器。

        Args:
            workspace: 同时承担"读制品 + 写知识卡"的复合端口。
            generator: 纯函数式的知识卡生成器（不落盘）。
            index_refresher: 落盘后用于把新知识卡 upsert 进 RAG 索引的刷新器，
                若为 `None` 则跳过索引刷新（适用于只读/测试场景）。
        """
        self._workspace = workspace
        self._generator = generator
        self._index_refresher = index_refresher
        self._visual_input = visual_input
        self._max_visual_input_images = max_visual_input_images
        self._frame_pool_builder = frame_pool_builder
        self._saved_visual_paths = saved_visual_paths
        self._visual_settings_policy = visual_settings_policy

    def run(self, series_id: str, video_id: str):
        workflow = self._card_requests(series_id, video_id)
        try:
            request = next(workflow)
        except StopIteration as completed:
            return completed.value
        cards = self._generator.run(**request)
        try:
            workflow.send(cards)
        except StopIteration as completed:
            return completed.value
        raise AssertionError('Knowledge card workflow must finish after generation.')

    async def arun(self, series_id: str, video_id: str):
        workflow = self._card_requests(series_id, video_id)
        try:
            request = next(workflow)
        except StopIteration as completed:
            return completed.value
        cards = await self._generator.arun(**request)
        try:
            workflow.send(cards)
        except StopIteration as completed:
            return completed.value
        raise AssertionError('Knowledge card workflow must finish after generation.')

    def _card_requests(self, series_id: str, video_id: str) -> VideoKnowledgeCardsDTO | None:
        """为指定视频生成知识卡并落盘，返回最终制品 DTO。

        Args:
            series_id: 所属系列 ID。
            video_id: 视频唯一 ID。

        Returns:
            落盘后的 `VideoKnowledgeCardsDTO`；若视频源或总结不存在则返回 `None`，
            不会抛异常（由调用方决定如何处理"未生成"场景）。
        """
        visual_input, max_visual_input_images = self._visual_settings_policy() if self._visual_settings_policy else (self._visual_input, self._max_visual_input_images)
        if visual_input not in {"none", "evidence", "frames"}:
            raise ValueError("知识卡视觉模式无效。")
        source = self._workspace.get_video_source(series_id, video_id) if visual_input == "frames" else None

        summary = self._workspace.get_video_summary(series_id, video_id)
        if summary is None:
            return None
        transcript = self._workspace.get_video_transcript(series_id, video_id)
        if transcript is None or not any(segment.text.strip() for segment in transcript.segments):
            raise UserVisibleError("knowledge_cards_transcript_missing", "知识卡需要完整课程原文，请先提取或恢复原文。已有卡片不会被覆盖。")

        visual_reader = getattr(self._workspace, "get_video_ai_summary_visual_evidence", None)
        visual_evidence = visual_reader(series_id, video_id) if visual_input == "evidence" and callable(visual_reader) else None
        visual_evidence_text = "\n".join(f"[{frame.timestamp_seconds:.3f}s] {frame.text}" for frame in visual_evidence.frames if frame.text.strip()) if visual_evidence is not None else ""
        if visual_input == "evidence" and not visual_evidence_text.strip():
            raise UserVisibleError("knowledge_cards_visual_evidence_missing", "标准模式需要已保存的画面证据。请先开启多模态生成 AI 概括，或选择基础/精细模式；未静默改用纯文字模式，已有卡片保持不变。")
        arguments = {"title": transcript.title, "transcript": transcript, "visual_mode": visual_input}
        visual_frame_paths = _visual_frame_pool_paths(
            source,
            visual_input=visual_input,
            max_visual_input_images=max_visual_input_images, frame_pool_builder=self._frame_pool_builder,
        )
        if source is None and visual_input == 'frames' and self._saved_visual_paths is not None:
            visual_frame_paths = self._saved_visual_paths(series_id, video_id)[:max_visual_input_images]
        if visual_input == "frames" and not visual_frame_paths:
            raise UserVisibleError("knowledge_cards_visual_input_missing", "精细模式需要课程画面，但当前没有可读取的帧；请恢复视频或画面后重试，未静默改用纯文字模式。")
        if visual_frame_paths:
            arguments["visual_frame_paths"] = visual_frame_paths
        if visual_evidence_text:
            arguments["visual_evidence_text"] = visual_evidence_text
        cards = yield arguments
        report_artifact_generation_progress("knowledge_cards_save", "全部知识卡片已通过校验，正在保存。")
        self._workspace.save_video_knowledge_cards(
            series_id,
            video_id,
            title=summary.title,
            cards=cards,
        )
        if self._index_refresher is not None:
            self._index_refresher.upsert_video(series_id, video_id)
        return self._workspace.get_video_knowledge_cards(series_id, video_id)


def _visual_frame_pool_paths(source, *, visual_input: str, max_visual_input_images: int | None, frame_pool_builder: VisualFramePoolBuilder | None):
    if visual_input != "frames" or source is None or max_visual_input_images is None or frame_pool_builder is None:
        return []
    return frame_pool_builder(
        video_path=source.source_path,
        output_dir=source.output_dir,
        max_input_images=max_visual_input_images,
    ).image_paths
