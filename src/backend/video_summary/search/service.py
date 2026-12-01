from __future__ import annotations

from typing import Protocol

from backend.core.context import WorkspaceContext
from backend.video_summary.search.contracts import (
    WorkspaceSearchPage, WorkspaceSearchQuery, WorkspaceSearchSourcePreview, WorkspaceSearchSourcePreviewRequest,
)


class WorkspaceSearchRepository(Protocol):
    def search(self, context: WorkspaceContext, query: WorkspaceSearchQuery) -> WorkspaceSearchPage: ...
    def source_preview(self, context: WorkspaceContext, request: WorkspaceSearchSourcePreviewRequest) -> WorkspaceSearchSourcePreview: ...


class WorkspaceSearchService:
    """Search persisted source material without generation, indexing or mutations."""

    def __init__(self, repository: WorkspaceSearchRepository) -> None:
        self._repository = repository

    def search(self, context: WorkspaceContext, query: WorkspaceSearchQuery) -> WorkspaceSearchPage:
        return self._repository.search(context, query)

    def source_preview(self, context: WorkspaceContext, request: WorkspaceSearchSourcePreviewRequest) -> WorkspaceSearchSourcePreview:
        return self._repository.source_preview(context, request)
