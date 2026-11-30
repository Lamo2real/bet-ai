"""Odds and value math. Pure functions, decimal strings in and out.

Probabilities and expected value come back with 4 decimal places, money with 2.
Rounding is banker's rounding, see :mod:`betai.core.decimals`.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from .decimals import (
    DecimalInput,
    RangeError,
    core_context,
    dec,
    fmt4,
    fmt_money,
    odds_dec,
    prob_dec,
    to_places,
)
from .schemas import Money

_ONE = Decimal(1)


@core_context
def implied_probability(odds: DecimalInput) -> str:
    """Raw implied probability of decimal odds: 1 / O (still contains the margin).

    Example: odds "5.00" give "0.2000".
    """
    return fmt4(_ONE / odds_dec(odds))


@core_context
def expected_value(probability: DecimalInput, odds: DecimalInput) -> str:
    """Expected net return per 1 unit staked: p * O - 1.

    Example: p "0.28" and odds "5.00" give "0.4000". It is an estimate, not a promise.
    """
    return fmt4(prob_dec(probability) * odds_dec(odds) - 1)


def _inverses(odds_of_complete_market: Sequence[DecimalInput]) -> list[Decimal]:
    if len(odds_of_complete_market) < 2:
        raise RangeError("A complete market needs at least 2 prices (for example YES and NO).")
    return [_ONE / odds_dec(o, f"odds #{i + 1}") for i, o in enumerate(odds_of_complete_market)]


@core_context
def margin_adjusted_probabilities(odds_of_complete_market: Sequence[DecimalInput]) -> list[str]:
    """Margin-adjusted ("fair") probabilities for a COMPLETE market.

    (1 / O_i) / sum(1 / O_j). Fewer than 2 prices raises RangeError.
    """
    inverses = _inverses(odds_of_complete_market)
    total = sum(inverses, Decimal(0))
    return [fmt4(x / total) for x in inverses]


@core_context
def bookmaker_margin(odds_of_complete_market: Sequence[DecimalInput]) -> str:
    """Bookmaker margin ("overround") of a complete market: sum(1 / O_i) - 1."""
    total = sum(_inverses(odds_of_complete_market), Decimal(0))
    return fmt4(total - 1)


@core_context
def potential_return(stake: Money, odds: DecimalInput) -> Money:
    """Total paid back if the bet wins (stake included): stake * O."""
    s = dec(stake.amount, "stake")
    if s < 0:
        raise RangeError("The stake cannot be negative.")
    return Money(amount=fmt_money(s * odds_dec(odds)), currency=stake.currency)


@core_context
def relative_odds_change(old_odds: DecimalInput, new_odds: DecimalInput) -> str:
    """Relative change between two prices: (new - old) / old."""
    o = odds_dec(old_odds, "old odds")
    n = odds_dec(new_odds, "new odds")
    return fmt4((n - o) / o)


@core_context
def probability_to_fraction(probability: DecimalInput) -> str:
    """Plain-language probability for the UI: "28 in 100"."""
    p = prob_dec(probability)
    n = int(to_places(p * 100, 0))
    if n == 0 and p > 0:
        return "less than 1 in 100"
    if n == 100 and p < 1:
        return "more than 99 in 100"
    return f"{n} in 100"
