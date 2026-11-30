"""Local PostgreSQL for development and tests (embedded binaries, no Docker, no admin rights).

Uses the ``pixeltable-pgserver`` wheel (import name ``pixeltable_pgserver``), which ships
PostgreSQL 16 binaries for Windows, macOS and Linux. See docs/DECISIONS/0014-local-postgres.md.

The server data lives in ``backend/.data/postgres`` and the server keeps running after the
Python process exits (``cleanup_mode=None``), so ``scripts/dev_db.py start`` once and every
later command reuses it. Stop it with ``scripts/dev_db.py stop``.
"""

from __future__ import annotations

import atexit
import os
import shutil
import time
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from sqlalchemy.engine import make_url

DEFAULT_DATABASE = "betai"
BACKEND_DIR = Path(__file__).resolve().parents[3]
DEFAULT_DATA_DIR = BACKEND_DIR / ".data" / "postgres"
DATA_DIR_ENV = "BETAI_LOCAL_PG_DIR"


def resolve_data_dir(data_dir: Path | str | None = None) -> Path:
    """The data directory to use: the argument, else ``BETAI_LOCAL_PG_DIR``, else the default.

    The variable lets the end-to-end tests run against a throwaway database.
    """
    if data_dir is not None:
        return Path(data_dir)
    override = os.environ.get(DATA_DIR_ENV, "").strip()
    return Path(override) if override else DEFAULT_DATA_DIR


def _get_server(data_dir: Path) -> Any:
    # Imported lazily: only local development needs the embedded binaries.
    from pixeltable_pgserver.postgres_server import get_server

    data_dir.parent.mkdir(parents=True, exist_ok=True)
    return get_server(data_dir, cleanup_mode=None)


def _ensure_database(admin_uri: str, database: str) -> None:
    with psycopg.connect(admin_uri, autocommit=True) as conn:
        exists = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (database,)).fetchone()
        if not exists:
            conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))


def start_local_postgres(data_dir: Path | str | None = None, *, database: str = DEFAULT_DATABASE) -> str:
    """Start (or reuse) the local server and return a SQLAlchemy URL (psycopg 3 driver).

    Creates the database if it does not exist. Safe to call from many processes.
    """
    path = resolve_data_dir(data_dir)
    server = _get_server(path)
    _ensure_database(server.get_uri(), database)
    url = make_url(server.get_uri(database=database)).set(drivername="postgresql+psycopg")
    return url.render_as_string(hide_password=False)


def stop_local_postgres(data_dir: Path | str | None = None) -> bool:
    """Stop the local server. Returns False when there is no data directory yet."""
    path = resolve_data_dir(data_dir)
    if not path.exists():
        return False
    _get_server(path).stop()
    return True


def _forget_server(server: Any, data_dir: Path) -> None:
    """Drop the library's in-process handle so a later start really starts a new server."""
    from pixeltable_pgserver.postgres_server import PostgresServer

    atexit.unregister(server._cleanup)
    PostgresServer._instances.pop(data_dir.expanduser().resolve(), None)


def reset_local_postgres(data_dir: Path | str | None = None, *, database: str = DEFAULT_DATABASE) -> str:
    """Stop the server, delete all its data and start a fresh one. Returns the new URL."""
    path = resolve_data_dir(data_dir)
    if path.exists():
        server = _get_server(path)
        server.stop()
        _forget_server(server, path)
        _rmtree_with_retry(path)
    return start_local_postgres(path, database=database)


def _rmtree_with_retry(path: Path, attempts: int = 10) -> None:
    # Windows can hold file locks for a moment after the server stops.
    for attempt in range(attempts):
        try:
            shutil.rmtree(path)
            return
        except OSError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.5)
