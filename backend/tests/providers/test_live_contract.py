"""Live contract tests. Skipped unless the token variable is set. They call the real providers.

Run only on purpose: ``SPORTMONKS_API_TOKEN=... pytest -m live``. They cost nothing on the free
plans except a few Odds API credits (``/sports`` and ``/events`` are free; the props call is not).
"""

from __future__ import annotations

import datetime as dt
import os

import pytest

from betai.providers.sportmonks import SportmonksClient
from betai.providers.the_odds_api import OddsApiClient

SPORTMONKS = os.environ.get("SPORTMONKS_API_TOKEN")
ODDS = os.environ.get("ODDS_API_KEY")


@pytest.mark.live
@pytest.mark.skipif(not SPORTMONKS, reason="SPORTMONKS_API_TOKEN is not set")
def test_sportmonks_fixtures_and_bundle_shape() -> None:
    assert SPORTMONKS
    client = SportmonksClient(SPORTMONKS, per_page=10)
    today = dt.datetime.now(dt.UTC).date()
    result = client.fixtures_between(today - dt.timedelta(days=7), today + dt.timedelta(days=7))
    # The free plan covers two leagues, so there may be no fixtures. What must hold: no crash, and every
    # rejected item is explained. A rejection about meta.location means that undocumented field is absent.
    for bad in result.invalid:
        print("INVALID", bad.reason)
    if result.items:
        lineups, stats = client.lineups_and_stats(result.items[0].external_id)
        assert lineups.requests_made == 1
        print("lineups", len(lineups.items), "stats", len(stats.items), "invalid", len(lineups.invalid))
    assert result.requests_made >= 1


@pytest.mark.live
@pytest.mark.skipif(not ODDS, reason="ODDS_API_KEY is not set")
def test_odds_api_events_for_a_soccer_sport_key() -> None:
    assert ODDS
    client = OddsApiClient(ODDS)
    sports = client.http.get_json("/v4/sports/").data  # free
    soccer = [s["key"] for s in sports if str(s.get("key", "")).startswith("soccer")]
    assert soccer, "no soccer sport keys returned by /v4/sports"
    result = client.events(soccer[0])  # free
    assert result.requests_made == 1
    assert client.credits_remaining is not None  # header documented as present on every response
