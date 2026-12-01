"""Add private source-versioned learning practice and attempts."""

from alembic import op
import sqlalchemy as sa


revision = "0022_learning_practice"
down_revision = "0021_incremental_rag_updates"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "practice_sets",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("series_id", sa.String(26), sa.ForeignKey("series.id", ondelete="CASCADE"), nullable=False),
        sa.Column("video_id", sa.String(26), sa.ForeignKey("videos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("request_id", sa.String(36), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("job_id", sa.String(26), sa.ForeignKey("jobs.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("title", sa.String(512), nullable=False),
        sa.Column("source_version", sa.Integer(), nullable=False),
        sa.Column("source_snapshot", sa.JSON(), nullable=False),
        sa.Column("options", sa.JSON(), nullable=False),
        sa.Column("questions", sa.JSON(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("workspace_id", "actor_id", "request_id", name="uq_practice_set_request"),
    )
    op.create_index("ix_practice_sets_workspace_id", "practice_sets", ["workspace_id"])
    op.create_index("ix_practice_sets_video_id", "practice_sets", ["video_id"])
    op.create_table(
        "practice_attempts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("set_id", sa.String(36), sa.ForeignKey("practice_sets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("request_id", sa.String(36), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("job_id", sa.String(26), sa.ForeignKey("jobs.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("answers", sa.JSON(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("workspace_id", "actor_id", "request_id", name="uq_practice_attempt_request"),
    )
    op.create_index("ix_practice_attempts_set_id", "practice_attempts", ["set_id"])


def downgrade():
    op.drop_table("practice_attempts")
    op.drop_table("practice_sets")
