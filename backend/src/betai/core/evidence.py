"""Evidence: is there an edge yet, and how many bets until results can tell?

Pure (no I/O, no clock). Money, odds and probabilities are Decimal. The ideas come from the research
report the owner shared ("Variance: how many bets until you know" and "Day 90: decide on evidence"):

* Profit is mostly luck for a long time. With a 4% edge at odds near 2.0 each bet has a standard
  deviation of about one stake, so profit only reaches two standard deviations after about 2,500
  bets. :func:`required_bets` works this out for any edge and average odds (normal approximation).
* Closing line value (CLV) speaks much earlier than profit. The verdict (:func:`clv_verdict`) waits
  for ``VERDICT_MIN_BETS`` (500) bets with a closing price, then asks whether the average CLV and its
  95% range are above zero and by how much. Fair CLV (margin taken out, from ``bet_closing_lines``)
  is preferred over raw CLV.

One set of sample-size thresholds lives here and nowhere else:

* ``MIN_SETTLED_SAMPLE`` (30): below this many finished bets ROI, win rate, Brier score and log loss
  are "too early to tell".
* ``MIN_CLV_SAMPLE`` (10): CLV is shown earlier than ROI because it is much less noisy.
* ``VERDICT_MIN_BETS`` (500): the "Is there an edge?" verdict needs this many bets with a closing price.

Nothing here promises profit. A positive verdict is a sign, never a guarantee.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import NamedTuple

from .bootstrap import DEFAULT_SEED, Interval, mean_interval, yield_interval
from .decimals import CTX, DecimalInput, RangeError, core_context, dec, fmt4, odds_dec
from .metrics import wilson_interval
from .schemas import BetsNeededBasis, ClvBasis, EvidenceVerdict, EvidenceVerdictCode

#: Finished bets needed before ROI, win rate, Brier score and log loss are shown as figures.
MIN_SETTLED_SAMPLE = 30
#: Bets with a closing price needed before the average CLV is shown (lighter: CLV is less noisy).
MIN_CLV_SAMPLE = 10
#: Bets with a closing price needed before the edge verdict says more than "too early".
VERDICT_MIN_BETS = 500
#: Average CLV at or above this (3%) counts as clearly beating the margin (report, "Day 90").
STRONG_CLV = "0.03"
#: Edge per bet assumed for "bets needed" until a positive CLV has been measured (report example).
PLANNING_EDGE = "0.04"
#: Standard deviations profit must reach before it says something about skill (report: two).
REQUIRED_BETS_Z = "2"
#: Bootstrap resamples for the live Results page (fewer than the offline report, same seed rule).
EVIDENCE_RESAMPLES = 400

_ZERO = Decimal(0)
_ONE = Decimal(1)
_HUNDRED = Decimal(100)


@core_context
def required_bets(
    edge: DecimalInput, avg_odds: DecimalInput, z: DecimalInput = REQUIRED_BETS_Z
) -> int | None:
    """About how many bets before profit reaches ``z`` standard deviations (normal approximation).

    One unit stake at decimal odds ``o`` with win chance ``p`` returns ``o - 1`` or ``-1``. The edge
    (expected value per stake) is ``e = p * o - 1``, so ``p = (1 + e) / o``. The variance per bet is
    ``p * (o - 1)^2 + (1 - p) - e^2``. After ``N`` bets the expected profit is ``e * N`` and the luck
    is ``sqrt(N * variance)``, so ``N = z^2 * variance / e^2`` (rounded up).

    Returns None when the edge is zero or negative (no number of bets shows a profit that is not
    there) or when the edge is impossible at these odds (``p >= 1``).
    """
    e = dec(edge, "edge")
    o = odds_dec(avg_odds, "average odds")
    zz = dec(z, "z")
    if zz <= 0:
        raise RangeError("z must be greater than 0.")
    if e <= 0:
        return None
    p = (_ONE + e) / o
    if p >= 1:
        return None
    variance = p * (o - 1) ** 2 + (_ONE - p) - e**2
    n = zz**2 * variance / e**2
    return max(1, int(n.to_integral_value(rounding=ROUND_CEILING)))


def _pct(value: Decimal) -> str:
    """Fraction as a signed percent with one decimal: 0.0213 -> "+2.1%"."""
    with_ctx = CTX.multiply(value, _HUNDRED).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
    if with_ctx == 0:
        return "0.0%"
    return f"+{with_ctx}%" if with_ctx > 0 else f"{with_ctx}%"


@core_context
def clv_verdict(
    n: int,
    mean_clv: DecimalInput | None,
    interval: Interval | None,
    *,
    min_bets: int = VERDICT_MIN_BETS,
    strong: DecimalInput = STRONG_CLV,
    fair: bool = False,
) -> EvidenceVerdict:
    """What the closing line value says about an edge, in plain words.

    * TOO_EARLY: fewer than ``min_bets`` bets with a closing price, or no range could be worked out.
    * NEGATIVE: the whole 95% range is below zero.
    * NO_EDGE: the range includes zero.
    * WEAK_POSITIVE: the range is above zero but the average is under ``strong`` (3%).
    * EDGE_LIKELY: the range is above zero and the average is at least ``strong``.

    ``fair`` says the numbers are fair CLV (margin taken out); the same ``strong`` bar is kept, which
    is stricter than the report's raw CLV rule, so the verdict never overstates. The reason never
    promises profit.
    """
    if isinstance(n, bool) or not isinstance(n, int) or n < 0:
        raise RangeError("The number of bets must be a whole number of at least 0.")
    if isinstance(min_bets, bool) or not isinstance(min_bets, int) or min_bets < 1:
        raise RangeError("The minimum number of bets must be a whole number of at least 1.")
    bar = dec(strong, "strong")
    basis: ClvBasis | None = ("FAIR_CLV" if fair else "CLV") if n > 0 and mean_clv is not None else None
    price = "the fair final price (bookmaker margin taken out)" if fair else "the final price before kick-off"
    m = dec(mean_clv, "mean CLV") if mean_clv is not None else None

    def verdict(code: EvidenceVerdictCode, reason: str) -> EvidenceVerdict:
        return EvidenceVerdict(code=code, reason=reason, basis=basis, bets=n, min_bets=min_bets)

    if n < min_bets or m is None or interval is None:
        if n == 0 or m is None:
            return verdict(
                "TOO_EARLY",
                f"Too early to tell. No finished bets have a closing price to compare with yet. "
                f"The verdict needs about {min_bets} of them.",
            )
        # One threshold decides when a CLV figure appears: below MIN_CLV_SAMPLE the page shows none.
        so_far = (
            f" So far your odds are {_pct(m)} compared with {price} on average, "
            "but that can still change a lot."
            if n >= MIN_CLV_SAMPLE
            else ""
        )
        if n >= min_bets:
            return verdict("TOO_EARLY", f"Too early to tell. The range of the average is not known.{so_far}")
        return verdict(
            "TOO_EARLY",
            f"Too early to tell: {n} of about {min_bets} bets with a closing price.{so_far}",
        )
    lo, hi = interval.lower, interval.upper
    small = (
        "That beats the margin, but only by a little, and a small lead is easy to lose to luck."
        if fair
        else "A small lead like this can still lose money once the bookmaker margin is paid."
    )
    span = f"likely between {_pct(lo)} and {_pct(hi)}"
    if hi < 0:
        return verdict(
            "NEGATIVE",
            f"Over {n} bets you got worse odds than {price}: {_pct(m)} on average, {span}. "
            "That points to no edge, whatever the profit says.",
        )
    if lo <= 0:
        return verdict(
            "NO_EDGE",
            f"Over {n} bets your odds are {_pct(m)} compared with {price} on average, {span}. "
            "The range includes zero, so there is no clear edge yet, whatever the profit says.",
        )
    if m < bar:
        return verdict(
            "WEAK_POSITIVE",
            f"Over {n} bets you beat {price} by {_pct(m)} on average ({span}), but by less than "
            f"{_pct(bar).lstrip('+')}. {small} Keep stakes small and keep measuring.",
        )
    return verdict(
        "EDGE_LIKELY",
        f"Over {n} bets you beat {price} by {_pct(m)} on average ({span}). That is the main sign "
        "of a real edge. It is not a promise of profit: keep stakes small and keep measuring.",
    )


class EvidenceBet(NamedTuple):
    """One finished (not void) bet. CLV fields are None when unknown."""

    stake: Decimal
    profit: Decimal
    odds: Decimal
    won: bool
    clv: Decimal | None = None
    fair_clv: Decimal | None = None
    margin_at_close: Decimal | None = None


@dataclass(frozen=True, slots=True)
class Evidence:
    """Every evidence figure for one group of bets. Decimal strings (4 dp) or None."""

    settled: int
    wins: int
    avg_odds: str | None
    roi_interval: Interval | None
    win_rate_interval: dict[str, str] | None
    clv_count: int
    avg_clv: str | None
    clv_share_positive: str | None
    clv_interval: Interval | None
    fair_clv_count: int
    fair_clv: str | None
    fair_clv_interval: Interval | None
    avg_margin_at_close: str | None
    beats_margin: bool | None
    bets_needed: int | None
    bets_needed_basis: BetsNeededBasis | None
    bets_needed_edge: str | None
    progress: str | None
    verdict: EvidenceVerdict


def _avg(values: Sequence[Decimal]) -> Decimal | None:
    if not values:
        return None
    return CTX.divide(sum(values, _ZERO), Decimal(len(values)))


def _f(value: Decimal | None) -> str | None:
    return fmt4(value) if value is not None else None


@core_context
def evidence(
    bets: Sequence[EvidenceBet],
    *,
    seed: int = DEFAULT_SEED,
    resamples: int = EVIDENCE_RESAMPLES,
    min_bets: int = VERDICT_MIN_BETS,
) -> Evidence:
    """Work out the evidence figures for ``bets`` (deterministic for a given ``seed``).

    The verdict uses fair CLV when it is known for at least half of the bets with a raw CLV (so the
    margin is never left in when it can be taken out); otherwise raw CLV. ``bets_needed`` uses the
    measured average fair CLV only when it is positive over at least ``MIN_CLV_SAMPLE`` bets and
    smaller than the planning edge (4%); otherwise the planning edge, always with the average odds
    taken. Raw CLV still holds the bookmaker margin and a large lead over a few bets is mostly
    luck, so the measured edge may only raise the number of bets needed, never lower it.
    ``beats_margin`` stays None until fair CLV is known for ``MIN_CLV_SAMPLE`` bets.
    """
    settled = len(bets)
    wins = sum(1 for b in bets if b.won)
    odds = [b.odds for b in bets]
    avg_odds = _avg(odds)
    roi_iv = yield_interval([b.stake for b in bets], [b.profit for b in bets], seed=seed, resamples=resamples)
    win_iv = wilson_interval(wins, settled) if settled else None

    clvs = [b.clv for b in bets if b.clv is not None]
    fairs = [b.fair_clv for b in bets if b.fair_clv is not None]
    margins = [b.margin_at_close for b in bets if b.margin_at_close is not None]
    avg_clv = _avg(clvs)
    fair_mean = _avg(fairs)
    clv_iv = mean_interval(clvs, seed=seed, resamples=resamples)
    fair_iv = mean_interval(fairs, seed=seed, resamples=resamples)
    share = CTX.divide(Decimal(sum(1 for c in clvs if c > 0)), Decimal(len(clvs))) if clvs else None

    use_fair = bool(fairs) and 2 * len(fairs) >= len(clvs)
    if use_fair:
        verdict = clv_verdict(len(fairs), fair_mean, fair_iv, min_bets=min_bets, fair=True)
    else:
        verdict = clv_verdict(len(clvs), avg_clv, clv_iv, min_bets=min_bets)

    bets_needed: int | None = None
    needed_basis: BetsNeededBasis | None = None
    needed_edge: Decimal | None = None
    progress: str | None = None
    if avg_odds is not None:
        planning = dec(PLANNING_EDGE)
        if fair_mean is not None and len(fairs) >= MIN_CLV_SAMPLE and _ZERO < fair_mean < planning:
            needed_edge, needed_basis = fair_mean, "MEASURED_CLV"
            bets_needed = required_bets(fair_mean, avg_odds)
        if bets_needed is None:
            needed_edge, needed_basis = planning, "PLANNING_EDGE"
            bets_needed = required_bets(PLANNING_EDGE, avg_odds)
        if bets_needed is None:
            needed_edge, needed_basis = None, None
        else:
            progress = fmt4(min(_ONE, CTX.divide(Decimal(settled), Decimal(bets_needed))))

    return Evidence(
        settled=settled,
        wins=wins,
        avg_odds=_f(avg_odds),
        roi_interval=roi_iv,
        win_rate_interval=win_iv,
        clv_count=len(clvs),
        avg_clv=_f(avg_clv),
        clv_share_positive=_f(share),
        clv_interval=clv_iv,
        fair_clv_count=len(fairs),
        fair_clv=_f(fair_mean),
        fair_clv_interval=fair_iv,
        avg_margin_at_close=_f(_avg(margins)),
        beats_margin=(fair_mean > 0) if fair_mean is not None and len(fairs) >= MIN_CLV_SAMPLE else None,
        bets_needed=bets_needed,
        bets_needed_basis=needed_basis,
        bets_needed_edge=_f(needed_edge),
        progress=progress,
        verdict=verdict,
    )
