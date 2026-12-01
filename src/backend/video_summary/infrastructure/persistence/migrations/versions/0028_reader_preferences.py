"""Persist private reading comfort and replay-safe preference saves."""

from alembic import op
import sqlalchemy as sa


revision = "0028_reader_preferences"
down_revision = "0027_reading_marks"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("reader_preferences",
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("actor_id", sa.String(128), primary_key=True),
        sa.Column("row_version", sa.Integer(), nullable=False),
        sa.Column("font_size", sa.Integer(), nullable=False),
        sa.Column("line_height", sa.Float(precision=53), nullable=False),
        sa.Column("line_width_px", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.create_table("reader_preference_mutations",
        sa.Column("workspace_id", sa.String(26), primary_key=True),
        sa.Column("actor_id", sa.String(128), primary_key=True),
        sa.Column("mutation_id", sa.String(36), primary_key=True),
        sa.Column("mutation_hash", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["workspace_id", "actor_id"], ["reader_preferences.workspace_id", "reader_preferences.actor_id"],
            name="fk_reader_preference_mutations_owner", ondelete="CASCADE"))


def downgrade():
    raise RuntimeError("阅读设置是用户资料，拒绝降级删除。请通过明确维护流程恢复升级前备份。")
