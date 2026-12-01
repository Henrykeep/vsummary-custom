"""笔记编辑的业务冲突。"""

from __future__ import annotations

from backend.video_summary.library.models import VideoNoteDTO


class VideoNoteVersionConflictError(RuntimeError):
    """笔记已更新；调用方必须展示保存版并保留编辑草稿。"""

    def __init__(self, current_note: VideoNoteDTO) -> None:
        super().__init__("笔记已在另一窗口更新。你的草稿仍保留，请对比已保存版本后再合并。")
        self.current_note = current_note
