"""AI analyst: caps, usage counts and answers (ADR 0020)

Revision ID: 0012_ai_analyst
Revises: 0010_user_role_status
Create Date: 2026-12-16 23:00:00.000000

Numbered 0012 because 0011 is taken by the ingestion tables in an open pull request. When that
merges first, ``down_revision`` here becomes ``0011_ingestion_tables`` (one line).

* ``ai_limits``: one row, the per-person daily cap and the total monthly cap (defaults 20 and 300).
* ``ai_usage_daily``: counts only, per person, UTC day and model (requests, input and output tokens).
* ``ai_analyses``: one row per AI read or follow-up answer. The question is never stored.

Nothing here touches money, bets or settings: the AI analyst only writes words about a pick.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0012_ai_analyst"
down_revision: str | None = "0010_user_role_status"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_limits",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("daily_per_person", sa.Integer(), nullable=False),
        sa.Column("monthly_total", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_by", sa.Text(), nullable=True),
        sa.CheckConstraint("id = 1", name="ai_limits_single_row_chk"),
        sa.CheckConstraint("daily_per_person >= 0", name="ai_limits_daily_chk"),
        sa.CheckConstraint("monthly_total >= 0", name="ai_limits_monthly_chk"),
        sa.PrimaryKeyConstraint("id", name="ai_limits_pkey"),
    )
    op.execute("INSERT INTO ai_limits (id, daily_per_person, monthly_total) VALUES (1, 20, 300)")
    op.create_table(
        "ai_usage_daily",
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("day_utc", sa.Date(), nullable=False),
        sa.Column("model_id", sa.Text(), nullable=False),
        sa.Column("requests", sa.Integer(), server_default="0", nullable=False),
        sa.Column("input_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("output_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="ai_usage_daily_user_id_fkey"),
        sa.PrimaryKeyConstraint("user_id", "day_utc", "model_id", name="ai_usage_daily_pkey"),
    )
    op.create_table(
        "ai_analyses",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("recommendation_id", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("model_id", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("error_code", sa.Text(), nullable=True),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("served_by", sa.Text(), nullable=True),
        sa.Column("input_tokens", sa.Integer(), server_default="0", nullable=False),
        sa.Column("output_tokens", sa.Integer(), server_default="0", nullable=False),
        sa.Column("counted", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("kind in ('READ','QUESTION')", name="ai_analyses_kind_chk"),
        sa.CheckConstraint(
            "status in ('PENDING','DONE','NO_KEY','REFUSED','FAILED')", name="ai_analyses_status_chk"
        ),
        sa.CheckConstraint("provider in ('ANTHROPIC','OPENAI')", name="ai_analyses_provider_chk"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name="ai_analyses_user_id_fkey"),
        sa.ForeignKeyConstraint(
            ["recommendation_id"], ["recommendations.id"], name="ai_analyses_recommendation_id_fkey"
        ),
        sa.PrimaryKeyConstraint("id", name="ai_analyses_pkey"),
    )
    op.create_index("ai_analyses_user_rec_idx", "ai_analyses", ["user_id", "recommendation_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ai_analyses_user_rec_idx", table_name="ai_analyses")
    op.drop_table("ai_analyses")
    op.drop_table("ai_usage_daily")
    op.drop_table("ai_limits")
