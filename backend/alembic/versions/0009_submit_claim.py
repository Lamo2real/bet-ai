"""bet intent submit claim: the one marker that a submit to the adapter may have started

Revision ID: 0009_submit_claim
Revises: 0008_stake
Create Date: 2026-12-14 09:00:00.000000

Adds ``bet_intents.submit_claimed_at`` (docs/DATA_MODEL.md). The execution service sets it, under
the per-user lock and in a committed transaction, BEFORE it calls an adapter, and only when it is
still NULL. A second delivery of the same queue message, a second worker or the reconciliation job
sees the claim and never submits again. NULL means no adapter was ever called for this intent, so
a stale SUBMISSION_PENDING intent without a claim can safely be closed as FAILED (nothing placed).

Existing rows are backfilled with ``created_at``: before this column existed every intent that
reached SUBMISSION_PENDING was submitted in the same request, so all of them count as claimed.
That is the safe direction (an old intent is never treated as "never sent").
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_submit_claim"
down_revision: str | None = "0008_stake"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("bet_intents", sa.Column("submit_claimed_at", sa.DateTime(timezone=True), nullable=True))
    op.execute("UPDATE bet_intents SET submit_claimed_at = created_at")


def downgrade() -> None:
    op.drop_column("bet_intents", "submit_claimed_at")
