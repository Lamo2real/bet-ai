"""Settings: safe defaults, deep merge with validation, section reset and risky change warnings."""

from __future__ import annotations

import json
import re

import pytest
from pydantic import ValidationError

from betai.core.schemas import MARKET_TYPES, Settings
from betai.core.settings import (
    DEFAULT_SETTINGS,
    SAFE_LIMIT_WARNINGS,
    default_settings,
    merge_settings,
    reset_section,
    settings_warnings,
)
from betai.core.strategies import STRATEGY_REGISTRY, is_in_play_skill


def wire(s: Settings) -> dict[str, object]:
    return s.model_dump(by_alias=True, mode="json")


def test_defaults_are_valid_and_safe() -> None:
    s = Settings.model_validate(wire(DEFAULT_SETTINGS))
    assert s.money.mode == "PAPER"
    assert s.money.currency == "EUR"
    # Quarter Kelly by default (research report, "Kelly, then cut it"), capped at 1% of the bankroll.
    assert s.money.stake.method == "FRACTIONAL_KELLY"
    assert s.money.stake.kelly_fraction == "0.25"
    assert s.money.stake.fixed_amount == "5.00"
    assert s.money.stake.round_to is None
    assert wire(s)["money"]["limits"] == {  # type: ignore[index]
        "maxStakePerBet": "10.00",
        "maxStakePercentOfBankroll": "1.00",
        "maxOpenExposure": "50.00",
        "maxDailyLoss": "25.00",
        "maxBetsPerDay": 5,
    }
    assert s.money.global_stop is False
    assert s.picks.min_confidence == 60
    assert s.picks.min_expected_value == "0.05"
    assert s.picks.max_odds_movement == "0.03"
    assert s.picks.max_recommendation_age_minutes == 30
    assert s.picks.markets == list(MARKET_TYPES)
    assert s.alerts.in_app is True
    assert wire(s)["appearance"] == {
        "background": "STRIPES",
        "backgroundDim": 30,
        "glass": "FULL",
        "timeZone": "Europe/Stockholm",
        "textScale": 100,
        "motion": "SYSTEM",
        "oddsFormat": "DECIMAL",
    }
    assert len(s.picks.strategies) == len(STRATEGY_REGISTRY)
    assert s.picks.strategies["defender-to-attacker"] is True
    for meta in STRATEGY_REGISTRY:
        assert s.picks.strategies[meta.key] is (
            meta.status == "IMPLEMENTED" and not is_in_play_skill(meta.key)
        )
    assert settings_warnings(s) == []


def test_default_settings_is_immutable() -> None:
    with pytest.raises(ValidationError):
        DEFAULT_SETTINGS.money.limits.max_bets_per_day = 99  # type: ignore[misc]
    with pytest.raises(ValidationError):
        DEFAULT_SETTINGS.money = DEFAULT_SETTINGS.money  # type: ignore[misc]


def test_merge_settings_deep_merges_and_validates() -> None:
    s = merge_settings(
        default_settings(),
        {"money": {"limits": {"maxStakePerBet": "20.00"}}, "appearance": {"glass": "LITE"}},
    )
    assert s.money.limits.max_stake_per_bet == "20.00"
    assert s.money.limits.max_daily_loss == "25.00"
    assert s.appearance.glass == "LITE"


def test_merge_settings_replaces_arrays_instead_of_merging_them() -> None:
    s = merge_settings(default_settings(), {"picks": {"markets": ["PLAYER_SHOTS"]}})
    assert s.picks.markets == ["PLAYER_SHOTS"]


def test_merge_settings_rejects_invalid_results_and_does_not_change_the_input() -> None:
    current = default_settings()
    with pytest.raises(ValidationError):
        merge_settings(current, {"picks": {"minConfidence": 500}})
    with pytest.raises(ValidationError):
        merge_settings(current, {"money": {"mode": "YOLO"}})
    assert current.picks.min_confidence == 60


def test_merge_settings_ignores_prototype_pollution_keys() -> None:
    patch = json.loads('{"__proto__": {"polluted": true}}')
    s = merge_settings(default_settings(), patch)
    assert not hasattr(s, "polluted")
    assert "polluted" not in wire(s)
    assert Settings.model_validate(wire(s))


def test_reset_section_restores_one_section_only() -> None:
    changed = merge_settings(
        default_settings(), {"picks": {"minConfidence": 90}, "appearance": {"glass": "OFF"}}
    )
    r = reset_section(changed, "picks")
    assert r.picks.min_confidence == 60
    assert r.appearance.glass == "OFF"


def test_resetting_money_never_turns_stop_betting_off() -> None:
    stopped = merge_settings(
        default_settings(),
        {"money": {"globalStop": True, "limits": {"maxStakePerBet": "99.00"}}},
    )
    r = reset_section(stopped, "money")
    assert r.money.global_stop is True
    assert r.money.limits.max_stake_per_bet == "10.00"


def test_warns_on_risky_changes() -> None:
    current = default_settings()
    nxt = merge_settings(current, {"money": {"limits": {"maxStakePerBet": "75.00"}, "mode": "LIVE"}})
    paths = [w["path"] for w in settings_warnings(nxt, current)]
    assert "money.limits.maxStakePerBet" in paths
    assert "money.mode" in paths
    boundary = merge_settings(current, {"money": {"limits": {"maxStakePerBet": "50.00"}}})
    assert settings_warnings(boundary, current) == []


def test_warns_when_stop_betting_is_switched_off() -> None:
    stopped = merge_settings(default_settings(), {"money": {"globalStop": True}})
    resumed = merge_settings(stopped, {"money": {"globalStop": False}})
    assert [w["path"] for w in settings_warnings(resumed, stopped)] == ["money.globalStop"]


def test_every_warning_has_a_path_and_a_plain_message_without_dashes() -> None:
    risky = merge_settings(
        default_settings(),
        {
            "money": {
                "mode": "LIVE",
                "limits": {
                    "maxStakePerBet": "60",
                    "maxOpenExposure": "300",
                    "maxDailyLoss": "200",
                    "maxBetsPerDay": 30,
                },
            }
        },
    )
    for w in SAFE_LIMIT_WARNINGS:
        assert w.path
        assert re.search("[–—]|--", w.message(risky)) is None


def test_stored_settings_from_before_the_staking_update_keep_their_method() -> None:
    """A stored row has no roundTo or maxStakePercentOfBankroll: it still parses, the stake method
    it was saved with is kept, and only the new fields take their defaults."""
    old = wire(DEFAULT_SETTINGS)
    money = old["money"]
    assert isinstance(money, dict)
    money["stake"] = {
        "method": "FIXED",
        "fixedAmount": "5.00",
        "percentOfBankroll": "1.00",
        "kellyFraction": "0.25",
    }
    money["limits"] = {
        "maxStakePerBet": "10.00",
        "maxOpenExposure": "50.00",
        "maxDailyLoss": "25.00",
        "maxBetsPerDay": 5,
    }
    s = Settings.model_validate(old)
    assert s.money.stake.method == "FIXED"
    assert s.money.stake.round_to is None
    assert s.money.limits.max_stake_percent_of_bankroll == "1.00"


def test_staking_fields_are_validated() -> None:
    bad_values: list[dict[str, object]] = [
        {"limits": {"maxStakePercentOfBankroll": "0"}},
        {"limits": {"maxStakePercentOfBankroll": "101"}},
        {"stake": {"roundTo": "0"}},
        {"stake": {"roundTo": "-1"}},
        {"stake": {"roundTo": "abc"}},
    ]
    for bad in bad_values:
        with pytest.raises(ValidationError):
            merge_settings(DEFAULT_SETTINGS, {"money": bad})
    ok = merge_settings(DEFAULT_SETTINGS, {"money": {"stake": {"roundTo": "5.00"}}})
    assert ok.money.stake.round_to == "5.00"
    back = merge_settings(ok, {"money": {"stake": {"roundTo": None}}})
    assert back.money.stake.round_to is None


def test_warns_when_the_per_bet_bankroll_cap_goes_above_5_percent() -> None:
    risky = merge_settings(DEFAULT_SETTINGS, {"money": {"limits": {"maxStakePercentOfBankroll": "6"}}})
    warnings = settings_warnings(risky, DEFAULT_SETTINGS)
    assert [w["path"] for w in warnings] == ["money.limits.maxStakePercentOfBankroll"]
    assert "6%" in warnings[0]["message"]
    fine = merge_settings(DEFAULT_SETTINGS, {"money": {"limits": {"maxStakePercentOfBankroll": "5"}}})
    assert settings_warnings(fine, DEFAULT_SETTINGS) == []


def test_devig_method_defaults_to_shin_and_accepts_every_method() -> None:
    assert default_settings().picks.devig_method == "SHIN"
    for method in ("PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO"):
        merged = merge_settings(default_settings(), {"picks": {"devigMethod": method}})
        assert merged.picks.devig_method == method


def test_devig_method_rejects_unknown_methods() -> None:
    with pytest.raises(ValidationError):
        merge_settings(default_settings(), {"picks": {"devigMethod": "MAGIC"}})


def test_settings_stored_before_devig_method_existed_get_the_default() -> None:
    wire = default_settings().model_dump(by_alias=True, mode="json")
    del wire["picks"]["devigMethod"]
    assert Settings.model_validate(wire).picks.devig_method == "SHIN"
