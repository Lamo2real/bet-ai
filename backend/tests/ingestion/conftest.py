"""Ingestion tests reuse the real local PostgreSQL fixtures from tests/db (never SQLite)."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Engine

TESTS = Path(__file__).resolve().parent.parent
for sub in ("db", "providers"):
    path = str(TESTS / sub)
    if path not in sys.path:
        sys.path.insert(0, path)

from dbhelpers import engine, server_url, session  # noqa: E402

from betai.ingestion.tables import ensure_schema  # noqa: E402

__all__ = ["engine", "server_url", "session"]


@pytest.fixture(scope="session", autouse=True)
def ingestion_schema(engine: Engine) -> Iterator[None]:
    ensure_schema(engine)
    yield
