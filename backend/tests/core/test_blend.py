"""Benter-style blend of model and market (betai.core.blend)."""

from __future__ import annotations

from decimal import Decimal

import pytest
from pydantic import ValidationError

from betai.core.blend import (
    BLEND_APPLIED,
    BLEND_MARKET_SKILL,
    BLEND_NO_MARKET,
    DEFAULT_BLEND,
    BlendParams,
    blend_estimate,
    blend_outcomes,
    blend_two_way,
    logit,
    sigmoid,
)
from betai.core.decimals import CTX
from betai.core.strategies import MARKET_DERIVED_SKILL_KEYS, is_market_derived_skill

#: Tolerance well above the 40 digit working precision, well below anything that matters.
TOL = Decimal("1e-20")
GRID = [Decimal(n) / 100 for n in (1, 5, 10, 22, 30, 50, 70, 90, 99)]


def params(a: str, b: str) -> BlendParams:
    return BlendParams(version="test", model_weight=a, market_weight=b)


def test_default_weights_are_illustrative_and_market_dominates() -> None:
    assert DEFAULT_BLEND.fitted is False
    assert Decimal(DEFAULT_BLEND.market_weight) > Decimal(DEFAULT_BLEND.model_weight)
    assert "not fitted" in DEFAULT_BLEND.note
    assert DEFAULT_BLEND.version


@pytest.mark.parametrize("q", GRID)
@pytest.mark.parametrize("m", GRID)
def test_market_only_when_model_weight_is_zero(m: Decimal, q: Decimal) -> None:
    assert abs(blend_two_way(m, q, params("0", "1")) - q) < TOL


@pytest.mark.parametrize("q", GRID)
@pytest.mark.parametrize("m", GRID)
def test_model_only_when_market_weight_is_zero(m: Decimal, q: Decimal) -> None:
    assert abs(blend_two_way(m, q, params("1", "0")) - m) < TOL


@pytest.mark.parametrize("q", GRID)
@pytest.mark.parametrize("m", GRID)
def test_stays_strictly_inside_zero_and_one(m: Decimal, q: Decimal) -> None:
    p = blend_two_way(m, q)
    assert 0 < p < 1


def test_extreme_inputs_stay_inside_zero_and_one() -> None:
    for m, q in (("0", "0"), ("1", "1"), ("0", "1"), ("1", "0.5")):
        p = blend_two_way(m, q)
        assert 0 < p < 1
        out = blend_estimate(m, q, market_derived=False, params=params("5", "5"))
        assert Decimal("0") < Decimal(out.probability) < Decimal("1")


def test_monotone_in_model_and_in_market() -> None:
    for q in GRID:
        values = [blend_two_way(m, q) for m in GRID]
        assert values == sorted(values) and len(set(values)) == len(values)
    for m in GRID:
        values = [blend_two_way(m, q) for q in GRID]
        assert values == sorted(values) and len(set(values)) == len(values)


def test_between_model_and_market_with_weights_adding_to_one() -> None:
    for m in GRID:
        for q in GRID:
            p = blend_two_way(m, q)
            assert min(m, q) - TOL <= p <= max(m, q) + TOL


def test_equals_sigmoid_of_weighted_logits() -> None:
    a, b = Decimal(DEFAULT_BLEND.model_weight), Decimal(DEFAULT_BLEND.market_weight)
    for m in GRID:
        for q in GRID:
            direct = sigmoid(a * logit(m) + b * logit(q))
            assert abs(direct - blend_two_way(m, q)) < TOL


def test_renormalised_across_outcomes() -> None:
    out = blend_outcomes(["0.5", "0.3", "0.2"], ["0.4", "0.35", "0.25"])
    assert abs(sum(out, Decimal(0)) - 1) < Decimal("1e-35")
    two = blend_outcomes(["0.3", "0.7"], ["0.22", "0.78"])
    assert abs(sum(two, Decimal(0)) - 1) < Decimal("1e-35")


def test_blend_outcomes_rejects_mismatched_lengths() -> None:
    with pytest.raises(ValueError):
        blend_outcomes(["0.5", "0.5"], ["1"])


def test_no_float_anywhere() -> None:
    p = blend_two_way("0.3", "0.22")
    assert isinstance(p, Decimal)
    assert isinstance(logit("0.3"), Decimal)
    with pytest.raises(TypeError):
        blend_two_way(0.3, "0.22")  # type: ignore[arg-type]


def test_sigmoid_does_not_overflow() -> None:
    big = Decimal(5000)
    assert sigmoid(big) <= 1 and sigmoid(-big) >= 0
    assert abs(sigmoid(Decimal(0)) - CTX.divide(Decimal(1), Decimal(2))) == 0


def test_weights_are_bounded() -> None:
    with pytest.raises(ValidationError):
        params("-0.1", "0.7")
    with pytest.raises(ValidationError):
        params("0.3", "6")


def test_blend_estimate_blends_model_skills_with_a_fair_market() -> None:
    out = blend_estimate("0.30", "0.22", market_derived=False)
    assert out.kind == BLEND_APPLIED
    assert out.probability == out.blended_probability == "0.2423"
    assert out.model_probability == "0.30"
    assert out.market_probability == "0.2200"
    assert out.version == DEFAULT_BLEND.version
    assert "Our model says 30%, the market 22%, combined 24%" in out.note
    assert "usually right" in out.note


def test_blend_estimate_keeps_the_model_without_a_fair_market() -> None:
    out = blend_estimate("0.30", None, market_derived=False)
    assert out.kind == BLEND_NO_MARKET
    assert out.probability == out.model_probability == "0.30"
    assert out.blended_probability is None and out.version is None
    assert "our model's estimate alone" in out.note


def test_blend_estimate_skips_market_derived_skills() -> None:
    out = blend_estimate("0.30", "0.22", market_derived=True)
    assert out.kind == BLEND_MARKET_SKILL
    assert out.probability == "0.30"
    assert out.blended_probability is None
    # No blend was made, so no market probability is recorded as used by the blend.
    assert out.market_probability is None and out.version is None


def test_market_derived_skills_are_the_price_readers() -> None:
    assert {"odds-comparison", "market-lag"} == MARKET_DERIVED_SKILL_KEYS
    assert is_market_derived_skill("odds-comparison")
    assert not is_market_derived_skill("defender-to-attacker")


def test_texts_have_no_dashes_used_as_punctuation() -> None:
    for out in (
        blend_estimate("0.3", "0.22", market_derived=False),
        blend_estimate("0.3", None, market_derived=False),
        blend_estimate("0.3", "0.22", market_derived=True),
    ):
        assert "—" not in out.note and "–" not in out.note and "--" not in out.note
