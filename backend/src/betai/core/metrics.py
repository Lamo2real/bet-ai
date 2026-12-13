"""Model and betting performance metrics. Decimal strings out, 4 dp.

* Brier score: mean of (p - outcome)^2. Lower is better. 0.25 = coin-flip guessing at 50%.
* Log loss: mean of -[y ln p + (1 - y) ln(1 - p)], p clipped to [1e-15, 1 - 1e-15].
* Calibration buckets: group predictions by probability and compare the average
  prediction with how often it actually happened.
* ROI: profit / money put in. Yield: profit / total staked over settled bets.
* Closing line value: takenOdds / closingOdds - 1. Positive = we beat the final price.
* Fair closing line value: takenOdds * fairCloseProbability - 1, where the fair probability is the
  closing price with the bookmaker margin taken out (proportional method). Raw CLV still contains the
  margin, so beating the final price only matters when it beats it by more than the margin.
* Wilson interval: a fair range for a win rate given the sample size.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import ROUND_FLOOR, Decimal
from typing import NamedTuple

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from .decimals import DecimalInput, RangeError, core_context, dec, fmt4, odds_dec, prob_dec

Outcome = int | bool

_ZERO = Decimal(0)
_ONE = Decimal(1)


def _y(o: Outcome) -> int:
    return 1 if o is True or (not isinstance(o, bool) and o == 1) else 0


def _check_lengths(predictions: Sequence[object], outcomes: Sequence[object]) -> None:
    if len(predictions) != len(outcomes):
        raise RangeError("Predictions and outcomes must have the same length.")
    if len(predictions) == 0:
        raise RangeError("At least one prediction is needed.")


@core_context
def brier_score(predictions: Sequence[DecimalInput], outcomes: Sequence[Outcome]) -> str:
    _check_lengths(predictions, outcomes)
    total = _ZERO
    for p, o in zip(predictions, outcomes, strict=True):
        total += (prob_dec(p) - _y(o)) ** 2
    return fmt4(total / len(predictions))


LOG_LOSS_EPSILON = "1e-15"


@core_context
def log_loss(predictions: Sequence[DecimalInput], outcomes: Sequence[Outcome]) -> str:
    _check_lengths(predictions, outcomes)
    eps = Decimal(LOG_LOSS_EPSILON)
    hi = _ONE - eps
    total = _ZERO
    for raw, o in zip(predictions, outcomes, strict=True):
        p = prob_dec(raw)
        if p < eps:
            p = eps
        if p > hi:
            p = hi
        term = p.ln() if _y(o) == 1 else (_ONE - p).ln()
        total -= term
    return fmt4(total / len(predictions))


class CalibrationBucket(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, frozen=True)

    bin: int
    lower: str
    upper: str
    count: int
    #: Average predicted probability in the bucket, None if empty.
    mean_predicted: str | None
    #: Share of outcomes that happened, None if empty.
    observed_frequency: str | None


class _Acc:
    __slots__ = ("hits", "n", "sum_p")

    def __init__(self) -> None:
        self.n = 0
        self.sum_p = _ZERO
        self.hits = 0


@core_context
def calibration_buckets(
    predictions: Sequence[DecimalInput],
    outcomes: Sequence[Outcome],
    bins: int = 10,
) -> list[CalibrationBucket]:
    if isinstance(bins, bool) or not isinstance(bins, int) or bins < 1:
        raise RangeError("The number of buckets must be a whole number of at least 1.")
    if len(predictions) != len(outcomes):
        raise RangeError("Predictions and outcomes must have the same length.")
    acc = [_Acc() for _ in range(bins)]
    for raw, o in zip(predictions, outcomes, strict=True):
        p = prob_dec(raw)
        # p = 1 goes into the last bucket.
        idx = min(bins - 1, int((p * bins).to_integral_value(rounding=ROUND_FLOOR)))
        b = acc[idx]
        b.n += 1
        b.sum_p += p
        b.hits += _y(o)
    return [
        CalibrationBucket(
            bin=i,
            lower=fmt4(Decimal(i) / bins),
            upper=fmt4(Decimal(i + 1) / bins),
            count=b.n,
            mean_predicted=fmt4(b.sum_p / b.n) if b.n else None,
            observed_frequency=fmt4(Decimal(b.hits) / b.n) if b.n else None,
        )
        for i, b in enumerate(acc)
    ]


@core_context
def roi(profit: DecimalInput, invested: DecimalInput) -> str | None:
    """Return on investment: profit / invested. None when nothing was invested."""
    inv = dec(invested, "invested")
    if inv <= 0:
        return None
    return fmt4(dec(profit, "profit") / inv)


class SettledBet(NamedTuple):
    stake: DecimalInput
    payout: DecimalInput


@core_context
def bet_yield(bets: Sequence[SettledBet]) -> str | None:
    """Yield over settled bets: sum(payout - stake) / sum(stake). None when nothing staked."""
    staked = _ZERO
    for b in bets:
        staked += dec(b.stake, "stake")
    if staked <= 0:
        return None
    profit = _ZERO
    for b in bets:
        profit = profit + dec(b.payout, "payout") - dec(b.stake, "stake")
    return fmt4(profit / staked)


@core_context
def closing_line_value(taken_odds: DecimalInput, closing_odds: DecimalInput) -> str:
    """Closing line value: takenOdds / closingOdds - 1."""
    return fmt4(odds_dec(taken_odds, "taken odds") / odds_dec(closing_odds, "closing odds") - 1)


@core_context
def fair_closing_line_value(
    taken_odds: DecimalInput, closing_complete_market: Sequence[DecimalInput], index: int
) -> str:
    """Closing line value against the fair (margin-free) closing price.

    ``closing_complete_market`` holds the closing odds of every selection of the market (for example
    OVER and UNDER) and ``index`` points at the selection that was bet. The fair closing probability is
    ``(1 / O_index) / sum(1 / O_j)`` (proportional devig). Result: ``taken * fairProbability - 1``.
    Fewer than 2 prices, or an index outside the market, raises RangeError.
    """
    if len(closing_complete_market) < 2:
        raise RangeError("A complete market needs at least 2 prices (for example YES and NO).")
    if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(closing_complete_market):
        raise RangeError("The selection index must point at one of the closing prices.")
    inverses = [_ONE / odds_dec(o, f"closing odds #{i + 1}") for i, o in enumerate(closing_complete_market)]
    total = sum(inverses, _ZERO)
    fair_probability = inverses[index] / total
    return fmt4(odds_dec(taken_odds, "taken odds") * fair_probability - 1)


@core_context
def wilson_interval(wins: int, n: int, z: DecimalInput = "1.96") -> dict[str, str]:
    """Wilson score interval for a win rate (default 95%, z = 1.96)."""
    whole = isinstance(wins, int) and isinstance(n, int)
    if not whole or wins < 0 or n < 0 or wins > n:
        raise RangeError("Wins and total must be whole numbers with 0 <= wins <= total.")
    if n == 0:
        return {"lower": "0.0000", "upper": "1.0000"}
    zz = dec(z, "z")
    z2 = zz**2
    nn = Decimal(n)
    ph = Decimal(wins) / nn
    denom = _ONE + z2 / nn
    centre = (ph + z2 / (nn * 2)) / denom
    half = zz * (ph * (_ONE - ph) / nn + z2 / (nn**2 * 4)).sqrt() / denom
    lower = centre - half
    upper = centre + half
    return {
        "lower": fmt4(_ZERO if lower < 0 else lower),
        "upper": fmt4(_ONE if upper > 1 else upper),
    }
