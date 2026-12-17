"""Offline fit of the Benter-style blend weights (VALIDATION only, reported, never applied)."""

from __future__ import annotations

import dataclasses
from decimal import Decimal

from betai.core.blend import DEFAULT_BLEND
from betai.evaluation.blend_fit import blend_fit_report, fit_blend
from betai.evaluation.dataset import SettledDecision
from support.evaluation import decision

#: Market probabilities and, for each, ten fictional results that happen exactly that often.
LEVELS = ("0.2", "0.4", "0.6", "0.8")


def _rows(split: str, start: int, *, model_noise: str = "0.15") -> list[SettledDecision]:
    """The market is exactly right; the model is the market pushed up and down by ``model_noise``."""
    rows: list[SettledDecision] = []
    n = start
    for level in LEVELS:
        q = Decimal(level)
        wins = int(q * 10)
        for i in range(10):
            shift = Decimal(model_noise) if i % 2 == 0 else -Decimal(model_noise)
            p = min(max(q + shift, Decimal("0.05")), Decimal("0.95"))
            rows.append(decision(n, p=str(p), market_p=level, outcome=1 if i < wins else 0, split=split))
            n += 1
    return rows


def test_fit_leans_on_the_market_when_the_market_is_right() -> None:
    fit = fit_blend(_rows("VALIDATION", 0))
    assert fit is not None and fit.n == 40
    assert fit.market_weight > fit.model_weight
    assert fit.model_weight <= Decimal("0.2")
    assert Decimal("0.7") <= fit.market_weight <= Decimal("1.3")
    assert isinstance(fit.log_loss, Decimal)


def test_report_fits_on_validation_and_scores_test_only() -> None:
    val, test = _rows("VALIDATION", 0), _rows("TEST", 1000)
    out = blend_fit_report(val, test, min_fit_rows=30)
    assert out["fit_split"] == "VALIDATION" and out["applied_live"] is False
    assert out["n_fit"] == 40 and out["n_test"] == 40
    assert out["fitted_weights"] is not None
    assert out["live_weights"] == {"model": DEFAULT_BLEND.model_weight, "market": DEFAULT_BLEND.market_weight}
    t = out["test_log_loss"]
    assert Decimal(t["fitted"]) <= Decimal(t["model_only"])
    # Changing TEST outcomes never changes the fitted weights.
    flipped = [dataclasses.replace(d, outcome=1 - (d.outcome or 0)) for d in test]
    assert blend_fit_report(val, flipped, min_fit_rows=30)["fitted_weights"] == out["fitted_weights"]


def test_too_few_rows_are_not_fitted() -> None:
    out = blend_fit_report(_rows("VALIDATION", 0)[:10], [], min_fit_rows=30)
    assert out["fitted_weights"] is None and "Not fitted" in out["note"]


def test_market_derived_and_marketless_rows_are_left_out() -> None:
    rows = _rows("VALIDATION", 0)
    market_skill = [
        dataclasses.replace(d, record=dataclasses.replace(d.record, strategy_key="odds-comparison"))
        for d in rows
    ]
    no_market = [
        dataclasses.replace(
            d, record=dataclasses.replace(d.record, market_probability=None, market_probability_kind="NONE")
        )
        for d in rows
    ]
    assert fit_blend(market_skill) is None
    assert fit_blend(no_market) is None


def test_rows_with_the_margin_still_in_are_left_out() -> None:
    # RAW_IMPLIED is 1/odds with one side priced: the bookmaker margin is still in, and the live
    # blend never uses it, so the fit must not either.
    rows = _rows("VALIDATION", 0)
    raw = [
        dataclasses.replace(d, record=dataclasses.replace(d.record, market_probability_kind="RAW_IMPLIED"))
        for d in rows
    ]
    assert fit_blend(raw) is None
    fit = fit_blend([*rows, *raw])
    assert fit is not None and fit.n == len(rows)
