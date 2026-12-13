"""referees: match officials and the referee assigned to each fixture

Revision ID: 0006_referees
Revises: 0005_xg
Create Date: 2026-12-13 12:00:00.000000

Adds the ``referees`` table and ``fixtures.referee_id`` plus ``fixtures.referee_assigned_at``
(when the assignment was published, so the engine and the backtest read it point in time). Both
fixture columns are nullable and set together (a check enforces both or neither), so existing
rows stay valid. The penalty-responsibility skill reads the referee's penalty rate
(docs/STRATEGY_SKILLS.md). Card markets are out of scope.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_referees"
down_revision: str | None = "0005_xg"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "referees",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("data_source", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.CheckConstraint("data_source in ('DEMO','LIVE')", name="referees_data_source_chk"),
        sa.PrimaryKeyConstraint("id", name="referees_pkey"),
    )
    op.add_column("fixtures", sa.Column("referee_id", sa.Text(), nullable=True))
    op.add_column("fixtures", sa.Column("referee_assigned_at", sa.DateTime(timezone=True), nullable=True))
    op.create_foreign_key("fixtures_referee_id_fkey", "fixtures", "referees", ["referee_id"], ["id"])
    op.create_check_constraint(
        "fixtures_referee_assigned_chk",
        "fixtures",
        "(referee_id is null) = (referee_assigned_at is null)",
    )
    op.create_index("fixtures_referee_idx", "fixtures", ["referee_id"])


def downgrade() -> None:
    op.drop_index("fixtures_referee_idx", table_name="fixtures")
    op.drop_constraint("fixtures_referee_assigned_chk", "fixtures", type_="check")
    op.drop_constraint("fixtures_referee_id_fkey", "fixtures", type_="foreignkey")
    op.drop_column("fixtures", "referee_assigned_at")
    op.drop_column("fixtures", "referee_id")
    op.drop_table("referees")
