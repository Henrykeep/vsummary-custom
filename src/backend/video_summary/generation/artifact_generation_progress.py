"""Task-local progress for independently generated learning artifacts."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar


_progress_sink: ContextVar[Callable[[str, str, float | None], None] | None] = ContextVar(
    "artifact_generation_progress", default=None,
)


@contextmanager
def bind_artifact_generation_progress(
    callback: Callable[[str, str, float | None], None] | None,
) -> Iterator[None]:
    token = _progress_sink.set(callback)
    try:
        yield
    finally:
        _progress_sink.reset(token)


def report_artifact_generation_progress(
    stage: str, detail: str, progress: float | None = None,
) -> None:
    callback = _progress_sink.get()
    if callback is not None:
        callback(stage, detail, progress)
