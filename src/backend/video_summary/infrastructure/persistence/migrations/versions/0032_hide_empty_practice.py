"""Hide terminal practice sets that never received validated questions."""

from datetime import datetime, timezone
import json

from alembic import op
import sqlalchemy as sa


revision = "0032_hide_empty_practice"
down_revision = "0031_ai_summary_structured_content"
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    rows = connection.execute(sa.text("""
        SELECT practice_sets.id,
               practice_sets.series_id,
               practice_sets.video_id,
               practice_sets.questions,
               jobs.resource_id,
               jobs.request_payload
        FROM practice_sets
        JOIN jobs
          ON jobs.id = practice_sets.job_id
         AND jobs.workspace_id = practice_sets.workspace_id
         AND jobs.actor_id = practice_sets.actor_id
         AND jobs.resource_type = 'video'
         AND jobs.resource_id = practice_sets.video_id
         AND jobs.operation = 'generate_video_practice'
        WHERE practice_sets.deleted_at IS NULL
          AND jobs.status IN ('failed', 'cancelled')
    """)).mappings().all()
    empty_ids = []
    for row in rows:
        payload = row["request_payload"]
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except (TypeError, ValueError):
                continue
        if (not isinstance(payload, dict)
                or payload.get("set_id") != row["id"]
                or payload.get("series_id") != row["series_id"]
                or payload.get("video_id") != row["video_id"]
                or row["video_id"] != row["resource_id"]):
            continue
        questions = row["questions"]
        if isinstance(questions, str):
            try:
                questions = json.loads(questions)
            except (TypeError, ValueError):
                continue
        if not questions:
            empty_ids.append(row["id"])
    if not empty_ids:
        return
    connection.execute(
        sa.text("""
            UPDATE practice_sets
               SET deleted_at = :deleted_at,
                   source_snapshot = :empty_snapshot
             WHERE id IN :ids
               AND deleted_at IS NULL
        """).bindparams(
            sa.bindparam("ids", expanding=True),
            sa.bindparam("empty_snapshot", type_=sa.JSON()),
        ),
        {
            "deleted_at": datetime.now(timezone.utc),
            "empty_snapshot": {},
            "ids": empty_ids,
        },
    )


def downgrade():
    # Visibility cleanup is not reversed: the failed source snapshots were
    # intentionally scrubbed, and restored data must come from a backup.
    pass
