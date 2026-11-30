"""Shared helpers for provider and ingestion tests. No network: everything uses httpx.MockTransport."""

from __future__ import annotations

import datetime as dt
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

FIXTURES = Path(__file__).parent / "fixtures"
NOW = dt.datetime(2026, 11, 30, 12, 0, tzinfo=dt.UTC)


def load(name: str) -> Any:
    """Payload of a fixture file. Each file carries an ``_origin`` header (SYNTHETIC_FROM_SCHEMA)."""
    doc = json.loads((FIXTURES / name).read_text(encoding="utf-8"))
    assert doc["_origin"].startswith(("SYNTHETIC_FROM_SCHEMA", "DOCS_EXAMPLE"))
    return doc["payload"]


def now() -> dt.datetime:
    return NOW


def json_response(payload: Any, status: int = 200, headers: dict[str, str] | None = None) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(payload), headers=headers)


class Recorder:
    """Transport handler that records requests and answers from a function."""

    def __init__(self, answer: Callable[[httpx.Request], httpx.Response]) -> None:
        self.requests: list[httpx.Request] = []
        self._answer = answer

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._answer(request)

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


def no_sleep(_: float) -> None:
    return None
