"""Widen complete transcripts, summaries and notes without shortening existing content."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import LONGTEXT


revision = "0023_long_learning_content"
down_revision = "0022_learning_practice"
branch_labels = None
depends_on = None

CONTENT_COLUMNS = (
    ("transcript_segments", "text"),
    ("summaries", "markdown"),
    ("summary_chapters", "body"),
    ("notes", "content"),
    ("ai_summaries", "content"),
    ("ai_summary_visual_evidence", "text"),
)


def upgrade():
    if op.get_bind().dialect.name not in {"mysql", "mariadb"}:
        return
    for table_name, column_name in CONTENT_COLUMNS:
        op.alter_column(table_name, column_name, type_=LONGTEXT(), existing_type=sa.Text(), existing_nullable=False)


def downgrade():
    if op.get_bind().dialect.name in {"mysql", "mariadb"}:
        raise RuntimeError(
            "Refusing to narrow complete learning content from LONGTEXT to TEXT: existing or concurrent writes "
            "may exceed 65535 bytes. Keep this schema revision, or restore a verified pre-upgrade backup "
            "during an explicitly planned maintenance operation. No content has been truncated."
        )
