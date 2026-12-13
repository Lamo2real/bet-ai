"""recommendation stake explanation: how the stake was sized and which cap cut it

Revision ID: 0008_stake
Revises: 0007_blend
Create Date: 2026-12-13 09:00:00.000000

Adds two columns to ``recommendations`` (docs/DATA_MODEL.md):

- ``stake_explanation``: one short plain line shown next to the Stake figure, for example
  "Quarter Kelly: 3.5% of bankroll, cut to the 1% cap".
- ``stake_capped_by``: which cap cut the stake (MAX_STAKE_PER_BET, BANKROLL_PERCENT or
  AVAILABLE_BALANCE), or NULL when none did.

Both columns are nullable, so existing rows stay valid (the UI shows nothing extra for them).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_stake"
down_revision: str | None = "0007_blend"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CAPS = "('MAX_STAKE_PER_BET','BANKROLL_PERCENT','AVAILABLE_BALANCE')"


def upgrade() -> None:
    op.add_column("recommendations", sa.Column("stake_explanation", sa.Text(), nullable=True))
    op.add_column("recommendations", sa.Column("stake_capped_by", sa.Text(), nullable=True))
    op.create_check_constraint(
        "recommendations_stake_capped_by_chk",
        "recommendations",
        f"stake_capped_by is null or stake_capped_by in {CAPS}",
    )


def downgrade() -> None:
    op.drop_constraint("recommendations_stake_capped_by_chk", "recommendations", type_="check")
    op.drop_column("recommendations", "stake_capped_by")
    op.drop_column("recommendations", "stake_explanation")
