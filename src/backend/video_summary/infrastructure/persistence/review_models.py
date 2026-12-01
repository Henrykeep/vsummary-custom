from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from backend.video_summary.infrastructure.persistence.models import Base, TimestampedRow


class LearningReviewItem(TimestampedRow, Base):
    __tablename__ = "learning_review_items"
    __table_args__ = (
        UniqueConstraint("workspace_id", "actor_id", "set_id", "question_id", name="uq_learning_review_question"),
        Index("ix_learning_review_due", "workspace_id", "actor_id", "due_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False)
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    set_id: Mapped[str] = mapped_column(ForeignKey("practice_sets.id", ondelete="CASCADE"), nullable=False, index=True)
    question_id: Mapped[str] = mapped_column(String(36), nullable=False)
    origin_attempt_id: Mapped[str] = mapped_column(ForeignKey("practice_attempts.id", ondelete="CASCADE"), nullable=False)
    source_version: Mapped[int] = mapped_column(Integer, nullable=False)
    purpose: Mapped[str] = mapped_column(String(16), nullable=False, default="remediation", server_default="remediation")
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
