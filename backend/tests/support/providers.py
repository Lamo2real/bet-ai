"""Fixture payloads and a fixed clock for the provider and ingestion tests (HTTP fakes: ``support.http``)."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any

FIXTURES = Path(__file__).resolve().parents[1] / "providers" / "fixtures"
NOW = dt.datetime(2026, 11, 30, 12, 0, tzinfo=dt.UTC)


def load(name: str) -> Any:
    """Payload of a fixture file. Each file carries an ``_origin`` header (SYNTHETIC_FROM_SCHEMA)."""
    doc = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
    assert doc["_origin"].startswith(("SYNTHETIC_FROM_SCHEMA", "DOCS_EXAMPLE"))
    return doc["payload"]


def now() -> dt.datetime:
    return NOW


def no_sleep(_: float) -> None:
    return None
