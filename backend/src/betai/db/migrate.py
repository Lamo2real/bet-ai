"""Run Alembic migrations programmatically (app start in local mode, migrate Lambda in AWS)."""

from __future__ import annotations

import os
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine

from betai.db.session import get_engine

_HERE = Path(__file__).resolve()
#: Source checkout: backend/alembic. Lambda zip: <root>/migrations (the name ``alembic`` at the zip
#: root belongs to the Alembic library itself, see scripts/build_lambda.py).
_CHECKOUT_ALEMBIC_DIR = _HERE.parents[3] / "alembic"
_PACKAGED_ALEMBIC_DIR = _HERE.parents[2] / "migrations"


def alembic_dir() -> Path:
    """Directory holding ``env.py`` and ``versions/``. Override with ``BETAI_ALEMBIC_DIR``."""
    override = os.environ.get("BETAI_ALEMBIC_DIR")
    if override:
        return Path(override)
    if (_CHECKOUT_ALEMBIC_DIR / "env.py").is_file():
        return _CHECKOUT_ALEMBIC_DIR
    return _PACKAGED_ALEMBIC_DIR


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
