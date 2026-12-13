"""Isotonic recalibration (pool adjacent violators), all in Decimal.

The research blueprint says: score with log loss or Brier, plot a calibration curve, and fix it
with isotonic or Platt scaling if needed. This module fits a monotone (never decreasing) map from
the model probability to the observed frequency, one map per skill version, on the VALIDATION
split only, and measures Brier and log loss before and after on the TEST split.

Offline evaluation only. The live engine never applies these maps: a map fitted on a small or
synthetic sample would only move noise around. Nothing here is fitted on TEST rows.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from betai.core.decimals import CTX, core_context, fmt4
from betai.core.metrics import brier_score, log_loss

from .baselines import scored
from .dataset import SettledDecision

#: Fewest validation rows (clean win or loss) before a map is fitted at all.
MIN_FIT_ROWS = 30
#: Calibrated values are kept inside [FLOOR, 1 - FLOOR] so one surprise cannot give an infinite log loss.
FLOOR = Decimal("0.005")


@dataclass(frozen=True, slots=True)
class IsotonicMap:
    """Step function: inputs in ``[lower[i], upper[i]]`` map to ``values[i]``.

    Blocks are sorted and the values never decrease. Between two blocks the value is interpolated
    linearly; below the first block or above the last the end value is used.
    """

    lower: tuple[Decimal, ...]
    upper: tuple[Decimal, ...]
    values: tuple[Decimal, ...]
    n: int

    @core_context
    def apply(self, p: Decimal) -> Decimal:
        if not self.values:
            return p
        if p <= self.upper[0]:
            return self.values[0]
        for i in range(1, len(self.values)):
            if p < self.lower[i]:
                # Inside the gap between block i - 1 and block i.
                x0, x1 = self.upper[i - 1], self.lower[i]
                y0, y1 = self.values[i - 1], self.values[i]
                return y0 + CTX.divide((p - x0) * (y1 - y0), x1 - x0)
            if p <= self.upper[i]:
                return self.values[i]
        return self.values[-1]


@core_context
def fit_isotonic(pairs: Iterable[tuple[Decimal, int]], *, floor: Decimal = FLOOR) -> IsotonicMap:
    """Pool adjacent violators on ``(probability, outcome)`` pairs (outcome 1 won, 0 lost)."""
    ordered = sorted(pairs, key=lambda t: t[0])
    # Each block: [sum of outcomes, count, lowest input, highest input]. Equal inputs share a block.
    blocks: list[list[Any]] = []
    for p, y in ordered:
        if blocks and blocks[-1][3] == p:
            blocks[-1][0] += y
            blocks[-1][1] += 1
        else:
            blocks.append([Decimal(y), 1, p, p])
        while len(blocks) > 1 and _mean(blocks[-2]) >= _mean(blocks[-1]):
            last = blocks.pop()
            prev = blocks[-1]
            prev[0] += last[0]
            prev[1] += last[1]
            prev[3] = last[3]
    hi = Decimal(1) - floor
    values = tuple(min(max(_mean(b), floor), hi) for b in blocks)
    return IsotonicMap(
        lower=tuple(b[2] for b in blocks),
        upper=tuple(b[3] for b in blocks),
        values=values,
        n=len(ordered),
    )


def _mean(block: list[Any]) -> Decimal:
    return CTX.divide(Decimal(block[0]), Decimal(block[1]))


def skill_version(d: SettledDecision) -> str:
    return f"{d.record.strategy_key}@{d.record.strategy_version}"


def _pairs(rows: Sequence[SettledDecision]) -> list[tuple[Decimal, int]]:
    out: list[tuple[Decimal, int]] = []
    for d in scored(rows):
        assert d.record.probability is not None and d.outcome is not None
        out.append((d.record.probability, d.outcome))
    return out


def _scores(pairs: Sequence[tuple[Decimal, int]], f: Callable[[Decimal], Decimal]) -> tuple[str, str]:
    probs = [f(p) for p, _ in pairs]
    ys = [y for _, y in pairs]
    return brier_score(probs, ys), log_loss(probs, ys)


def recalibration_report(
    fit_rows: Sequence[SettledDecision],
    test_rows: Sequence[SettledDecision],
    *,
    min_fit_rows: int = MIN_FIT_ROWS,
) -> dict[str, Any]:
    """Fit one map per skill version on ``fit_rows``, score raw and mapped probabilities on ``test_rows``.

    The caller passes VALIDATION rows as ``fit_rows`` and TEST rows as ``test_rows`` (the split is
    never mixed here). A skill version with fewer than ``min_fit_rows`` fit rows gets no map.
    """
    fit_by: dict[str, list[SettledDecision]] = {}
    for d in fit_rows:
        fit_by.setdefault(skill_version(d), []).append(d)
    test_by: dict[str, list[SettledDecision]] = {}
    for d in test_rows:
        test_by.setdefault(skill_version(d), []).append(d)
    rows: list[dict[str, Any]] = []
    all_raw: list[tuple[Decimal, int]] = []
    all_cal: list[tuple[Decimal, int]] = []
    for key in sorted(set(fit_by) | set(test_by)):
        fit_pairs = _pairs(fit_by.get(key, []))
        test_pairs = _pairs(test_by.get(key, []))
        row: dict[str, Any] = {
            "strategy": key,
            "n_fit": len(fit_pairs),
            "n_test": len(test_pairs),
            "blocks": None,
            "brier_before": None,
            "brier_after": None,
            "log_loss_before": None,
            "log_loss_after": None,
            "note": None,
        }
        if len(fit_pairs) < min_fit_rows:
            row["note"] = f"Not fitted: {len(fit_pairs)} validation rows, at least {min_fit_rows} needed."
        elif not test_pairs:
            row["note"] = "Fitted, but no test rows to score."
        else:
            m = fit_isotonic(fit_pairs)
            row["blocks"] = len(m.values)
            row["brier_before"], row["log_loss_before"] = _scores(test_pairs, lambda p: p)
            row["brier_after"], row["log_loss_after"] = _scores(test_pairs, m.apply)
            all_raw.extend(test_pairs)
            all_cal.extend((m.apply(p), y) for p, y in test_pairs)
        rows.append(row)
    total: dict[str, Any] | None = None
    if all_raw:
        bb, lb = _scores(all_raw, lambda p: p)
        ba, la = _scores(all_cal, lambda p: p)
        total = {
            "n_test": len(all_raw),
            "brier_before": bb,
            "brier_after": ba,
            "log_loss_before": lb,
            "log_loss_after": la,
            "helped": Decimal(la) < Decimal(lb),
        }
    return {
        "fit_split": "VALIDATION",
        "score_split": "TEST",
        "min_fit_rows": min_fit_rows,
        "by_strategy": rows,
        "total": total,
        "applied_live": False,
        "note": "Monotone map fitted per skill version on the validation split only, scored on the "
        "test split. Offline evaluation only: the live engine does not apply it.",
    }


def map_as_strings(m: IsotonicMap) -> list[dict[str, str]]:
    """The fitted map as decimal strings (for a JSON report)."""
    return [
        {"lower": fmt4(lo), "upper": fmt4(hi), "value": fmt4(v)}
        for lo, hi, v in zip(m.lower, m.upper, m.values, strict=True)
    ]


__all__ = ["IsotonicMap", "fit_isotonic", "map_as_strings", "recalibration_report"]
