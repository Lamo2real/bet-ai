from __future__ import annotations

import datetime as dt
from decimal import Decimal

import httpx
import pytest

from betai.providers.http import CreditBudgetExceeded
from betai.providers.models import Capability, ProviderOddsQuote
from betai.providers.the_odds_api import (
    DEFAULT_MARKETS,
    DOCUMENTED_SOCCER_PLAYER_MARKETS,
    MARKET_MAP,
    OddsApiClient,
    estimate_event_odds_cost,
)
from support.http import Recorder, json_response
from support.providers import load, no_sleep, now

KEY = "odds_KEY_xyz"
CREDITS = {"x-requests-remaining": "480", "x-requests-used": "20", "x-requests-last": "3"}


def make(rec: Recorder, **kw: object) -> OddsApiClient:
    return OddsApiClient(KEY, transport=rec.transport, now=now, sleep=no_sleep, **kw)  # type: ignore[arg-type]


def test_events_normalise_and_report_invalid_items() -> None:
    rec = Recorder(lambda r: json_response(load("odds_events.json"), headers=CREDITS))
    start = dt.datetime(2026, 11, 30, 0, 0, tzinfo=dt.UTC)
    result = make(rec).events("soccer_epl", start, start + dt.timedelta(days=1))
    request = rec.requests[0]
    assert request.url.path == "/v4/sports/soccer_epl/events"
    assert request.url.params["commenceTimeFrom"] == "2026-11-30T00:00:00Z"
    assert request.url.params["commenceTimeTo"] == "2026-12-01T00:00:00Z"
    assert [e.external_id for e in result.items] == ["ev1", "ev2"]
    assert result.items[0].commence_time_utc == dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.UTC)
    assert [i.external_id for i in result.invalid] == ["ev3"]
    assert result.credits_remaining == 480


def test_key_travels_in_header_not_url() -> None:
    rec = Recorder(lambda r: json_response(load("odds_events.json"), headers=CREDITS))
    make(rec).events("soccer_epl")
    request = rec.requests[0]
    assert request.headers["x-api-key"] == KEY
    assert KEY not in str(request.url) and "apiKey" not in request.url.params


def props(rec: Recorder | None = None) -> tuple[OddsApiClient, Recorder]:
    rec = rec or Recorder(lambda r: json_response(load("odds_event_props.json"), headers=CREDITS))
    return make(rec), rec


def test_player_props_over_under_and_anytime() -> None:
    client, rec = props()
    result = client.player_prop_quotes("soccer_epl", "ev1")
    request = rec.requests[0]
    assert request.url.path == "/v4/sports/soccer_epl/events/ev1/odds"
    assert request.url.params["markets"] == ",".join(DEFAULT_MARKETS)
    assert request.url.params["oddsFormat"] == "decimal" and request.url.params["regions"] == "us"
    by = {(q.bookmaker_key, q.provider_market_key, q.selection, q.line): q for q in result.items}
    over = by[("bookA", "player_shots_on_target", "OVER", Decimal("0.5"))]
    assert over.odds == Decimal("1.85") and isinstance(over.odds, Decimal)
    assert over.player_name == "Kasper Lindgren" and over.market_type == "PLAYER_SHOTS_ON_TARGET"
    assert over.provider_timestamp == dt.datetime(2026, 11, 30, 11, 59, 30, tzinfo=dt.UTC)
    assert over.latency_ms == 30_000
    assert over.settlement_rules is None  # not documented by the provider
    anytime = by[("bookA", "player_goal_scorer_anytime", "YES", None)]
    assert anytime.market_type == "ANYTIME_GOALSCORER" and anytime.line is None
    # unmapped market (cards) is ignored on purpose
    assert not any(q.provider_market_key == "player_to_receive_card" for q in result.items)
    # bookmaker level last_update is the fallback when the market has none
    book_b = by[("bookB", "player_shots", "OVER", Decimal("1.5"))]
    assert book_b.provider_timestamp == dt.datetime(2026, 11, 30, 11, 58, tzinfo=dt.UTC)


def test_bad_outcomes_are_dead_letter_candidates() -> None:
    client, _ = props()
    result = client.player_prop_quotes("soccer_epl", "ev1")
    reasons = sorted(i.reason for i in result.invalid)
    assert len(reasons) == 2
    assert any("price" in r for r in reasons)  # "abc" is not a number
    assert any("greater than 1" in r for r in reasons)  # 0.95 is not valid decimal odds


def test_credits_are_tracked_and_budget_is_enforced() -> None:
    client, _ = props()
    client.player_prop_quotes("soccer_epl", "ev1", ["player_shots"])
    assert (client.credits_remaining, client.credits_used, client.credits_last_call) == (480, 20, 3)
    reserved = make(
        Recorder(lambda r: json_response(load("odds_event_props.json"), headers=CREDITS)),
        min_credits_reserve=479,
    )
    reserved.player_prop_quotes("soccer_epl", "ev1", ["player_shots"])  # unknown balance: allowed once
    with pytest.raises(CreditBudgetExceeded):
        reserved.player_prop_quotes("soccer_epl", "ev1", ["player_shots", "player_assists"])  # 480 - 2 < 479


def test_cost_formula_from_docs() -> None:
    assert estimate_event_odds_cost(markets=3, regions=1) == 3
    assert estimate_event_odds_cost(markets=1, regions=3) == 3
    assert estimate_event_odds_cost(markets=3, regions=3) == 9
    assert estimate_event_odds_cost(markets=2, bookmakers=11) == 4  # every 10 bookmakers count as a region


def test_bookmakers_param_replaces_regions() -> None:
    rec = Recorder(lambda r: json_response(load("odds_event_props.json"), headers=CREDITS))
    make(rec, bookmakers=["bookA", "bookB"]).player_prop_quotes("soccer_epl", "ev1")
    params = rec.requests[0].url.params
    assert params["bookmakers"] == "bookA,bookB" and "regions" not in params


def test_empty_events_response_is_ok_and_non_list_is_invalid() -> None:
    client = make(Recorder(lambda r: json_response([])))
    assert client.events("soccer_epl").items == ()
    odd = make(Recorder(lambda r: json_response({"message": "weird"})))
    assert len(odd.events("soccer_epl").invalid) == 1


def test_mapped_markets_are_a_subset_of_documented_keys() -> None:
    assert set(MARKET_MAP) <= set(DOCUMENTED_SOCCER_PLAYER_MARKETS)
    assert "player_shots_alternate" not in MARKET_MAP  # alternates are not assumed equal to main lines


def test_capabilities_descriptor() -> None:
    caps = make(Recorder(lambda r: httpx.Response(200, json=[]))).capabilities
    assert Capability.PLAYER_PROPS in caps.supports and Capability.EVENTS in caps.supports
    assert "30 requests per second" in caps.rate_limits
    assert "soccer sport keys" in " ".join(caps.unverified)
    assert all(u.startswith("https://the-odds-api.com/") for u in caps.doc_urls)


def test_quote_model_rejects_naive_time_and_float_odds_guard() -> None:
    with pytest.raises(ValueError):
        ProviderOddsQuote(
            provider_key="p",
            event_external_id="e",
            bookmaker_key="b",
            provider_market_key="m",
            market_type="PLAYER_SHOTS",
            player_name="x",
            line=Decimal("0.5"),
            selection="OVER",
            odds=Decimal("1.5"),
            provider_timestamp=None,
            captured_at=dt.datetime(2026, 1, 1),
        )
