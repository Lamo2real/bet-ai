"""Walk-forward evaluation: several later test windows instead of one.

The research blueprint: train on seasons 1 to 3, test on season 4, roll forward. One split can be
lucky; a model that only wins in one window has not shown anything.

Fixtures are ordered by kickoff. The first ``initial_fraction`` of them is the first training
window; the rest is cut into ``n_folds`` test windows of (about) equal size. For every fold:

* TEST is the fold's window;
* VALIDATION is the block of the same size just before it (used to fit the isotonic map);
* TRAIN is everything before VALIDATION (``expanding``) or a window of fixed length (``rolling``);
* fixtures inside ``purge_gap`` after a boundary are PURGED, as in :func:`make_time_splits`.

Each fold is a :class:`SplitPlan` and is checked with :func:`check_split_disjoint` (ordered, non
overlapping, purge gap respected, every decision inside its period). The skills fit nothing
today, so the folds re-score one time-ordered replay; the validation block is where the
recalibration map of each fold is fitted, and only the fold's TEST rows are scored.
"""

from __future__ import annotations

import dataclasses
import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal

from betai.core.decimals import CTX, dec, fmt4
from betai.core.metrics import brier_score, log_loss

from .baselines import closing_pick_model_only, compare_to_baseline, market_pick, scored
from .calibrate import recalibration_report
from .dataset import SettledDecision
from .leakage import LeakageFinding, assert_clean, check_split_disjoint
from .records import FixtureRecord
from .splits import SplitName, SplitPlan

WindowMode = Literal["expanding", "rolling"]


@dataclass(frozen=True, slots=True)
class WalkForwardConfig:
    n_folds: int = 4
    mode: WindowMode = "expanding"
    #: Share of fixtures (by kickoff order) before the first test window (train plus validation).
    initial_fraction: str = "0.5"
    purge_gap: dt.timedelta = dt.timedelta(days=7)
    #: Stop the run (LeakageError) when any fold trips a split check, like the main backtest.
    fail_on_leakage: bool = True


@dataclass(frozen=True, slots=True)
class Fold:
    index: int
    plan: SplitPlan
    train_start: dt.datetime
    test_end: dt.datetime

    def label(self, fixture_id: str) -> SplitName | None:
        """The fixture's split in this fold, or None when it is outside the fold's window."""
        return self.plan.assignments.get(fixture_id)


def make_walk_forward_folds(fixtures: Sequence[FixtureRecord], cfg: WalkForwardConfig) -> list[Fold]:
    if cfg.n_folds < 1:
        raise ValueError("At least one fold is needed.")
    if cfg.mode not in ("expanding", "rolling"):
        raise ValueError("Window mode must be expanding or rolling.")
    if cfg.purge_gap < dt.timedelta(0):
        raise ValueError("The purge gap cannot be negative.")
    init = dec(cfg.initial_fraction, "initial fraction")
    if not Decimal(0) < init < Decimal(1):
        raise ValueError("The initial fraction must be between 0 and 1.")
    ordered = sorted(fixtures, key=lambda f: (f.kickoff_at, f.id))
    n = len(ordered)
    i0 = int(init * n)
    block = (n - i0) // cfg.n_folds
    if block < 1 or i0 < block + 1:
        raise ValueError("Too few fixtures for this many folds (each window needs at least one).")
    first_train = i0 - block  # train length of the first fold; the rolling window keeps it
    folds: list[Fold] = []
    for k in range(cfg.n_folds):
        t0 = i0 + k * block
        t1 = n if k == cfg.n_folds - 1 else t0 + block
        v0 = t0 - block
        tr0 = 0 if cfg.mode == "expanding" else max(0, v0 - first_train)
        train_end = ordered[v0 - 1].kickoff_at
        val_end = ordered[t0 - 1].kickoff_at
        val_start = max(ordered[v0].kickoff_at, train_end + cfg.purge_gap)
        test_start = max(ordered[t0].kickoff_at, val_end + cfg.purge_gap)
        train_start = ordered[tr0].kickoff_at
        test_end = ordered[t1 - 1].kickoff_at
        assignments: dict[str, SplitName] = {}
        for f in ordered:
            t = f.kickoff_at
            if t < train_start or t > test_end:
                continue
            if t <= train_end:
                assignments[f.id] = "TRAIN"
            elif t < val_start:
                assignments[f.id] = "PURGED"
            elif t <= val_end:
                assignments[f.id] = "VALIDATION"
            elif t < test_start:
                assignments[f.id] = "PURGED"
            else:
                assignments[f.id] = "TEST"
        plan = SplitPlan(assignments, train_end, val_start, val_end, test_start, cfg.purge_gap)
        folds.append(Fold(k + 1, plan, train_start, test_end))
    return folds


def relabel(decisions: Sequence[SettledDecision], fold: Fold) -> list[SettledDecision]:
    """The decisions inside the fold's window, labelled with the fold's split."""
    out: list[SettledDecision] = []
    for d in decisions:
        split = fold.label(d.record.fixture_id)
        if split is None:
            continue
        rec = dataclasses.replace(d.record, split=split)
        out.append(dataclasses.replace(d, record=rec))
    return out


def check_folds(folds: Sequence[Fold], decisions: Sequence[SettledDecision]) -> list[LeakageFinding]:
    found: list[LeakageFinding] = []
    for f in folds:
        found.extend(check_split_disjoint(f.plan, relabel(decisions, f)))
    return found


def _fold_metrics(rows: Sequence[SettledDecision], *, seed: int, resamples: int) -> dict[str, Any]:
    sc = scored(rows)
    probs = [d.record.probability for d in sc if d.record.probability is not None]
    ys = [d.outcome for d in sc if d.outcome is not None]
    bets = [d for d in rows if d.is_bet and d.settled]
    staked = sum((d.record.stake for d in bets), Decimal(0))
    profit = sum((d.profit for d in bets), Decimal(0))
    out: dict[str, Any] = {
        "n_scored": len(sc),
        "brier": brier_score(probs, ys) if sc else None,
        "log_loss": log_loss(probs, ys) if sc else None,
        "n_bets": len(bets),
        "yield": fmt4(CTX.divide(profit, staked)) if staked > 0 else None,
        "market": None,
        "closing": None,
    }
    for name, pick in (("market", market_pick), ("closing", closing_pick_model_only)):
        cmp = compare_to_baseline(name, rows, pick, seed=seed, resamples=resamples)
        if cmp is not None:
            out[name] = {
                "n": cmp.n,
                "model_log_loss": cmp.model_log_loss,
                "benchmark_log_loss": cmp.baseline_log_loss,
                "model_brier": cmp.model_brier,
                "benchmark_brier": cmp.baseline_brier,
                "model_better": Decimal(cmp.model_log_loss) < Decimal(cmp.baseline_log_loss),
            }
    return out


def _spread(values: list[str | None]) -> dict[str, str] | None:
    xs = [Decimal(v) for v in values if v is not None]
    if not xs:
        return None
    mean = CTX.divide(sum(xs, Decimal(0)), Decimal(len(xs)))
    return {"mean": fmt4(mean), "min": fmt4(min(xs)), "max": fmt4(max(xs)), "folds": str(len(xs))}


def walk_forward(
    decisions: Sequence[SettledDecision],
    fixtures: Sequence[FixtureRecord],
    cfg: WalkForwardConfig | None = None,
    *,
    seed: int = 1,
    resamples: int = 200,
) -> dict[str, Any]:
    """Per-fold metrics on each fold's TEST window, plus a stability summary across folds."""
    c = cfg or WalkForwardConfig()
    folds = make_walk_forward_folds(fixtures, c)
    findings = check_folds(folds, decisions)
    if c.fail_on_leakage:
        assert_clean(findings)
    rows: list[dict[str, Any]] = []
    for f in folds:
        mine = relabel(decisions, f)
        test = [d for d in mine if d.record.split == "TEST"]
        val = [d for d in mine if d.record.split == "VALIDATION"]
        recal = recalibration_report(val, test)
        rows.append(
            {
                "fold": f.index,
                "train_start": f.train_start.date().isoformat(),
                "test_start": f.plan.test_start.date().isoformat(),
                "test_end": f.test_end.date().isoformat(),
                "fixtures": f.plan.counts(),
                **_fold_metrics(test, seed=seed + f.index, resamples=resamples),
                "recalibrated_log_loss": recal["total"]["log_loss_after"] if recal["total"] else None,
            }
        )
    beat_closing = [r["closing"]["model_better"] for r in rows if r["closing"]]
    beat_market = [r["market"]["model_better"] for r in rows if r["market"]]
    stability = {
        "brier": _spread([r["brier"] for r in rows]),
        "log_loss": _spread([r["log_loss"] for r in rows]),
        "yield": _spread([r["yield"] for r in rows]),
        "folds_beating_closing_line": f"{sum(beat_closing)} of {len(beat_closing)}",
        "folds_beating_market": f"{sum(beat_market)} of {len(beat_market)}",
        "verdict": _stability_verdict(beat_closing),
    }
    return {
        "mode": c.mode,
        "n_folds": c.n_folds,
        "initial_fraction": c.initial_fraction,
        "purge_gap_days": str(c.purge_gap.days),
        "leakage_findings": [f"{x.check}: {x.detail}" for x in findings],
        "folds": rows,
        "stability": stability,
        "note": "Each fold is scored on its own later test window only. A model must beat the closing "
        "line in every fold, not on average, before anyone calls it an edge.",
    }


def _stability_verdict(beat_closing: list[bool]) -> str:
    if not beat_closing:
        return "No fold had closing prices to compare with."
    if not any(beat_closing):
        return "The closing line had the lower log loss in every fold: no edge yet."
    if all(beat_closing):
        return "The model had the lower log loss in every fold (check the sample sizes before reading more)."
    return "Mixed: the model beat the closing line in some folds only. Not stable, no edge shown."


__all__ = [
    "Fold",
    "WalkForwardConfig",
    "check_folds",
    "make_walk_forward_folds",
    "relabel",
    "walk_forward",
]
