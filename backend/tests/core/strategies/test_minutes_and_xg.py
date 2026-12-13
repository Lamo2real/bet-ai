"""Tests for the minutes mixture (core/strategies/minutes.py) and the npxG goal model.

Covers defender-to-attacker, position-mismatch and advanced-full-back, which read both.
All names are FICTIONAL and every record is DEMO data.
"""

from __future__ import annotations

from decimal import Decimal, localcontext
from typing import Any

import pytest

from betai.core.decimals import CTX, fmt4
from betai.core.strategies import (
    ADVANCED_FULL_BACK,
    ATTACKING_ROLE_PRIORS,
    DEFENDER_TO_ATTACKER,
    DTA_THRESHOLDS,
    POSITION_MISMATCH,
    MatchMinutes,
    MinutesComponent,
    MinutesDistribution,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    build_minutes_distribution,
    expected_start_minutes,
    mean_minutes,
    poisson_at_least,
    prob_at_least_mixture,
    recent_match_minutes,
)
from demo import NOW, demo_strategy_input, demo_strategy_input_data

OBS = "2026-11-29T17:45:00Z"


def record(day: int, minutes: int, started: bool = True, observed_day: int | None = None) -> dict[str, Any]:
    """One past match in November 2026 (kick-off 15:00 UTC, stats the next morning)."""
    obs_day = day + 1 if observed_day is None else observed_day
    return {
        "fixtureId": f"fx-demo-past-{day}",
        "kickoffUtc": f"2026-11-{day:02d}T15:00:00Z",
        "started": started,
        "minutes": minutes,
        "source": "DEMO stats feed",
        "observedAtUtc": f"2026-11-{obs_day:02d}T06:00:00Z",
    }


#: Six starts: four full matches, two taken off at 60 and 70 minutes.
STARTS = [record(1, 90), record(5, 90), record(9, 60), record(13, 90), record(17, 70), record(21, 90)]
#: Expected minutes equal to the average of STARTS (81.7, as the engine derives them without a
#: provider estimate), so the history shape is used as it is.
FROM_HISTORY = {"minutes": "81.7", "certainty": "0.8"}


def inp(**over: Any) -> StrategyInput:
    return demo_strategy_input(**over)


def dist_of(**over: Any) -> MinutesDistribution:
    d = build_minutes_distribution(inp(**over))
    assert d is not None
    return d


def dta(**over: Any) -> StrategyAbstain | StrategySignalResult:
    return DEFENDER_TO_ATTACKER.evaluate(inp(**over))


def dta_signal(**over: Any) -> StrategySignalResult:
    r = dta(**over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def has_feature(r: StrategySignalResult, key: str) -> bool:
    return any(f.key == key for f in r.features)


def prob(r: StrategySignalResult, market: str, line: str | None = None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


# ---------------------------------------------------------------------------
# The minutes mixture
# ---------------------------------------------------------------------------


def test_no_history_with_a_lineup_is_one_point_at_the_expected_minutes() -> None:
    d = dist_of()
    assert d.source == "POINT"
    assert d.components == (MinutesComponent(Decimal(80), Decimal(1)),)


def test_no_history_and_no_lineup_gives_no_distribution() -> None:
    assert build_minutes_distribution(inp(lineup_status="UNKNOWN")) is None


def test_confirmed_starter_uses_full_match_share_and_typical_substitution_minute() -> None:
    d = dist_of(minutes_history=STARTS, expected_minutes=FROM_HISTORY)
    assert d.source == "HISTORY"
    assert d.start_chance == 1
    assert d.typical_sub_minute == Decimal("65.0")
    minutes = [c.minutes for c in d.components]
    weights = [c.weight for c in d.components]
    assert minutes == [Decimal(90), Decimal("65.0")]
    with localcontext(CTX):
        assert d.full_match_share == Decimal(4) / 6
        assert weights == [Decimal(4) / 6, Decimal(2) / 6]
        assert sum(weights) == 1
    assert d.matches == 6


def test_provider_minutes_anchor_the_start_part() -> None:
    """A provider estimate far below his history (back from injury on a minutes limit) sets the
    level; the history only gives the shape. Mean, features and probabilities all use about 45."""
    limit = {"minutes": "45", "certainty": "0.8"}
    d = dist_of(minutes_history=STARTS, expected_minutes=limit)
    assert [c.minutes for c in d.components] == [Decimal("49.6"), Decimal("35.8")]
    assert abs(mean_minutes(d) - 45) < Decimal("0.1")
    usual = dta_signal(minutes_history=STARTS, expected_minutes=FROM_HISTORY)
    limited = dta_signal(minutes_history=STARTS, expected_minutes=limit)
    assert feature(limited, "minutes.expected") == Decimal(45)
    assert feature(limited, "minutes.distribution") == "49.6@0.6667|35.8@0.3333"
    assert prob(limited, "ANYTIME_GOALSCORER") < prob(usual, "ANYTIME_GOALSCORER")
    assert prob(limited, "PLAYER_SHOTS", "0.5") < prob(usual, "PLAYER_SHOTS", "0.5")


def test_provider_minutes_above_the_history_are_capped_at_90() -> None:
    d = dist_of(minutes_history=STARTS, expected_minutes={"minutes": "90", "certainty": "0.8"})
    assert [c.minutes for c in d.components] == [Decimal(90), Decimal("71.6")]


def test_expected_lineup_adds_a_bench_part_without_the_did_not_play_case() -> None:
    history = [*STARTS, record(25, 20, started=False), record(27, 0, started=False)]
    d = dist_of(minutes_history=history, lineup_status="EXPECTED")
    assert d.start_chance == Decimal("0.85")
    # Bench part (0.15): came on once in two bench matches for 20 minutes, unused once. The unused
    # case (0.075) is left out (player bets are void then) and the rest is scaled back up to 1.
    assert d.did_not_play_share == Decimal("0.075")
    by_minutes = {c.minutes: c.weight for c in d.components}
    assert Decimal(0) not in by_minutes
    with localcontext(CTX):
        assert by_minutes[Decimal("20.0")] == Decimal("0.075") / Decimal("0.925")
        assert sum(by_minutes.values()) == 1


def test_an_unused_substitute_keeps_the_zero_minutes_case() -> None:
    team = {
        "name": "Northbridge FC",
        "attackIndex": 1,
        "lineup": {
            "status": "CONFIRMED",
            "starterIds": ["pl-demo-2"],
            "substituteIds": ["pl-demo-1"],
            "source": "DEMO lineup feed",
            "observedAtUtc": OBS,
        },
    }
    d = dist_of(minutes_history=[*STARTS, record(25, 0, started=False)], team=team)
    assert d.components == (MinutesComponent(Decimal(0), Decimal(1)),)
    assert d.did_not_play_share == 0
    assert prob_at_least_mixture(Decimal(3), d, 1) == 0


def test_official_bench_means_no_start() -> None:
    team = {
        "name": "Northbridge FC",
        "attackIndex": 1,
        "lineup": {
            "status": "CONFIRMED",
            "starterIds": ["pl-demo-2"],
            "substituteIds": ["pl-demo-1"],
            "source": "DEMO lineup feed",
            "observedAtUtc": OBS,
        },
    }
    d = dist_of(minutes_history=[*STARTS, record(25, 30, started=False)], team=team)
    assert d.start_chance == 0
    assert d.components == (MinutesComponent(Decimal("30.0"), Decimal(1)),)


def test_too_few_starts_keep_the_expected_minutes_for_the_start_part() -> None:
    d = dist_of(minutes_history=[record(1, 60), record(5, 90)])
    assert d.source == "HISTORY"
    assert d.full_match_share is None
    assert d.components == (MinutesComponent(Decimal(80), Decimal(1)),)


def test_future_and_late_records_are_ignored() -> None:
    later = record(29, 90)  # kicks off 2026-11-29T15:00Z, observed the next day: after NOW
    late_obs = record(28, 10, observed_day=30)
    recent = recent_match_minutes([MatchMinutes.model_validate(r) for r in [*STARTS, later, late_obs]], NOW)
    assert [r.fixture_id for r in recent][0] == "fx-demo-past-21"
    assert len(recent) == 6


def test_duplicate_fixtures_keep_the_latest_observation() -> None:
    old = record(21, 45, observed_day=22)
    new = record(21, 90, observed_day=23)
    recent = recent_match_minutes([MatchMinutes.model_validate(r) for r in (old, new)], NOW)
    assert len(recent) == 1 and recent[0].minutes == 90


def test_expected_start_minutes_is_the_average_of_recent_starts() -> None:
    records = [MatchMinutes.model_validate(r) for r in [*STARTS, record(25, 15, started=False)]]
    assert expected_start_minutes(records, NOW) == Decimal("81.7")
    assert expected_start_minutes([], NOW) is None


def test_mixture_probability_is_the_weighted_sum() -> None:
    d = dist_of(minutes_history=STARTS)
    rate = Decimal("2.0")
    with localcontext(CTX):
        expected = sum(
            (c.weight * poisson_at_least(rate * c.minutes / 90, 1) for c in d.components), Decimal(0)
        )
    assert prob_at_least_mixture(rate, d, 1) == expected


def test_mixture_is_below_the_probability_at_the_average_minutes() -> None:
    """Jensen: P(X >= 1) is concave in minutes, so the mixture is lower than the point at the mean."""
    d = dist_of(minutes_history=STARTS)
    rate = Decimal("2.0")
    at_mean = poisson_at_least(rate * mean_minutes(d) / 90, 1)
    assert prob_at_least_mixture(rate, d, 1) < at_mean


# ---------------------------------------------------------------------------
# Defender-to-attacker
# ---------------------------------------------------------------------------


def test_dta_without_history_keeps_the_point_numbers() -> None:
    r = dta_signal()
    assert feature(r, "minutes.source") == "POINT"
    assert feature(r, "minutes.distribution") == "80@1.0000"
    assert feature(r, "model.goal_model") == "SHOTS_X_CONVERSION"
    assert prob(r, "ANYTIME_GOALSCORER") == Decimal("0.1894")


def test_dta_uses_the_minutes_mixture_from_history() -> None:
    # Same mean minutes as the point (about 81.7), but spread out: the goal chance goes down.
    point = dta_signal(expected_minutes={"minutes": "81.6667", "certainty": "0.8"})
    mixed = dta_signal(minutes_history=STARTS, expected_minutes=FROM_HISTORY)
    assert feature(mixed, "minutes.source") == "HISTORY"
    assert feature(mixed, "minutes.distribution") == "90@0.6667|65@0.3333"
    assert prob(mixed, "ANYTIME_GOALSCORER") < prob(point, "ANYTIME_GOALSCORER")
    texts = [e.text for e in mixed.evidence]
    assert any("played the full match in 67% of his starts" in t for t in texts)
    assert any(e.kind == "INFERENCE" and "We average the chances" in e.text for e in mixed.evidence)


def test_dta_abstains_without_minutes_history_and_lineup() -> None:
    r = dta(lineup_status="UNKNOWN")
    assert isinstance(r, StrategyAbstain)
    # The no-lineup reason already explains it; the minutes reason is not added on top.
    assert r.reasons == ["There is no lineup yet, not even an expected one."]


def _with_npxg(attacking_npxg: str | None, defensive_npxg: str | None = None) -> dict[str, Any]:
    data = demo_strategy_input_data()["history"]
    if attacking_npxg is not None:
        data["ATTACKING"].update({"npxg": attacking_npxg, "xg": attacking_npxg})
    if defensive_npxg is not None:
        data["DEFENSIVE"].update({"npxg": defensive_npxg, "xg": defensive_npxg})
    return dict(data)


def test_dta_goal_model_uses_npxg_when_present() -> None:
    r = dta_signal(history=_with_npxg("1.5"))
    t = DTA_THRESHOLDS
    prior = ATTACKING_ROLE_PRIORS["ST"]
    prior_goals = (
        prior.shots * t.defender_volume_adjustment * prior.conversion * t.defender_conversion_adjustment
    )
    w = Decimal(270) / (270 + t.prior_strength_minutes)
    npxg90 = w * (Decimal("1.5") / 270 * 90) + (1 - w) * prior_goals
    expected = 1 - (-(npxg90 * Decimal(80) / 90)).exp()
    assert feature(r, "model.goal_model") == "NPXG"
    assert feature(r, "model.npxg_per90") == fmt4(npxg90)
    assert prob(r, "ANYTIME_GOALSCORER") == Decimal(fmt4(expected))


def test_dta_npxg_evidence_separates_fact_from_inference() -> None:
    r = dta_signal(history=_with_npxg("1.5"))
    facts = [e for e in r.evidence if e.kind == "FACT" and "npxG" in e.text]
    inferences = [e for e in r.evidence if e.kind == "INFERENCE" and "Expected goals" in e.text]
    assert len(facts) == 1 and "1.5 non-penalty expected goals" in facts[0].text
    assert len(inferences) == 1 and "not a fact" in inferences[0].text


def test_dta_higher_npxg_means_a_higher_goal_chance() -> None:
    low = dta_signal(history=_with_npxg("0.5"))
    high = dta_signal(history=_with_npxg("2.5"))
    assert prob(high, "ANYTIME_GOALSCORER") > prob(low, "ANYTIME_GOALSCORER")
    # Shots are not affected by npxG.
    assert prob(high, "PLAYER_SHOTS", "0.5") == prob(low, "PLAYER_SHOTS", "0.5")


def test_dta_npxg_only_in_defence_keeps_the_shots_path() -> None:
    r = dta_signal(history=_with_npxg(None, defensive_npxg="2.0"))
    assert feature(r, "model.goal_model") == "SHOTS_X_CONVERSION"
    assert not has_feature(r, "model.npxg_per90")


def test_float_npxg_is_rejected() -> None:
    history = demo_strategy_input_data()["history"]
    history["ATTACKING"]["npxg"] = 1.5
    with pytest.raises(ValueError):
        inp(history=history)


# ---------------------------------------------------------------------------
# Position mismatch
# ---------------------------------------------------------------------------

MID_HISTORY: dict[str, Any] = {
    "appearances": 50,
    "minutes": 4200,
    "shots": 45,
    "shotsOnTarget": 15,
    "goals": 4,
    "assists": 5,
    "passes": 2300,
    "tackles": 85,
}


def pm(**over: Any) -> StrategySignalResult:
    data: dict[str, Any] = {
        "player": {"id": "pl-demo-7", "name": "Ben Corlow", "team": "Northbridge FC", "usualPosition": "CM"},
        "history": {"MIDFIELD": dict(MID_HISTORY)},
    }
    data.update(over)
    r = POSITION_MISMATCH.evaluate(inp(**data))
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def test_pm_goal_model_switches_to_npxg() -> None:
    plain = pm()
    xg = pm(history={"MIDFIELD": dict(MID_HISTORY, npxg="2.8", xg="3.1")})
    assert feature(plain, "model.goal_model") == "SHOTS_X_CONVERSION"
    assert feature(xg, "model.goal_model") == "NPXG"
    assert any(e.kind == "FACT" and "npxG" in e.text for e in xg.evidence)
    # A low npxG history lowers the goal chance against a high one.
    low = pm(history={"MIDFIELD": dict(MID_HISTORY, npxg="1.0")})
    high = pm(history={"MIDFIELD": dict(MID_HISTORY, npxg="6.0")})
    assert prob(high, "ANYTIME_GOALSCORER") > prob(low, "ANYTIME_GOALSCORER")


def test_pm_new_group_without_npxg_keeps_the_shots_path() -> None:
    att = {"appearances": 5, "minutes": 400, "shots": 10, "shotsOnTarget": 4, "goals": 1, "assists": 0}
    r = pm(history={"MIDFIELD": dict(MID_HISTORY, npxg="2.8"), "ATTACKING": att})
    assert feature(r, "model.goal_model") == "SHOTS_X_CONVERSION"


def test_pm_uses_the_minutes_mixture() -> None:
    point = pm(expected_minutes={"minutes": "81.6667", "certainty": "0.8"})
    mixed = pm(minutes_history=STARTS, expected_minutes=FROM_HISTORY)
    assert feature(mixed, "minutes.distribution") == "90@0.6667|65@0.3333"
    assert prob(mixed, "PLAYER_SHOTS", "0.5") < prob(point, "PLAYER_SHOTS", "0.5")


# ---------------------------------------------------------------------------
# Advanced full-back
# ---------------------------------------------------------------------------

FB_HISTORY: dict[str, Any] = {
    "appearances": 60,
    "minutes": 5400,
    "shots": 36,
    "shotsOnTarget": 12,
    "goals": 2,
    "assists": 9,
    "passes": 2700,
    "tackles": 120,
    "crosses": 240,
    "keyPasses": 60,
}


def afb(**over: Any) -> StrategyAbstain | StrategySignalResult:
    data: dict[str, Any] = {
        "player": {"id": "pl-demo-1", "name": "Tom Ashby", "team": "Northbridge FC", "usualPosition": "LB"},
        "match_role": {
            "position": "LWB",
            "roleDescription": "Wide role",
            "certainty": "CONFIRMED",
            "source": "DEMO lineup feed",
            "observedAtUtc": OBS,
        },
        "history": {"DEFENSIVE": dict(FB_HISTORY)},
        "team": {
            "name": "Northbridge FC",
            "attackIndex": 1,
            "formation": {
                "formation": "3-5-2",
                "certainty": "CONFIRMED",
                "source": "DEMO lineup feed",
                "observedAtUtc": OBS,
            },
        },
    }
    data.update(over)
    return ADVANCED_FULL_BACK.evaluate(inp(**data))


def test_afb_uses_the_minutes_mixture() -> None:
    point = afb(expected_minutes={"minutes": "81.6667", "certainty": "0.8"})
    mixed = afb(minutes_history=STARTS, expected_minutes=FROM_HISTORY)
    assert isinstance(point, StrategySignalResult) and isinstance(mixed, StrategySignalResult)
    assert feature(mixed, "minutes.source") == "HISTORY"
    assert prob(mixed, "PLAYER_ASSIST") < prob(point, "PLAYER_ASSIST")
    assert any(e.source.startswith("advanced-full-back v1.1.0") for e in mixed.evidence)


def test_afb_abstains_without_minutes_history_and_lineup() -> None:
    r = afb(lineup_status="UNKNOWN")
    assert isinstance(r, StrategyAbstain)
    assert r.reasons == ["There is no lineup yet, not even an expected one."]
