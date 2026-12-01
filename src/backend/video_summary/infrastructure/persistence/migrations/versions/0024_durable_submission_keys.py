"""Allow permanent opt-in submission receipts while preserving existing key expiry."""

from alembic import op
import sqlalchemy as sa


revision = "0024_durable_submission_keys"
down_revision = "0023_long_learning_content"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_bind().dialect.name in {"mysql", "mariadb"}:
        op.alter_column("idempotency_keys", "expires_at", existing_type=sa.DateTime(timezone=True),
            existing_nullable=False, nullable=True)


def downgrade():
    if op.get_bind().dialect.name in {"mysql", "mariadb"}:
        raise RuntimeError(
            "Refusing to remove permanent submission receipts: NULL expiry values may exist or be written "
            "concurrently. Do not assign an artificial expiry or delete receipts. Restore a verified "
            "pre-upgrade backup during an explicitly planned maintenance operation instead."
        )
