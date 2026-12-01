from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, Integer, JSON, String, Text
from sqlalchemy.dialects.mysql import LONGTEXT
from sqlalchemy.orm import Mapped, mapped_column

from backend.video_summary.infrastructure.persistence.models import Base, TimestampedRow


class ReadingMark(TimestampedRow, Base):
    __tablename__ = "reading_marks"
    __table_args__ = (Index("ix_reading_marks_library", "workspace_id", "actor_id", "deleted_at", "created_at"),
        Index("ix_reading_marks_video", "workspace_id", "actor_id", "video_id", "deleted_at"))

    workspace_id: Mapped[str] = mapped_column(String(26), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True)
    actor_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    series_id: Mapped[str] = mapped_column(String(26), ForeignKey("series.id", ondelete="CASCADE"), nullable=False)
    video_id: Mapped[str] = mapped_column(String(26), ForeignKey("videos.id", ondelete="CASCADE"), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(256), nullable=False)
    quote: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), "mysql", "mariadb"), nullable=False)
    reference: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    row_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    mutation_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
