"""Value gates: required EV by skill floor and odds band, edge over the fair price, longest odds.

The pick decision (``evaluate_opportunity``) and the ACCEPT BET re-check (``check_risk``) must agree,
so most cases run both.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.confidence import ConfidenceOk
from betai.core.odds import expected_value
from betai.core.opportunity import (
    OpportunityInput,
    OpportunityNoBet,
    OpportunityRecommend,
    evaluate_opportunity,
)
from betai.core.risk import RiskFail, RiskInput, RiskOk, check_risk
from betai.core.schemas import Settings
from betai.core.settings import default_settings, merge_settings, settings_warnings
from betai.core.strategies.registry import IMPLEMENTED_SKILLS, STRATEGY_REGISTRY
from betai.core.strategies.types import MODEL_DERIVED_EV_FLOOR
from betai.core.value_gates import odds_band, required_value, strategy_ev_floor
from demo import NOW, demo_quote, eur

MODEL_DERIVED = {
    "defender-to-attacker",
    "position-mismatch",
    "advanced-full-back",
    "expected-minutes-mismatch",
    "formation-change",
    "penalty-responsibility",
    "set-piece-responsibility",
    "opponent-weakness",
    "substitution-tactical-change",
}


def settings(**picks: Any) -> Settings:
    return merge_settings(default_settings(), {"picks": picks})


def opp(
    probability: str,
    odds: str,
    s: Settings | None = None,
    *,
    strategy_key: str | None = None,
    complete: list[str] | None = None,
) -> OpportunityRecommend | OpportunityNoBet:
    r = evaluate_opportunity(
        OpportunityInput(
            estimate={
                "market": "PLAYER_SHOTS_ON_TARGET",
                "line": "0.5",
                "selection": "OVER",
                "probability": probability,
            },
            quote=demo_quote(odds=odds),
            comparable_quotes=[],
            complete_market_odds={"odds": complete, "selection_index": 0} if complete else None,
            confidence=ConfidenceOk(insufficient=False, score=80, factors=[]),
            settings=s or default_settings(),
            strategy_key=strategy_key,
        )
    )
    assert isinstance(r, OpportunityRecommend | OpportunityNoBet)
    return r


def risk(
    probability: str,
    odds: str,
    s: Settings | None = None,
    *,
    strategy_key: str | None = None,
    fair: str | None = None,
    band_odds: str | None = None,
) -> RiskOk | RiskFail:
    return check_risk(
        RiskInput.model_validate(
            {
                "settings": s or default_settings(),
                "stake": eur("5.00"),
                # 1% of EUR 1,000 is EUR 10.00: the bankroll cap stays out of these tests.
                "bankroll": eur("1000.00"),
                "openExposure": eur("0.00"),
                "todaysLoss": eur("0.00"),
                "betsToday": 0,
                "confidence": 80,
                "expectedValue": expected_value(probability, odds),
                "recommendationCreatedAt": "2026-11-29T17:50:00Z",
                "now": NOW,
                "bookmaker": "DemoBook Alpha",
                "competition": "Demo Premier League",
                "market": "PLAYER_SHOTS_ON_TARGET",
                "odds": odds,
                "estimatedProbability": probability,
                "fairProbability": fair,
                "strategyKey": strategy_key,
                "bandOdds": band_odds,
            }
        )
    )


def risk_code(r: RiskOk | RiskFail) -> str:
    return "OK" if isinstance(r, RiskOk) else r.code


# --- settings ---------------------------------------------------------------------------------


def test_defaults() -> None:
    p = default_settings().picks
    assert p.min_edge_over_fair == "0.02"
    assert p.max_odds is None
    b = p.odds_bands
    assert (b.short_up_to, b.mid_up_to) == ("3.00", "6.00")
    assert (b.short_multiplier, b.mid_multiplier, b.long_multiplier) == ("1.00", "1.50", "2.00")


def test_settings_stored_before_the_gates_get_the_defaults() -> None:
    wire = default_settings().model_dump(by_alias=True, mode="json")
    for key in ("minEdgeOverFair", "oddsBands", "maxOdds"):
        del wire["picks"][key]
    assert Settings.model_validate(wire).picks == default_settings().picks


@pytest.mark.parametrize(
    "patch",
    [
        {"minEdgeOverFair": "-0.01"},
        {"minEdgeOverFair": "0.6"},
        {"maxOdds": "1.00"},
        {"maxOdds": "1001"},
        {"oddsBands": {"midMultiplier": "0.5"}},
        {"oddsBands": {"longMultiplier": "11"}},
        {"oddsBands": {"shortUpTo": "6.00", "midUpTo": "6.00"}},
        {"oddsBands": {"shortUpTo": "5.00", "midUpTo": "4.00"}},
        {"oddsBands": {"extra": "1"}},
    ],
)
def test_rejects_bad_values(patch: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        settings(**patch)


def test_warns_about_a_tiny_edge_over_fair() -> None:
    current = default_settings()
    warnings = settings_warnings(settings(minEdgeOverFair="0.005"), current)
    assert [w["path"] for w in warnings] == ["picks.minEdgeOverFair"]


# --- skill floors -----------------------------------------------------------------------------


def test_model_derived_skills_have_the_floor_and_market_skills_none() -> None:
    for key, skill in IMPLEMENTED_SKILLS.items():
        expected = MODEL_DERIVED_EV_FLOOR if key in MODEL_DERIVED else "0"
        assert skill.min_expected_value_floor == expected, key
    for meta in STRATEGY_REGISTRY:
        skill = IMPLEMENTED_SKILLS.get(meta.key)
        assert meta.min_expected_value_floor == (skill.min_expected_value_floor if skill else "0")
    assert IMPLEMENTED_SKILLS["odds-comparison"].min_expected_value_floor == "0"
    assert IMPLEMENTED_SKILLS["market-lag"].min_expected_value_floor == "0"


def test_unknown_or_missing_skill_has_no_floor() -> None:
    assert strategy_ev_floor(None) == 0
    assert strategy_ev_floor("not-a-skill") == 0


# --- required value -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("odds", "band", "required"),
    [
        ("1.50", "SHORT", "0.05"),
        ("3.00", "SHORT", "0.05"),
        ("3.01", "MID", "0.075"),
        ("6.00", "MID", "0.075"),
        ("6.01", "LONG", "0.10"),
    ],
)
def test_bands_are_inclusive_at_the_top(odds: str, band: str, required: str) -> None:
    picks = default_settings().picks
    assert odds_band(picks, odds).name == band
    assert required_value(picks, odds, None).required == Decimal(required)


def test_floor_then_band() -> None:
    picks = settings(minExpectedValue="0.02").picks
    req = required_value(picks, "8.00", "formation-change")
    assert (req.setting, req.floor, req.base, req.required) == (
        Decimal("0.02"),
        Decimal("0.05"),
        Decimal("0.05"),
        Decimal("0.10"),
    )
    # A higher setting wins over the floor.
    assert required_value(
        settings(minExpectedValue="0.08").picks, "2.00", "formation-change"
    ).required == Decimal("0.08")


def test_negative_minimum_is_not_scaled_down() -> None:
    picks = settings(minExpectedValue="-0.05").picks
    assert required_value(picks, "10.00", None).required == Decimal("-0.05")
    # A model skill still needs its floor.
    assert required_value(picks, "10.00", "defender-to-attacker").required == Decimal("0.10")


# --- the pick and ACCEPT BET agree --------------------------------------------------------------


@pytest.mark.parametrize(
    ("probability", "odds", "strategy_key", "picks", "kind", "code"),
    [
        # Short odds, plain minimum.
        ("0.5250", "2.00", None, {}, "RECOMMEND", "OK"),
        ("0.5240", "2.00", None, {}, "NO_BET", "LOW_VALUE"),
        # Mid band: 5% x 1.5 = 7.5%.
        ("0.2150", "5.00", None, {}, "RECOMMEND", "OK"),
        ("0.2140", "5.00", None, {}, "NO_BET", "LOW_VALUE_FOR_ODDS"),
        # Long band: 5% x 2 = 10%.
        ("0.1375", "8.00", None, {}, "RECOMMEND", "OK"),
        ("0.1370", "8.00", None, {}, "NO_BET", "LOW_VALUE_FOR_ODDS"),
        # Model skill floor 5% above a 2% setting.
        ("0.5250", "2.00", "position-mismatch", {"minExpectedValue": "0.02"}, "RECOMMEND", "OK"),
        (
            "0.5200",
            "2.00",
            "position-mismatch",
            {"minExpectedValue": "0.02"},
            "NO_BET",
            "LOW_VALUE_FOR_STRATEGY",
        ),
        ("0.5200", "2.00", "market-lag", {"minExpectedValue": "0.02"}, "RECOMMEND", "OK"),
        # Odds cap.
        ("0.3000", "5.00", None, {"maxOdds": "4.00"}, "NO_BET", "ODDS_TOO_LONG"),
        ("0.3000", "5.00", None, {"maxOdds": "5.00"}, "RECOMMEND", "OK"),
        # Flat bands switch the odds band gate off.
        (
            "0.2100",
            "5.00",
            None,
            {"oddsBands": {"midMultiplier": "1.00", "longMultiplier": "1.00"}},
            "RECOMMEND",
            "OK",
        ),
    ],
)
def test_pick_and_accept_agree(
    probability: str, odds: str, strategy_key: str | None, picks: dict[str, Any], kind: str, code: str
) -> None:
    s = settings(**picks)
    assert opp(probability, odds, s, strategy_key=strategy_key).kind == kind
    assert risk_code(risk(probability, odds, s, strategy_key=strategy_key)) == code


def test_edge_over_fair_in_both() -> None:
    # Fair probability of "3.00" against "1.50" with proportional removal: 1/3.
    s = settings(devigMethod="PROPORTIONAL")
    complete = ["3.00", "1.50"]
    fair = "0.3333"
    small = opp("0.3500", "5.00", s, complete=complete)
    assert isinstance(small, OpportunityNoBet)
    assert "fair price" in small.reasons[0]
    assert "33.3%" in small.reasons[0] and "2 points" in small.reasons[0]
    assert risk_code(risk("0.3500", "5.00", s, fair=fair)) == "SMALL_EDGE_OVER_FAIR"

    assert opp("0.3540", "5.00", s, complete=complete).kind == "RECOMMEND"
    assert risk_code(risk("0.3540", "5.00", s, fair=fair)) == "OK"

    # Without a fair probability the gate is off.
    assert opp("0.3500", "5.00", s).kind == "RECOMMEND"
    assert risk_code(risk("0.3500", "5.00", s)) == "OK"


def test_fair_above_ours_is_no_bet_not_a_risk_note() -> None:
    s = settings(devigMethod="PROPORTIONAL", minExpectedValue="-0.5", minEdgeOverFair="0")
    r = opp("0.3000", "5.00", s, complete=["3.00", "1.50"])
    assert isinstance(r, OpportunityNoBet)
    ok = opp("0.3400", "5.00", s, complete=["3.00", "1.50"])
    assert isinstance(ok, OpportunityRecommend)
    assert not any("fair market price" in x for x in ok.risks)


def test_reasons_are_plain_and_explain_the_bar() -> None:
    s = settings(minExpectedValue="0.02")
    r = opp("0.2100", "5.00", s, strategy_key="defender-to-attacker")
    assert isinstance(r, OpportunityNoBet)
    text = r.reasons[0]
    assert "needs at least 7.5%" in text
    assert "own model of the player, not from the prices" in text
    assert "above 3.00" in text and "1.5 times" in text
    for bad in ("—", "–", " -- "):
        assert bad not in text
    fail = risk("0.2100", "5.00", s, strategy_key="defender-to-attacker")
    assert isinstance(fail, RiskFail)
    assert fail.message == text


def test_value_just_under_the_bar_never_prints_as_equal() -> None:
    r = opp("0.1374", "8.00")
    assert isinstance(r, OpportunityNoBet)
    assert "We expect 9.9%" in r.reasons[0]


def test_odds_cap_reason() -> None:
    r = opp("0.3000", "5.00", settings(maxOdds="4.50"))
    assert isinstance(r, OpportunityNoBet)
    assert r.reasons[0].startswith("The odds of 5.00 are longer than your limit of 4.50.")


def test_older_risk_callers_skip_the_gates_that_need_new_inputs() -> None:
    inp = RiskInput.model_validate(
        {
            "settings": settings(maxOdds="2.00").model_dump(by_alias=True),
            "stake": eur("5.00"),
            "bankroll": eur("1000.00"),
            "openExposure": eur("0.00"),
            "todaysLoss": eur("0.00"),
            "betsToday": 0,
            "confidence": 80,
            "expectedValue": "0.0600",
            "recommendationCreatedAt": "2026-11-29T17:50:00Z",
            "now": NOW,
            "bookmaker": "DemoBook Alpha",
            "competition": "Demo Premier League",
            "market": "PLAYER_SHOTS_ON_TARGET",
        }
    )
    assert check_risk(inp) == RiskOk(ok=True)


def test_a_better_price_at_accept_never_moves_the_bet_into_a_stricter_band() -> None:
    """Tip at 3.00 (short band, needs 2%), price up to 3.10 (mid band, would need 3%)."""
    s = settings(minExpectedValue="0.02")
    assert risk_code(risk("0.3400", "3.00", s)) == "OK"  # EV 2%
    # The engine at 3.10 alone would ask for the mid band: EV 5.4% is above 3%, so lower p.
    assert risk_code(risk("0.3300", "3.10", s)) == "LOW_VALUE_FOR_ODDS"  # EV 2.3%, needs 3%
    # ACCEPT BET passes the lower of the tip's price and the accepted price as the band odds.
    assert risk_code(risk("0.3300", "3.10", s, band_odds="3.00")) == "OK"
    # The odds cap still applies to the price the bet is placed at.
    capped = settings(minExpectedValue="0.02", maxOdds="3.05")
    assert risk_code(risk("0.3300", "3.10", capped, band_odds="3.00")) == "ODDS_TOO_LONG"


def test_band_odds_name_the_band_in_the_reason() -> None:
    s = settings(minExpectedValue="0.02", oddsBands={"midMultiplier": "5"})
    fail = risk("0.3300", "3.10", s, band_odds="3.05")
    assert isinstance(fail, RiskFail) and fail.code == "LOW_VALUE_FOR_ODDS"
    assert "Odds of 3.05 are above 3.00" in fail.message
