"""Persist user-managed cross-course review schedules over existing practice evidence."""

from alembic import op
import sqlalchemy as sa


revision = "0026_learning_review"
down_revision = "0025_learning_progress"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("learning_review_items",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("set_id", sa.String(36), sa.ForeignKey("practice_sets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question_id", sa.String(36), nullable=False),
        sa.Column("origin_attempt_id", sa.String(36), sa.ForeignKey("practice_attempts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("source_version", sa.Integer(), nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("row_version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("workspace_id", "actor_id", "set_id", "question_id", name="uq_learning_review_question"))
    op.create_index("ix_learning_review_items_set_id", "learning_review_items", ["set_id"])
    op.create_index("ix_learning_review_due", "learning_review_items", ["workspace_id", "actor_id", "due_at"])


def downgrade():
    op.drop_table("learning_review_items")
