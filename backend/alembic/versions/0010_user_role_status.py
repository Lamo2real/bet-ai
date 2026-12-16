"""users: role, status and last sign-in (multitenancy and the admin)

Revision ID: 0010_user_role_status
Revises: 0009_submit_claim
Create Date: 2026-12-16 09:00:00.000000

``role`` is ``USER`` or ``ADMIN``. It is a mirror for the admin screens: who counts as an admin is
decided on every request from the signed-in token (the Cognito group ``admin``), never from this column.
``status`` is ``ACTIVE``, ``DISABLED`` (cannot use the app, data kept) or ``REMOVED`` (the sign-in is
deleted, personal data cleared, money records kept because they are append-only). Existing users are ACTIVE.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_user_role_status"
down_revision: str | None = "0009_submit_claim"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("role", sa.Text(), nullable=False, server_default="USER"))
    op.add_column("users", sa.Column("status", sa.Text(), nullable=False, server_default="ACTIVE"))
    op.add_column("users", sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("users_role_chk", "users", "role in ('USER','ADMIN')")
    op.create_check_constraint("users_status_chk", "users", "status in ('ACTIVE','DISABLED','REMOVED')")


def downgrade() -> None:
    op.drop_constraint("users_status_chk", "users", type_="check")
    op.drop_constraint("users_role_chk", "users", type_="check")
    op.drop_column("users", "last_seen_at")
    op.drop_column("users", "status")
    op.drop_column("users", "role")
