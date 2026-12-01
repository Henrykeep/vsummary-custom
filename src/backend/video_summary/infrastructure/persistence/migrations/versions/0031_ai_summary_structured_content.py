"""Persist structured classroom-note content beside the editable Markdown."""

from alembic import op
import sqlalchemy as sa


revision = "0031_ai_summary_structured_content"
down_revision = "0030_practice_issues"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("ai_summaries", sa.Column("structured_content", sa.JSON(), nullable=True))


def downgrade():
    op.drop_column("ai_summaries", "structured_content")
