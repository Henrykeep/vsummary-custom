from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, ForeignKeyConstraint, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.video_summary.infrastructure.persistence.models import Base, TimestampedRow


class ReaderPreference(TimestampedRow, Base):
    __tablename__ = "reader_preferences"

    workspace_id: Mapped[str] = mapped_column(String(26), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    font_size: Mapped[int] = mapped_column(Integer, nullable=False)
    line_height: Mapped[float] = mapped_column(Float(precision=53), nullable=False)
    line_width_px: Mapped[int] = mapped_column(Integer, nullable=False)


class ReaderPreferenceMutation(Base):
    __tablename__ = "reader_preference_mutations"
    __table_args__ = (ForeignKeyConstraint(
        ["workspace_id", "actor_id"],
        ["reader_preferences.workspace_id", "reader_preferences.actor_id"],
        name="fk_reader_preference_mutations_owner", ondelete="CASCADE"),)

    workspace_id: Mapped[str] = mapped_column(String(26), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    mutation_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    mutation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
