"""Metrics report: JSON and Markdown from an ``EvaluationDataset``.

Reuses ``betai.core.metrics`` (Brier, log loss, calibration buckets, ROI, yield, closing
line value, Wilson interval) and adds only what is missing (seeded bootstrap intervals,
breakdowns, verdicts). Money, odds and probabilities are Decimal and print as strings.

Honest reporting is built in. Below the documented sample thresholds the verdict is
"TOO EARLY TO TELL" and nothing is described as an edge. Data labelled DEMO always carries
the banner "DEMO DATA, NOT EVIDENCE OF AN EDGE".
"""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any

from betai.core.bootstrap import (
    DEFAULT_BOOTSTRAP_RESAMPLES,
    DEFAULT_SEED,
    Interval,
    mean_interval,
    yield_interval,
)
from betai.core.decimals import CTX, fmt4, fmt_money
from betai.core.metrics import (
    SettledBet,
    bet_yield,
    brier_score,
    calibration_buckets,
    log_loss,
    roi,
    wilson_interval,
)

from .backtest import clv_of
from .baselines import (
    MARKET_DERIVED_SKILLS,
    base_rate_pick,
    closing_pick_model_only,
    compare_to_baseline,
    market_pick,
    scored,
)
from .benchmarks import closing_benchmark, consensus_benchmark
from .blend_fit import blend_fit_report
from .calibrate import recalibration_report
from .dataset import EvaluationDataset, SettledDecision
from .leakage import label_shuffle_check
from .settlement import profit_for

DEMO_BANNER = "DEMO DATA, NOT EVIDENCE OF AN EDGE"
TOO_EARLY = "TOO EARLY TO TELL"
NOT_ADVICE = (
    "This report is an analysis of a model, not financial advice and not a promise of profit. "
    "Betting can lose the whole stake."
)


@dataclass(frozen=True, slots=True)
class Thresholds:
    #: Settled bets needed before a yield may be judged at all.
    min_bets: int = 300
    #: Scored predictions (clean win or loss) needed before skill may be judged.
    min_predictions: int = 200
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES
    bins: int = 10


@dataclass(frozen=True, slots=True)
class Headline:
    """The verdict on the headline slice and the summary numbers behind it."""

    verdict: str
    summary: dict[str, Any]


@dataclass(frozen=True, slots=True)
class Report:
    """A finished evaluation. ``data`` is the saved JSON contract (``report --input`` reads it back)."""

    data: dict[str, Any]

    @property
    def headline(self) -> Headline:
        h = self.data["headline"]
        return Headline(verdict=h["verdict"], summary=h["summary"])

    @property
    def banner(self) -> str | None:
        """The DEMO banner, or ``None`` for real data."""
        banner: str | None = self.data["banner"]
        return banner

    def to_json(self) -> str:
        return json.dumps(self.data, indent=2, sort_keys=True, ensure_ascii=False) + "\n"

    def to_markdown(self) -> str:
        return _markdown(self.data)


def yield_verdict(n_bets: int, interval: Interval | None, th: Thresholds) -> str:
    if n_bets < th.min_bets or interval is None:
        return f"{TOO_EARLY} ({n_bets} settled bets, at least {th.min_bets} needed)"
    if interval.lower > 0:
        return "Yield interval is above zero (still not a guarantee; check the out-of-sample split)"
    if interval.upper < 0:
        return "Yield interval is below zero (the strategy lost money in this sample)"
    return "INCONCLUSIVE (the yield interval includes zero)"


def skill_verdict(n: int, interval: Interval | None, th: Thresholds) -> str:
    if n < th.min_predictions or interval is None:
        return f"{TOO_EARLY} ({n} scored predictions, at least {th.min_predictions} needed)"
    if interval.upper < 0:
        return "Model Brier score is better than the baseline (interval below zero)"
    if interval.lower > 0:
        return "Model Brier score is worse than the baseline (interval above zero)"
    return "INCONCLUSIVE (no clear difference from the baseline)"


def _d(x: Decimal | None) -> str | None:
    return None if x is None else fmt4(x)


def _bets(ds: Sequence[SettledDecision]) -> list[SettledDecision]:
    return [d for d in ds if d.is_bet and d.settled]


def _mean_dec(values: Sequence[Decimal]) -> Decimal | None:
    return CTX.divide(sum(values, Decimal(0)), Decimal(len(values))) if values else None


def _clv_block(rows: Sequence[SettledDecision], seed: int, th: Thresholds) -> dict[str, Any]:
    vals = [v for v in (clv_of(d) for d in rows) if v is not None]
    if not vals:
        return {"n": 0, "mean": None, "share_positive": None, "interval": None}
    iv = mean_interval(vals, seed=seed, resamples=th.resamples)
    return {
        "n": len(vals),
        "mean": _d(_mean_dec(vals)),
        "share_positive": fmt4(Decimal(sum(1 for v in vals if v > 0)) / len(vals)),
        "interval": iv.as_strings() if iv else None,
    }


def summarize(rows: Sequence[SettledDecision], *, seed: int, th: Thresholds) -> dict[str, Any]:
    """Probability quality and betting results for one slice of decisions."""
    sc = scored(rows)
    probs = [d.record.probability for d in sc if d.record.probability is not None]
    ys = [d.outcome for d in sc if d.outcome is not None]
    bets = _bets(rows)
    stakes = [d.record.stake for d in bets]
    profits = [d.profit for d in bets]
    iv = yield_interval(stakes, profits, seed=seed, resamples=th.resamples) if len(bets) >= 2 else None
    wins = sum(1 for d in bets if d.outcome == 1)
    clean = sum(1 for d in bets if d.outcome is not None)
    staked = sum(stakes, Decimal(0))
    profit = sum(profits, Decimal(0))
    out: dict[str, Any] = {
        "n_decisions": len(rows),
        "n_scored": len(sc),
        "brier": brier_score(probs, ys) if sc else None,
        "log_loss": log_loss(probs, ys) if sc else None,
        "mean_predicted": _d(_mean_dec(probs)) if sc else None,
        "observed_frequency": fmt4(Decimal(sum(ys)) / len(ys)) if ys else None,
        "n_bets": len(bets),
        "staked": fmt_money(staked),
        "profit": fmt_money(profit),
        "yield": bet_yield([SettledBet(d.record.stake, d.payout) for d in bets]),
        "yield_interval": iv.as_strings() if iv else None,
        "hit_rate": fmt4(Decimal(wins) / clean) if clean else None,
        "hit_rate_interval": wilson_interval(wins, clean) if clean else None,
        "yield_verdict": yield_verdict(len(bets), iv, th),
    }
    return out


def _slice(
    rows: Sequence[SettledDecision], key: Callable[[SettledDecision], str], *, seed: int, th: Thresholds
) -> list[dict[str, Any]]:
    groups: dict[str, list[SettledDecision]] = {}
    for d in rows:
        groups.setdefault(key(d), []).append(d)
    return [{"slice": k, **summarize(v, seed=seed, th=th)} for k, v in sorted(groups.items())]


#: Said next to the per-skill sample sizes of every DEMO report.
SYNTHETIC_NOTE = (
    "These counts come from a fictional, generated league. The generator plants each scenario on "
    "purpose, so a skill that looks good here only shows that the code runs as designed. Synthetic "
    "data proves nothing about real profit."
)


def by_skill(dataset: EvaluationDataset, th: Thresholds) -> list[dict[str, Any]]:
    """Sample sizes per skill: runs, estimates, abstentions, decisions, tips, bets (all splits)."""
    rows: dict[str, list[SettledDecision]] = {}
    for d in dataset.decisions:
        rows.setdefault(d.record.strategy_key, []).append(d)
    out: list[dict[str, Any]] = []
    for key in sorted(set(dataset.skill_runs) | set(rows)):
        runs = dataset.skill_runs.get(key, {})
        mine = rows.get(key, [])
        bets = [d for d in mine if d.is_bet]
        settled = [d for d in bets if d.settled]
        scored_n = len(scored(mine))
        out.append(
            {
                "strategy": key,
                "evaluated": runs.get("evaluated"),
                "signals": runs.get("signals"),
                "abstained": runs.get("abstained"),
                "decisions": len(mine),
                "recommended": sum(1 for d in mine if d.record.outcome_kind == "RECOMMEND"),
                "accepted_bets": len(bets),
                "settled_bets": len(settled),
                "scored_predictions": scored_n,
                "verdict": TOO_EARLY if len(settled) < th.min_bets else "Enough bets to read the yield",
            }
        )
    return out


NOT_VALIDATED = (
    "NOT VALIDATED: on synthetic DEMO data these groups only show that the code runs. "
    "They say nothing about real prices."
)

#: Odds bands for the expected value breakdown (lower bound included, upper bound excluded).
ODDS_BANDS: tuple[tuple[Decimal, Decimal | None, str], ...] = (
    (Decimal("1.01"), Decimal("1.50"), "1.01 to 1.49"),
    (Decimal("1.50"), Decimal("2.00"), "1.50 to 1.99"),
    (Decimal("2.00"), Decimal("3.00"), "2.00 to 2.99"),
    (Decimal("3.00"), Decimal("5.00"), "3.00 to 4.99"),
    (Decimal("5.00"), None, "5.00 and up"),
)


def odds_band(odds: Decimal) -> str:
    for lo, hi, name in ODDS_BANDS:
        if odds >= lo and (hi is None or odds < hi):
            return name
    return "below 1.01"


def _flat_block(rows: Sequence[SettledDecision], *, seed: int, th: Thresholds) -> dict[str, Any]:
    """Count, mean CLV, mean expected value, flat 1 unit yield with interval and hit rate."""
    clvs = [v for v in (clv_of(d) for d in rows) if v is not None]
    evs = [d.record.expected_value for d in rows if d.record.expected_value is not None]
    priced = [d for d in rows if d.record.odds is not None and d.result is not None]
    profits = [profit_for(Decimal(1), d.record.odds, d.result) for d in priced if d.record.odds and d.result]
    stakes = [Decimal(1)] * len(profits)
    iv = yield_interval(stakes, profits, seed=seed, resamples=th.resamples) if len(profits) >= 2 else None
    wins = sum(1 for d in priced if d.outcome == 1)
    clean = sum(1 for d in priced if d.outcome is not None)
    return {
        "n": len(rows),
        "mean_clv": _d(_mean_dec(clvs)),
        "n_clv": len(clvs),
        "mean_ev": _d(_mean_dec(evs)),
        "flat_yield": fmt4(CTX.divide(sum(profits, Decimal(0)), Decimal(len(profits)))) if profits else None,
        "yield_interval": iv.as_strings() if iv else None,
        "hit_rate": fmt4(Decimal(wins) / clean) if clean else None,
    }


def clv_deciles(rows: Sequence[SettledDecision], *, seed: int, th: Thresholds) -> list[dict[str, Any]]:
    """Recommendations with a closing price, sorted by CLV and cut into ten groups of equal size."""
    withclv = sorted(
        ((v, d) for d in rows if (v := clv_of(d)) is not None),
        key=lambda t: (t[0], t[1].record.record_id),
    )
    n = len(withclv)
    out: list[dict[str, Any]] = []
    groups = min(10, n)
    for g in range(groups):
        part = withclv[g * n // groups : (g + 1) * n // groups]
        if not part:
            continue
        out.append(
            {
                "decile": g + 1,
                "clv_from": fmt4(part[0][0]),
                "clv_to": fmt4(part[-1][0]),
                **_flat_block([d for _, d in part], seed=seed, th=th),
            }
        )
    return out


def ev_by_odds_band(rows: Sequence[SettledDecision], *, seed: int, th: Thresholds) -> list[dict[str, Any]]:
    by: dict[str, list[SettledDecision]] = {}
    for d in rows:
        if d.record.odds is not None:
            by.setdefault(odds_band(d.record.odds), []).append(d)
    order = [name for _, _, name in ODDS_BANDS] + ["below 1.01"]
    return [{"band": b, **_flat_block(by[b], seed=seed, th=th)} for b in order if b in by]


def confidence_band(d: SettledDecision) -> str:
    c = d.record.confidence
    if c is None:
        return "no score"
    if c < 40:
        return "1 to 39"
    if c < 60:
        return "40 to 59"
    if c < 80:
        return "60 to 79"
    return "80 to 100"


def build_report(
    dataset: EvaluationDataset,
    *,
    seed: int = DEFAULT_SEED,
    thresholds: Thresholds | None = None,
    headline_split: str | None = None,
    title: str | None = None,
    walk_forward: dict[str, Any] | None = None,
) -> Report:
    """Build the report. ``headline_split`` (for example ``TEST``) selects the slice that
    carries the headline verdict; ``None`` uses every decision (live paper trading)."""
    th = thresholds or Thresholds()
    ds = dataset.decisions
    head_rows = [d for d in ds if headline_split is None or d.record.split == headline_split]
    demo = dataset.data_source == "DEMO" or any(d.record.data_source == "DEMO" for d in ds)

    kinds = Counter(d.record.outcome_kind for d in ds)
    actions = Counter(d.record.user_action for d in ds)
    rejects = Counter(d.record.reject_reason or "none" for d in ds if d.record.user_action == "REJECT")
    results = Counter(d.result or "UNSETTLED" for d in ds)
    all_summary = summarize(ds, seed=seed, th=th)
    head_summary = summarize(head_rows, seed=seed, th=th)
    bankroll = dataset.meta.get("bankroll")
    head_summary["roi_on_bankroll"] = roi(head_summary["profit"], bankroll) if bankroll else None

    sc = scored(head_rows)
    probs = [d.record.probability for d in sc if d.record.probability is not None]
    ys = [d.outcome for d in sc if d.outcome is not None]
    buckets = [b.model_dump(by_alias=False) for b in calibration_buckets(probs, ys, th.bins)] if sc else []
    comparisons: dict[str, Any] = {}
    skill_rows = []
    for name, pick in (
        ("market", market_pick),
        ("league_base_rate", base_rate_pick),
        ("closing_market", closing_pick_model_only),
    ):
        cmp = compare_to_baseline(name, head_rows, pick, seed=seed, resamples=th.resamples)
        if cmp is None:
            comparisons[name] = None
            continue
        comparisons[name] = {
            "n": cmp.n,
            "model_brier": cmp.model_brier,
            "baseline_brier": cmp.baseline_brier,
            "brier_skill": cmp.brier_skill,
            "brier_diff_interval": cmp.brier_diff_interval.as_strings() if cmp.brier_diff_interval else None,
            "model_log_loss": cmp.model_log_loss,
            "baseline_log_loss": cmp.baseline_log_loss,
            "log_loss_skill": cmp.log_loss_skill,
            "verdict": skill_verdict(cmp.n, cmp.brier_diff_interval, th),
        }
        skill_rows.append(comparisons[name])
    head_bets = _bets(head_rows)
    comparisons["no_bet"] = {
        "profit": "0.00",
        "yield": "0.0000",
        "model_profit": all_summary["profit"] if headline_split is None else head_summary["profit"],
        "note": "Never betting earns exactly zero. A strategy must beat zero "
        "with an interval that excludes zero.",
    }

    recs = [d for d in head_rows if d.record.outcome_kind == "RECOMMEND"]
    recalibration = (
        recalibration_report(
            [d for d in ds if d.record.split == "VALIDATION"],
            [d for d in ds if d.record.split == "TEST"],
        )
        if headline_split == "TEST"
        else None
    )
    blend_fit = (
        blend_fit_report(
            [d for d in ds if d.record.split == "VALIDATION"],
            [d for d in ds if d.record.split == "TEST"],
        )
        if headline_split == "TEST"
        else None
    )
    shuffle = label_shuffle_check(ds, seed=seed)
    data: dict[str, Any] = {
        "title": title or "Evaluation report",
        "banner": DEMO_BANNER if demo else None,
        "mode": dataset.mode,
        "pnl_kind": "PAPER (simulated, never real money)",
        "data_source": dataset.data_source,
        "seed": seed,
        "fingerprint": dataset.fingerprint(),
        "thresholds": {
            "min_bets": th.min_bets,
            "min_predictions": th.min_predictions,
            "bootstrap_resamples": th.resamples,
            "calibration_bins": th.bins,
        },
        "meta": dict(sorted(dataset.meta.items())),
        "currency": dataset.currency,
        "headline_split": headline_split or "ALL",
        "headline": {
            "summary": head_summary,
            "verdict": _headline_verdict(head_summary, comparisons, th),
        },
        "coverage": {
            "fixtures": dataset.n_fixtures,
            "skill_evaluations_abstained": dataset.n_abstained,
            "top_abstain_reasons": dict(
                sorted(dataset.abstentions.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
            ),
            "decisions": len(ds),
            "by_skill": by_skill(dataset, th),
            "by_outcome_kind": dict(sorted(kinds.items())),
            "by_user_action": dict(sorted(actions.items())),
            "reject_reasons": dict(sorted(rejects.items())),
            "by_result": dict(sorted(results.items())),
            "note": "Rejected recommendations, NO_BET estimates, voids and losers are all kept. "
            "Rejected recommendations never count in P&L.",
        },
        "all_decisions": all_summary,
        "reliability": buckets,
        "baselines": comparisons,
        "closing_line_value": {
            "bets": _clv_block(head_bets, seed, th),
            "recommendations": _clv_block(
                [d for d in head_rows if d.record.outcome_kind == "RECOMMEND"], seed, th
            ),
            "note": "Only where a later OPEN price from the same bookmaker and selection exists.",
        },
        "benchmarks": {
            "closing_line": closing_benchmark(
                head_rows, seed=seed, resamples=th.resamples, min_n=th.min_predictions
            ),
            "consensus": consensus_benchmark(
                head_rows,
                seed=seed,
                resamples=th.resamples,
                min_n=th.min_predictions,
                min_books=dataset.meta.get("consensus_min_books"),
            ),
        },
        "value_breakdowns": {
            "validated": not demo,
            "label": NOT_VALIDATED if demo else None,
            "clv_deciles": clv_deciles(recs, seed=seed, th=th),
            "ev_by_odds_band": ev_by_odds_band(recs, seed=seed, th=th),
            "note": "Every recommendation in the headline slice at a flat 1 unit stake (not the simulated "
            "user's bets). If value is real, higher CLV deciles should earn more; a pattern on a small "
            "or synthetic sample is noise.",
        },
        "recalibration": recalibration,
        "blend_fit": blend_fit,
        "walk_forward": walk_forward,
        "label_shuffle": None
        if shuffle is None
        else {
            "n": shuffle.n,
            "real_brier": fmt4(shuffle.real_brier),
            "shuffled_brier": fmt4(shuffle.shuffled_brier),
            "informative": shuffle.informative,
        },
        "breakdowns": {
            "split": _slice(ds, lambda d: d.record.split, seed=seed, th=th),
            "market": _slice(
                head_rows,
                lambda d: d.record.market + (f" {d.record.line}" if d.record.line is not None else ""),
                seed=seed,
                th=th,
            ),
            "competition": _slice(head_rows, lambda d: d.record.competition, seed=seed, th=th),
            "bookmaker": _slice(head_rows, lambda d: d.record.bookmaker or "no price", seed=seed, th=th),
            "strategy": _slice(
                head_rows, lambda d: f"{d.record.strategy_key}@{d.record.strategy_version}", seed=seed, th=th
            ),
            "confidence_band": _slice(head_rows, confidence_band, seed=seed, th=th),
            "period": _slice(head_rows, lambda d: d.record.decided_at.strftime("%Y-%m"), seed=seed, th=th),
        },
        "statement": NOT_ADVICE,
    }
    return Report(data)


def _headline_verdict(summary: dict[str, Any], comparisons: dict[str, Any], th: Thresholds) -> str:
    market = comparisons.get("market")
    parts = [summary["yield_verdict"]]
    if market:
        parts.append("Against the market baseline: " + market["verdict"])
    else:
        parts.append(f"No market baseline could be computed: {TOO_EARLY}.")
    closing = comparisons.get("closing_market")
    if closing:
        if Decimal(closing["baseline_log_loss"]) <= Decimal(closing["model_log_loss"]):
            parts.append("Against the closing line: NO EDGE YET (the closing line has the lower log loss)")
        else:
            parts.append("Against the closing line: " + closing["verdict"])
    return " | ".join(parts)


def _cell(v: object) -> str:
    return "n/a" if v is None else str(v)


def _iv(v: dict[str, str] | None) -> str:
    return "n/a" if not v else f"{v['lower']} to {v['upper']}"


def _table(headers: list[str], rows: list[list[str]]) -> list[str]:
    out = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    out.extend("| " + " | ".join(r) + " |" for r in rows)
    return [*out, ""]


def _breakdown(rows: list[dict[str, Any]], th: dict[str, Any]) -> list[str]:
    body = [
        [
            r["slice"],
            str(r["n_decisions"]),
            str(r["n_scored"]),
            _cell(r["brier"]),
            str(r["n_bets"]),
            _cell(r["yield"]),
            _iv(r["yield_interval"]),
            TOO_EARLY if r["n_bets"] < th["min_bets"] else r["yield_verdict"].split(" (")[0],
        ]
        for r in rows
    ]
    return _table(["Slice", "Decisions", "Scored", "Brier", "Bets", "Yield", "95% interval", "Verdict"], body)


def _markdown(d: dict[str, Any]) -> str:
    lines: list[str] = []
    for section in _SECTIONS:
        lines += section(d)
    return "\n".join(lines).rstrip() + "\n"


def _title_md(d: dict[str, Any]) -> list[str]:
    """Title, DEMO banner and what the run was."""
    lines: list[str] = [f"# {d['title']}", ""]
    if d["banner"]:
        lines += [
            f"> **{d['banner']}**",
            ">",
            "> Every number below comes from fictional, generated data. "
            "It shows that the pipeline runs, nothing more.",
            "",
        ]
    lines += [
        f"- Mode: {d['mode']}. P&L is {d['pnl_kind']}.",
        f"- Data source: {d['data_source']}. Seed: {d['seed']}. Currency: {d['currency']}.",
        f"- Headline slice: {d['headline_split']}. Dataset fingerprint: `{d['fingerprint'][:16]}`.",
        *[f"- {k}: {v}" for k, v in d["meta"].items()],
        "",
    ]
    return lines


def _headline_md(d: dict[str, Any]) -> list[str]:
    """The headline verdict and its numbers."""
    th = d["thresholds"]
    h = d["headline"]["summary"]
    lines: list[str] = ["## Headline", "", f"**{d['headline']['verdict']}**", ""]
    lines += _table(
        [
            "Settled bets",
            "Staked",
            "Profit",
            "Yield",
            "95% interval (bootstrap)",
            "ROI on bankroll",
            "Hit rate",
        ],
        [
            [
                str(h["n_bets"]),
                h["staked"],
                h["profit"],
                _cell(h["yield"]),
                _iv(h["yield_interval"]),
                _cell(h["roi_on_bankroll"]),
                _cell(h["hit_rate"]),
            ]
        ],
    )
    lines += [
        f"Thresholds: at least {th['min_bets']} settled bets to judge a yield, at least "
        f"{th['min_predictions']} scored predictions to judge skill. Below that the answer is "
        f"{TOO_EARLY}. A positive number in a small sample is noise, not an edge.",
        "",
    ]
    return lines


def _coverage_md(d: dict[str, Any]) -> list[str]:
    """What is in the data, with the sample size per skill."""
    c = d["coverage"]
    lines: list[str] = ["## What is in the data", ""]
    lines += [
        f"- Fixtures replayed: {c['fixtures']}. Decisions kept: {c['decisions']}. "
        f"Skill evaluations that abstained: {c['skill_evaluations_abstained']}.",
        f"- By outcome: {json.dumps(c['by_outcome_kind'])}",
        f"- By user action: {json.dumps(c['by_user_action'])}",
        f"- Rejection reasons: {json.dumps(c['reject_reasons'])}",
        f"- By settlement result: {json.dumps(c['by_result'])}",
        f"- {c['note']}",
        "",
    ]
    if c["top_abstain_reasons"]:
        lines += ["Most common abstain reasons:", ""]
        lines += [f"- {n} x {r}" for r, n in c["top_abstain_reasons"].items()] + [""]
    if c.get("by_skill"):
        lines += ["### Sample size per skill (all splits)", ""]
        lines += _table(
            [
                "Skill",
                "Runs",
                "Estimates",
                "Abstained",
                "Decisions",
                "Tips",
                "Bets",
                "Settled bets",
                "Scored",
                "Verdict",
            ],
            [
                [
                    r["strategy"],
                    _cell(r["evaluated"]),
                    _cell(r["signals"]),
                    _cell(r["abstained"]),
                    str(r["decisions"]),
                    str(r["recommended"]),
                    str(r["accepted_bets"]),
                    str(r["settled_bets"]),
                    str(r["scored_predictions"]),
                    r["verdict"],
                ]
                for r in c["by_skill"]
            ],
        )
        lines += [
            "Runs: starters the skill looked at. Estimates: runs that gave a probability. A decision is "
            "one estimate checked against a price. Tips: decisions the value check recommended. Bets: "
            "tips the simulated user accepted.",
            "",
        ]
        if d["banner"]:
            lines += [SYNTHETIC_NOTE, ""]
    return lines


def _probability_md(d: dict[str, Any]) -> list[str]:
    """Probability quality and the reliability curve."""
    h = d["headline"]["summary"]
    lines: list[str] = ["## Probability quality (headline slice)", ""]
    lines += _table(
        ["Scored", "Brier (lower is better)", "Log loss", "Mean predicted", "Observed frequency"],
        [
            [
                str(h["n_scored"]),
                _cell(h["brier"]),
                _cell(h["log_loss"]),
                _cell(h["mean_predicted"]),
                _cell(h["observed_frequency"]),
            ]
        ],
    )
    lines += ["Reliability curve: when the model says X, does it happen X of the time?", ""]
    lines += _table(
        ["Bucket", "Count", "Mean predicted", "Observed"],
        [
            [
                f"{b['lower']} to {b['upper']}",
                str(b["count"]),
                _cell(b["mean_predicted"]),
                _cell(b["observed_frequency"]),
            ]
            for b in d["reliability"]
        ],
    )
    return lines


def _baselines_md(d: dict[str, Any]) -> list[str]:
    """The model against the market, the base rate, the closing line and no bet."""
    lines: list[str] = ["## Baselines", ""]
    rows = []
    for name in ("market", "league_base_rate", "closing_market"):
        b = d["baselines"].get(name)
        if b is None:
            rows.append([name, "0", "n/a", "n/a", "n/a", "n/a", "no comparable rows"])
        else:
            rows.append(
                [
                    name,
                    str(b["n"]),
                    b["model_brier"],
                    b["baseline_brier"],
                    b["brier_skill"],
                    _iv(b["brier_diff_interval"]),
                    b["verdict"],
                ]
            )
    lines += _table(
        ["Baseline", "Rows", "Model Brier", "Baseline Brier", "Skill", "Brier diff 95% interval", "Verdict"],
        rows,
    )
    lines += [
        "Skill = 1 minus (model score / baseline score). Positive means better than the baseline. "
        "The difference interval is a paired bootstrap of the per-row Brier difference "
        "(below 0 favours the model). Each event is scored once: when a skill prices both sides of "
        "a two-way market (OVER and UNDER, YES and NO), only the OVER or YES side counts. "
        "Rows from skills whose estimate is the market consensus itself "
        f"({', '.join(sorted(MARKET_DERIVED_SKILLS))}) are left out of the market and "
        "closing_market comparisons.",
        "",
        f"No-bet baseline: {d['baselines']['no_bet']['note']} Model profit on the headline slice: "
        f"{d['baselines']['no_bet']['model_profit']} (no-bet: 0.00).",
        "",
    ]
    return lines


def _clv_md(d: dict[str, Any]) -> list[str]:
    """Closing line value of bets and recommendations."""
    clv = d["closing_line_value"]
    lines: list[str] = ["## Closing line value", ""]
    lines += _table(
        ["Group", "n", "Mean CLV", "Share positive", "95% interval"],
        [
            [
                g,
                str(clv[g]["n"]),
                _cell(clv[g]["mean"]),
                _cell(clv[g]["share_positive"]),
                _iv(clv[g]["interval"]),
            ]
            for g in ("bets", "recommendations")
        ],
    )
    lines += [clv["note"], ""]
    return lines


def _leakage_md(d: dict[str, Any]) -> list[str]:
    """Leakage findings and the label shuffle check."""
    lines: list[str] = []
    if d["label_shuffle"]:
        s = d["label_shuffle"]
        shuffle_text = (
            "predictions carry information about outcomes"
            if s["informative"]
            else "predictions do NOT beat shuffled labels"
        )
        lines += [
            "## Leakage and information checks",
            "",
            f"- Leakage findings that failed the run: {d['meta'].get('leakage_findings', 'not recorded')}.",
            f"- Label shuffle: Brier {s['real_brier']} with real labels versus {s['shuffled_brier']} "
            f"with shuffled labels ({shuffle_text}).",
            "",
        ]
    return lines


def _breakdowns_md(d: dict[str, Any]) -> list[str]:
    """Breakdowns by slice and the honest reporting statement."""
    th = d["thresholds"]
    lines: list[str] = ["## Breakdowns", "", "Slices are small. Read the verdict column, not the yield.", ""]
    for name, title in (
        ("split", "By split (all decisions)"),
        ("market", "By market"),
        ("competition", "By competition"),
        ("bookmaker", "By bookmaker"),
        ("strategy", "By strategy"),
        ("confidence_band", "By confidence band"),
        ("period", "By period (decision month)"),
    ):
        lines += [f"### {title}", ""] + _breakdown(d["breakdowns"][name], th)
    lines += ["## Honest reporting", "", d["statement"], ""]
    return lines


def _closing_line_md(d: dict[str, Any]) -> list[str]:
    """Benchmark: the model against the closing line on the same events."""
    bm = d.get("benchmarks")
    if not bm:
        return []
    lines: list[str] = []
    cl = bm["closing_line"]
    lines += ["## Benchmark: the closing line", ""]
    lines += [
        "**If the closing line has a lower log loss than the model on the same events, the model has "
        "no edge yet, whatever the profit says.**",
        "",
    ]
    lines += _bench_table(cl["rows"], "Closing log loss", "Closing Brier", "Verdict")
    lines += [cl["note"], ""]
    return lines


def _consensus_md(d: dict[str, Any]) -> list[str]:
    """Benchmark: the bookmaker consensus and the Kaunitz rule."""
    bm = d.get("benchmarks")
    if not bm:
        return []
    lines: list[str] = []
    cs = bm["consensus"]
    lines += ["## Benchmark: the bookmaker consensus (Kaunitz rule)", ""]
    lines += [f"Minimum other bookmakers for a consensus: {_cell(cs['min_books'])}.", ""]
    lines += _bench_table(cs["rows"], "Consensus log loss", "Consensus Brier", "Beats consensus")
    r = cs["rule"]
    lines += [
        f"The rule itself (back a price above 1 / (consensus minus {r['alpha']})): "
        f"{r['bets']} bets out of {r['events_with_consensus']} events with a consensus, flat yield "
        f"{_cell(r['yield'])} (95% interval {_iv(r['yield_interval'])}), "
        f"hit rate {_cell(r['hit_rate'])}. "
        f"{r['note']}",
        "",
        cs["note"],
        "",
    ]
    return lines


def _value_breakdowns_md(d: dict[str, Any]) -> list[str]:
    """Closing line value deciles and expected value by odds band."""
    vb = d.get("value_breakdowns")
    if not vb:
        return []
    lines: list[str] = []
    lines += ["## Closing line value deciles and expected value by odds band", ""]
    if vb["label"]:
        lines += [f"> **{vb['label']}**", ""]
    lines += ["### By closing line value decile (recommendations)", ""]
    lines += _table(
        ["Decile", "CLV from", "CLV to", "Count", "Mean CLV", "Flat yield", "95% interval", "Hit rate"],
        [
            [
                str(r["decile"]),
                r["clv_from"],
                r["clv_to"],
                str(r["n"]),
                _cell(r["mean_clv"]),
                _cell(r["flat_yield"]),
                _iv(r["yield_interval"]),
                _cell(r["hit_rate"]),
            ]
            for r in vb["clv_deciles"]
        ],
    )
    lines += ["### Expected value by odds band (recommendations)", ""]
    lines += _table(
        ["Odds band", "Count", "Mean EV", "Mean CLV", "Flat yield", "95% interval", "Hit rate"],
        [
            [
                r["band"],
                str(r["n"]),
                _cell(r["mean_ev"]),
                _cell(r["mean_clv"]),
                _cell(r["flat_yield"]),
                _iv(r["yield_interval"]),
                _cell(r["hit_rate"]),
            ]
            for r in vb["ev_by_odds_band"]
        ],
    )
    lines += [vb["note"], ""]
    return lines


def _recalibration_md(d: dict[str, Any]) -> list[str]:
    """Isotonic recalibration, fitted offline."""
    rc = d.get("recalibration")
    if not rc:
        return []
    lines: list[str] = []
    lines += ["## Isotonic recalibration (offline only)", ""]
    lines += _table(
        ["Skill", "Fit rows", "Test rows", "Blocks", "Brier before", "Brier after", "Log loss before",
         "Log loss after", "Note"],
        [
            [
                r["strategy"],
                str(r["n_fit"]),
                str(r["n_test"]),
                _cell(r["blocks"]),
                _cell(r["brier_before"]),
                _cell(r["brier_after"]),
                _cell(r["log_loss_before"]),
                _cell(r["log_loss_after"]),
                _cell(r["note"]),
            ]
            for r in rc["by_strategy"]
        ],
    )  # fmt: skip
    t = rc["total"]
    if t:
        lines += [
            f"All fitted skills on the test split ({t['n_test']} rows): Brier {t['brier_before']} to "
            f"{t['brier_after']}, log loss {t['log_loss_before']} to {t['log_loss_after']}.",
            "",
        ]
    lines += [rc["note"], ""]
    return lines


def _blend_fit_md(d: dict[str, Any]) -> list[str]:
    """The fitted blend of model and market, offline."""
    bf = d.get("blend_fit")
    if not bf:
        return []
    lines: list[str] = []
    lines += ["## Blend of model and market (offline only)", ""]
    lw = bf["live_weights"]
    lines += [
        f"Live weights ({bf['live_version']}): model {lw['model']}, market {lw['market']} "
        f"(illustrative, not fitted). Validation rows {bf['n_fit']}, test rows {bf['n_test']}.",
        "",
    ]
    fw = bf["fitted_weights"]
    if fw:
        lines += [f"Fitted on the validation split: model {fw['model']}, market {fw['market']}.", ""]
        rows = [
            [
                name,
                _cell((bf["validation_log_loss"] or {}).get(key)),
                _cell((bf["test_log_loss"] or {}).get(key)),
            ]
            for name, key in (
                ("Fitted weights", "fitted"),
                ("Live weights", "live"),
                ("Market alone", "market_only"),
                ("Model alone", "model_only"),
            )
        ]
        lines += _table(["Probability", "Validation log loss", "Test log loss"], rows)
    lines += [bf["note"], ""]
    return lines


def _walk_forward_md(d: dict[str, Any]) -> list[str]:
    """Walk-forward folds and their stability."""
    wf = d.get("walk_forward")
    if not wf:
        return []
    lines: list[str] = []
    lines += ["## Walk-forward folds", ""]
    lines += [
        f"Mode: {wf['mode']}, {wf['n_folds']} folds, first {wf['initial_fraction']} of fixtures before "
        f"the first test window, purge gap {wf['purge_gap_days']} days. Leakage findings: "
        f"{len(wf['leakage_findings'])}.",
        "",
    ]
    lines += _table(
        ["Fold", "Test window", "Test fixtures", "Scored", "Brier", "Log loss",
         "Model / closing log loss (same events)", "Recalibrated log loss", "Bets", "Yield"],
        [
            [
                str(r["fold"]),
                f"{r['test_start']} to {r['test_end']}",
                str(r["fixtures"]["TEST"]),
                str(r["n_scored"]),
                _cell(r["brier"]),
                _cell(r["log_loss"]),
                _same_events(r["closing"]),
                _cell(r["recalibrated_log_loss"]),
                str(r["n_bets"]),
                _cell(r["yield"]),
            ]
            for r in wf["folds"]
        ],
    )  # fmt: skip
    st = wf["stability"]
    lines += [
        "Stability across folds:",
        "",
        f"- Brier: {_spread_md(st['brier'])}",
        f"- Log loss: {_spread_md(st['log_loss'])}",
        f"- Yield: {_spread_md(st['yield'])}",
        f"- Folds where the model beat the closing line: {st['folds_beating_closing_line']}. "
        f"Folds where it beat the market at decision time: {st['folds_beating_market']}.",
        f"- {st['verdict']}",
        "",
        wf["note"],
        "",
    ]
    return lines


#: Report sections in the order they appear. Each returns its Markdown lines (none when absent).
_SECTIONS: tuple[Callable[[dict[str, Any]], list[str]], ...] = (
    _title_md,
    _headline_md,
    _coverage_md,
    _probability_md,
    _baselines_md,
    _clv_md,
    _closing_line_md,
    _consensus_md,
    _value_breakdowns_md,
    _recalibration_md,
    _blend_fit_md,
    _walk_forward_md,
    _leakage_md,
    _breakdowns_md,
)


def _same_events(c: dict[str, Any] | None) -> str:
    return "n/a" if not c else f"{c['model_log_loss']} / {c['benchmark_log_loss']} (n {c['n']})"


def _spread_md(v: dict[str, str] | None) -> str:
    return "n/a" if not v else f"mean {v['mean']}, from {v['min']} to {v['max']} ({v['folds']} folds)"


def _bench_table(rows: list[dict[str, Any]], ll: str, br: str, verdict: str) -> list[str]:
    if not rows:
        return ["No comparable rows.", ""]
    return _table(
        ["Skill", "Events", "Model log loss", ll, "Model Brier", br, "Brier diff 95% interval", verdict],
        [
            [
                r["strategy"],
                str(r["n"]),
                r["model_log_loss"],
                r["benchmark_log_loss"],
                r["model_brier"],
                r["benchmark_brier"],
                _iv(r["brier_diff_interval"]),
                r["verdict"],
            ]
            for r in rows
        ],
    )


def write_report(report: Report, out_dir: Path, name: str) -> tuple[Path, Path]:
    """Write ``<name>.md`` and ``<name>.json`` into ``out_dir`` (created if needed)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    md = out_dir / f"{name}.md"
    js = out_dir / f"{name}.json"
    md.write_text(report.to_markdown(), encoding="utf-8", newline="\n")
    js.write_text(report.to_json(), encoding="utf-8", newline="\n")
    return md, js
