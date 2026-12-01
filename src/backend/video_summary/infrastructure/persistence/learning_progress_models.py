from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, ForeignKeyConstraint, Index, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.video_summary.infrastructure.persistence.models import Base, TimestampedRow


class LearningProgress(TimestampedRow, Base):
    __tablename__ = "learning_progress"
    __table_args__ = (Index("ix_learning_progress_resume", "workspace_id", "actor_id", "completed", "last_studied_at"),)

    workspace_id: Mapped[str] = mapped_column(String(26), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    series_id: Mapped[str] = mapped_column(String(26), ForeignKey("series.id", ondelete="CASCADE"), primary_key=True)
    video_id: Mapped[str] = mapped_column(String(26), ForeignKey("videos.id", ondelete="CASCADE"), primary_key=True)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    source_version: Mapped[int] = mapped_column(Integer, nullable=False)
    position_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    reading: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    last_tool: Mapped[str] = mapped_column(String(32), nullable=False, default="ai-summary")
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    field_versions: Mapped[dict[str, int]] = mapped_column(JSON, nullable=False, default=dict)
    last_mutation_id: Mapped[str] = mapped_column(String(36), nullable=False)
    last_mutation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    last_studied_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class LearningProgressMutation(Base):
    __tablename__ = "learning_progress_mutations"
    __table_args__ = (ForeignKeyConstraint(
        ["workspace_id", "actor_id", "series_id", "video_id"],
        ["learning_progress.workspace_id", "learning_progress.actor_id", "learning_progress.series_id", "learning_progress.video_id"],
        name="fk_learning_progress_mutations_progress", ondelete="CASCADE"),)

    workspace_id: Mapped[str] = mapped_column(String(26), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    series_id: Mapped[str] = mapped_column(String(26), primary_key=True)
    video_id: Mapped[str] = mapped_column(String(26), primary_key=True)
    mutation_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    mutation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
