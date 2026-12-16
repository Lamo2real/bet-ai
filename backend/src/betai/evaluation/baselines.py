"""Simple baselines the model must beat, and relative skill.

1. ``market``: implied probability from margin-adjusted odds of the same bookmaker
   (raw implied when the market is incomplete).
2. ``base_rate``: league base rate for the position group the player is deployed in,
   from statistics recorded before the decision (Laplace smoothed).
3. ``no_bet``: never bet. Its profit is exactly 0, so any real strategy must show
   a yield above 0 with an interval that excludes 0.
4. ``closing_market``: the margin-free closing line of the same bookmaker (both sides, last OPEN
   prices between decision and kickoff). If the closing line scores a lower log loss than the
   model on the same events, the model has no edge yet, whatever the profit says.
5. ``consensus``: leave-one-out mean of the margin-free prices of every OTHER bookmaker at
   decision time (the "ML-free" Kaunitz rule). A model should beat it before it is trusted.

Skill = 1 - score_model / score_baseline (positive means better than the baseline),
computed on the rows where BOTH have a probability. Reported with a paired bootstrap
interval of the per-row score difference.
"""

from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from betai.core.bootstrap import Interval, mean_interval
from betai.core.decimals import CTX, core_context, fmt4, prob_dec
from betai.core.metrics import brier_score, log_loss
from betai.core.odds import implied_probability, margin_adjusted_probabilities
from betai.core.schemas import Position
from betai.core.strategies import MARKET_DERIVED_SKILL_KEYS
from betai.core.strategies.positions import position_group_of

from .dataset import SettledDecision
from .records import OddsRecord, StatRecord

MIN_BASE_RATE_SAMPLE = 20

_STAT_FIELD = {
    "ANYTIME_GOALSCORER": "goals",
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots_on_target",
    "PLAYER_ASSIST": "assists",
}


@core_context
def market_baseline(
    odds: Decimal, opposite_odds: Decimal | None
) -> tuple[Decimal, Literal["MARGIN_ADJUSTED", "RAW_IMPLIED"]]:
    """Baseline probability and its kind (MARGIN_ADJUSTED needs the complete market)."""
    if opposite_odds is not None:
        p = margin_adjusted_probabilities([odds, opposite_odds])[0]
        return Decimal(p), "MARGIN_ADJUSTED"
    return Decimal(implied_probability(odds)), "RAW_IMPLIED"


#: The other side of a two-way market (OVER against UNDER, YES against NO).
OPPOSITE_SELECTION = {"OVER": "UNDER", "UNDER": "OVER", "YES": "NO", "NO": "YES"}

#: Default minimum number of OTHER bookmakers for a consensus probability. The Kaunitz rule
#: averaged dozens of books; three is the least that still reads as a consensus.
DEFAULT_CONSENSUS_MIN_BOOKS = 3


@dataclass(frozen=True, slots=True)
class Consensus:
    probability: Decimal
    books: int
    #: Capture time of the newest price used (for the leakage checks).
    latest_at: dt.datetime


@core_context
def devig_pair(odds: Decimal, opposite_odds: Decimal) -> Decimal:
    """Margin-free probability of the first side of a complete two-way market."""
    return Decimal(margin_adjusted_probabilities([odds, opposite_odds])[0])


@core_context
def leave_one_out_consensus(
    rows: Sequence[OddsRecord],
    key: tuple[str, Decimal | None, str],
    *,
    exclude_bookmaker: str | None,
    min_books: int = DEFAULT_CONSENSUS_MIN_BOOKS,
    allowed_bookmakers: Sequence[str] | None = None,
) -> Consensus | None:
    """Mean margin-free probability of ``key`` over every bookmaker except ``exclude_bookmaker``.

    ``rows`` must already be limited to what was known at decision time and sorted oldest first.
    Each bookmaker counts once, with its latest price of both sides, and only when both are OPEN
    (a one-sided price cannot be de-vigged). Returns None with fewer than ``min_books`` books.
    """
    market, line, selection = key
    opposite = OPPOSITE_SELECTION.get(selection)
    if opposite is None:
        return None
    mine: dict[str, OddsRecord] = {}
    other: dict[str, OddsRecord] = {}
    for r in rows:
        if r.bookmaker == exclude_bookmaker:
            continue
        if allowed_bookmakers and r.bookmaker not in allowed_bookmakers:
            continue
        if r.key() == key:
            mine[r.bookmaker] = r
        elif r.key() == (market, line, opposite):
            other[r.bookmaker] = r
    probs: list[Decimal] = []
    latest: dt.datetime | None = None
    for book in sorted(mine):
        a, b = mine[book], other.get(book)
        if b is None or a.market_status != "OPEN" or b.market_status != "OPEN":
            continue
        probs.append(devig_pair(a.odds, b.odds))
        newest = max(a.captured_at, b.captured_at)
        latest = newest if latest is None or newest > latest else latest
    if latest is None or len(probs) < max(1, min_books):
        return None
    return Consensus(CTX.divide(sum(probs, Decimal(0)), Decimal(len(probs))), len(probs), latest)


class BaseRateTracker:
    """League base rates by (position group, statistic), built incrementally from the past.

    Feed it only statistics whose ``recorded_at`` is not after the decision time (the
    point-in-time view guarantees this).
    """

    def __init__(self) -> None:
        self._counts: dict[tuple[str, str], Counter[int]] = defaultdict(Counter)

    def update(self, rows: Iterable[StatRecord]) -> None:
        for r in rows:
            if r.minutes <= 0:
                continue
            group = position_group_of(r.position_played)
            for field in set(_STAT_FIELD.values()):
                value = getattr(r, field)
                if value is not None:
                    self._counts[(group, field)][int(value)] += 1

    @core_context
    def probability(
        self, market: str, line: Decimal | None, selection: str, position: Position
    ) -> Decimal | None:
        field = _STAT_FIELD.get(market)
        if field is None:
            return None
        counts = self._counts.get((position_group_of(position), field))
        if not counts:
            return None
        n = sum(counts.values())
        if n < MIN_BASE_RATE_SAMPLE:
            return None
        threshold = Decimal("0.5") if selection in ("YES", "NO") else line
        if threshold is None:
            return None
        over = sum(c for v, c in counts.items() if Decimal(v) > threshold)
        under = sum(c for v, c in counts.items() if Decimal(v) < threshold)
        wins = over if selection in ("OVER", "YES") else under
        return CTX.divide(Decimal(wins + 1), Decimal(n + 2))


@dataclass(frozen=True, slots=True)
class SkillComparison:
    name: str
    n: int
    model_brier: str
    baseline_brier: str
    brier_skill: str
    #: Paired bootstrap interval of (model - baseline) Brier per row. Below 0 favours the model.
    brier_diff_interval: Interval | None
    model_log_loss: str
    baseline_log_loss: str
    log_loss_skill: str


#: The mirrored side of a two-way market, mapped to the side that is kept for scoring.
_MIRROR_OF = {"UNDER": "OVER", "NO": "YES"}

#: Skills whose probability is the margin-free market consensus itself. Comparing them with the
#: market baseline would compare the market with itself, so their rows are left out of it.
#: The same set the engine uses to skip the blend with the market (one definition, in core).
MARKET_DERIVED_SKILLS = MARKET_DERIVED_SKILL_KEYS


def _pair_key(d: SettledDecision) -> tuple[object, ...]:
    r = d.record
    return (r.fixture_id, r.player_id, r.strategy_key, r.strategy_version, r.market, r.line)


def scored(decisions: Iterable[SettledDecision]) -> list[SettledDecision]:
    """Decisions that can be scored as probabilities: estimate present, clean win or loss.

    One event is scored once. When a skill gives an estimate for both sides of a two-way market
    (OVER and UNDER, YES and NO) for the same player, line and match, only the OVER or YES side is
    kept: the two outcomes are fully dependent, so counting both would double the sample, make
    bootstrap intervals too narrow and push the calibration table toward symmetry.
    """
    rows = [d for d in decisions if d.record.probability is not None and d.outcome is not None]
    present = {(_pair_key(d), d.record.selection) for d in rows}
    return [
        d
        for d in rows
        if not (
            d.record.selection in _MIRROR_OF and (_pair_key(d), _MIRROR_OF[d.record.selection]) in present
        )
    ]


def compare_to_baseline(
    name: str,
    decisions: Sequence[SettledDecision],
    pick: Callable[[SettledDecision], Decimal | None],
    *,
    seed: int,
    resamples: int,
) -> SkillComparison | None:
    rows: list[tuple[Decimal, Decimal, int]] = []
    for d in scored(decisions):
        base = pick(d)
        assert d.record.probability is not None and d.outcome is not None
        if base is not None:
            rows.append((d.record.probability, prob_dec(base), d.outcome))
    if not rows:
        return None
    model_p = [r[0] for r in rows]
    base_p = [r[1] for r in rows]
    y = [r[2] for r in rows]
    mb, bb = Decimal(brier_score(model_p, y)), Decimal(brier_score(base_p, y))
    ml, bl = Decimal(log_loss(model_p, y)), Decimal(log_loss(base_p, y))
    diffs = [(p - o) ** 2 - (q - o) ** 2 for p, q, o in rows]
    return SkillComparison(
        name=name,
        n=len(rows),
        model_brier=fmt4(mb),
        baseline_brier=fmt4(bb),
        brier_skill=_skill(mb, bb),
        brier_diff_interval=mean_interval(diffs, seed=seed, resamples=resamples),
        model_log_loss=fmt4(ml),
        baseline_log_loss=fmt4(bl),
        log_loss_skill=_skill(ml, bl),
    )


def _skill(model: Decimal, baseline: Decimal) -> str:
    if baseline <= 0:
        return "n/a"
    return fmt4(CTX.divide(baseline - model, baseline))


def market_pick(d: SettledDecision) -> Decimal | None:
    if d.record.strategy_key in MARKET_DERIVED_SKILLS:
        return None
    return d.record.market_probability


def base_rate_pick(d: SettledDecision) -> Decimal | None:
    return d.record.base_rate_probability


def closing_pick(d: SettledDecision) -> Decimal | None:
    """The margin-free closing line of the same bookmaker (the benchmark every model must beat)."""
    return d.closing_probability


def closing_pick_model_only(d: SettledDecision) -> Decimal | None:
    """The closing line, leaving out skills whose estimate is the decision-time market itself.

    Those skills only measure the decision-time market against the close, not a model, so pooled
    and headline closing comparisons leave them out (their own row stays as a diagnostic)."""
    if d.record.strategy_key in MARKET_DERIVED_SKILLS:
        return None
    return d.closing_probability


def consensus_pick(d: SettledDecision) -> Decimal | None:
    """Leave-one-out multi-book consensus at decision time (the Kaunitz benchmark)."""
    return d.record.consensus_probability
