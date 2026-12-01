from __future__ import annotations


class ReviewService:
    def __init__(self, repository):
        self.repository = repository

    def list_items(self, context, **filters):
        return self.repository.list_items(context, **filters)

    def add(self, context, request):
        return self.repository.add(context, request)

    def schedule(self, context, review_id, request):
        return self.repository.schedule(context, review_id, request)

    def remove(self, context, review_id, *, expected_version):
        return self.repository.remove(context, review_id, expected_version=expected_version)
