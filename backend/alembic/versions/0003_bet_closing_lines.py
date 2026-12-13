"""bet closing lines: closing line value per bet

Revision ID: 0003_clv
Revises: 0002
Create Date: 2026-12-13 09:00:00.000000

Adds ``bet_closing_lines`` (one row per bet, written when the bet settles): opening and closing
odds of the selection, when the closing price was captured, raw closing line value, fair closing
line value (bookmaker margin taken out) and the margin at the close. Every number is nullable: NULL
means unknown, never zero. ``failed`` marks a bet whose closing line could not be worked out (an
error, logged), so it is not retried on every settlement run.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_clv"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "bet_closing_lines",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("bet_id", sa.Text(), nullable=False),
        sa.Column("opening_odds", sa.Numeric(precision=18, scale=8), nullable=True),
        sa.Column("closing_odds", sa.Numeric(precision=18, scale=8), nullable=True),
        sa.Column("closing_captured_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("clv", sa.Numeric(precision=18, scale=8), nullable=True),
        sa.Column("fair_clv", sa.Numeric(precision=18, scale=8), nullable=True),
        sa.Column("margin_at_close", sa.Numeric(precision=18, scale=8), nullable=True),
        sa.Column("failed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["bet_id"], ["bets.id"], name=op.f("bet_closing_lines_bet_id_fkey")),
        sa.PrimaryKeyConstraint("id", name=op.f("bet_closing_lines_pkey")),
        sa.UniqueConstraint("bet_id", name="bet_closing_lines_bet_uq"),
    )


def downgrade() -> None:
    op.drop_table("bet_closing_lines")
