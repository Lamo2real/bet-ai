"""Live contract tests for Cloudbet. Skipped unless CLOUDBET_API_KEY is set. They call the real API.

Run only on purpose: ``CLOUDBET_API_KEY=... pytest -m live tests/adapters``.

These tests are READ ONLY. They never place a bet. The PLAY_EUR placement tests are in
test_cloudbet_play_placement.py and need a separate opt in (docs/BOOKMAKER_CLOUDBET.md section 6, step 6).
"""

from __future__ import annotations

import datetime as dt
import os
from decimal import Decimal

import pytest

from betai.adapters.cloudbet import CloudbetReadAdapter, CloudbetReadClient, env_secret_provider
from betai.adapters.cloudbet_models import FeedFixtureCompetition, HistoryBet

KEY = os.environ.get("CLOUDBET_API_KEY")
pytestmark = [pytest.mark.live, pytest.mark.skipif(not KEY, reason="CLOUDBET_API_KEY is not set")]


def client() -> CloudbetReadClient:
    return CloudbetReadClient(env_secret_provider())


def test_currencies_and_balance_shape() -> None:
    c = client()
    currencies = c.currencies()
    assert isinstance(currencies, list) and all(isinstance(code, str) for code in currencies)
    if currencies:
        assert isinstance(c.balance(currencies[0]), Decimal)


def test_history_shape_for_the_last_days() -> None:
    page = client().bets(limit=5)
    assert isinstance(page.has_next, bool)
    assert len(page.items) <= 5 and all(isinstance(item, HistoryBet) for item in page.items)


def test_a_random_reference_is_not_found_and_reported_as_unknown_by_default() -> None:
    adapter = CloudbetReadAdapter(client())
    result = adapter.get_status("live-contract-test-unknown-reference")
    assert result.status in {"UNKNOWN", "NOT_FOUND"}


def test_feed_sports_are_reachable_through_fixtures() -> None:
    today = dt.datetime.now(dt.UTC).date().isoformat()
    fixtures = client().fixtures("soccer", today)
    assert all(isinstance(c, FeedFixtureCompetition) for c in fixtures.competitions)
