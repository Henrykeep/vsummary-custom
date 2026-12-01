"""Discover session metadata from existing snapshots without a second directory table."""

from __future__ import annotations

import re

from backend.agent.memory.context import AgentContext
from backend.agent.session.models import AgentSessionSnapshot


def chat_scope_key(context: AgentContext) -> str:
    if context.scope_type == "series" and context.series_id:
        return f"series|{context.series_id}"
    if context.scope_type == "video" and context.series_id and context.video_id:
        return f"video|{context.series_id}|{context.video_id}"
    raise ValueError("A session requires an explicit series or video scope.")


def snapshot_context(snapshot: AgentSessionSnapshot) -> AgentContext:
    """Only fill missing legacy fields from a complete, exact encoded scope."""

    context = snapshot.context.model_copy(update={"session_id": snapshot.session_id})
    encoded = snapshot.session_id.split("::", 1)[0].split("|")
    if context.scope_type == "series" and len(encoded) == 2 and encoded[0] == "series":
        context.series_id = context.series_id or encoded[1] or None
    elif context.scope_type == "video" and len(encoded) == 3 and encoded[0] == "video":
        context.series_id = context.series_id or encoded[1] or None
        context.video_id = context.video_id or encoded[2] or None
    if context.scope_type == "series":
        context.video_id = None
        context.video_title = None
    return context


def same_chat_scope(left: AgentContext, right: AgentContext) -> bool:
    try:
        return chat_scope_key(left) == chat_scope_key(right)
    except ValueError:
        return False


def is_default_session_title(title: str | None) -> bool:
    return not title or title == "当前对话" or bool(re.fullmatch(r"新对话(?:\s+\d+)?", title))


def session_title(snapshot: AgentSessionSnapshot) -> str:
    if not is_default_session_title(snapshot.title):
        return snapshot.title or "当前对话"
    first_question = next((message.content for message in snapshot.messages if message.role == "user" and message.content.strip()), "")
    normalized = " ".join(first_question.split())
    if normalized:
        return f"{normalized[:18]}..." if len(normalized) > 18 else normalized
    return snapshot.title or "当前对话"


def session_created_at(snapshot: AgentSessionSnapshot) -> str:
    return snapshot.created_at or next((message.created_at for message in snapshot.messages if message.created_at), snapshot.updated_at)
