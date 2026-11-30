"""API tests never call the network: make sure a developer's Cloudbet key is not picked up."""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _no_cloudbet_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CLOUDBET_API_KEY", raising=False)
