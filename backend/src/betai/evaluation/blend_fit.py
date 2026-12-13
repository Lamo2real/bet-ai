"""Fit the Benter-style blend weights offline (research report, "The Benter method").

The live engine blends our model's probability with the fair market probability in logit space
with the versioned, illustrative weights in :data:`betai.core.blend.DEFAULT_BLEND`. This module fits
the two weights ``a`` (model) and ``b`` (market) on the VALIDATION split by log loss, with a coarse
grid search and then a finer grid around the best point, all in Decimal. It scores the fitted
weights, the live weights, the market alone and the model alone on the TEST split.

Offline evaluation only: the fitted weights are reported, never applied. Changing the live weights
needs a fit on licensed data, a new blend version and a decision by the owner. Rows from skills that
read the prices (odds-comparison, market-lag) are left out: blending the market with itself says
nothing. Nothing here is fitted on TEST rows.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from betai.core.blend import BLEND_EPSILON, DEFAULT_BLEND, MAX_WEIGHT, BlendParams
from betai.core.decimals import CTX, core_context, fmt4
from betai.core.strategies import is_market_derived_skill

from .baselines import scored
from .dataset import SettledDecision

#: Fewest validation rows (clean win or loss with a fair market probability) before a fit is made.
MIN_FIT_ROWS = 50
#: Coarse grid, then a finer grid around the best coarse point.
COARSE_STEP = Decimal("0.2")
COARSE_MAX = Decimal("1.4")
FINE_STEP = Decimal("0.05")

_ONE = Decimal(1)


@dataclass(frozen=True, slots=True)
class _Row:
    """Logs of one row, worked out once so the grid search only needs one exp and one ln per point."""

    ln_m: Decimal
    ln_not_m: Decimal
    ln_q: Decimal
    ln_not_q: Decimal
    outcome: int


def _clamp(p: Decimal) -> Decimal:
    lo, hi = BLEND_EPSILON, _ONE - BLEND_EPSILON
    return lo if p < lo else hi if p > hi else p


@core_context
def _rows(decisions: Iterable[SettledDecision]) -> list[_Row]:
    out: list[_Row] = []
    for d in scored(decisions):
        r = d.record
        # Only margin-free market probabilities, as the live blend uses: a RAW_IMPLIED row (1/odds,
        # one side priced) still holds the bookmaker margin and would bias the market weight.
        if (
            is_market_derived_skill(r.strategy_key)
            or r.market_probability is None
            or r.market_probability_kind != "MARGIN_ADJUSTED"
        ):
            continue
        assert r.probability is not None and d.outcome is not None
        m, q = _clamp(r.probability), _clamp(r.market_probability)
        out.append(_Row(m.ln(CTX), (_ONE - m).ln(CTX), q.ln(CTX), (_ONE - q).ln(CTX), d.outcome))
    return out


@core_context
def _log_loss(rows: Sequence[_Row], a: Decimal, b: Decimal) -> Decimal:
    """Mean log loss of ``sigmoid(a * logit(m) + b * logit(q))`` (the two-way blend)."""
    total = Decimal(0)
    for r in rows:
        x = a * (r.ln_m - r.ln_not_m) + b * (r.ln_q - r.ln_not_q)
        # -ln(sigmoid(z)) = ln(1 + exp(-z)), computed without overflow for either sign.
        z = x if r.outcome == 1 else -x
        total += _softplus(-z)
    return CTX.divide(total, Decimal(len(rows)))


def _softplus(t: Decimal) -> Decimal:
    """ln(1 + exp(t)) without overflow."""
    if t > 0:
        return t + (_ONE + (-t).exp(CTX)).ln(CTX)
    return (_ONE + t.exp(CTX)).ln(CTX)


def _grid(lo: Decimal, hi: Decimal, step: Decimal) -> list[Decimal]:
    out: list[Decimal] = []
    v = max(lo, Decimal(0))
    top = min(hi, MAX_WEIGHT)
    while v <= top:
        out.append(v)
        v += step
    return out


@dataclass(frozen=True, slots=True)
class BlendFit:
    model_weight: Decimal
    market_weight: Decimal
    log_loss: Decimal
    n: int

    def params(self) -> BlendParams:
        return BlendParams(
            version="offline-fit",
            model_weight=str(self.model_weight),
            market_weight=str(self.market_weight),
            fitted=False,
            note="Fitted offline on the validation split. Reported only, never applied live.",
        )


@core_context
def fit_blend(decisions: Iterable[SettledDecision]) -> BlendFit | None:
    """Grid search ``a`` and ``b`` by log loss on ``decisions`` (pass VALIDATION rows only).

    None when there are no usable rows. Ties keep the point with the larger market weight, then the
    smaller model weight (the more cautious one).
    """
    rows = _rows(decisions)
    if not rows:
        return None

    def best_of(points: Iterable[tuple[Decimal, Decimal]]) -> tuple[Decimal, Decimal, Decimal]:
        best: tuple[Decimal, Decimal, Decimal] | None = None
        for a, b in points:
            ll = _log_loss(rows, a, b)
            key = (ll, -b, a)
            if best is None or key < (best[2], -best[1], best[0]):
                best = (a, b, ll)
        assert best is not None
        return best

    coarse = _grid(Decimal(0), COARSE_MAX, COARSE_STEP)
    a0, b0, _ = best_of((a, b) for a in coarse for b in coarse)
    fine_a = _grid(a0 - COARSE_STEP, a0 + COARSE_STEP, FINE_STEP)
    fine_b = _grid(b0 - COARSE_STEP, b0 + COARSE_STEP, FINE_STEP)
    a, b, ll = best_of((x, y) for x in fine_a for y in fine_b)
    return BlendFit(model_weight=a, market_weight=b, log_loss=ll, n=len(rows))


def _scores(rows: Sequence[_Row], fit: BlendFit | None) -> dict[str, str | None]:
    if not rows:
        return {"fitted": None, "live": None, "market_only": None, "model_only": None}
    return {
        "fitted": fmt4(_log_loss(rows, fit.model_weight, fit.market_weight)) if fit else None,
        "live": fmt4(
            _log_loss(rows, Decimal(DEFAULT_BLEND.model_weight), Decimal(DEFAULT_BLEND.market_weight))
        ),
        "market_only": fmt4(_log_loss(rows, Decimal(0), _ONE)),
        "model_only": fmt4(_log_loss(rows, _ONE, Decimal(0))),
    }


def blend_fit_report(
    fit_rows: Sequence[SettledDecision],
    test_rows: Sequence[SettledDecision],
    *,
    min_fit_rows: int = MIN_FIT_ROWS,
) -> dict[str, Any]:
    """Fit the blend weights on ``fit_rows`` (VALIDATION) and score them on ``test_rows`` (TEST)."""
    val = _rows(fit_rows)
    test = _rows(test_rows)
    fit = fit_blend(fit_rows) if len(val) >= min_fit_rows else None
    note = (
        "Weights fitted on the validation split by log loss (coarse grid, then a finer one), scored on "
        "the test split. Offline evaluation only: the live engine keeps its versioned weights."
    )
    if fit is None:
        note = (
            f"Not fitted: {len(val)} validation rows with a fair market price, "
            f"at least {min_fit_rows} needed."
        )
    return {
        "fit_split": "VALIDATION",
        "score_split": "TEST",
        "min_fit_rows": min_fit_rows,
        "n_fit": len(val),
        "n_test": len(test),
        "live_version": DEFAULT_BLEND.version,
        "live_weights": {"model": DEFAULT_BLEND.model_weight, "market": DEFAULT_BLEND.market_weight},
        "fitted_weights": (
            {"model": fmt4(fit.model_weight), "market": fmt4(fit.market_weight)} if fit else None
        ),
        "validation_log_loss": _scores(val, fit) if fit else None,
        "test_log_loss": _scores(test, fit) if fit and test else None,
        "applied_live": False,
        "note": note,
    }


__all__ = ["MIN_FIT_ROWS", "BlendFit", "blend_fit_report", "fit_blend"]
