"""Odds and value math. Pure functions, decimal strings in and out.

Probabilities and expected value come back with 4 decimal places, money with 2.
Rounding is banker's rounding, see :mod:`betai.core.decimals`.

Margin removal ("devig") turns the prices of a COMPLETE market into fair probabilities that add
up to 1. Four methods, all in ``Decimal`` with a fixed iteration cap (no floats, no randomness):

* PROPORTIONAL: ``pi_i / sum(pi)`` with ``pi_i = 1 / O_i``. Spreads the margin evenly by price.
* SHIN: Shin's model of a market with some insider money. Solves the insider share ``z`` so that
  ``p_i = (sqrt(z^2 + 4 (1 - z) pi_i^2 / S) - z) / (2 (1 - z))`` adds up to 1 (``S = sum(pi)``).
* POWER: solves ``k`` so that ``sum(pi_i ^ k) = 1`` and takes ``p_i = pi_i ^ k``.
* ODDS_RATIO: solves ``c`` so that ``p_i = pi_i / (c + pi_i - c pi_i)`` adds up to 1 (every fair
  odds ratio is the same multiple of the bookmaker's).

SHIN, POWER and ODDS_RATIO put more of the margin on the longshots, which matches the
favourite-longshot bias. When the prices carry no margin (``sum(pi) <= 1``) there is nothing to
shade and every method returns the proportional result. These are estimates, never promises.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import Decimal, localcontext

from .decimals import (
    CTX,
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
from .schemas import DevigMethod, Money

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


#: Bisection steps for SHIN, POWER and ODDS_RATIO. Each step halves the interval, so 200 steps are
#: far more than precision 40 needs; the loop stops earlier once the tolerance is met.
DEVIG_MAX_ITERATIONS = 200
#: Stop once the fair probabilities add up to 1 within this.
DEVIG_TOLERANCE = Decimal("1e-24")


def _bisect(total: Callable[[Decimal], Decimal], low: Decimal, high: Decimal) -> Decimal:
    """The x in [low, high] where the DECREASING function ``total(x)`` equals 1."""
    mid = (low + high) / 2
    for _ in range(DEVIG_MAX_ITERATIONS):
        mid = (low + high) / 2
        value = total(mid)
        if abs(value - _ONE) <= DEVIG_TOLERANCE:
            break
        if value > _ONE:
            low = mid
        else:
            high = mid
    return mid


def _upper_bound(total: Callable[[Decimal], Decimal], start: Decimal) -> Decimal:
    """Double ``start`` until ``total`` drops to 1 or below (it always does, see the callers)."""
    high = start
    for _ in range(DEVIG_MAX_ITERATIONS):
        if total(high) <= _ONE:
            return high
        high *= 2
    raise RangeError("The margin could not be removed from these prices.")  # pragma: no cover


def _shin_p(pi: Decimal, z: Decimal, booksum: Decimal) -> Decimal:
    return ((z * z + 4 * (_ONE - z) * pi * pi / booksum).sqrt() - z) / (2 * (_ONE - z))


def _shin(inverses: list[Decimal], booksum: Decimal) -> list[Decimal]:
    # Sum of p_i(z) falls from sqrt(S) > 1 at z = 0 towards sum(pi^2) / S < 1 as z nears 1.
    def total(z: Decimal) -> Decimal:
        return sum((_shin_p(pi, z, booksum) for pi in inverses), Decimal(0))

    z = _bisect(total, Decimal(0), _ONE)
    return [_shin_p(pi, z, booksum) for pi in inverses]


def _power(inverses: list[Decimal]) -> list[Decimal]:
    logs = [pi.ln() for pi in inverses]

    # Every pi < 1, so sum(pi^k) falls from sum(pi) > 1 at k = 1 towards 0.
    def total(k: Decimal) -> Decimal:
        return sum(((k * lg).exp() for lg in logs), Decimal(0))

    k = _bisect(total, _ONE, _upper_bound(total, Decimal(2)))
    return [(k * lg).exp() for lg in logs]


def _odds_ratio_p(pi: Decimal, c: Decimal) -> Decimal:
    return pi / (c + pi - c * pi)


def _odds_ratio(inverses: list[Decimal]) -> list[Decimal]:
    # Each p_i(c) falls as c grows (pi < 1); at c = 1 the sum is sum(pi) > 1.
    def total(c: Decimal) -> Decimal:
        return sum((_odds_ratio_p(pi, c) for pi in inverses), Decimal(0))

    c = _bisect(total, _ONE, _upper_bound(total, Decimal(2)))
    return [_odds_ratio_p(pi, c) for pi in inverses]


def fair_probabilities_dec(
    odds_of_complete_market: Sequence[DecimalInput], method: DevigMethod
) -> list[Decimal]:
    """Fair probabilities as unrounded Decimals that add up to exactly 1 (see the module notes)."""
    with localcontext(CTX):
        inverses = _inverses(odds_of_complete_market)
        booksum = sum(inverses, Decimal(0))
        if method == "PROPORTIONAL" or booksum <= _ONE:
            raw = inverses
        elif method == "SHIN":
            raw = _shin(inverses, booksum)
        elif method == "POWER":
            raw = _power(inverses)
        elif method == "ODDS_RATIO":
            raw = _odds_ratio(inverses)
        else:
            raise RangeError(f'Unknown margin removal method "{method}".')
        # The solvers stop within DEVIG_TOLERANCE of 1; this removes the last crumb.
        total = sum(raw, Decimal(0))
        return [p / total for p in raw]


@core_context
def fair_probabilities(odds_of_complete_market: Sequence[DecimalInput], method: DevigMethod) -> list[str]:
    """Fair ("margin-free") probabilities of a COMPLETE market with the chosen method, 4 dp.

    Example: odds "2.10", "3.40", "3.60" with PROPORTIONAL give "0.4543", "0.2806", "0.2650";
    SHIN gives "0.4587", "0.2787", "0.2626" (the longshots shaded lower).
    Fewer than 2 prices raises RangeError. PROPORTIONAL equals
    :func:`margin_adjusted_probabilities`.
    """
    return [fmt4(p) for p in fair_probabilities_dec(odds_of_complete_market, method)]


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
