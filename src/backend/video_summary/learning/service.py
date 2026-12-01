from __future__ import annotations

from backend.core.context import WorkspaceContext
from backend.video_summary.learning.contracts import LearningProgressUpdate


class LearningProgressService:
    def __init__(self, repository):
        self.repository = repository

    def resume(self, context: WorkspaceContext):
        return self.repository.resume(context)

    def get(self, context: WorkspaceContext, series_id: str, video_id: str):
        return self.repository.get(context, series_id, video_id)

    def update(self, context: WorkspaceContext, series_id: str, video_id: str, request: LearningProgressUpdate):
        return self.repository.update(context, series_id, video_id, request)
