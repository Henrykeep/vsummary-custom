"""Shared Windows subprocess flags for console-less child processes.

On non-Windows platforms every helper resolves to 0, so callers can pass the
result to ``creationflags`` unconditionally.
"""

from __future__ import annotations

import subprocess


def no_window_flags() -> int:
    """Hide the child console window on Windows."""
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def background_process_flags() -> int:
    """Detach a background child from the parent console and process group."""
    return (
        getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        | getattr(subprocess, "DETACHED_PROCESS", 0)
        | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    )
