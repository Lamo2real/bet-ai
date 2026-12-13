"""player xG: expected goals and non-penalty expected goals per match

Revision ID: 0005_xg
Revises: 0004_devig
Create Date: 2026-12-13 09:00:00.000000

Adds ``player_match_statistics.xg`` and ``npxg`` (numeric, not float). The goal skills read npxG
when the provider supplies it (docs/STRATEGY_SKILLS.md, "Expected goals"). NULL means the provider
did not supply the number, which is not the same as zero. Both columns are nullable, so existing
rows stay valid. A check keeps both at zero or more.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_xg"
down_revision: str | None = "0004_devig"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "player_match_statistics", sa.Column("xg", sa.Numeric(10, 4, asdecimal=True), nullable=True)
    )
    op.add_column(
        "player_match_statistics", sa.Column("npxg", sa.Numeric(10, 4, asdecimal=True), nullable=True)
    )
    op.create_check_constraint(
        "pms_xg_chk",
        "player_match_statistics",
        "(xg is null or xg >= 0) and (npxg is null or npxg >= 0)",
    )


def downgrade() -> None:
    op.drop_constraint("pms_xg_chk", "player_match_statistics", type_="check")
    op.drop_column("player_match_statistics", "npxg")
    op.drop_column("player_match_statistics", "xg")
