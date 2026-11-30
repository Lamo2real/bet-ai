"""Alembic environment. The engine comes from betai.db.migrate (config.attributes) or the app settings."""

from __future__ import annotations

from alembic import context

from betai.db.models import Base
from betai.db.session import get_engine

config = context.config
target_metadata = Base.metadata


def run_migrations_online() -> None:
    engine = config.attributes.get("engine") or get_engine()
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
        with context.begin_transaction():
            context.run_migrations()
        connection.commit()


run_migrations_online()
