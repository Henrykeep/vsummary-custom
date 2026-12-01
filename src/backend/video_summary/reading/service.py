from __future__ import annotations

from backend.core.context import WorkspaceContext
from backend.video_summary.reading.contracts import ReadingMarkCreate, ReadingMarkFilters, ReadingMarkQuery


class ReadingMarkService:
    def __init__(self, repository):
        self.repository = repository

    def source(self, context: WorkspaceContext, series_id: str, video_id: str, source_kind: str, note_id=None, **options):
        return self.repository.source(context, series_id, video_id, source_kind, note_id, **options)

    def list(self, context: WorkspaceContext, query: ReadingMarkQuery):
        return self.repository.list(context, query)

    def snapshot(self, context: WorkspaceContext, filters: ReadingMarkFilters):
        return self.repository.snapshot(context, filters)

    def assert_actor(self, context: WorkspaceContext, workspace_id: str, actor_id: str):
        self.repository._assert_actor(context, workspace_id, actor_id)

    def create(self, context: WorkspaceContext, series_id: str, video_id: str, request: ReadingMarkCreate):
        return self.repository.create(context, series_id, video_id, request)

    def delete(self, context: WorkspaceContext, series_id: str, video_id: str, mark_id: str, *, expected_workspace_id: str,
               expected_actor_id: str, expected_version: int):
        return self.repository.delete(context, series_id, video_id, mark_id, expected_workspace_id=expected_workspace_id,
            expected_actor_id=expected_actor_id, expected_version=expected_version)
