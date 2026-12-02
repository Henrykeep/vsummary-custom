"""单视频思维导图生成的用例。

思维导图是总结的可视化分支表达，本模块只负责"读已有总结 → 调生成器落盘 →
回读制品"这一段；不涉及转写或总结本身。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.ports import ProgressReporter
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.library.models import VideoMindmapDTO
from backend.video_summary.library.ports import VideoLibraryReader, VideoMindmapGenerator, VisualFramePoolBuilder


LOGGER = logging.getLogger(__name__)


class GenerateVideoMindmapFromLibrary:
    """基于已有视频总结生成思维导图并落盘。

    业务场景：用户已经完成总结后，希望进一步得到可视化的思维导图；本用例
    直接复用总结数据作为生成器输入，避免重复 LLM 调用。
    前置条件：必须先存在 `VideoSummaryDTO`；缺失则短路返回 `None`。
    """

    def __init__(
        self,
        workspace: VideoLibraryReader,
        generator: VideoMindmapGenerator,
        *,
        visual_input: str = "none",
        max_visual_input_images: int | None = None,
        frame_pool_builder: VisualFramePoolBuilder | None = None,
        saved_visual_paths=None,
        visual_settings_policy: Callable[[], tuple[str, int | None]] | None = None,
    ) -> None:
        """注入只读端口与思维导图生成器。

        Args:
            workspace: 用于读取视频总结与回读最终思维导图制品。
            generator: 真正把总结数据转化为思维导图节点/边的下游端口，
                副作用是落盘到视频制品目录。
        """
        self._workspace = workspace
        self._generator = generator
        self._visual_input = visual_input
        self._max_visual_input_images = max_visual_input_images
        self._frame_pool_builder = frame_pool_builder
        self._saved_visual_paths = saved_visual_paths
        self._visual_settings_policy = visual_settings_policy

    async def run(
        self,
        series_id: str,
        video_id: str,
        progress_reporter: ProgressReporter | None = None,
        max_depth: int | None = None,
    ) -> VideoMindmapDTO | None:
        """为指定视频生成思维导图并返回最终制品 DTO。

        Args:
            series_id: 所属系列 ID。
            video_id: 视频唯一 ID。
            progress_reporter: 可选进度上报端口；为 `None` 时不进行 SSE 上报。

        Returns:
            落盘后的 `VideoMindmapDTO`；总结不存在或生成器抛 `LookupError` 时
            返回 `None`，其余异常由调用方接收。
        """
        visual_input, max_visual_input_images = self._visual_settings_policy() if self._visual_settings_policy is not None else (
            self._visual_input, self._max_visual_input_images,
        )
        summary = self._workspace.get_video_summary(series_id, video_id)
        if summary is None:
            return None

        transcript = self._workspace.get_video_transcript(series_id, video_id)
        transcript_text = "\n".join(
            f"[{segment.start_seconds:.3f}-{segment.end_seconds:.3f}] {segment.text}"
            for segment in transcript.segments
        ) if transcript is not None else ""
        visual_reader = getattr(self._workspace, "get_video_ai_summary_visual_evidence", None)
        visual_evidence = visual_reader(series_id, video_id) if visual_input != "none" and callable(visual_reader) else None
        visual_evidence_text = "\n".join(frame.text for frame in visual_evidence.frames) if visual_evidence is not None else ""
        source = self._workspace.get_video_source(series_id, video_id) if visual_input == "frames" else None
        visual_frame_paths = []
        try:
            visual_frame_paths = await asyncio.to_thread(
                _visual_frame_pool_paths,
                source,
                visual_input=visual_input,
                max_visual_input_images=max_visual_input_images, frame_pool_builder=self._frame_pool_builder,
            )
        except GenerateCancelledError:
            raise
        except Exception as error:
            LOGGER.warning("Mindmap frame extraction failed; checking saved visual sources (%s).", type(error).__name__)
        if not visual_frame_paths and visual_input == "frames" and self._saved_visual_paths is not None:
            try:
                visual_frame_paths = [path for path in self._saved_visual_paths(series_id, video_id) if path.is_file()][:max_visual_input_images]
            except GenerateCancelledError:
                raise
            except Exception as error:
                LOGGER.warning("Saved mindmap visual frames are unavailable (%s).", type(error).__name__)
            if visual_frame_paths and progress_reporter is not None:
                progress_reporter.update("generate", None, "无法重新抽帧，本次使用已保存的视频画面生成导图。")
        if visual_input == "frames" and not visual_frame_paths:
            if not visual_evidence_text.strip():
                raise UserVisibleError(
                    "mindmap_visual_input_unavailable",
                    "精细模式未获得可用视频画面，也没有已保存的视觉证据。请检查媒体后重试，或明确选择纯文本模式；未静默降级。",
                )
            if progress_reporter is not None:
                progress_reporter.update("generate", None, "精细画面不可用，本次使用已保存的视觉证据；不会重新读取画面。")
        if visual_input == "evidence" and not visual_evidence_text.strip():
            raise UserVisibleError("mindmap_visual_evidence_unavailable", "没有可用的已保存视觉证据。请先生成带画面理解的 AI 概括，或选择纯文本模式。")

        try:
            arguments = {
                "series_id": series_id,
                "video_id": video_id,
                "summary_data": summary.summary,
                "transcript_text": transcript_text,
                "progress_reporter": progress_reporter,
                "max_depth": max_depth,
                "visual_mode": visual_input,
            }
            if visual_evidence_text:
                arguments["visual_evidence_text"] = visual_evidence_text
            if visual_frame_paths:
                arguments["visual_frame_paths"] = visual_frame_paths
            await self._generator.run(**arguments)
        except LookupError:
            return None
        return self._workspace.get_video_mindmap(series_id, video_id)


def _visual_frame_pool_paths(source, *, visual_input: str, max_visual_input_images: int | None, frame_pool_builder: VisualFramePoolBuilder | None):
    if visual_input != "frames" or source is None or max_visual_input_images is None or frame_pool_builder is None:
        return []
    return frame_pool_builder(
        video_path=source.source_path,
        output_dir=source.output_dir,
        max_input_images=max_visual_input_images,
    ).image_paths
