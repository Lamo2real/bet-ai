"""Revalidation at the moment the user clicks ACCEPT BET.

* BLOCKED: the bet cannot go ahead at all (tip expired, no price, market
  suspended or closed, market gone).
* NEEDS_REAPPROVAL: the bet could go ahead, but the terms the user saw have
  changed (odds dropped more than the allowed tolerance, or the line, selection,
  settlement rules, player or bookmaker changed). Nothing is submitted.
* OK: go ahead. Odds going UP is fine: we accept the better price and record it.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from .decimals import DecimalInput, core_context, dec, dec_to_string, fmt4, odds_dec, to_places
from .schemas import CamelModel, MarketSpec, OddsQuote, Recommendation, Settings
from .timeutil import minutes_between, parse_ms

RevalidationCode = Literal[
    "EXPIRED",
    "NO_PRICE",
    "MARKET_SUSPENDED",
    "MARKET_CLOSED",
    "MARKET_GONE",
    "ODDS_DROPPED",
    "LINE_CHANGED",
    "SELECTION_CHANGED",
    "SETTLEMENT_CHANGED",
    "PLAYER_CHANGED",
    "BOOKMAKER_CHANGED",
    "MARKET_TYPE_CHANGED",
]


class RevalidationOk(CamelModel):
    status: Literal["OK"]
    #: Odds the bet will be placed at (current price).
    accepted_odds: str
    #: Relative change from the odds the user saw, 4 dp.
    odds_change: str
    notes: list[str]


class RevalidationNeedsReapproval(CamelModel):
    status: Literal["NEEDS_REAPPROVAL"]
    code: RevalidationCode
    reason: str
    new_odds: str | None


class RevalidationBlocked(CamelModel):
    status: Literal["BLOCKED"]
    code: RevalidationCode
    reason: str


RevalidationResult = Annotated[
    RevalidationOk | RevalidationNeedsReapproval | RevalidationBlocked,
    Field(discriminator="status"),
]


class RevalidateInput(CamelModel):
    recommendation: Recommendation
    #: Latest price for the same selection; None if none could be fetched.
    current_quote: OddsQuote | None
    #: Latest market terms; None if the market no longer exists.
    current_market: MarketSpec | None
    #: Player the current market refers to; defaults to the recommendation's player.
    current_player_id: str | None = None
    settings: Settings
    now: str
    #: Odds the user saw when clicking ACCEPT BET.
    seen_odds: DecimalInput


def _normalise_line(line: str | None) -> str | None:
    return None if line is None else dec_to_string(dec(line))


def _fixed2(value: Decimal) -> str:
    return format(to_places(value, 2), "f")


def _blocked(code: RevalidationCode, reason: str) -> RevalidationBlocked:
    return RevalidationBlocked(status="BLOCKED", code=code, reason=reason)


@core_context
def revalidate(
    input: RevalidateInput,
) -> RevalidationOk | RevalidationNeedsReapproval | RevalidationBlocked:
    rec = input.recommendation
    q = input.current_quote
    m = input.current_market
    settings = input.settings

    now_ms = parse_ms(input.now)
    expires_ms = parse_ms(rec.expires_at_utc)
    age_minutes = minutes_between(rec.created_at_utc, input.now)
    if (
        now_ms is None
        or (expires_ms is not None and now_ms >= expires_ms)
        or (age_minutes is not None and age_minutes > settings.picks.max_recommendation_age_minutes)
    ):
        return _blocked(
            "EXPIRED", "This tip has expired. Things may have changed, so we do not bet on it."
        )
    if q is None:
        return _blocked(
            "NO_PRICE",
            "We could not get a fresh price from the bookmaker, so nothing was placed.",
        )
    if q.market_status == "SUSPENDED":
        return _blocked(
            "MARKET_SUSPENDED", "The bookmaker has paused this bet for now. Try again later."
        )
    if q.market_status == "CLOSED":
        return _blocked(
            "MARKET_CLOSED", "The bookmaker has closed this bet. It can no longer be placed."
        )
    if m is None:
        return _blocked("MARKET_GONE", "This bet is no longer offered by the bookmaker.")

    def reapprove(code: RevalidationCode, reason: str) -> RevalidationNeedsReapproval:
        return RevalidationNeedsReapproval(
            status="NEEDS_REAPPROVAL", code=code, reason=reason, new_odds=q.odds
        )

    if q.bookmaker != rec.quote.bookmaker:
        return reapprove(
            "BOOKMAKER_CHANGED",
            f"The price now comes from {q.bookmaker} instead of {rec.quote.bookmaker}. "
            "Please check again.",
        )
    current_player = input.current_player_id
    if current_player is None:
        current_player = rec.player.id
    if current_player != rec.player.id:
        return reapprove(
            "PLAYER_CHANGED", "The bet now refers to a different player. Please check again."
        )
    if m.type != rec.market.type:
        return reapprove("MARKET_TYPE_CHANGED", "The type of bet has changed. Please check again.")
    if _normalise_line(m.line) != _normalise_line(rec.market.line):
        old_line = rec.market.line if rec.market.line is not None else "none"
        new_line = m.line if m.line is not None else "none"
        return reapprove(
            "LINE_CHANGED", f"The line moved from {old_line} to {new_line}. Please check again."
        )
    if m.selection != rec.market.selection:
        return reapprove(
            "SELECTION_CHANGED",
            f"The pick changed from {rec.market.selection} to {m.selection}. Please check again.",
        )
    if m.settlement_rules.strip() != rec.market.settlement_rules.strip():
        return reapprove(
            "SETTLEMENT_CHANGED",
            "The rules for how this bet is paid out have changed. Please read them again.",
        )

    seen = odds_dec(input.seen_odds, "seen odds")
    current = odds_dec(q.odds, "current odds")
    change = (current - seen) / seen
    tolerance = dec(settings.picks.max_odds_movement, "max odds movement")
    if change < -tolerance:
        return reapprove(
            "ODDS_DROPPED",
            f"The odds dropped from {_fixed2(seen)} to {_fixed2(current)}. That is more than "
            f"your allowed {dec_to_string(to_places(tolerance * 100, 1))}% drop, "
            "so please check again.",
        )
    notes: list[str] = []
    if change > 0:
        notes.append(
            f"Good news: the odds went up from {_fixed2(seen)} to {_fixed2(current)}. "
            "We take the better price."
        )
    elif change < 0:
        notes.append(
            f"The odds dipped slightly from {_fixed2(seen)} to {_fixed2(current)}, "
            "which is within your limit."
        )
    return RevalidationOk(status="OK", accepted_odds=q.odds, odds_change=fmt4(change), notes=notes)
