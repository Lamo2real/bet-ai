"""Opportunity evaluation: value and confidence thresholds, margin removal and risk notes."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from betai.core.confidence import ConfidenceInsufficient, ConfidenceOk
from betai.core.opportunity import (
    OpportunityInput,
    OpportunityInsufficientData,
    OpportunityNoBet,
    OpportunityRecommend,
    evaluate_opportunity,
)
from betai.core.schemas import ConfidenceFactor
from betai.core.settings import default_settings, merge_settings
from demo import demo_quote


def conf(score: int, weak_key: bool = False) -> ConfidenceOk:
    factors = (
        [ConfidenceFactor(key="MODEL_CALIBRATION", score=40, weight=Decimal("0.1"), note="Not tested yet.")]
        if weak_key
        else []
    )
    return ConfidenceOk(insufficient=False, score=score, factors=factors)


def estimate(market: str = "PLAYER_SHOTS_ON_TARGET", probability: str = "0.28") -> dict[str, Any]:
    return {"market": market, "line": "0.5", "selection": "OVER", "probability": probability}


def make(**over: Any) -> OpportunityInput:
    data: dict[str, Any] = {
        "estimate": estimate(),
        "quote": demo_quote(),
        "comparable_quotes": [],
        "confidence": conf(80),
        "settings": default_settings(),
    }
    data.update(over)
    return OpportunityInput(**data)


def test_recommends_the_brief_example() -> None:
    r = evaluate_opportunity(make())
    assert isinstance(r, OpportunityRecommend)
    assert r.implied_probability == "0.2000"
    assert r.expected_value == "0.4000"
    assert r.margin_adjusted_probability is None
    assert "28 in 100" in r.reasons[0]
    assert "DEMO" in r.risks[0]


def test_computes_margin_adjusted_probability_only_with_a_complete_market() -> None:
    # The default method is SHIN: it takes more of the margin off the longshot than PROPORTIONAL.
    r = evaluate_opportunity(make(complete_market_odds={"odds": ["5.00", "1.18"], "selection_index": 0}))
    assert isinstance(r, OpportunityRecommend)
    assert r.margin_adjusted_probability == "0.1763"


@pytest.mark.parametrize(
    ("method", "expected"),
    [("PROPORTIONAL", "0.1909"), ("SHIN", "0.1763"), ("POWER", "0.1677"), ("ODDS_RATIO", "0.1750")],
)
def test_margin_adjusted_probability_follows_the_devig_setting(method: str, expected: str) -> None:
    settings = merge_settings(default_settings(), {"picks": {"devigMethod": method}})
    r = evaluate_opportunity(
        make(complete_market_odds={"odds": ["5.00", "1.18"], "selection_index": 0}, settings=settings)
    )
    assert isinstance(r, OpportunityRecommend)
    assert r.margin_adjusted_probability == expected


def test_no_bet_when_ev_is_below_the_minimum_even_with_high_confidence() -> None:
    r = evaluate_opportunity(make(estimate=estimate(probability="0.205"), confidence=conf(99)))
    assert isinstance(r, OpportunityNoBet)
    assert "not good enough" in r.reasons[0]


def test_no_bet_when_confidence_is_below_the_minimum() -> None:
    assert evaluate_opportunity(make(confidence=conf(55))).kind == "NO_BET"


def test_insufficient_data_when_confidence_gates_fail_or_the_estimate_is_invalid() -> None:
    gated = evaluate_opportunity(
        make(
            confidence=ConfidenceInsufficient(
                insufficient=True, reasons=["There is no price for this bet right now."]
            )
        )
    )
    assert gated == OpportunityInsufficientData(
        kind="INSUFFICIENT_DATA", reasons=["There is no price for this bet right now."]
    )
    bad = evaluate_opportunity(make(estimate=estimate("PLAYER_SHOTS", "1.5")))
    assert bad.kind == "INSUFFICIENT_DATA"


def test_no_bet_when_the_market_is_suspended_or_switched_off() -> None:
    suspended = evaluate_opportunity(make(quote=demo_quote(market_status="SUSPENDED")))
    assert suspended.kind == "NO_BET"
    s = merge_settings(default_settings(), {"picks": {"markets": ["ANYTIME_GOALSCORER"]}})
    assert evaluate_opportunity(make(settings=s)).kind == "NO_BET"


def test_flags_a_better_price_elsewhere_and_weak_confidence_factors_as_risks() -> None:
    r = evaluate_opportunity(
        make(
            comparable_quotes=[demo_quote(bookmaker="DemoBook Beta", odds="5.40")],
            confidence=conf(80, weak_key=True),
        )
    )
    assert isinstance(r, OpportunityRecommend)
    assert any("DemoBook Beta" in x for x in r.risks)
    assert any(x.startswith("Weak point") for x in r.risks)
