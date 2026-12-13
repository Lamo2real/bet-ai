"""devig method: how the bookmaker margin was removed for a recommendation

Revision ID: 0004_devig
Revises: 0003_clv
Create Date: 2026-12-13 09:00:00.000000

Adds ``recommendations.devig_method`` next to ``margin_adjusted_probability``: the method
(PROPORTIONAL, SHIN, POWER or ODDS_RATIO) used to remove the bookmaker's margin, taken from the
user's ``picks.devigMethod`` setting when the recommendation was made. NULL when there is no
margin-adjusted probability, and for rows written before this revision.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_devig"
down_revision: str | None = "0003_clv"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

METHODS = "('PROPORTIONAL','SHIN','POWER','ODDS_RATIO')"


def upgrade() -> None:
    op.add_column("recommendations", sa.Column("devig_method", sa.Text(), nullable=True))
    op.create_check_constraint(
        "recommendations_devig_method_chk",
        "recommendations",
        f"devig_method is null or devig_method in {METHODS}",
    )


def downgrade() -> None:
    op.drop_constraint("recommendations_devig_method_chk", "recommendations", type_="check")
    op.drop_column("recommendations", "devig_method")
