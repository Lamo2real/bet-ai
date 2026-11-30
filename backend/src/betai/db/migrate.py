"""Run Alembic migrations programmatically (app start in local mode, migrate Lambda in AWS)."""

from __future__ import annotations

import os
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine

from betai.db.session import get_engine

_DEFAULT_ALEMBIC_DIR = Path(__file__).resolve().parents[3] / "alembic"


def alembic_dir() -> Path:
    """Directory holding ``env.py`` and ``versions/``. Override with ``BETAI_ALEMBIC_DIR``."""
    override = os.environ.get("BETAI_ALEMBIC_DIR")
    return Path(override) if override else _DEFAULT_ALEMBIC_DIR


def _config(engine: Engine) -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(alembic_dir()))
    cfg.attributes["engine"] = engine
    return cfg


def migrate(engine: Engine | None = None, revision: str = "head") -> None:
    """Upgrade the database to ``revision`` (default head). Idempotent."""
    command.upgrade(_config(engine or get_engine()), revision)


def downgrade(engine: Engine | None = None, revision: str = "base") -> None:
    """Downgrade the database (tests and local resets only)."""
    command.downgrade(_config(engine or get_engine()), revision)
