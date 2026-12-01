from __future__ import annotations


class LearningEvidenceService:
    """A thin application boundary; the repository remains purely read-only."""

    def __init__(self, repository):
        self.repository = repository

    def timeline(self, context, query):
        return self.repository.timeline(context, query)
