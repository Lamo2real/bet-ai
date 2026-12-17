"""Cloudbet selection resolver backed by Feed v2 data. No network: httpx.MockTransport only.

Payloads are SYNTHETIC_FROM_SCHEMA (``EventResponse``, ``FixturesResponse``, ``LineResponse`` field names from
the Feed v2 spec). Team and player names are fictional. The player ``marketUrl`` values are opaque strings:
the real player outcome format is UNVERIFIED (docs/BOOKMAKER_CLOUDBET.md section 5, item 1).
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from betai.adapters.cloudbet import (
    CloudbetAdapter,
    CloudbetReadAdapter,
    CloudbetSelection,
    Unsupported,
)
from betai.adapters.cloudbet_resolver import (
    ExactMarketUrlMatcher,
    FeedSelectionResolver,
    ResolvedSelection,
    SelectionQuery,
    UnresolvedSelection,
    as_selection_resolver,
)
from betai.adapters.types import SubmitAccepted, SubmitRejected
from betai.core.schemas import FixtureSummary, MarketSpec, PlayerSummary
from support.cloudbet import KEY, make_client, make_intent, place_answer, sent_body
from support.http import json_response

SRC = Path(__file__).resolve().parents[2] / "src" / "betai"

EVENT = "70001234"
OTHER_EVENT = "70005678"
KICKOFF = "2026-12-12T15:00:00Z"
NOW = datetime(2026, 12, 12, 10, 0, tzinfo=UTC)
PLAYER_URL = "soccer.anytime_goalscorer/OPAQUE-PLAYER-A"  # opaque: real format UNVERIFIED
OTHER_URL = "soccer.anytime_goalscorer/OPAQUE-PLAYER-B"
NO_GOAL_URL = "soccer.anytime_goalscorer/OPAQUE-NO-GOAL"

FIXTURE = FixtureSummary.model_validate(
    {
        "id": "fx-demo-1",
        "competition": "Demo League",
        "homeTeam": "Northbridge Rovers",
        "awayTeam": "Saltmere Athletic",
        "kickoffUtc": KICKOFF,
        "status": "SCHEDULED",
    }
)
PLAYER = PlayerSummary.model_validate(
    {"id": "pl-demo-9", "name": "Tobin Arklow", "team": "Northbridge Rovers", "usualPosition": "ST"}
)


def market(kind: str = "ANYTIME_GOALSCORER", selection: str = "YES", line: str | None = None) -> MarketSpec:
    return MarketSpec.model_validate(
        {"type": kind, "line": line, "selection": selection, "label": "x", "settlementRules": "y"}
    )


def query(**kw: Any) -> SelectionQuery:
    base: dict[str, Any] = {"fixture": FIXTURE, "player": PLAYER, "market": market()}
    base.update(kw)
    return SelectionQuery(**base)


def selection(url: str, *, status: str = "SELECTION_ENABLED", price: str = "3.40") -> dict[str, Any]:
    return {"outcome": "x", "params": "", "marketUrl": url, "price": price, "status": status, "side": "BACK"}


def event_body(
    event_id: str = EVENT,
    *,
    home: str = "Northbridge Rovers",
    away: str = "Saltmere Athletic",
    status: str = "TRADING",
    cutoff: str | None = KICKOFF,
    selections: list[dict[str, Any]] | None = None,
    with_market: bool = True,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "id": int(event_id),
        "key": "demo-event",
        "name": f"{home} v {away}",
        "status": status,
        "cutoffTime": cutoff,
        "home": {"name": home, "key": "demo-home"},
        "away": {"name": away, "key": "demo-away"},
        "markets": {},
    }
    if with_market:
        sels = (
            selections
            if selections is not None
            else [selection(PLAYER_URL), selection(OTHER_URL, price="4.10"), selection(NO_GOAL_URL)]
        )
        body["markets"]["soccer.anytime_goalscorer"] = {"submarkets": {"period=ft": {"selections": sels}}}
    return body


def fixtures_body(*events: tuple[str, str]) -> dict[str, Any]:
    return {
        "competitions": [
            {
                "key": "demo-league",
                "name": "Demo League",
                "events": [{"id": int(i), "status": "TRADING", "cutoffTime": c} for i, c in events],
            }
        ]
    }


LINE_OK: dict[str, Any] = {
    "marketUrl": PLAYER_URL,
    "price": "3.35",
    "status": "SELECTION_ENABLED",
    "minStake": "0.1",
    "maxStake": "50",
}


class Feed:
    """Routes the three Feed v2 calls the resolver uses. Anything else is a test failure."""

    def __init__(
        self,
        events: dict[str, dict[str, Any]] | None = None,
        fixtures: dict[str, Any] | None = None,
        line: dict[str, Any] | httpx.Response | None = None,
    ) -> None:
        self.events = events if events is not None else {EVENT: event_body()}
        self.fixtures = fixtures if fixtures is not None else fixtures_body((EVENT, KICKOFF))
        self.line = line if line is not None else LINE_OK

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "GET" and path == "/pub/v2/odds/fixtures":
            return json_response(self.fixtures)
        m = re.fullmatch(r"/pub/v2/odds/events/(\d+)", path)
        if request.method == "GET" and m:
            body = self.events.get(m.group(1))
            return json_response(body) if body else json_response({"error": "not found"}, 404)
        if request.method == "POST" and path == "/pub/v2/odds/lines":
            return self.line if isinstance(self.line, httpx.Response) else json_response(self.line)
        raise AssertionError(f"unexpected call {request.method} {path}")


def build(
    feed: Feed | None = None,
    *,
    matcher: Any = "default",
    now: datetime = NOW,
    clock: Any = None,
) -> tuple[FeedSelectionResolver, Any]:
    client, rec, fake = make_client(feed or Feed())
    m = ExactMarketUrlMatcher({PLAYER.id: PLAYER_URL}) if matcher == "default" else matcher
    resolver = FeedSelectionResolver(CloudbetReadAdapter(client), m, now=lambda: now, clock=clock or fake.now)
    return resolver, rec


def unresolved(result: object, code: str) -> UnresolvedSelection:
    assert isinstance(result, UnresolvedSelection), result
    assert result.code == code, result
    assert result.reason
    return result


# --- the happy path ---------------------------------------------------------------------------------


def test_an_exact_match_resolves_to_event_market_url_and_the_current_decimal_price() -> None:
    resolver, rec = build()
    result = resolver.resolve(query())
    assert isinstance(result, ResolvedSelection)
    assert result.event_id == EVENT and result.market_url == PLAYER_URL
    assert result.price == Decimal("3.35") and isinstance(result.price, Decimal)  # the line, not the event
    assert result.min_stake == Decimal("0.1") and result.max_stake == Decimal("50")
    assert result.checked_at_utc == "2026-12-12T10:00:00Z"
    assert result.selection() == CloudbetSelection(EVENT, PLAYER_URL)
    calls = [(r.method, r.url.path) for r in rec.requests]
    assert calls == [
        ("GET", "/pub/v2/odds/fixtures"),
        ("GET", f"/pub/v2/odds/events/{EVENT}"),
        ("POST", "/pub/v2/odds/lines"),
    ]
    assert rec.requests[0].url.params["date"] == "2026-12-12"
    assert rec.requests[1].url.params["markets"] == "soccer.anytime_goalscorer"
    assert sent_body(rec.requests[2]) == {"eventId": EVENT, "marketUrl": PLAYER_URL}


def test_a_known_event_id_skips_the_fixture_list_but_the_teams_are_still_checked() -> None:
    resolver, rec = build()
    result = resolver.resolve(query(cloudbet_event_id=EVENT))
    assert isinstance(result, ResolvedSelection) and result.event_id == EVENT
    assert [r.url.path for r in rec.requests][0] == f"/pub/v2/odds/events/{EVENT}"

    feed = Feed(events={EVENT: event_body(home="Ashford Vale")})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query(cloudbet_event_id=EVENT)), "EVENT_MISMATCH")


def test_team_names_match_ignoring_case_and_repeated_spaces_only() -> None:
    feed = Feed(events={EVENT: event_body(home="northbridge  ROVERS")})
    resolver, _ = build(feed)
    assert isinstance(resolver.resolve(query()), ResolvedSelection)
    feed = Feed(events={EVENT: event_body(home="Northbridge Rovers FC")})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query()), "EVENT_NOT_FOUND")


# --- unsupported and missing configuration --------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "sel", "line"),
    [
        ("ANYTIME_GOALSCORER", "NO", None),
        ("ANYTIME_GOALSCORER", "YES", "0.5"),
        ("PLAYER_SHOTS", "OVER", "1.5"),
        ("PLAYER_SHOTS_ON_TARGET", "OVER", "0.5"),
        ("PLAYER_ASSIST", "YES", None),
        ("PLAYER_PASSES", "OVER", "30.5"),
        ("PLAYER_TACKLES", "OVER", "2.5"),
    ],
)
def test_everything_but_anytime_goalscorer_yes_is_unsupported_without_any_call(
    kind: str, sel: str, line: str | None
) -> None:
    resolver, rec = build()
    result = resolver.resolve(query(market=market(kind, sel, line)))
    assert isinstance(result, Unsupported) and result.reason
    assert rec.requests == []


def test_without_a_verified_player_matcher_nothing_resolves() -> None:
    resolver, rec = build(matcher=None)
    unresolved(resolver.resolve(query()), "NO_PLAYER_MATCHER")
    assert rec.requests == []


# --- event matching ---------------------------------------------------------------------------------


def test_no_event_at_the_kickoff_time_is_unresolved() -> None:
    feed = Feed(fixtures=fixtures_body((EVENT, "2026-12-12T17:30:00Z")))
    resolver, rec = build(feed)
    unresolved(resolver.resolve(query()), "EVENT_NOT_FOUND")
    assert len(rec.requests) == 1  # only the fixture list


def test_two_events_with_the_same_teams_and_kickoff_are_ambiguous() -> None:
    feed = Feed(
        events={EVENT: event_body(), OTHER_EVENT: event_body(OTHER_EVENT)},
        fixtures=fixtures_body((EVENT, KICKOFF), (OTHER_EVENT, KICKOFF)),
    )
    resolver, rec = build(feed)
    unresolved(resolver.resolve(query()), "EVENT_AMBIGUOUS")
    assert not [r for r in rec.requests if r.method == "POST"]


def test_only_the_event_with_exactly_these_teams_is_chosen() -> None:
    feed = Feed(
        events={EVENT: event_body(), OTHER_EVENT: event_body(OTHER_EVENT, home="Ashford Vale")},
        fixtures=fixtures_body((OTHER_EVENT, KICKOFF), (EVENT, KICKOFF)),
    )
    resolver, _ = build(feed)
    result = resolver.resolve(query())
    assert isinstance(result, ResolvedSelection) and result.event_id == EVENT


def test_too_many_candidates_are_not_checked_one_by_one() -> None:
    ids = [str(70000000 + i) for i in range(6)]
    feed = Feed(fixtures=fixtures_body(*[(i, KICKOFF) for i in ids]))
    resolver, rec = build(feed)
    unresolved(resolver.resolve(query()), "EVENT_AMBIGUOUS")
    assert len(rec.requests) == 1


def test_the_feed_answering_for_another_event_is_unresolved() -> None:
    feed = Feed(events={EVENT: event_body(OTHER_EVENT)})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query()), "EVENT_MISMATCH")


def test_an_event_that_is_not_trading_is_unresolved() -> None:
    feed = Feed(events={EVENT: event_body(status="TRADING_LIVE")})
    resolver, rec = build(feed)
    unresolved(resolver.resolve(query()), "FIXTURE_NOT_OPEN")
    assert not [r for r in rec.requests if r.method == "POST"]


# --- market and player outcome -------------------------------------------------------------------------


def test_a_missing_goalscorer_market_is_unresolved() -> None:
    feed = Feed(events={EVENT: event_body(with_market=False)})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query()), "MARKET_NOT_FOUND")


def test_a_player_without_a_mapping_or_not_in_the_feed_is_unresolved() -> None:
    resolver, _ = build(matcher=ExactMarketUrlMatcher({}))
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_FOUND")
    feed = Feed(events={EVENT: event_body(selections=[selection(OTHER_URL), selection(NO_GOAL_URL)])})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_FOUND")


def test_a_mapping_must_match_the_feed_url_character_for_character() -> None:
    resolver, _ = build(matcher=ExactMarketUrlMatcher({PLAYER.id: PLAYER_URL + " "}))
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_FOUND")


def test_a_mapped_url_outside_the_goalscorer_market_is_never_used() -> None:
    foreign = "soccer.last_goalscorer/OPAQUE-PLAYER-A"
    feed = Feed(events={EVENT: event_body(selections=[selection(foreign)])})
    resolver, _ = build(feed, matcher=ExactMarketUrlMatcher({PLAYER.id: foreign}))
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_FOUND")


def test_the_same_player_twice_in_the_market_is_ambiguous() -> None:
    body = event_body()
    body["markets"]["soccer.anytime_goalscorer"]["submarkets"]["period=ht"] = {
        "selections": [selection(PLAYER_URL, price="9.0")]
    }
    resolver, rec = build(Feed(events={EVENT: body}))
    unresolved(resolver.resolve(query()), "OUTCOME_AMBIGUOUS")
    assert not [r for r in rec.requests if r.method == "POST"]


def test_a_disabled_feed_selection_is_unresolved() -> None:
    feed = Feed(events={EVENT: event_body(selections=[selection(PLAYER_URL, status="SELECTION_DISABLED")])})
    resolver, _ = build(feed)
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_AVAILABLE")


# --- price ---------------------------------------------------------------------------------------------


def test_a_line_without_a_price_is_unresolved() -> None:
    line = {k: v for k, v in LINE_OK.items() if k != "price"}
    resolver, _ = build(Feed(line=line))
    unresolved(resolver.resolve(query()), "PRICE_MISSING")


def test_a_disabled_line_or_a_price_of_one_is_unresolved() -> None:
    resolver, _ = build(Feed(line={**LINE_OK, "status": "SELECTION_DISABLED"}))
    unresolved(resolver.resolve(query()), "PRICE_MISSING")
    resolver, _ = build(Feed(line={**LINE_OK, "price": "1.00"}))
    unresolved(resolver.resolve(query()), "PRICE_MISSING")


def test_a_line_for_another_selection_is_unresolved() -> None:
    resolver, _ = build(Feed(line={**LINE_OK, "marketUrl": OTHER_URL}))
    unresolved(resolver.resolve(query()), "OUTCOME_NOT_FOUND")


# --- staleness -----------------------------------------------------------------------------------------


def test_after_kickoff_nothing_is_read() -> None:
    resolver, rec = build(now=datetime(2026, 12, 12, 15, 0, tzinfo=UTC))
    unresolved(resolver.resolve(query()), "STALE")
    assert rec.requests == []


def test_an_expired_recommendation_is_stale() -> None:
    resolver, rec = build()
    unresolved(resolver.resolve(query(expires_at_utc="2026-12-12T09:59:59Z")), "STALE")
    assert rec.requests == []


def test_a_fixture_that_is_not_scheduled_is_not_open() -> None:
    fixture = FIXTURE.model_copy(update={"status": "POSTPONED"})
    resolver, rec = build()
    unresolved(resolver.resolve(query(fixture=fixture)), "FIXTURE_NOT_OPEN")
    assert rec.requests == []


def test_a_passed_or_missing_cloudbet_cutoff_is_stale() -> None:
    for cutoff in ("2026-12-12T09:00:00Z", None):
        feed = Feed(events={EVENT: event_body(cutoff=cutoff)})
        resolver, _ = build(feed)
        unresolved(resolver.resolve(query(cloudbet_event_id=EVENT)), "STALE")


def test_slow_feed_reads_are_stale() -> None:
    ticks = iter([0.0, 31.0])
    resolver, _ = build(clock=lambda: next(ticks))
    unresolved(resolver.resolve(query()), "STALE")


# --- feed errors -----------------------------------------------------------------------------------------


def test_feed_errors_are_unresolved_and_never_leak_the_key() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout(f"timeout with {KEY}")

    resolver, _ = build(boom)  # type: ignore[arg-type]
    result = unresolved(resolver.resolve(query()), "FEED_ERROR")
    assert KEY not in result.reason

    resolver, _ = build(Feed(line=httpx.Response(500, content="{}")))
    unresolved(resolver.resolve(query()), "FEED_ERROR")

    resolver, _ = build(Feed(events={}))
    unresolved(resolver.resolve(query()), "FEED_ERROR")


def test_a_non_numeric_event_id_is_refused_before_any_call() -> None:
    resolver, rec = build()
    unresolved(resolver.resolve(query(cloudbet_event_id="../1")), "FEED_ERROR")
    assert rec.requests == []


# --- adapter protocol (tests only: not wired into production) -------------------------------------------


def test_the_protocol_adapter_gives_a_selection_only_for_an_exact_match() -> None:
    resolver, _ = build()
    as_protocol = as_selection_resolver(resolver, lambda rec_id: query() if rec_id == "rec-1" else None)
    intent = make_intent().model_copy(update={"recommendation_id": "rec-1"})
    assert as_protocol(intent) == CloudbetSelection(EVENT, PLAYER_URL)
    assert as_protocol(make_intent()) is None  # unknown recommendation

    resolver, _ = build(matcher=None)
    assert as_selection_resolver(resolver, lambda _id: query())(intent) is None


def test_an_armed_test_adapter_sends_the_resolved_selection_and_refuses_unresolved_ones() -> None:
    intent = make_intent(odds="3.35").model_copy(update={"recommendation_id": "rec-1"})
    feed = Feed()

    def responder(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/pub/v4/bets/place/straight":
            answer = place_answer(intent, price="3.35")
            answer["selection"] = {"eventId": EVENT, "marketUrl": PLAYER_URL, "price": "3.35"}
            return json_response(answer)
        return feed(request)

    client, rec, fake = make_client(responder)
    resolver = FeedSelectionResolver(
        CloudbetReadAdapter(client),
        ExactMarketUrlMatcher({PLAYER.id: PLAYER_URL}),
        now=lambda: NOW,
        clock=fake.now,
    )
    adapter = CloudbetAdapter(
        client,
        as_selection_resolver(resolver, lambda _id: query()),
        submit_armed=True,  # tests only
        allowed_currencies=frozenset({"EUR"}),
    )
    assert isinstance(adapter.submit(intent), SubmitAccepted)
    placed = [r for r in rec.requests if r.url.path == "/pub/v4/bets/place/straight"]
    assert len(placed) == 1
    body = sent_body(placed[0])
    assert body["selection"] == {"eventId": EVENT, "marketUrl": PLAYER_URL, "price": "3.35"}

    feed.events = {EVENT: event_body(selections=[selection(OTHER_URL)])}
    other = make_intent(odds="3.35").model_copy(update={"recommendation_id": "rec-2"})
    assert isinstance(adapter.submit(other), SubmitRejected)
    assert len([r for r in rec.requests if r.url.path == "/pub/v4/bets/place/straight"]) == 1


# --- safety: read only and not wired in ---


def test_the_resolver_is_imported_by_no_production_module() -> None:
    offenders = [
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if path.name != "cloudbet_resolver.py" and "cloudbet_resolver" in path.read_text(encoding="utf-8")
    ]
    assert offenders == []


def test_the_resolver_module_cannot_place_a_bet() -> None:
    text = (SRC / "adapters" / "cloudbet_resolver.py").read_text(encoding="utf-8")
    assert not re.search(r"place_straight|bets/place|submit_armed|CloudbetTradingClient", text)
    assert "float(" not in text


def test_payloads_hold_no_float() -> None:
    blob = json.dumps([event_body(), LINE_OK, fixtures_body((EVENT, KICKOFF))])
    assert not re.search(r":\s*-?\d+\.\d+", blob)  # every decimal is a string
