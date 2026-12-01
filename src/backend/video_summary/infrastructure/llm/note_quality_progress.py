"""把详记质量检查状态转交给当前任务，保持并发任务的进度隔离。"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar


_progress_sink: ContextVar[Callable[[str, str], None] | None] = ContextVar("note_quality_progress", default=None)


@contextmanager
def bind_note_quality_progress(callback: Callable[[str, str], None] | None) -> Iterator[None]:
    token = _progress_sink.set(callback)
    try:
        yield
    finally:
        _progress_sink.reset(token)


def report_note_quality_progress(stage: str, detail: str) -> None:
    callback = _progress_sink.get()
    if callback is not None:
        callback(stage, detail)
