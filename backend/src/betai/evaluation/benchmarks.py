"""Benchmarks every model must beat before it is trusted (research report, "An ML blueprint").

1. Closing line: compare each skill's log loss and Brier score with the margin-free closing line
   of the same bookmaker on the same events. If the closing line has the lower log loss, the
   model has no edge yet, whatever the profit says.
2. Consensus (the Kaunitz rule as a benchmark): the leave-one-out mean of the margin-free prices
   of every other bookmaker at decision time. A "beats consensus" column per skill, and a flat
   stake simulation of the rule itself ("bet when a price is well above the consensus").

Flat stakes of 1 unit are used for the rule and for the comparison so that the simulated user's
limits do not shape the benchmark. Everything here is offline evaluation on paper.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from decimal import Decimal
from typing import Any

from betai.core.bootstrap import Interval, yield_interval
from betai.core.decimals import CTX, core_context, fmt4

from .baselines import (
    MARKET_DERIVED_SKILLS,
    closing_pick,
    closing_pick_model_only,
    compare_to_baseline,
    consensus_pick,
)
from .dataset import SettledDecision
from .settlement import profit_for

TOO_EARLY = "TOO EARLY TO TELL"
NO_EDGE_YET = "NO EDGE YET: the closing line has the lower log loss on the same events"
#: Kaunitz et al. bet when the price beat 1 / (consensus - alpha) with alpha = 0.05.
DEFAULT_RULE_ALPHA = "0.05"

CLOSING_NOTE = (
    "Closing line: the last OPEN prices of both sides at the same bookmaker between the decision and "
    "kickoff, with the margin removed. If the closing line has the lower log loss, the model has no "
    'edge yet, whatever the profit says. The "all skills" row leaves out skills whose estimate is '
    "the decision-time market itself (" + ", ".join(sorted(MARKET_DERIVED_SKILLS)) + "); their own "
    "row only shows how the decision-time market compares with the close."
)
CONSENSUS_NOTE = (
    "Consensus: at decision time, the mean margin-free probability of every OTHER bookmaker that "
    "priced both sides (leave one out: the bookmaker whose price was taken is left out). It needs "
    "at least the configured number of bookmakers. Skills whose estimate is the consensus itself "
    "are left out of this comparison."
)


def _skill_of(d: SettledDecision) -> str:
    return f"{d.record.strategy_key}@{d.record.strategy_version}"


def _groups(rows: Sequence[SettledDecision]) -> list[tuple[str, list[SettledDecision]]]:
    by: dict[str, list[SettledDecision]] = {}
    for d in rows:
        by.setdefault(_skill_of(d), []).append(d)
    return [("all skills", list(rows)), *sorted(by.items())]


def closing_verdict(n: int, model_ll: Decimal, closing_ll: Decimal, iv: Interval | None, min_n: int) -> str:
    """Plain verdict against the closing line. Losing to it is reported at any sample size."""
    if closing_ll <= model_ll:
        return NO_EDGE_YET
    if n < min_n or iv is None:
        return f"{TOO_EARLY} ({n} events, at least {min_n} needed)"
    if iv.upper < 0:
        return "Model scores better than the closing line on these events (not a guarantee)"
    if iv.lower > 0:
        return "MIXED: lower log loss but a worse Brier score (interval above zero), no edge shown"
    return "INCONCLUSIVE (lower log loss, but the Brier difference interval includes zero)"


def beats_consensus(n: int, model_ll: Decimal, cons_ll: Decimal, iv: Interval | None, min_n: int) -> str:
    """YES, NO, UNCLEAR or TOO EARLY TO TELL for the "beats consensus" column."""
    if cons_ll <= model_ll or (iv is not None and iv.lower > 0):
        return "NO"
    if n < min_n or iv is None:
        return TOO_EARLY
    if iv.upper < 0:
        return "YES"
    return "UNCLEAR"


def _table(
    rows: Sequence[SettledDecision],
    pick: Callable[[SettledDecision], Decimal | None],
    verdict: Callable[[int, Decimal, Decimal, Interval | None, int], str],
    *,
    seed: int,
    resamples: int,
    min_n: int,
    pooled_pick: Callable[[SettledDecision], Decimal | None] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for i, (name, group) in enumerate(_groups(rows)):
        use = pooled_pick if i == 0 and pooled_pick is not None else pick
        cmp = compare_to_baseline(name, group, use, seed=seed, resamples=resamples)
        if cmp is None:
            continue
        iv = cmp.brier_diff_interval
        out.append(
            {
                "strategy": name,
                "n": cmp.n,
                "model_log_loss": cmp.model_log_loss,
                "benchmark_log_loss": cmp.baseline_log_loss,
                "model_brier": cmp.model_brier,
                "benchmark_brier": cmp.baseline_brier,
                "brier_diff_interval": iv.as_strings() if iv else None,
                "verdict": verdict(
                    cmp.n,
                    Decimal(cmp.model_log_loss),
                    Decimal(cmp.baseline_log_loss),
                    iv,
                    min_n,
                ),
            }
        )
    return out


def closing_benchmark(
    rows: Sequence[SettledDecision], *, seed: int, resamples: int, min_n: int
) -> dict[str, Any]:
    table = _table(
        rows,
        closing_pick,
        closing_verdict,
        seed=seed,
        resamples=resamples,
        min_n=min_n,
        pooled_pick=closing_pick_model_only,
    )
    return {"rows": table, "note": CLOSING_NOTE}


def _consensus_pick_model_only(d: SettledDecision) -> Decimal | None:
    if d.record.strategy_key in MARKET_DERIVED_SKILLS:
        return None
    return consensus_pick(d)


@core_context
def consensus_rule(
    rows: Sequence[SettledDecision], *, alpha: str = DEFAULT_RULE_ALPHA, seed: int, resamples: int
) -> dict[str, Any]:
    """Flat stake simulation of the Kaunitz rule: back a selection when its best price is above
    ``1 / (consensus - alpha)``. Each priced event counts once, whichever skills looked at it."""
    a = Decimal(alpha)
    seen: set[tuple[object, ...]] = set()
    stakes: list[Decimal] = []
    profits: list[Decimal] = []
    wins = clean = candidates = 0
    for d in rows:
        r = d.record
        if r.odds is None or r.consensus_probability is None or d.result is None:
            continue
        key = (r.fixture_id, r.player_id, r.market, r.line, r.selection)
        if key in seen:
            continue
        seen.add(key)
        candidates += 1
        edge = r.consensus_probability - a
        if edge <= 0 or r.odds <= CTX.divide(Decimal(1), edge):
            continue
        stakes.append(Decimal(1))
        profits.append(profit_for(Decimal(1), r.odds, d.result))
        if d.outcome is not None:
            clean += 1
            wins += d.outcome
    iv = yield_interval(stakes, profits, seed=seed, resamples=resamples) if len(stakes) >= 2 else None
    total = sum(profits, Decimal(0))
    return {
        "alpha": alpha,
        "events_with_consensus": candidates,
        "bets": len(stakes),
        "profit_units": fmt4(total),
        "yield": fmt4(CTX.divide(total, Decimal(len(stakes)))) if stakes else None,
        "yield_interval": iv.as_strings() if iv else None,
        "hit_rate": fmt4(CTX.divide(Decimal(wins), Decimal(clean))) if clean else None,
        "note": "Flat 1 unit per bet, each event once. The rule needs no model at all; a model "
        "should beat it before it is trusted.",
    }


def consensus_benchmark(
    rows: Sequence[SettledDecision], *, seed: int, resamples: int, min_n: int, min_books: str | None
) -> dict[str, Any]:
    table = _table(
        rows, _consensus_pick_model_only, beats_consensus, seed=seed, resamples=resamples, min_n=min_n
    )
    return {
        "min_books": min_books,
        "rows": table,
        "rule": consensus_rule(rows, seed=seed, resamples=resamples),
        "note": CONSENSUS_NOTE,
    }


__all__ = [
    "NO_EDGE_YET",
    "beats_consensus",
    "closing_benchmark",
    "closing_verdict",
    "consensus_benchmark",
    "consensus_rule",
]
