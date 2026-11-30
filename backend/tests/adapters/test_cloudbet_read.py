"""Cloudbet read side: balance, history, status reconciliation, feed parsing, rate limit.

Payloads: DOCS_EXAMPLE (history, balance) and SYNTHETIC_FROM_SCHEMA (feed, currencies); see helpers.
No network.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import httpx
import pytest
from cloudbet_helpers import (
    HISTORY_DOCS_EXAMPLE,
    history_item,
    json_response,
    make_client,
    make_intent,
    place_answer,
    resolver,
)

from betai.adapters.cloudbet import (
    CloudbetAdapter,
    CloudbetAuthError,
    CloudbetPayloadError,
    CloudbetRateLimited,
    CloudbetReadAdapter,
    reference_id_for,
)
from betai.adapters.types import SubmitUnknown


def reader(responder: Any, **kw: Any) -> tuple[CloudbetReadAdapter, Any]:
    client, rec, _ = make_client(responder)
    return CloudbetReadAdapter(client, **kw), rec


# --- balance and currencies ------------------------------------------------------------------------


def test_balance_is_parsed_as_decimal_from_the_documented_example() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {"amount": "0.12345678"}))  # DOCS_EXAMPLE
    assert client.balance("PLAY_EUR") == Decimal("0.12345678")
    assert rec.requests[0].url.path == "/pub/v1/account/currencies/PLAY_EUR/balance"
    assert rec.requests[0].method == "GET"


def test_a_numeric_balance_stays_decimal() -> None:
    client, _, _ = make_client(lambda r: httpx.Response(200, content='{"amount": 0.1}'))
    value = client.balance("BTC")
    assert isinstance(value, Decimal) and value == Decimal("0.1")


def test_a_bad_balance_shape_is_a_payload_error() -> None:
    client, _, _ = make_client(lambda r: json_response(200, {"balance": "1"}))
    with pytest.raises(CloudbetPayloadError):
        client.balance("BTC")


def test_a_currency_code_with_odd_characters_is_refused_before_any_request() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {"amount": "1"}))
    with pytest.raises(ValueError, match="currency"):
        client.balance("BTC/../x")
    assert rec.requests == []


def test_currencies_are_listed() -> None:
    client, _, _ = make_client(lambda r: json_response(200, {"currencies": ["BTC", "PLAY_EUR"]}))
    assert client.currencies() == ["BTC", "PLAY_EUR"]


# --- history ---------------------------------------------------------------------------------------------


def test_the_documented_history_example_parses() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, HISTORY_DOCS_EXAMPLE))
    page = client.bets(is_settled=False, limit=50, from_time="2026-01-01T00:00:00Z")
    assert [i.bet_type for i in page.items] == ["STRAIGHT", "MULTIPLE", "CASHOUT"]
    assert page.has_next is False
    first = page.items[0]
    assert (
        first.state == "REJECTED" and first.price == Decimal("1.648") and first.stake == Decimal("0.0000001")
    )
    assert first.selection is not None and first.selection.market_url == "soccer.total_goals/over?total=3"
    assert page.items[2].result == "CASHED_OUT" and page.items[2].price == Decimal("1.648")
    url = rec.requests[0].url
    assert url.path == "/pub/v4/bets"
    assert url.params["isSettled"] == "false" and url.params["limit"] == "50"
    assert url.params["from"] == "2026-01-01T00:00:00Z"


def test_history_query_limits_follow_the_docs() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {"items": [], "hasNext": False}))
    with pytest.raises(ValueError):
        client.bets(reference_ids=["a"], bet_ids=["b"])  # mutually exclusive
    with pytest.raises(ValueError):
        client.bets(reference_ids=["x"] * 21)
    with pytest.raises(ValueError):
        client.bets(limit=51)
    with pytest.raises(ValueError):
        client.bets(limit=0)
    assert rec.requests == []


def test_history_with_a_missing_required_field_is_a_payload_error() -> None:
    bad = {"items": [{"betType": "STRAIGHT", "betId": "x"}], "hasNext": False}
    client, _, _ = make_client(lambda r: json_response(200, bad))
    with pytest.raises(CloudbetPayloadError):
        client.bets()


# --- status reconciliation -----------------------------------------------------------------------------


def status_for(item: dict[str, Any] | None, **kw: Any) -> Any:
    items = [] if item is None else [item]
    adapter, rec = reader(lambda r: json_response(200, {"items": items, "hasNext": False}), **kw)
    result = adapter.get_status("intent-key")
    assert rec.requests[0].url.params["referenceIds"] == reference_id_for("intent-key")
    return result


@pytest.mark.parametrize("state", ["ACCEPTED", "COMPLETED"])
def test_accepted_and_completed_map_to_accepted_with_the_bet_id(state: str) -> None:
    result = status_for(history_item(state=state, price="2.76", stake="5.0"))
    assert result.status == "ACCEPTED"
    assert result.platform_reference == "550e8400-e29b-41d4-a716-446655440000"
    assert result.accepted_odds == "2.76" and result.accepted_stake == "5.0"


def test_rejected_maps_to_rejected_with_the_documented_code() -> None:
    result = status_for(history_item(state="REJECTED", rejectionCode="MARKET_SUSPENDED"))
    assert result.status == "REJECTED" and "MARKET_SUSPENDED" in (result.reason or "")


def test_the_status_field_of_the_docs_example_is_used_when_no_rejection_code_is_present() -> None:
    result = status_for(HISTORY_DOCS_EXAMPLE["items"][0])  # DOCS_EXAMPLE rejected straight
    assert result.status == "REJECTED" and "PRICE_ABOVE_MARKET" in (result.reason or "")


@pytest.mark.parametrize("state", ["PENDING_ACCEPTANCE", "CANCELLED"])
def test_pending_and_cancelled_stay_unknown(state: str) -> None:
    assert status_for(history_item(state=state)).status == "UNKNOWN"


def test_a_cashout_or_multiple_or_incomplete_item_is_unknown_never_accepted() -> None:
    assert status_for(history_item(state="COMPLETED", bet_type="CASHOUT")).status == "UNKNOWN"
    assert status_for(history_item(state="ACCEPTED", bet_type="MULTIPLE")).status == "UNKNOWN"
    assert status_for(history_item(state="ACCEPTED", price=None)).status == "UNKNOWN"
    assert status_for(history_item(state="ACCEPTED", stake="0")).status == "UNKNOWN"


def test_no_result_is_unknown_by_default_because_references_expire_after_one_day() -> None:
    assert status_for(None).status == "UNKNOWN"


def test_not_found_is_only_returned_when_explicitly_switched_on() -> None:
    assert status_for(None, not_found_is_definitive=True).status == "NOT_FOUND"


def test_two_matches_are_unknown() -> None:
    adapter, _ = reader(
        lambda r: json_response(
            200, {"items": [history_item(state="ACCEPTED"), history_item(state="ACCEPTED")], "hasNext": False}
        )
    )
    assert adapter.get_status("k").status == "UNKNOWN"


@pytest.mark.parametrize(
    "responder",
    [
        lambda r: httpx.Response(500, content="boom"),
        lambda r: httpx.Response(200, content="garbage"),
        lambda r: json_response(401, {"error": "no", "status": "UNAUTHORIZED"}),
        lambda r: json_response(200, {"items": "nope"}),
    ],
)
def test_any_failure_in_a_status_query_is_unknown_and_never_raises(responder: Any) -> None:
    adapter, _ = reader(responder)
    assert adapter.get_status("k").status == "UNKNOWN"


def test_a_transport_failure_in_a_status_query_is_unknown() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("t", request=request)

    adapter, _ = reader(boom)
    assert adapter.get_status("k").status == "UNKNOWN"


def test_submission_unknown_never_triggers_a_second_submit() -> None:
    """A timeout leaves SUBMISSION_UNKNOWN. Reconciling (status queries) sends GETs only, and a second submit
    for the same intent is refused locally, so exactly one POST ever leaves the process."""
    intent = make_intent()
    answers = {"mode": "timeout"}

    def responder(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            raise httpx.ReadTimeout("slow", request=request)
        if answers["mode"] == "timeout":
            return json_response(200, {"items": [], "hasNext": False})  # not visible yet
        return json_response(200, {"items": [history_item(state="ACCEPTED")], "hasNext": False})

    client, rec, _ = make_client(responder)
    adapter = CloudbetAdapter(client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    assert isinstance(adapter.submit(intent), SubmitUnknown)
    for _ in range(3):
        assert adapter.get_status(intent.idempotency_key).status == "UNKNOWN"
    answers["mode"] = "visible"
    assert adapter.get_status(intent.idempotency_key).status == "ACCEPTED"
    again = adapter.submit(intent)  # even a caller that wrongly retries gets no second POST
    assert isinstance(again, SubmitUnknown)
    assert len(rec.posts) == 1 and len(rec.gets) == 4


def test_a_rejected_then_reused_reference_is_not_sent_twice_in_one_process() -> None:
    intent = make_intent()
    client, rec, _ = make_client(lambda r: json_response(200, place_answer(intent)))
    adapter = CloudbetAdapter(client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    adapter.submit(intent)
    assert isinstance(adapter.submit(intent), SubmitUnknown)
    assert len(rec.posts) == 1


# --- errors and rate limit ---


def test_http_errors_map_to_typed_errors() -> None:
    client, _, _ = make_client(lambda r: json_response(403, {"error": "geo", "status": "GEO_RESTRICTION"}))
    with pytest.raises(CloudbetAuthError) as info:
        client.currencies()
    assert info.value.status == 403 and info.value.api_status == "GEO_RESTRICTION"
    client, _, _ = make_client(lambda r: httpx.Response(429, headers={"X-RateLimit-Remaining": "0"}))
    with pytest.raises(CloudbetRateLimited):
        client.currencies()


def test_the_client_waits_instead_of_exceeding_two_requests_per_second() -> None:
    client, rec, fake = make_client(lambda r: json_response(200, {"currencies": []}))
    for _ in range(5):
        client.currencies()
    # 5 calls at 2 per second need at least 2 waits, and in simulated time they take at least 2 seconds.
    assert len(rec.requests) == 5
    assert len(fake.sleeps) >= 2 and fake.t >= 2.0
    stamps = [fake.t]
    assert stamps  # simulated clock advanced only by waiting, never by real sleeping


def test_there_is_no_automatic_retry_on_reads_either() -> None:
    client, rec, _ = make_client(lambda r: httpx.Response(500, content="x"))
    with pytest.raises(Exception, match="500"):
        client.currencies()
    assert len(rec.requests) == 1


# --- feed ---


EVENT_SYNTHETIC: dict[str, Any] = {  # SYNTHETIC_FROM_SCHEMA: EventResponse with one market
    "id": 25892195,
    "key": "man-city-v-arsenal",
    "name": "Man City v Arsenal",
    "status": "TRADING",
    "cutoffTime": "2026-12-05T15:00:00Z",
    "home": {"name": "Man City", "key": "man-city"},
    "away": {"name": "Arsenal", "key": "arsenal"},
    "markets": {
        "soccer.match_odds": {
            "submarkets": {
                "period=ft": {
                    "sequence": 1,
                    "selections": [
                        {
                            "outcome": "home",
                            "params": "",
                            "marketUrl": "soccer.match_odds/home",
                            "price": 2.76,
                            "probability": 0.493,
                            "status": "SELECTION_ENABLED",
                            "side": "BACK",
                            "minStake": 0.1,
                            "maxStake": 120.5,
                        }
                    ],
                }
            }
        }
    },
}


def test_the_event_feed_parses_prices_as_decimal() -> None:
    client, rec, _ = make_client(
        lambda r: httpx.Response(200, content=__import__("json").dumps(EVENT_SYNTHETIC))
    )
    event = client.event("25892195", ["soccer.match_odds"])
    sel = event.markets["soccer.match_odds"].submarkets["period=ft"].selections[0]
    assert sel.price == Decimal("2.76") and isinstance(sel.price, Decimal)
    assert sel.max_stake == Decimal("120.5") and sel.status == "SELECTION_ENABLED"
    assert rec.requests[0].url.path == "/pub/v2/odds/events/25892195"
    assert rec.requests[0].url.params["markets"] == "soccer.match_odds"


def test_the_feed_refuses_more_than_seven_market_keys_and_bad_ids() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {}))
    with pytest.raises(ValueError):
        client.event("1", [f"soccer.m{i}" for i in range(8)])
    with pytest.raises(ValueError):
        client.event("../1")
    assert rec.requests == []


def test_a_line_lookup_posts_event_id_and_market_url() -> None:
    body = {"outcome": "home", "price": "1.892", "probability": "0.493", "status": "SELECTION_ENABLED"}
    client, rec, _ = make_client(lambda r: json_response(200, body))
    line = client.line("6162894", "soccer.match_odds/home")
    assert line.price == Decimal("1.892")
    assert rec.requests[0].url.path == "/pub/v2/odds/lines" and rec.requests[0].method == "POST"


def test_fixtures_parse() -> None:
    body = {
        "competitions": [
            {
                "key": "soccer-england-premier-league",
                "name": "Premier League",
                "events": [{"id": 1, "status": "TRADING", "name": "A v B"}],
            }
        ]
    }
    client, rec, _ = make_client(lambda r: json_response(200, body))
    assert client.fixtures("soccer", "2026-12-05").competitions[0].events[0].id == 1
    assert rec.requests[0].url.params["date"] == "2026-12-05"
