"""Keep private practice questions and grading concerns with their original evidence."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME


revision = "0030_practice_issues"
down_revision = "0029_review_retention"
branch_labels = None
depends_on = None


def _timestamps():
    timestamp_type = sa.DateTime(timezone=True).with_variant(DATETIME(fsp=6), "mysql", "mariadb")
    return [sa.Column("created_at", timestamp_type, server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", timestamp_type, server_default=sa.func.now(), nullable=False)]


def upgrade():
    op.create_table("practice_issues",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("series_id", sa.String(26), sa.ForeignKey("series.id", ondelete="CASCADE"), nullable=False),
        sa.Column("video_id", sa.String(26), sa.ForeignKey("videos.id", ondelete="CASCADE"), nullable=False),
        sa.Column("set_id", sa.String(36), sa.ForeignKey("practice_sets.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question_id", sa.String(36), nullable=False),
        sa.Column("attempt_id", sa.String(36), sa.ForeignKey("practice_attempts.id", ondelete="CASCADE"), nullable=True),
        sa.Column("source_version", sa.Integer(), nullable=False),
        sa.Column("target", sa.String(16), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("row_version", sa.Integer(), nullable=False),
        sa.Column("reference_visible", sa.Boolean(), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("snapshot_hash", sa.String(64), nullable=False),
        *_timestamps())
    op.create_index("ix_practice_issue_target", "practice_issues",
        ["workspace_id", "actor_id", "set_id", "question_id", "attempt_id"])
    op.create_table("practice_issue_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("issue_id", sa.String(36), sa.ForeignKey("practice_issues.id", ondelete="CASCADE"), nullable=False),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.UniqueConstraint("issue_id", "version", name="uq_practice_issue_event_version"),
        *_timestamps())
    op.create_table("practice_issue_receipts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(26), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("actor_id", sa.String(128), nullable=False),
        sa.Column("request_id", sa.String(36), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("issue_id", sa.String(36), sa.ForeignKey("practice_issues.id", ondelete="CASCADE"), nullable=False),
        sa.Column("event_id", sa.String(36), sa.ForeignKey("practice_issue_events.id", ondelete="CASCADE"), nullable=False),
        sa.Column("operation", sa.String(16), nullable=False),
        sa.Column("accepted_version", sa.Integer(), nullable=False),
        sa.UniqueConstraint("workspace_id", "actor_id", "request_id", name="uq_practice_issue_receipt_request"),
        *_timestamps())


def downgrade():
    raise RuntimeError("本人核对记录包含用户理由与原始依据，拒绝降级删除。请通过明确维护流程恢复升级前备份。")
