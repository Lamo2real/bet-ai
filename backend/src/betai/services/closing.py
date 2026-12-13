"""Closing line value per bet.

One definition of "the closing price", shared by the live performance page
(``services/performance.py``), the offline paper evaluation (``evaluation/paper.py``) and the per-bet
record written at settlement: the last OPEN price of the selection captured after the bet was placed
and at or before kick-off. ``betai.core.line_history`` uses the same rule.

``record_closing_line`` fills ``bet_closing_lines`` for one bet. ``backfill_closing_lines`` fills it for
settled bets that have no row yet. Neither ever raises into settlement: a bet without enough price
history gets a row with NULLs, and an unexpected error is logged and leaves a row marked ``failed`` (all
NULLs), so the same bet is not retried and logged again on every settlement run.

The margin and fair CLV need the closing price of every selection of the market. Those prices must
have stood at the same time as the bet side's closing price: each must be captured within
``SIBLING_CLOSE_TOLERANCE`` of it, otherwise both stay NULL rather than mixing prices that never
coexisted.

Nothing here calls a bookmaker adapter. The caller commits.
"""

from __future__ import annotations

import datetime as dt
import logging
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.decimals import dec
from betai.core.line_history import PricePoint, line_history
from betai.core.metrics import closing_line_value, fair_closing_line_value
from betai.core.odds import bookmaker_margin
from betai.db import models as m
from betai.util import new_id, utc

log = logging.getLogger(__name__)

#: How far apart the closing prices of the selections of one market may be captured to count as one
#: closing market (same as the freshness threshold for odds near kick-off).
SIBLING_CLOSE_TOLERANCE = dt.timedelta(minutes=5)


def closing_snapshot(
    session: Session,
    market_selection_id: str,
    placed_at: dt.datetime | None,
    kickoff: dt.datetime,
) -> m.OddsSnapshot | None:
    """The closing price of a selection: last OPEN snapshot after ``placed_at`` and at or before kick-off.

    ``placed_at=None`` drops the lower bound (used for the other side of the market, whose last price
    before kick-off is its close whenever it was captured).
    """
    q = select(m.OddsSnapshot).where(
        m.OddsSnapshot.market_selection_id == market_selection_id,
        m.OddsSnapshot.market_status == "OPEN",
        m.OddsSnapshot.captured_at <= kickoff,
    )
    if placed_at is not None:
        q = q.where(m.OddsSnapshot.captured_at > placed_at)
    return session.scalars(
        q.order_by(m.OddsSnapshot.captured_at.desc(), m.OddsSnapshot.id.desc()).limit(1)
    ).first()


def _opening_odds(
    session: Session, selection_id: str, placed_at: dt.datetime, kickoff: dt.datetime
) -> Decimal | None:
    rows = session.scalars(
        select(m.OddsSnapshot).where(
            m.OddsSnapshot.market_selection_id == selection_id, m.OddsSnapshot.captured_at <= kickoff
        )
    ).all()
    points = [PricePoint(r.odds, utc(r.captured_at), r.market_status) for r in rows]
    return line_history(points, utc(placed_at), utc(kickoff)).opening


def record_closing_line(session: Session, bet_id: str) -> m.BetClosingLine | None:
    """Write (or return the existing) closing line row for a bet. None if the bet is unknown."""
    existing = session.scalars(select(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet_id)).first()
    if existing is not None:
        return existing
    row = session.execute(
        select(m.Bet, m.Recommendation.market_selection_id, m.MarketSelection.market_id, m.Fixture.kickoff_at)
        .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
        .join(m.Recommendation, m.Recommendation.id == m.BetIntent.recommendation_id)
        .join(m.MarketSelection, m.MarketSelection.id == m.Recommendation.market_selection_id)
        .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
        .where(m.Bet.id == bet_id)
    ).first()
    if row is None:
        return None
    bet, selection_id, market_id, kickoff = row
    placed_at = utc(bet.placed_at)
    kickoff = utc(kickoff)

    opening = _opening_odds(session, selection_id, placed_at, kickoff)
    close = closing_snapshot(session, selection_id, placed_at, kickoff)
    closing = close.odds if close is not None else None
    clv = dec(closing_line_value(bet.accepted_odds, closing)) if closing is not None else None

    fair_clv: Decimal | None = None
    margin: Decimal | None = None
    if close is not None and closing is not None:
        closed_at = utc(close.captured_at)
        siblings = session.scalars(
            select(m.MarketSelection.id)
            .where(m.MarketSelection.market_id == market_id)
            .order_by(m.MarketSelection.selection, m.MarketSelection.id)
        ).all()
        prices: list[Decimal] = []
        index = -1
        for sid in siblings:
            if sid == selection_id:
                index = len(prices)
                prices.append(closing)
                continue
            other = closing_snapshot(session, sid, None, kickoff)
            if other is None or abs(utc(other.captured_at) - closed_at) > SIBLING_CLOSE_TOLERANCE:
                prices = []
                break
            prices.append(other.odds)
        if len(prices) >= 2 and index >= 0:
            fair_clv = dec(fair_closing_line_value(bet.accepted_odds, prices, index))
            margin = dec(bookmaker_margin(prices))

    record = m.BetClosingLine(
        id=new_id(),
        bet_id=bet.id,
        opening_odds=opening,
        closing_odds=closing,
        closing_captured_at=close.captured_at if close is not None else None,
        clv=clv,
        fair_clv=fair_clv,
        margin_at_close=margin,
    )
    session.add(record)
    session.flush()
    return record


def safe_record_closing_line(session: Session, bet_id: str) -> bool:
    """``record_closing_line`` inside a savepoint. Errors are logged, never raised.

    True when a (non failed) row exists afterwards. On an error a row marked ``failed`` is written in
    its own savepoint so the bet is not retried forever; if even that fails it is only logged.
    """
    try:
        with session.begin_nested():
            row = record_closing_line(session, bet_id)
            return row is not None and not row.failed
    except Exception:  # noqa: BLE001 - closing line value must never block settlement
        log.exception("Could not record the closing line for bet %s", bet_id)
    try:
        with session.begin_nested():
            existing = select(m.BetClosingLine.id).where(m.BetClosingLine.bet_id == bet_id)
            if session.scalars(existing).first() is None:
                session.add(m.BetClosingLine(id=new_id(), bet_id=bet_id, failed=True))
                session.flush()
    except Exception:  # noqa: BLE001 - same rule: never block settlement
        log.exception("Could not mark the closing line of bet %s as failed", bet_id)
    return False


def backfill_closing_lines(session: Session, user_id: str | None = None, limit: int = 500) -> int:
    """Fill ``bet_closing_lines`` for settled or voided bets that have none yet.

    Returns the rows worked out (rows marked ``failed`` are not counted). A failed bet gets a marker
    row, so it is not picked up again.
    """
    q = (
        select(m.Bet.id)
        .join(m.Settlement, m.Settlement.bet_id == m.Bet.id)
        .outerjoin(m.BetClosingLine, m.BetClosingLine.bet_id == m.Bet.id)
        .where(m.BetClosingLine.id.is_(None))
        .order_by(m.Settlement.settled_at, m.Bet.id)
        .limit(limit)
    )
    if user_id is not None:
        q = q.join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id).where(m.BetIntent.user_id == user_id)
    return sum(safe_record_closing_line(session, bet_id) for bet_id in session.scalars(q).all())
