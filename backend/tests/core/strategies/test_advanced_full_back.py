"""Tests for the advanced-full-back strategy skill. All data is fictional DEMO data."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

import pytest

from betai.core.decimals import to_places
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    ADVANCED_FULL_BACK,
    ADVANCED_ROLE_PRIORS,
    ADVANCED_ROLE_UPLIFT,
    AFB_THRESHOLDS,
    IMPLEMENTED_SKILLS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    advanced_full_back_triggers,
    advanced_profile,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input, demo_strategy_input_data

OBS = "2026-11-29T17:45:00Z"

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

FORMATION: dict[str, Any] = {
    "formation": "3-5-2",
    "certainty": "CONFIRMED",
    "source": "DEMO lineup feed",
    "observedAtUtc": OBS,
}


def _role(position: str, certainty: str = "CONFIRMED") -> dict[str, Any]:
    return {
        "position": position,
        "roleDescription": "Wide role",
        "certainty": certainty,
        "source": "DEMO lineup feed",
        "observedAtUtc": OBS,
    }


def _instruction(flag: str, certainty: str = "CONFIRMED", observed: str = OBS) -> dict[str, Any]:
    return {
        "flag": flag,
        "description": "Demo tactical note",
        "certainty": certainty,
        "source": "DEMO tactics feed",
        "observedAtUtc": observed,
    }


def afb_data(**over: Any) -> dict[str, Any]:
    """A usual left-back confirmed at left wing-back in an announced 3-5-2."""
    data = demo_strategy_input_data()
    data["player"] = {"id": "pl-demo-1", "name": "Tom Ashby", "team": "Northbridge FC", "usualPosition": "LB"}
    data["matchRole"] = _role("LWB")
    data["history"] = {"DEFENSIVE": dict(FB_HISTORY)}
    data["team"] = {"name": "Northbridge FC", "attackIndex": 1, "formation": dict(FORMATION)}
    data.update(over)
    return data


def make(**over: Any) -> StrategyInput:
    return StrategyInput.model_validate(afb_data(**over))


def run(**over: Any) -> StrategyAbstain | StrategySignalResult:
    return ADVANCED_FULL_BACK.evaluate(make(**over))


def signal(**over: Any) -> StrategySignalResult:
    r = run(**over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(**over: Any) -> StrategyAbstain:
    r = run(**over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def reasons(**over: Any) -> str:
    return " ".join(abstain(**over).reasons)


def prob(r: StrategySignalResult, market: str, line: str | None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def team_with(**over: Any) -> dict[str, Any]:
    team: dict[str, Any] = {"name": "Northbridge FC", "attackIndex": 1, "formation": dict(FORMATION)}
    team.update(over)
    return team


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("usual", "position", "profile"),
    [
        ("LB", "LWB", "WING_BACK"),
        ("RB", "RWB", "WING_BACK"),
        ("LB", "LM", "WIDE_MIDFIELD"),
        ("RB", "RM", "WIDE_MIDFIELD"),
    ],
)
def test_triggers_for_a_full_back_in_an_advanced_position(usual: str, position: str, profile: str) -> None:
    player = {"id": "pl-demo-1", "name": "Tom Ashby", "team": "Northbridge FC", "usualPosition": usual}
    inp = make(player=player, matchRole=_role(position))
    assert advanced_full_back_triggers(inp) is True
    assert advanced_profile(inp) == profile
    r = ADVANCED_FULL_BACK.evaluate(inp)
    assert isinstance(r, StrategySignalResult)
    assert r.signals[0].key == "advanced-full-back"
    assert feature(r, "role.advanced_trigger") == "POSITION"
    assert feature(r, "role.advanced_profile") == profile


@pytest.mark.parametrize(
    ("flag", "profile", "headline"),
    [
        ("OVERLAPPING", "WING_BACK", "push high and wide"),
        ("ONLY_WIDE_PLAYER_ON_SIDE", "WING_BACK", "only wide player on his side"),
        ("INVERTED", "INVERTED", "move inside into midfield"),
    ],
)
def test_triggers_for_a_full_back_at_full_back_with_an_advancing_instruction(
    flag: str, profile: str, headline: str
) -> None:
    r = signal(matchRole=_role("LB"), roleInstructions=[_instruction(flag)])
    assert feature(r, "role.advanced_trigger") == "INSTRUCTION"
    assert feature(r, "role.advanced_profile") == profile
    assert feature(r, "role.position_change") is False
    assert headline in r.signals[0].headline


def test_inverted_instruction_wins_over_the_advanced_position() -> None:
    inp = make(roleInstructions=[_instruction("INVERTED")])
    assert advanced_profile(inp) == "INVERTED"


@pytest.mark.parametrize(
    ("usual", "position"),
    [
        ("LB", "LB"),  # stays a full-back, no instruction
        ("RB", "CB"),  # moves inside to centre-back
        ("LB", "ST"),  # attacking role, that is defender-to-attacker
        ("CB", "LWB"),  # not a usual full-back
        ("LWB", "LWB"),  # usual wing-back, no change
        ("LM", "LM"),
    ],
)
def test_does_not_trigger_outside_the_full_back_cases(usual: str, position: str) -> None:
    player = {"id": "pl-demo-1", "name": "Tom Ashby", "team": "Northbridge FC", "usualPosition": usual}
    inp = make(player=player, matchRole=_role(position))
    assert advanced_full_back_triggers(inp) is False
    r = ADVANCED_FULL_BACK.evaluate(inp)
    assert isinstance(r, StrategyAbstain)
    assert "not a full-back set to play higher up" in r.reasons[0]


def test_an_uncertain_instruction_alone_does_not_trigger() -> None:
    inp = make(matchRole=_role("LB"), roleInstructions=[_instruction("OVERLAPPING", certainty="UNCERTAIN")])
    assert advanced_full_back_triggers(inp) is False


def test_a_stays_back_instruction_alone_does_not_trigger() -> None:
    inp = make(matchRole=_role("RB"), roleInstructions=[_instruction("STAYS_BACK")])
    assert advanced_full_back_triggers(inp) is False


# ---------------------------------------------------------------------------
# Output shape and model
# ---------------------------------------------------------------------------


def test_outputs_valid_estimates_evidence_and_unique_features() -> None:
    r = signal()
    assert [f"{e.market}:{e.line}" for e in r.estimates] == [
        "PLAYER_ASSIST:None",
        "PLAYER_SHOTS:0.5",
        "PLAYER_SHOTS:1.5",
        "PLAYER_PASSES:29.5",
        "PLAYER_PASSES:39.5",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert 0 <= Decimal(e.probability) <= 1
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
        assert e.market in ADVANCED_FULL_BACK.relevant_markets
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
        assert re.search("[–—]|--", ev.text) is None
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "role.advanced_full_back") is True
    assert "model.assists_per90" in keys and "model.passes_per90" in keys
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))


def test_probabilities_are_ordered_sensibly() -> None:
    r = signal()
    assert prob(r, "PLAYER_SHOTS", "0.5") > prob(r, "PLAYER_SHOTS", "1.5")
    assert prob(r, "PLAYER_PASSES", "29.5") > prob(r, "PLAYER_PASSES", "39.5")


def test_matches_the_documented_formula_for_an_assist() -> None:
    r = signal()
    t = AFB_THRESHOLDS
    m = Decimal(5400)
    w = m / (m + t.prior_strength_minutes)
    own = (Decimal(9) / m * 90 + Decimal(60) / m * 90 * t.key_pass_assist_rate) / 2
    rate = (
        w * own * ADVANCED_ROLE_UPLIFT["WING_BACK"].assists
        + (1 - w) * ADVANCED_ROLE_PRIORS["WING_BACK"].assists
    )
    lam = rate * 80 / 90
    assert prob(r, "PLAYER_ASSIST", None) == to_places(1 - (-lam).exp(), 4)
    assert feature(r, "model.history_weight") == format(to_places(w, 4), "f")


def test_more_expected_minutes_means_higher_probabilities() -> None:
    a = signal(expectedMinutes={"minutes": 45, "certainty": "0.8"})
    b = signal(expectedMinutes={"minutes": 90, "certainty": "0.8"})
    probs_b = {(e.market, e.line): Decimal(e.probability) for e in b.estimates}
    for e_a in a.estimates:
        if (e_a.market, e_a.line) in probs_b:
            assert probs_b[(e_a.market, e_a.line)] >= Decimal(e_a.probability)
    assert prob(b, "PLAYER_ASSIST", None) > prob(a, "PLAYER_ASSIST", None)


def test_more_key_passes_means_a_higher_assist_probability() -> None:
    low = signal(history={"DEFENSIVE": {**FB_HISTORY, "keyPasses": 30}})
    high = signal(history={"DEFENSIVE": {**FB_HISTORY, "keyPasses": 120}})
    assert prob(high, "PLAYER_ASSIST", None) > prob(low, "PLAYER_ASSIST", None)


def test_a_wide_midfield_role_means_more_shots_than_a_wing_back_role() -> None:
    wing_back = signal()
    wide_mid = signal(matchRole=_role("LM"))
    assert prob(wide_mid, "PLAYER_SHOTS", "0.5") > prob(wing_back, "PLAYER_SHOTS", "0.5")


def test_an_inverted_role_means_more_passes_and_fewer_crosses() -> None:
    wing_back = signal()
    inverted = signal(roleInstructions=[_instruction("INVERTED")])
    assert prob(inverted, "PLAYER_PASSES", "39.5") > prob(wing_back, "PLAYER_PASSES", "39.5")
    assert Decimal(feature(inverted, "model.passes_per90")) > Decimal(
        feature(wing_back, "model.passes_per90")
    )
    assert Decimal(feature(inverted, "model.crosses_per90")) < Decimal(
        feature(wing_back, "model.crosses_per90")
    )


def test_a_stronger_context_raises_assist_and_shot_probabilities_but_not_passes() -> None:
    base = signal()
    strong = signal(team=team_with(attackIndex="1.3"))
    assert prob(strong, "PLAYER_ASSIST", None) > prob(base, "PLAYER_ASSIST", None)
    assert prob(strong, "PLAYER_SHOTS", "0.5") > prob(base, "PLAYER_SHOTS", "0.5")
    assert prob(strong, "PLAYER_PASSES", "39.5") == prob(base, "PLAYER_PASSES", "39.5")


def test_pass_estimates_never_claim_certainty() -> None:
    # A ball-playing full-back (80 passes per 90) set to invert would saturate a plain Poisson
    # model to "1.0000" on every line. Lines outside the trusted band are left out instead.
    busy = {**FB_HISTORY, "passes": 4800}
    r = signal(
        history={"DEFENSIVE": busy},
        roleInstructions=[_instruction("INVERTED")],
        expectedMinutes={"minutes": 90, "certainty": "0.9"},
    )
    band_min, band_max = AFB_THRESHOLDS.pass_band_min, AFB_THRESHOLDS.pass_band_max
    for e in r.estimates:
        assert Decimal(e.probability) <= AFB_THRESHOLDS.max_estimate_probability
        if e.market == "PLAYER_PASSES":
            assert band_min <= Decimal(e.probability) <= band_max
    assert all(e.market != "PLAYER_PASSES" for e in r.estimates)


def test_without_pass_numbers_there_are_no_pass_estimates() -> None:
    history = {k: v for k, v in FB_HISTORY.items() if k != "passes"}
    r = signal(history={"DEFENSIVE": history})
    assert all(e.market != "PLAYER_PASSES" for e in r.estimates)
    assert all(f.key != "model.passes_per90" for f in r.features)


def test_is_deterministic() -> None:
    a = signal(roleInstructions=[_instruction("OVERLAPPING")])
    b = signal(roleInstructions=[_instruction("OVERLAPPING")])
    assert a.model_dump() == b.model_dump()


def test_no_float_in_the_output() -> None:
    r = signal()

    def walk(value: Any) -> None:
        assert not isinstance(value, float)
        if isinstance(value, dict):
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    walk(r.model_dump())
    for e in r.estimates:
        assert isinstance(e.probability, str)


def test_floats_in_the_input_are_rejected() -> None:
    with pytest.raises(ValueError):
        make(expectedMinutes={"minutes": 80.0, "certainty": 0.8})


# ---------------------------------------------------------------------------
# FACT versus INFERENCE
# ---------------------------------------------------------------------------


def test_confirmed_lineup_role_and_formation_are_facts_tactics_are_inference() -> None:
    r = signal()
    facts = [e.text for e in r.evidence if e.kind == "FACT"]
    assert any("official lineup lists Tom Ashby as left wing-back (LWB)" in t for t in facts)
    assert any("announced in a 3-5-2 formation" in t for t in facts)
    assert any(e.kind == "INFERENCE" and "not a confirmed fact" in e.text for e in r.evidence)
    assert {e.source for e in r.evidence if e.kind == "FACT"} == {"DEMO lineup feed"}


def test_inferred_formation_and_instruction_are_inference_not_fact() -> None:
    formation = {**FORMATION, "certainty": "INFERRED"}
    r = signal(
        team=team_with(formation=formation),
        roleInstructions=[_instruction("OVERLAPPING", certainty="INFERRED")],
    )
    facts = [e.text for e in r.evidence if e.kind == "FACT"]
    assert not any("formation" in t or "3-5-2" in t for t in facts)
    assert not any("push high and wide" in t for t in facts)
    inferences = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert any("3-5-2" in e.text and "not been announced" in e.text for e in inferences)
    assert any("push high and wide" in e.text and e.source == "DEMO tactics feed" for e in inferences)


def test_confirmed_instruction_is_a_fact() -> None:
    r = signal(matchRole=_role("LB"), roleInstructions=[_instruction("OVERLAPPING")])
    assert any(e.kind == "FACT" and "push high and wide" in e.text for e in r.evidence)


def test_expected_lineup_has_no_lineup_fact() -> None:
    r = signal(lineupStatus="EXPECTED", matchRole=_role("LWB", certainty="INFERRED"))
    assert not any(e.kind == "FACT" and "lineup" in e.text for e in r.evidence)
    assert any(e.kind == "INFERENCE" and "not official yet" in e.text for e in r.evidence)


def test_confirmed_lineup_with_inferred_role_only_the_selection_is_a_fact() -> None:
    r = signal(matchRole=_role("LWB", certainty="INFERRED"))
    lineup_facts = [e.text for e in r.evidence if e.kind == "FACT" and "lineup" in e.text]
    assert lineup_facts == ["Tom Ashby is in the official starting lineup."]
    assert any(e.kind == "INFERENCE" and "shape of the lineup" in e.text for e in r.evidence)


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def test_abstains_when_the_formation_is_unknown() -> None:
    assert "do not know the team's formation" in reasons(team={"name": "Northbridge FC"})
    uncertain = {**FORMATION, "certainty": "UNCERTAIN"}
    assert "do not know the team's formation" in reasons(team=team_with(formation=uncertain))


def test_abstains_when_the_role_is_uncertain_and_the_lineup_is_not_confirmed() -> None:
    assert "unsure about his role" in reasons(lineupStatus="EXPECTED", matchRole=_role("LWB", "UNCERTAIN"))


def test_uncertain_role_is_fine_when_the_lineup_is_official() -> None:
    assert run(matchRole=_role("LWB", "UNCERTAIN")).kind == "SIGNAL"


def test_abstains_when_there_is_no_lineup() -> None:
    assert "no lineup yet" in reasons(lineupStatus="UNKNOWN", matchRole=_role("LWB", "INFERRED"))


def test_abstains_without_cross_and_key_pass_data() -> None:
    no_crosses = {k: v for k, v in FB_HISTORY.items() if k != "crosses"}
    no_key_passes = {k: v for k, v in FB_HISTORY.items() if k != "keyPasses"}
    assert "cross and key pass" in reasons(history={"DEFENSIVE": no_crosses})
    assert "cross and key pass" in reasons(history={"DEFENSIVE": no_key_passes})
    # Partial data: one group with minutes has no numbers.
    mid = {"appearances": 5, "minutes": 400, "shots": 3, "shotsOnTarget": 1, "goals": 0, "assists": 1}
    assert "cross and key pass" in reasons(history={"DEFENSIVE": FB_HISTORY, "MIDFIELD": mid})


def test_abstains_on_stale_lineup() -> None:
    assert "lineup information is too old" in reasons(now="2026-11-29T20:00:00Z")


def test_abstains_on_a_stale_role_even_with_a_fresh_lineup_time() -> None:
    old_role = {**_role("LWB"), "observedAtUtc": "2026-11-29T12:00:00Z"}
    fresh = {"lineupAtUtc": OBS, "statsAtUtc": OBS}
    text = reasons(matchRole=old_role, timestamps=fresh)
    assert "role in this match is too old" in text
    assert "lineup information is too old" not in text


def test_abstains_on_stale_formation() -> None:
    old = {**FORMATION, "observedAtUtc": "2026-11-29T15:00:00Z"}
    assert "formation information is too old" in reasons(team=team_with(formation=old))


def test_abstains_on_a_stale_instruction() -> None:
    old = _instruction("OVERLAPPING", observed="2026-11-29T12:00:00Z")
    assert "tactical instruction for him is too old" in reasons(roleInstructions=[old])


def test_abstains_on_stale_or_missing_stats() -> None:
    stale = {"lineupAtUtc": OBS, "statsAtUtc": "2026-11-01T00:00:00Z"}
    missing = {"lineupAtUtc": OBS, "statsAtUtc": None}
    assert "statistics are too old" in reasons(timestamps=stale)
    assert "no player statistics" in reasons(timestamps=missing)


def test_abstains_when_minutes_are_too_uncertain_or_too_few() -> None:
    assert "too unsure how long" in reasons(expectedMinutes={"minutes": 80, "certainty": "0.3"})
    assert "fewer than 30 minutes" in reasons(expectedMinutes={"minutes": 20, "certainty": "0.9"})


def test_abstains_on_insufficient_history() -> None:
    short = {**FB_HISTORY, "appearances": 4, "minutes": 300}
    assert "Not enough past playing time" in reasons(history={"DEFENSIVE": short})


def test_abstains_when_told_to_stay_back() -> None:
    r = reasons(roleInstructions=[_instruction("STAYS_BACK")])
    assert "stay back and defend" in r


@pytest.mark.parametrize(
    "over",
    [
        {"timestamps": {"lineupAtUtc": "2026-11-29T18:30:00Z", "statsAtUtc": "2026-11-28T06:00:00Z"}},
        {"matchRole": {**_role("LWB"), "observedAtUtc": "2026-11-29T18:05:00Z"}},
        {"team": team_with(formation={**FORMATION, "observedAtUtc": "2026-11-29T18:01:00Z"})},
        {"roleInstructions": [_instruction("OVERLAPPING", observed="2026-11-29T18:10:00Z")]},
        {
            "oddsSnapshots": [
                {
                    "bookmaker": "DemoBook Alpha",
                    "market": "PLAYER_ASSIST",
                    "selection": "YES",
                    "odds": "6.00",
                    "marketStatus": "OPEN",
                    "dataSource": "DEMO",
                    "capturedAtUtc": "2026-11-29T19:00:00Z",
                }
            ]
        },
    ],
)
def test_abstains_on_future_dated_data_no_leakage(over: dict[str, Any]) -> None:
    assert "dated after the decision time" in reasons(**over)


def test_now_is_the_decision_time_used() -> None:
    assert make().now == NOW


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented_and_on_by_default() -> None:
    meta = get_strategy_meta("advanced-full-back")
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == "1.0.0" == ADVANCED_FULL_BACK.version
    assert list(meta.relevant_markets) == list(ADVANCED_FULL_BACK.relevant_markets)
    assert get_strategy_skill("advanced-full-back") is ADVANCED_FULL_BACK
    assert IMPLEMENTED_SKILLS["advanced-full-back"] is ADVANCED_FULL_BACK
    assert default_strategy_toggles()["advanced-full-back"] is True
    assert len(STRATEGY_REGISTRY) == 11
    assert re.search("[–—]|--", ADVANCED_FULL_BACK.plain_description) is None


def test_does_not_trigger_on_the_defender_to_attacker_demo_input() -> None:
    assert ADVANCED_FULL_BACK.evaluate(demo_strategy_input()).kind == "ABSTAIN"
