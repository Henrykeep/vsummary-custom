from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Integer, JSON, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.mysql import DATETIME
from sqlalchemy.orm import Mapped, mapped_column

from backend.video_summary.infrastructure.persistence.models import Base, TimestampedRow


class PracticeIssueTimestampedRow(TimestampedRow):
    """Preserve original receipt timestamps across MySQL reads and replays."""

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True).with_variant(DATETIME(fsp=6), "mysql", "mariadb"),
        server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True).with_variant(DATETIME(fsp=6), "mysql", "mariadb"),
        server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PracticeIssue(PracticeIssueTimestampedRow, Base):
    __tablename__ = "practice_issues"
    __table_args__ = (Index("ix_practice_issue_target", "workspace_id", "actor_id", "set_id", "question_id", "attempt_id"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    series_id: Mapped[str] = mapped_column(ForeignKey("series.id", ondelete="CASCADE"), nullable=False)
    video_id: Mapped[str] = mapped_column(ForeignKey("videos.id", ondelete="CASCADE"), nullable=False)
    set_id: Mapped[str] = mapped_column(ForeignKey("practice_sets.id", ondelete="CASCADE"), nullable=False)
    question_id: Mapped[str] = mapped_column(String(36), nullable=False)
    attempt_id: Mapped[str | None] = mapped_column(ForeignKey("practice_attempts.id", ondelete="CASCADE"), nullable=True)
    source_version: Mapped[int] = mapped_column(Integer, nullable=False)
    target: Mapped[str] = mapped_column(String(16), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    reference_visible: Mapped[bool] = mapped_column(Boolean, nullable=False)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    snapshot_hash: Mapped[str] = mapped_column(String(64), nullable=False)


class PracticeIssueEvent(PracticeIssueTimestampedRow, Base):
    __tablename__ = "practice_issue_events"
    __table_args__ = (UniqueConstraint("issue_id", "version", name="uq_practice_issue_event_version"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    issue_id: Mapped[str] = mapped_column(ForeignKey("practice_issues.id", ondelete="CASCADE"), nullable=False)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)


class PracticeIssueReceipt(PracticeIssueTimestampedRow, Base):
    __tablename__ = "practice_issue_receipts"
    __table_args__ = (UniqueConstraint("workspace_id", "actor_id", "request_id", name="uq_practice_issue_receipt_request"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    request_id: Mapped[str] = mapped_column(String(36), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    issue_id: Mapped[str] = mapped_column(ForeignKey("practice_issues.id", ondelete="CASCADE"), nullable=False)
    event_id: Mapped[str] = mapped_column(ForeignKey("practice_issue_events.id", ondelete="CASCADE"), nullable=False)
    operation: Mapped[str] = mapped_column(String(16), nullable=False)
    accepted_version: Mapped[int] = mapped_column(Integer, nullable=False)
