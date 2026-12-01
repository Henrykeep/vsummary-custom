"""Persist private source-versioned excerpts and bookmarks."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import LONGTEXT


revision = "0027_reading_marks"
down_revision = "0026_learning_review"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("reading_marks",
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("actor_id", sa.String(128), primary_key=True),
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("series_id", sa.String(26), sa.ForeignKey("series.id", ondelete="CASCADE"), nullable=False),
        sa.Column("video_id", sa.String(26), sa.ForeignKey("videos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("title", sa.String(256), nullable=False),
        sa.Column("quote", sa.Text().with_variant(LONGTEXT(), "mysql", "mariadb"), nullable=False),
        sa.Column("reference", sa.JSON(), nullable=False),
        sa.Column("row_version", sa.Integer(), nullable=False),
        sa.Column("mutation_hash", sa.String(64), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.create_index("ix_reading_marks_library", "reading_marks", ["workspace_id", "actor_id", "deleted_at", "created_at"])
    op.create_index("ix_reading_marks_video", "reading_marks", ["workspace_id", "actor_id", "video_id", "deleted_at"])


def downgrade():
    raise RuntimeError("摘录与书签是用户资料，拒绝降级删除。请通过明确维护流程恢复升级前备份。")
