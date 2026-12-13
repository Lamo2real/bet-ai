"""line_history: opening, at decision, closing and signed moves of one selection's price."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

from betai.core.line_history import LineHistory, PricePoint, line_history

KICKOFF = dt.datetime(2026, 12, 12, 15, 0, tzinfo=dt.UTC)
H = dt.timedelta(hours=1)
M = dt.timedelta(minutes=1)


def p(odds: str, at: dt.datetime, status: str = "OPEN") -> PricePoint:
    return PricePoint(Decimal(odds), at, status)


def test_opening_decision_closing_and_moves() -> None:
    snaps = [
        p("2.30", KICKOFF - 24 * H),
        p("2.40", KICKOFF - 3 * H),
        p("2.35", KICKOFF - 90 * M),
        p("2.25", KICKOFF - 30 * M),
        p("2.20", KICKOFF - 5 * M),
        p("1.90", KICKOFF + 10 * M),  # in play: ignored
    ]
    h = line_history(snaps, KICKOFF - 2 * H, KICKOFF)
    assert h.opening == Decimal("2.30")
    assert h.opening_captured_at == KICKOFF - 24 * H
    assert h.at_decision == Decimal("2.40")
    assert h.closing == Decimal("2.20")
    assert h.closing_captured_at == KICKOFF - 5 * M
    # (2.20 - 2.30) / 2.30 = -0.0435: the odds got shorter, the market moved towards the pick.
    assert h.move_since_open == Decimal("-0.0435")
    # One hour before kick-off the price was 2.35: (2.20 - 2.35) / 2.35 = -0.0638.
    assert h.move_last_hour == Decimal("-0.0638")


def test_input_order_does_not_matter() -> None:
    snaps = [p("2.20", KICKOFF - 5 * M), p("2.30", KICKOFF - 24 * H), p("2.40", KICKOFF - 3 * H)]
    h = line_history(snaps, KICKOFF - 2 * H, KICKOFF)
    assert (h.opening, h.at_decision, h.closing) == (Decimal("2.30"), Decimal("2.40"), Decimal("2.20"))


def test_suspended_and_closed_prices_are_ignored() -> None:
    snaps = [
        p("2.30", KICKOFF - 24 * H),
        p("2.10", KICKOFF - 20 * M, "SUSPENDED"),
        p("2.05", KICKOFF - 1 * M, "CLOSED"),
    ]
    h = line_history(snaps, KICKOFF - 2 * H, KICKOFF)
    assert h.opening == Decimal("2.30")
    assert h.closing is None
    assert h.move_since_open is None


def test_no_price_after_the_decision_means_no_closing_price() -> None:
    snaps = [p("2.30", KICKOFF - 24 * H), p("2.40", KICKOFF - 3 * H)]
    h = line_history(snaps, KICKOFF - 2 * H, KICKOFF)
    assert h.at_decision == Decimal("2.40")
    assert h.closing is None
    assert h.move_last_hour is None


def test_a_price_exactly_at_kickoff_is_the_close_and_one_at_the_decision_is_not() -> None:
    decided = KICKOFF - 2 * H
    snaps = [p("2.40", decided), p("2.10", KICKOFF)]
    h = line_history(snaps, decided, KICKOFF)
    assert h.at_decision == Decimal("2.40")
    assert h.closing == Decimal("2.10")


def test_no_price_an_hour_before_kickoff_leaves_the_last_hour_move_unknown() -> None:
    snaps = [p("2.30", KICKOFF - 50 * M), p("2.20", KICKOFF - 5 * M)]
    h = line_history(snaps, KICKOFF - 55 * M, KICKOFF)
    assert h.move_since_open == Decimal("-0.0435")
    assert h.move_last_hour is None


def test_empty_history() -> None:
    assert line_history([], KICKOFF - H, KICKOFF) == LineHistory(None, None, None, None, None, None, None)


def test_float_odds_are_rejected() -> None:
    with pytest.raises(TypeError):
        line_history([PricePoint(2.3, KICKOFF - H)], KICKOFF - 2 * H, KICKOFF)  # type: ignore[arg-type]
