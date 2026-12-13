"""Line history of one selection: the opening price, the price at the decision, the closing price
and how the price moved. Pure: no clock, no database. Times are timezone aware (UTC).

Rules (the same as ``betai.services.closing.closing_snapshot``, so live and offline numbers agree):

* Only prices with market status OPEN count. Suspended or closed prices are ignored.
* Nothing after kick-off counts.
* Opening: the first OPEN price at or before kick-off.
* At decision: the last OPEN price at or before the decision time.
* Closing: the last OPEN price captured AFTER the decision and at or before kick-off. None when the
  price was never seen again after the decision.
* Moves are signed relative changes ``(new - old) / old``, rounded to 4 decimal places. Negative
  means the odds got shorter (the market moved towards the selection).
* Move since open: opening to closing. Move in the last hour: the last OPEN price at or before
  ``kickoff - 1 hour`` to closing.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

from .decimals import core_context, odds_dec, to_places

LAST_HOUR = dt.timedelta(hours=1)


@dataclass(frozen=True)
class PricePoint:
    """One stored price of a selection."""

    odds: Decimal
    captured_at: dt.datetime
    #: OPEN | SUSPENDED | CLOSED
    market_status: str = "OPEN"


@dataclass(frozen=True)
class LineHistory:
    opening: Decimal | None
    opening_captured_at: dt.datetime | None
    at_decision: Decimal | None
    closing: Decimal | None
    closing_captured_at: dt.datetime | None
    #: (closing - opening) / opening, 4 dp. None when either price is unknown.
    move_since_open: Decimal | None
    #: (closing - price one hour before kick-off) / that price, 4 dp. None when either is unknown.
    move_last_hour: Decimal | None


def _move(old: Decimal | None, new: Decimal | None) -> Decimal | None:
    if old is None or new is None:
        return None
    return to_places((new - old) / old, 4)


def _last_at_or_before(points: Sequence[PricePoint], at: dt.datetime) -> PricePoint | None:
    found: PricePoint | None = None
    for p in points:
        if p.captured_at <= at:
            found = p
    return found


@core_context
def line_history(
    snapshots: Sequence[PricePoint], decided_at: dt.datetime, kickoff: dt.datetime
) -> LineHistory:
    """Summarise the price history of one selection around a decision. See the module notes."""
    points = sorted(
        (
            PricePoint(odds_dec(p.odds, "snapshot odds"), p.captured_at, p.market_status)
            for p in snapshots
            if p.market_status == "OPEN" and p.captured_at <= kickoff
        ),
        key=lambda p: p.captured_at,
    )
    opening = points[0] if points else None
    at_decision = _last_at_or_before(points, decided_at)
    after = [p for p in points if p.captured_at > decided_at]
    closing = after[-1] if after else None
    hour_before = _last_at_or_before(points, kickoff - LAST_HOUR)
    closing_odds = closing.odds if closing else None
    return LineHistory(
        opening=opening.odds if opening else None,
        opening_captured_at=opening.captured_at if opening else None,
        at_decision=at_decision.odds if at_decision else None,
        closing=closing_odds,
        closing_captured_at=closing.captured_at if closing else None,
        move_since_open=_move(opening.odds if opening else None, closing_odds),
        move_last_hour=_move(hour_before.odds if hour_before else None, closing_odds),
    )
