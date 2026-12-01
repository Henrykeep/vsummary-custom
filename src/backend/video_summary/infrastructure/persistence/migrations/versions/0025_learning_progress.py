"""Persist per-actor learning positions without inferring learning completion."""

from alembic import op
import sqlalchemy as sa


revision = "0025_learning_progress"
down_revision = "0024_durable_submission_keys"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("learning_progress",
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("actor_id", sa.String(128), primary_key=True),
        sa.Column("series_id", sa.String(26), sa.ForeignKey("series.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("video_id", sa.String(26), sa.ForeignKey("videos.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("row_version", sa.Integer(), nullable=False),
        sa.Column("source_version", sa.Integer(), nullable=False),
        sa.Column("position_seconds", sa.Float(), nullable=False),
        sa.Column("reading", sa.JSON(), nullable=False),
        sa.Column("last_tool", sa.String(32), nullable=False),
        sa.Column("completed", sa.Boolean(), nullable=False),
        sa.Column("field_versions", sa.JSON(), nullable=False),
        sa.Column("last_mutation_id", sa.String(36), nullable=False),
        sa.Column("last_mutation_hash", sa.String(64), nullable=False),
        sa.Column("last_studied_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.create_index("ix_learning_progress_resume", "learning_progress", ["workspace_id", "actor_id", "completed", "last_studied_at"])
    op.create_table("learning_progress_mutations",
        sa.Column("workspace_id", sa.String(26), primary_key=True),
        sa.Column("actor_id", sa.String(128), primary_key=True),
        sa.Column("series_id", sa.String(26), primary_key=True),
        sa.Column("video_id", sa.String(26), primary_key=True),
        sa.Column("mutation_id", sa.String(36), primary_key=True),
        sa.Column("mutation_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id", "actor_id", "series_id", "video_id"],
            ["learning_progress.workspace_id", "learning_progress.actor_id", "learning_progress.series_id", "learning_progress.video_id"],
            name="fk_learning_progress_mutations_progress", ondelete="CASCADE"))


def downgrade():
    raise RuntimeError("学习记录是用户资料，拒绝通过降级删除。请在明确的维护流程中恢复升级前备份。")
