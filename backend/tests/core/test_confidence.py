"""Confidence score: factor weights, the weighted sum and the gates that stop a pick."""

from __future__ import annotations

from decimal import ROUND_FLOOR, Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.confidence import (
    CONFIDENCE_WEIGHTS,
    ConfidenceInputs,
    ConfidenceInsufficient,
    ConfidenceOk,
    compute_confidence,
)
from betai.core.schemas import ConfidenceFactor

STRONG: dict[str, Any] = {
    "lineupStatus": "CONFIRMED",
    "roleCertainty": "CONFIRMED",
    "oddsAvailable": True,
    "oddsAgeMinutes": 1,
    "lineupAgeMinutes": 10,
    "statsAgeMinutes": 600,
    "statsCompleteness": 1,
    "minutesCertainty": "0.9",
    "sampleSize": 40,
    "modelBrier": "0.18",
    "baselineBrier": "0.2",
    "marketMovement": "0.01",
    "modelSpread": "0.02",
    "sensitivity": "0.1",
}


def run(**over: Any) -> ConfidenceOk | ConfidenceInsufficient:
    return compute_confidence(ConfidenceInputs.model_validate({**STRONG, **over}))


def ok(**over: Any) -> ConfidenceOk:
    r = run(**over)
    assert isinstance(r, ConfidenceOk), "unexpected gate"
    return r


def test_ten_weights_sum_to_exactly_one() -> None:
    assert sum(CONFIDENCE_WEIGHTS.values(), Decimal(0)) == 1
    assert len(CONFIDENCE_WEIGHTS) == 10


def test_strong_inputs_give_high_score_with_ten_valid_factors() -> None:
    r = ok()
    assert 85 <= r.score <= 100
    assert len(r.factors) == 10
    for f in r.factors:
        ConfidenceFactor.model_validate(f.model_dump(by_alias=True))


def test_weaker_evidence_lowers_the_score() -> None:
    weak = ok(lineupStatus="EXPECTED", roleCertainty="UNCERTAIN", minutesCertainty="0.4", modelBrier=None)
    assert weak.score < ok().score


def test_score_equals_weighted_sum_of_factor_scores() -> None:
    r = ok()
    weighted = sum((f.weight * f.score for f in r.factors), Decimal(0))
    # Scores are whole numbers: halves round up
    assert r.score == int((weighted + Decimal("0.5")).to_integral_value(rounding=ROUND_FLOOR))


def test_unvalidated_model_scores_40_and_one_model_scores_50() -> None:
    r = ok(modelBrier=None, modelSpread=None)
    scores = {f.key: f.score for f in r.factors}
    assert scores["MODEL_CALIBRATION"] == 40
    assert scores["MODEL_AGREEMENT"] == 50


def test_gate_no_odds() -> None:
    r = run(oddsAvailable=False)
    assert isinstance(r, ConfidenceInsufficient)
    assert len(r.reasons) == 1
    assert "no price" in r.reasons[0]


def test_gate_stale_or_unknown_age_odds() -> None:
    assert run(oddsAgeMinutes=30).insufficient is True
    assert run(oddsAgeMinutes=None).insufficient is True


def test_gate_lineup_and_role_both_unknown() -> None:
    assert run(lineupStatus="UNKNOWN", roleCertainty="UNKNOWN").insufficient is True
    assert run(lineupStatus="UNKNOWN", roleCertainty="INFERRED").insufficient is False


def test_gate_sample_too_small_and_several_gates_reported_together() -> None:
    r = run(sampleSize=2, oddsAvailable=False)
    assert isinstance(r, ConfidenceInsufficient)
    assert len(r.reasons) == 2


def test_floats_are_rejected_as_inputs() -> None:
    with pytest.raises(ValidationError):
        ConfidenceInputs.model_validate({**STRONG, "minutesCertainty": 0.9})
