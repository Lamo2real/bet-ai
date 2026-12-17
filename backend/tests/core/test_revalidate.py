"""Revalidation before a bet goes ahead: price drops, suspensions, expiry and changed bet terms."""

from __future__ import annotations

from typing import Any

from betai.core.revalidate import (
    RevalidateInput,
    RevalidationBlocked,
    RevalidationNeedsReapproval,
    RevalidationOk,
    revalidate,
)
from betai.core.settings import default_settings
from demo import NOW, demo_quote, demo_recommendation

REC = demo_recommendation()


def make(**over: Any) -> RevalidateInput:
    data: dict[str, Any] = {
        "recommendation": REC,
        "current_quote": demo_quote(),
        "current_market": REC.market.model_copy(),
        "settings": default_settings(),
        "now": NOW,
        "seen_odds": "5.00",
    }
    data.update(over)
    return RevalidateInput(**data)


def market(**update: Any) -> Any:
    return REC.market.model_copy(update=update)


def test_ok_when_nothing_changed() -> None:
    assert revalidate(make()) == RevalidationOk(
        status="OK", accepted_odds="5.00", odds_change="0.0000", notes=[]
    )


def test_ok_at_a_small_drop_within_tolerance() -> None:
    r = revalidate(make(current_quote=demo_quote(odds="4.85")))
    assert isinstance(r, RevalidationOk)
    assert r.odds_change == "-0.0300"


def test_needs_reapproval_when_odds_drop_beyond_tolerance() -> None:
    r = revalidate(make(current_quote=demo_quote(odds="4.80")))
    assert isinstance(r, RevalidationNeedsReapproval)
    assert r.code == "ODDS_DROPPED"
    assert r.new_odds == "4.80"


def test_ok_at_a_better_price_when_odds_rise_and_records_it() -> None:
    r = revalidate(make(current_quote=demo_quote(odds="5.50")))
    assert isinstance(r, RevalidationOk)
    assert r.accepted_odds == "5.50"
    assert r.odds_change == "0.1000"
    assert "better price" in r.notes[0]


def test_blocked_when_suspended_or_closed() -> None:
    r1 = revalidate(make(current_quote=demo_quote(market_status="SUSPENDED")))
    assert isinstance(r1, RevalidationBlocked)
    assert r1.code == "MARKET_SUSPENDED"
    r2 = revalidate(make(current_quote=demo_quote(market_status="CLOSED")))
    assert isinstance(r2, RevalidationBlocked)
    assert r2.code == "MARKET_CLOSED"


def test_blocked_when_expired_by_time_or_by_age_setting() -> None:
    r1 = revalidate(make(now="2026-11-29T18:20:00Z"))
    assert isinstance(r1, RevalidationBlocked)
    assert r1.code == "EXPIRED"
    long_lived = demo_recommendation(expires_at_utc="2026-11-30T18:00:00Z")
    r2 = revalidate(make(recommendation=long_lived, now="2026-11-29T18:21:00Z"))
    assert isinstance(r2, RevalidationBlocked)
    assert r2.code == "EXPIRED"


def test_blocked_when_no_price_or_market_gone() -> None:
    r1 = revalidate(make(current_quote=None))
    assert isinstance(r1, RevalidationBlocked)
    assert r1.code == "NO_PRICE"
    r2 = revalidate(make(current_market=None))
    assert isinstance(r2, RevalidationBlocked)
    assert r2.code == "MARKET_GONE"


def test_needs_reapproval_when_the_line_changed() -> None:
    r = revalidate(make(current_market=market(line="1.5")))
    assert isinstance(r, RevalidationNeedsReapproval)
    assert r.code == "LINE_CHANGED"


def test_treats_050_and_05_as_the_same_line() -> None:
    assert revalidate(make(current_market=market(line="0.50"))).status == "OK"


def test_needs_reapproval_when_selection_settlement_player_bookmaker_or_type_changed() -> None:
    def code_of(**over: Any) -> str:
        r = revalidate(make(**over))
        assert isinstance(r, RevalidationNeedsReapproval)
        return r.code

    assert code_of(current_market=market(selection="UNDER")) == "SELECTION_CHANGED"
    assert code_of(current_market=market(settlement_rules="Extra time included.")) == "SETTLEMENT_CHANGED"
    assert code_of(current_player_id="pl-demo-2") == "PLAYER_CHANGED"
    assert code_of(current_quote=demo_quote(bookmaker="DemoBook Beta")) == "BOOKMAKER_CHANGED"
    assert code_of(current_market=market(type="PLAYER_SHOTS")) == "MARKET_TYPE_CHANGED"


def test_compares_against_the_odds_the_user_saw() -> None:
    # User saw 5.20, now 5.00: drop of 3.85%, beyond 3%.
    r = revalidate(make(seen_odds="5.20"))
    assert isinstance(r, RevalidationNeedsReapproval)
    assert r.code == "ODDS_DROPPED"
