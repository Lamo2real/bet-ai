"""Live contract tests for Cloudbet. Skipped unless CLOUDBET_API_KEY is set. They call the real API.

Run only on purpose: ``CLOUDBET_API_KEY=... pytest -m live tests/adapters``.

These tests are READ ONLY. They never place a bet. Placement tests with PLAY_EUR must be written and run
by the owner as part of the enabling steps in docs/BOOKMAKER_CLOUDBET.md, after a safety review.
"""

from __future__ import annotations

import os

import pytest

from betai.adapters.cloudbet import CloudbetReadAdapter, CloudbetReadClient, env_secret_provider

KEY = os.environ.get("CLOUDBET_API_KEY")
pytestmark = [pytest.mark.live, pytest.mark.skipif(not KEY, reason="CLOUDBET_API_KEY is not set")]


def client() -> CloudbetReadClient:
    return CloudbetReadClient(env_secret_provider())


def test_currencies_and_balance_shape() -> None:
    c = client()
    currencies = c.currencies()
    assert isinstance(currencies, list)
    print("currencies:", currencies)  # names only, no secrets
    if currencies:
        c.balance(currencies[0])


def test_history_shape_for_the_last_days() -> None:
    page = client().bets(limit=5)
    print("history items:", len(page.items), "hasNext:", page.has_next)


def test_a_random_reference_is_not_found_and_reported_as_unknown_by_default() -> None:
    adapter = CloudbetReadAdapter(client())
    result = adapter.get_status("live-contract-test-unknown-reference")
    assert result.status in {"UNKNOWN", "NOT_FOUND"}


def test_feed_sports_are_reachable_through_fixtures() -> None:
    import datetime as dt

    today = dt.datetime.now(dt.UTC).date().isoformat()
    fixtures = client().fixtures("soccer", today)
    print("competitions today:", len(fixtures.competitions))
