"""ingestion tables: provenance, feed health and dead letters move under Alembic

Revision ID: 0011_ingestion_tables
Revises: 0010_user_role_status
Create Date: 2026-12-16 09:00:00.000000

``ingestion_provenance``, ``ingestion_feed_health`` and ``ingestion_dead_letters`` used to be created by
the ingestion Lambda with ``create_all`` on every run. They are now ordinary models in
``betai.db.models`` and this revision creates them. A database where the ingestion Lambda already
made them keeps them as they are: each table is created only when it is missing, with the same
columns, keys and index names ``create_all`` used, so both paths end in the same schema.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011_ingestion_tables"
down_revision: str | None = "0010_user_role_status"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TIMESTAMPTZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    existing = set(sa.inspect(op.get_bind()).get_table_names())
    if "ingestion_provenance" not in existing:
        op.create_table(
            "ingestion_provenance",
            sa.Column("id", sa.Text(), nullable=False),
            sa.Column("provider_key", sa.Text(), nullable=False),
            sa.Column("entity_type", sa.Text(), nullable=False),
            sa.Column("internal_id", sa.Text(), nullable=False),
            sa.Column("external_id", sa.Text(), nullable=False),
            sa.Column("content_key", sa.Text(), nullable=False),
            sa.Column("provider_timestamp", TIMESTAMPTZ, nullable=True),
            sa.Column("captured_at", TIMESTAMPTZ, nullable=False),
            sa.Column("latency_ms", sa.Integer(), nullable=True),
            sa.Column("is_stale", sa.Boolean(), nullable=False),
            sa.Column("raw_ref", sa.Text(), nullable=True),
            sa.PrimaryKeyConstraint("id", name="ingestion_provenance_pkey"),
        )
        op.create_index(
            "ingestion_provenance_content_key_uq", "ingestion_provenance", ["content_key"], unique=True
        )
        op.create_index(
            "ingestion_provenance_entity_idx", "ingestion_provenance", ["entity_type", "internal_id"]
        )
    if "ingestion_feed_health" not in existing:
        op.create_table(
            "ingestion_feed_health",
            sa.Column("feed_key", sa.Text(), nullable=False),
            sa.Column("provider_key", sa.Text(), nullable=False),
            sa.Column("last_attempt_at", TIMESTAMPTZ, nullable=True),
            sa.Column("last_success_at", TIMESTAMPTZ, nullable=True),
            sa.Column("last_error_at", TIMESTAMPTZ, nullable=True),
            sa.Column("last_error", sa.Text(), nullable=True),
            sa.Column("records_last_success", sa.Integer(), nullable=False),
            sa.Column("freshness_status", sa.Text(), nullable=False),
            sa.Column("stale_after_seconds", sa.Integer(), nullable=True),
            sa.Column("age_seconds", sa.Integer(), nullable=True),
            sa.Column("updated_at", TIMESTAMPTZ, nullable=False),
            sa.PrimaryKeyConstraint("feed_key", name="ingestion_feed_health_pkey"),
        )
    if "ingestion_dead_letters" not in existing:
        op.create_table(
            "ingestion_dead_letters",
            sa.Column("id", sa.Text(), nullable=False),
            sa.Column("provider_key", sa.Text(), nullable=False),
            sa.Column("entity", sa.Text(), nullable=False),
            sa.Column("external_id", sa.Text(), nullable=True),
            sa.Column("reason", sa.Text(), nullable=False),
            sa.Column("raw_ref", sa.Text(), nullable=True),
            sa.Column("payload_sha256", sa.Text(), nullable=False),
            sa.Column("created_at", TIMESTAMPTZ, nullable=False),
            sa.PrimaryKeyConstraint("id", name="ingestion_dead_letters_pkey"),
        )
        op.create_index("ingestion_dead_letters_created_idx", "ingestion_dead_letters", ["created_at"])


def downgrade() -> None:
    op.drop_table("ingestion_dead_letters")
    op.drop_table("ingestion_feed_health")
    op.drop_table("ingestion_provenance")
