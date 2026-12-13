"""benter blend: model, market and blended probability on a recommendation

Revision ID: 0007_blend
Revises: 0006_referees
Create Date: 2026-12-13 12:00:00.000000

Adds ``recommendations.model_probability`` (the skill's own estimate), ``market_probability`` (the
fair market probability the blend used), ``blended_probability`` and ``blend_version`` (see
``betai.core.blend``). ``estimated_probability`` stays the decision probability: the blend when
there is one, otherwise the model probability. A check keeps the two in line, so the pick and the
ACCEPT BET re-check can never use different numbers. Existing rows were never blended, so
``model_probability`` is backfilled from ``estimated_probability``.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007_blend"
down_revision: str | None = "0006_referees"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PROB = sa.Numeric(18, 8, asdecimal=True)


def upgrade() -> None:
    op.add_column("recommendations", sa.Column("model_probability", PROB, nullable=True))
    op.add_column("recommendations", sa.Column("market_probability", PROB, nullable=True))
    op.add_column("recommendations", sa.Column("blended_probability", PROB, nullable=True))
    op.add_column("recommendations", sa.Column("blend_version", sa.Text(), nullable=True))
    op.execute("update recommendations set model_probability = estimated_probability")
    op.alter_column("recommendations", "model_probability", nullable=False)
    op.create_check_constraint(
        "recommendations_blend_chk",
        "recommendations",
        "(blended_probability is null and estimated_probability = model_probability) or "
        "(blended_probability is not null and market_probability is not null "
        "and blend_version is not null and estimated_probability = blended_probability)",
    )


def downgrade() -> None:
    op.drop_constraint("recommendations_blend_chk", "recommendations", type_="check")
    op.drop_column("recommendations", "blend_version")
    op.drop_column("recommendations", "blended_probability")
    op.drop_column("recommendations", "market_probability")
    op.drop_column("recommendations", "model_probability")
