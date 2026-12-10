"""strategy inputs: crosses and key passes per match, zone and time for match events

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-10 09:00:00.000000

Adds the provider fields the strategy skills read (docs/STRATEGY_SKILLS.md, "Input fields"):

- ``player_match_statistics.crosses`` and ``key_passes`` (advanced-full-back). NULL means the
  provider did not supply them, which is not the same as zero.
- ``match_events.zone`` (pitch channel from the attacking team's point of view, for shots) and
  ``match_events.recorded_at`` (when the event became known to us; the leakage check reads it).

All columns are nullable, so existing rows stay valid.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ZONES = "('LEFT_WING','LEFT_HALF_SPACE','CENTRE','RIGHT_HALF_SPACE','RIGHT_WING')"


def upgrade() -> None:
    op.add_column("player_match_statistics", sa.Column("crosses", sa.Integer(), nullable=True))
    op.add_column("player_match_statistics", sa.Column("key_passes", sa.Integer(), nullable=True))
    op.add_column("match_events", sa.Column("zone", sa.Text(), nullable=True))
    op.add_column("match_events", sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("match_events_zone_chk", "match_events", f"zone is null or zone in {ZONES}")
    op.create_index("match_events_team_type_idx", "match_events", ["team_id", "event_type"], unique=False)


def downgrade() -> None:
    op.drop_index("match_events_team_type_idx", table_name="match_events")
    op.drop_constraint("match_events_zone_chk", "match_events", type_="check")
    op.drop_column("match_events", "recorded_at")
    op.drop_column("match_events", "zone")
    op.drop_column("player_match_statistics", "key_passes")
    op.drop_column("player_match_statistics", "crosses")
