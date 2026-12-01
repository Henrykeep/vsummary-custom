"""Translate stage-local producers for the retained in-memory generation facade."""

from threading import Lock

from backend.api.adapters.job_status import JobProgressAccumulator


class _WholeJobReporter:
    def __init__(self, wrapped):
        self.wrapped = wrapped
        self.progress = JobProgressAccumulator()
        self.lock = Lock()

    def update(self, stage, progress=None, detail=None):
        with self.lock:
            self.wrapped.update(stage, self.progress.advance(stage, progress, detail), detail)

    def completed(self, detail=None):
        self.update("complete", 100.0, detail)

    def failed(self, message):
        self.wrapped.failed(message)

    def cancelled(self, detail=None):
        self.wrapped.cancelled(detail)

    def is_cancel_requested(self):
        return self.wrapped.is_cancel_requested()

    def raise_if_cancelled(self):
        self.wrapped.raise_if_cancelled()


class LegacyGenerationProgressAdapter:
    """Only the library facade needs total percentages; SQL workers stay stage-local."""

    def __init__(self, generator):
        self.generator = generator

    async def run(self, **arguments):
        reporter = arguments.get("progress_reporter")
        if reporter is not None:
            arguments["progress_reporter"] = _WholeJobReporter(reporter)
        return await self.generator.run(**arguments)
