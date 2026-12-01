"""Separate voluntary retention schedules from trusted remedial practice."""

from alembic import op
import sqlalchemy as sa


revision = "0029_review_retention"
down_revision = "0028_reader_preferences"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("learning_review_items",
        sa.Column("purpose", sa.String(16), nullable=False, server_default="remediation"))


def downgrade():
    raise RuntimeError("复习目的属于用户安排资料，拒绝降级丢失目的。请通过明确维护流程恢复升级前备份。")
