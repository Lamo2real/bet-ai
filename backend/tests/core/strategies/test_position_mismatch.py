"""Tests for the position-mismatch strategy skill (docs/STRATEGY_SKILLS.md, section 1).

All names are FICTIONAL and every record is DEMO data.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

import pytest

from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import POSITIONS, Evidence, Position
from betai.core.strategies import (
    ADVANCED_FULL_BACK,
    DEFENDER_TO_ATTACKER,
    IMPLEMENTED_SKILLS,
    PM_THRESHOLDS,
    POSITION_MISMATCH,
    POSITION_PRIORS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    defender_to_attacker_triggers,
    get_strategy_meta,
    get_strategy_skill,
    position_group_of,
    position_mismatch_triggers,
)
from demo import demo_strategy_input

NOW = "2026-11-29T18:00:00Z"

#: A central midfielder's history, close to the CM prior, with passes and tackles supplied.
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
#: A striker's history, close to the ST prior.
ATT_HISTORY: dict[str, Any] = {
    "appearances": 50,
    "minutes": 4200,
    "shots": 120,
    "shotsOnTarget": 44,
    "goals": 16,
    "assists": 5,
    "passes": 950,
    "tackles": 24,
}
#: A centre-back's history (used for the defender cases).
DEF_HISTORY: dict[str, Any] = {
    "appearances": 50,
    "minutes": 4200,
    "shots": 28,
    "shotsOnTarget": 9,
    "goals": 3,
    "assists": 1,
    "passes": 2550,
    "tackles": 60,
}

ALL_GROUPS = ("GOALKEEPER", "DEFENSIVE", "MIDFIELD", "ATTACKING")


def role(
    position: Position, certainty: str = "CONFIRMED", observed: str = "2026-11-29T17:45:00Z"
) -> dict[str, Any]:
    return {
        "position": position,
        "roleDescription": "Demo role",
        "certainty": certainty,
        "source": "DEMO lineup feed",
        "observedAtUtc": observed,
    }


def player(usual: Position) -> dict[str, Any]:
    return {"id": "pl-demo-7", "name": "Ben Corlow", "team": "Northbridge FC", "usualPosition": usual}


def make(usual: Position = "CM", position: Position = "ST", **over: Any) -> StrategyInput:
    data: dict[str, Any] = {
        "player": player(usual),
        "match_role": role(position),
        "history": {"MIDFIELD": dict(MID_HISTORY)},
    }
    data.update(over)
    return demo_strategy_input(**data)


def run(
    usual: Position = "CM", position: Position = "ST", **over: Any
) -> StrategyAbstain | StrategySignalResult:
    return POSITION_MISMATCH.evaluate(make(usual, position, **over))


def signal(usual: Position = "CM", position: Position = "ST", **over: Any) -> StrategySignalResult:
    r = run(usual, position, **over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(usual: Position = "CM", position: Position = "ST", **over: Any) -> StrategyAbstain:
    r = run(usual, position, **over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def prob(r: StrategySignalResult, market: str, line: str | None, selection: str) -> Decimal:
    found = [e for e in r.estimates if e.market == market and e.line == line and e.selection == selection]
    assert len(found) == 1, f"{market} {line} {selection} not in {r.estimates}"
    return Decimal(found[0].probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    found = [f.value for f in r.features if f.key == key]
    assert len(found) == 1, key
    return found[0]


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


def test_fires_for_a_midfielder_starting_as_striker_with_valid_output() -> None:
    r = signal()
    assert [s.key for s in r.signals] == ["position-mismatch"]
    assert r.signals[0].headline == "Ben Corlow, usually a central midfielder, is set to play as striker."
    assert r.estimates
    for e in r.estimates:
        assert re.fullmatch(r"[01]\.\d{4}", e.probability)
        assert Decimal(0) <= Decimal(e.probability) <= Decimal(1)
        assert e.market in POSITION_MISMATCH.relevant_markets
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "role.usual_group") == "MID"
    assert feature(r, "role.match_group") == "FWD"
    assert feature(r, "role.match_position") == "ST"
    assert feature(r, "role.position_change") is True


def test_trigger_matrix_over_all_position_pairs() -> None:
    """Every (usual, match) pair: same group abstains, the defender-to-attacker case abstains,
    every other group change triggers, and the two skills never both give a signal."""
    history = {g: dict(MID_HISTORY) for g in ALL_GROUPS}
    for usual in POSITIONS:
        for position in POSITIONS:
            inp = make(usual, position, history=history)
            same_group = position_group_of(usual) == position_group_of(position)
            dta_case = position_group_of(usual) == "DEF" and position in ("AM", "SS", "CF", "ST", "LW", "RW")
            afb_case = usual in ("LB", "RB") and position in ("LM", "RM")
            assert defender_to_attacker_triggers(inp) is dta_case
            assert position_mismatch_triggers(inp) is (not same_group and not dta_case and not afb_case), (
                usual,
                position,
            )
            r = POSITION_MISMATCH.evaluate(inp)
            if dta_case:
                assert isinstance(r, StrategyAbstain)
                assert "defender-to-attacker" in r.reasons[0]
            elif afb_case:
                assert isinstance(r, StrategyAbstain)
                assert "advanced-full-back" in r.reasons[0]
            elif same_group:
                assert isinstance(r, StrategyAbstain)
                assert "same group" in r.reasons[0]
            elif isinstance(r, StrategyAbstain):
                # A group change can still move no rate by more than 15%: that is the only other abstain.
                assert len(r.reasons) == 1 and "more than 15%" in r.reasons[0], (usual, position, r)
            # No double firing with defender-to-attacker.
            both = isinstance(r, StrategySignalResult) and isinstance(
                DEFENDER_TO_ATTACKER.evaluate(inp), StrategySignalResult
            )
            assert not both, (usual, position)
            # No double firing with advanced-full-back either.
            both = isinstance(r, StrategySignalResult) and isinstance(
                ADVANCED_FULL_BACK.evaluate(inp), StrategySignalResult
            )
            assert not both, (usual, position)


def test_most_group_changes_produce_a_signal() -> None:
    history = {g: dict(MID_HISTORY) for g in ALL_GROUPS}
    fired = [
        (u, p)
        for u in POSITIONS
        for p in POSITIONS
        if isinstance(POSITION_MISMATCH.evaluate(make(u, p, history=history)), StrategySignalResult)
    ]
    assert ("CM", "ST") in fired and ("ST", "CB") in fired and ("CB", "DM") in fired and ("GK", "ST") in fired
    assert len(fired) > 100


@pytest.mark.parametrize(("usual", "position"), [("CB", "ST"), ("LB", "LW"), ("RWB", "RW"), ("CB", "AM")])
def test_defender_to_attacker_case_is_left_to_that_skill(usual: Position, position: Position) -> None:
    inp = make(usual, position, history={"DEFENSIVE": dict(DEF_HISTORY)})
    assert isinstance(DEFENDER_TO_ATTACKER.evaluate(inp), StrategySignalResult)
    r = POSITION_MISMATCH.evaluate(inp)
    assert isinstance(r, StrategyAbstain)
    assert r.reasons == [
        "A defender playing in attack is the defender-to-attacker skill's case, "
        "so this skill stays out to avoid counting it twice."
    ]


@pytest.mark.parametrize(("usual", "position"), [("LB", "LM"), ("RB", "RM"), ("LB", "RM")])
def test_full_back_in_wide_midfield_is_left_to_advanced_full_back(
    usual: Position, position: Position
) -> None:
    r = POSITION_MISMATCH.evaluate(make(usual, position, history={"DEFENSIVE": dict(DEF_HISTORY)}))
    assert isinstance(r, StrategyAbstain)
    assert r.reasons == [
        "A full-back pushed up into wide midfield is the advanced-full-back skill's case, "
        "so this skill stays out to avoid counting it twice."
    ]


def test_defender_moved_into_midfield_is_this_skills_case() -> None:
    inp = make("CB", "DM", history={"DEFENSIVE": dict(DEF_HISTORY)})
    assert isinstance(DEFENDER_TO_ATTACKER.evaluate(inp), StrategyAbstain)
    assert isinstance(POSITION_MISMATCH.evaluate(inp), StrategySignalResult)


@pytest.mark.parametrize(
    ("usual", "position"), [("CB", "LB"), ("DM", "CM"), ("CM", "AM"), ("LW", "ST"), ("GK", "GK")]
)
def test_change_within_the_same_group_abstains(usual: Position, position: Position) -> None:
    r = abstain(usual, position)
    assert "same group" in r.reasons[0]


# ---------------------------------------------------------------------------
# Direction, thresholds and model
# ---------------------------------------------------------------------------


def test_moving_forward_raises_attacking_numbers_and_lowers_defensive_ones() -> None:
    r = signal("CM", "ST")
    assert Decimal(feature(r, "change.shots")) > 0
    for line in ("0.5", "1.5", "2.5"):
        prob(r, "PLAYER_SHOTS", line, "OVER")
    prob(r, "ANYTIME_GOALSCORER", None, "YES")
    for line in ("29.5", "39.5", "49.5"):
        prob(r, "PLAYER_PASSES", line, "UNDER")
    for line in ("0.5", "1.5", "2.5"):
        prob(r, "PLAYER_TACKLES", line, "UNDER")
    assert not any(e.selection in ("UNDER", "NO") and e.market == "PLAYER_SHOTS" for e in r.estimates)


def test_moving_back_lowers_attacking_numbers_and_raises_defensive_ones() -> None:
    r = signal("ST", "CB", history={"ATTACKING": dict(ATT_HISTORY)})
    for line in ("0.5", "1.5", "2.5"):
        prob(r, "PLAYER_SHOTS", line, "UNDER")
    prob(r, "ANYTIME_GOALSCORER", None, "NO")
    prob(r, "PLAYER_ASSIST", None, "NO")
    for line in ("29.5", "39.5", "49.5"):
        prob(r, "PLAYER_PASSES", line, "OVER")
    for line in ("0.5", "1.5", "2.5"):
        prob(r, "PLAYER_TACKLES", line, "OVER")
    assert not any(e.selection in ("OVER", "YES") and e.market == "PLAYER_SHOTS" for e in r.estimates)


@pytest.mark.parametrize(
    ("usual", "position", "history"),
    [
        ("CM", "ST", {"MIDFIELD": MID_HISTORY}),
        ("ST", "CB", {"ATTACKING": ATT_HISTORY}),
        ("CB", "DM", {"DEFENSIVE": DEF_HISTORY}),
        ("LW", "LM", {"ATTACKING": ATT_HISTORY}),
        ("DM", "CB", {"MIDFIELD": MID_HISTORY}),
    ],
)
def test_only_markets_whose_rate_moves_more_than_15_percent_get_estimates(
    usual: Position, position: Position, history: dict[str, Any]
) -> None:
    r = signal(usual, position, history=history)
    market_of = {
        "shots": "PLAYER_SHOTS",
        "shots_on_target": "PLAYER_SHOTS_ON_TARGET",
        "goals": "ANYTIME_GOALSCORER",
        "assists": "PLAYER_ASSIST",
        "passes": "PLAYER_PASSES",
        "tackles": "PLAYER_TACKLES",
    }
    for name, market in market_of.items():
        change = Decimal(feature(r, f"change.{name}"))
        selections = {e.selection for e in r.estimates if e.market == market}
        yes_no = market in ("ANYTIME_GOALSCORER", "PLAYER_ASSIST")
        if abs(change) > PM_THRESHOLDS.min_rate_change:
            if change > 0:
                assert selections == ({"YES"} if yes_no else {"OVER"}), name
            else:
                assert selections == ({"NO"} if yes_no else {"UNDER"}), name
        else:
            assert selections == set(), name


def test_abstains_when_no_rate_moves_more_than_15_percent() -> None:
    # AM to LW share the ATTACKING role group, so the change is the positional effect only:
    # shots +12%, shots on target +8%, assists -15% (not more than 15%), goals about +14%.
    am_history = {
        "appearances": 50,
        "minutes": 4500,
        "shots": 85,
        "shotsOnTarget": 30,
        "goals": 10,
        "assists": 10,
    }
    r = abstain("AM", "LW", history={"ATTACKING": am_history})
    assert r.reasons == ["The new position does not change any of his estimated numbers by more than 15%."]


def test_new_role_rate_matches_the_documented_formula() -> None:
    # No striker history: weight 0, so rate90 = prior(ST) * clamp(usual90 / prior(CM)).
    r = signal("CM", "ST")
    w0 = Decimal(4200) / Decimal(4200 + 900)
    usual_shots = w0 * (Decimal(45) / Decimal(4200) * 90) + (1 - w0) * POSITION_PRIORS["CM"].shots
    factor = min(max(usual_shots / POSITION_PRIORS["CM"].shots, Decimal("0.5")), Decimal(2))
    expected = POSITION_PRIORS["ST"].shots * factor
    assert feature(r, "model.history_weight") == "0.0000"
    assert feature(r, "model.usual_shots_per90") == f"{usual_shots:.4f}"
    assert feature(r, "model.shots_per90") == f"{expected:.4f}"
    lam = expected * 80 / 90
    assert prob(r, "PLAYER_SHOTS", "0.5", "OVER") == Decimal(f"{1 - (-lam).exp():.4f}")


def test_history_in_the_new_role_group_is_blended_in() -> None:
    few = {"appearances": 3, "minutes": 270, "shots": 15, "shotsOnTarget": 6, "goals": 2, "assists": 0}
    with_history = signal("CM", "ST", history={"MIDFIELD": dict(MID_HISTORY), "ATTACKING": few})
    without = signal("CM", "ST")
    assert feature(with_history, "model.history_weight") == f"{Decimal(270) / Decimal(1170):.4f}"
    assert feature(with_history, "history.match_group_minutes") == Decimal(270)
    # 15 shots in 270 minutes is 5 per 90, far above the prior, so the blend moves up.
    assert Decimal(feature(with_history, "model.shots_per90")) > Decimal(
        feature(without, "model.shots_per90")
    )


def test_passes_and_tackles_need_the_optional_history_fields() -> None:
    history = {k: v for k, v in MID_HISTORY.items() if k not in ("passes", "tackles")}
    r = signal("CM", "ST", history={"MIDFIELD": history})
    assert not any(e.market in ("PLAYER_PASSES", "PLAYER_TACKLES") for e in r.estimates)
    keys = {f.key for f in r.features}
    assert "model.passes_per90" not in keys and "change.tackles" not in keys
    assert "model.shots_per90" in keys


def test_no_passes_or_tackles_estimates_without_any_player_data_for_them() -> None:
    # Usual CM, but no MIDFIELD history at all; the only group lacks passes and tackles.
    history = {k: v for k, v in ATT_HISTORY.items() if k not in ("passes", "tackles")}
    r = signal("CM", "CB", history={"ATTACKING": history})
    assert any(e.market == "PLAYER_SHOTS" for e in r.estimates)
    assert not any(e.market in ("PLAYER_PASSES", "PLAYER_TACKLES") for e in r.estimates)
    keys = {f.key for f in r.features}
    assert not any(k.endswith(("passes_per90", "tackles_per90")) for k in keys)
    assert "change.passes" not in keys and "change.tackles" not in keys


def test_every_estimate_is_strictly_between_0_and_1() -> None:
    cases = [
        signal("CM", "ST"),
        signal("DM", "ST", history={"MIDFIELD": dict(MID_HISTORY)}),
        signal("DM", "ST", expected_minutes={"minutes": 90, "certainty": "0.9"}),
        signal("ST", "CB", history={"ATTACKING": dict(ATT_HISTORY)}),
    ]
    for r in cases:
        for e in r.estimates:
            p = Decimal(e.probability)
            assert Decimal("0.01") <= p <= Decimal("0.99"), e
    capped = prob(cases[0], "PLAYER_PASSES", "49.5", "UNDER")
    assert capped == Decimal("0.9900")


def test_over_lines_fall_and_under_lines_rise() -> None:
    up = signal("CM", "ST")
    assert prob(up, "PLAYER_SHOTS", "0.5", "OVER") > prob(up, "PLAYER_SHOTS", "1.5", "OVER")
    assert prob(up, "PLAYER_SHOTS", "1.5", "OVER") > prob(up, "PLAYER_SHOTS", "2.5", "OVER")
    assert prob(up, "PLAYER_SHOTS", "0.5", "OVER") >= prob(up, "PLAYER_SHOTS_ON_TARGET", "0.5", "OVER")
    down = signal("ST", "CB", history={"ATTACKING": dict(ATT_HISTORY)})
    assert prob(down, "PLAYER_SHOTS", "0.5", "UNDER") < prob(down, "PLAYER_SHOTS", "1.5", "UNDER")
    assert prob(down, "PLAYER_SHOTS", "1.5", "UNDER") < prob(down, "PLAYER_SHOTS", "2.5", "UNDER")
    assert prob(down, "PLAYER_PASSES", "29.5", "OVER") > prob(down, "PLAYER_PASSES", "49.5", "OVER")


def test_more_expected_minutes_raise_over_and_lower_under_probabilities() -> None:
    short = {"minutes": 45, "certainty": "0.8"}
    full = {"minutes": 90, "certainty": "0.8"}
    a, b = signal(expected_minutes=short), signal(expected_minutes=full)
    assert prob(b, "PLAYER_SHOTS", "0.5", "OVER") > prob(a, "PLAYER_SHOTS", "0.5", "OVER")
    assert prob(b, "ANYTIME_GOALSCORER", None, "YES") > prob(a, "ANYTIME_GOALSCORER", None, "YES")
    hist = {"ATTACKING": dict(ATT_HISTORY)}
    c = signal("ST", "CB", history=hist, expected_minutes=short)
    d = signal("ST", "CB", history=hist, expected_minutes=full)
    assert prob(d, "PLAYER_SHOTS", "0.5", "UNDER") < prob(c, "PLAYER_SHOTS", "0.5", "UNDER")


def test_stronger_context_raises_attacking_probabilities_only() -> None:
    base = signal()
    strong = signal(team={"name": "Northbridge FC", "attackIndex": "1.3"})
    assert prob(strong, "PLAYER_SHOTS", "0.5", "OVER") > prob(base, "PLAYER_SHOTS", "0.5", "OVER")
    assert prob(strong, "PLAYER_PASSES", "29.5", "UNDER") == prob(base, "PLAYER_PASSES", "29.5", "UNDER")
    assert feature(strong, "context.multiplier") == "1.3000"


def test_sensitivity_is_exposed_for_the_confidence_engine() -> None:
    r = signal()
    s = Decimal(feature(r, "model.assumption_sensitivity"))
    assert s > 0
    for key in ("minutes.certainty", "role.certainty", "lineup.status", "history.total_appearances"):
        feature(r, key)


def test_is_deterministic() -> None:
    a = run().model_dump(by_alias=True, mode="json")
    b = run().model_dump(by_alias=True, mode="json")
    assert a == b


def test_output_contains_no_floats() -> None:
    def walk(value: Any) -> None:
        assert not isinstance(value, float), value
        if isinstance(value, dict):
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    walk(signal().model_dump(by_alias=True))
    walk(signal("ST", "CB", history={"ATTACKING": dict(ATT_HISTORY)}).model_dump(by_alias=True))


# ---------------------------------------------------------------------------
# Evidence: FACT versus INFERENCE
# ---------------------------------------------------------------------------


def test_confirmed_lineup_and_role_is_a_fact_tactics_are_inference() -> None:
    r = signal()
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert facts[0].text == "The official lineup lists Ben Corlow as striker (ST)."
    assert facts[0].source == "DEMO lineup feed"
    tactics = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(tactics) == 1
    assert "not a confirmed fact" in tactics[0].text
    assert tactics[0].source == "position-mismatch v1.1.0"
    assert "more shots" in tactics[0].text and "fewer" in tactics[0].text
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert stats[0].text.startswith("Ben Corlow usually plays as a central midfielder.")
    assert "in midfield" in stats[0].text
    assert stats[0].source == "player history"
    assert "per 90 minutes in the new role" in stats[1].text


def test_uses_an_before_a_vowel_position_name() -> None:
    r = signal("AM", "LB", history={"ATTACKING": dict(ATT_HISTORY)})
    assert (
        r.signals[0].headline == "Ben Corlow, usually an attacking midfielder, is set to play as left-back."
    )
    assert r.evidence[0].text.startswith("Ben Corlow usually plays as an attacking midfielder.")
    texts = [r.signals[0].headline] + [e.text for e in r.evidence]
    assert not any(" a attacking" in t for t in texts)


def test_inferred_role_in_official_lineup_only_the_selection_is_a_fact() -> None:
    r = signal(match_role=role("ST", "INFERRED"))
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert facts[0].text == "Ben Corlow is in the official starting lineup."
    assert any(e.kind == "INFERENCE" and "shape of the lineup" in e.text for e in r.evidence)


def test_expected_lineup_has_no_fact_at_all() -> None:
    r = signal(lineup_status="EXPECTED")
    assert not any(e.kind == "FACT" for e in r.evidence)
    assert any(e.kind == "INFERENCE" and "not official yet" in e.text for e in r.evidence)


def test_uncertain_role_is_fine_when_the_lineup_is_official() -> None:
    assert isinstance(run(match_role=role("ST", "UNCERTAIN")), StrategySignalResult)


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def test_abstains_on_stale_lineup() -> None:
    old = "2026-11-29T15:30:00Z"  # 150 minutes before NOW
    r = abstain(match_role=role("ST", observed=old), timestamps={"lineupAtUtc": old, "statsAtUtc": NOW})
    assert r.reasons == ["The lineup information is too old (older than 120 minutes)."]


def test_abstains_on_stale_role_even_with_a_fresh_lineup_time() -> None:
    old = "2026-11-29T12:00:00Z"  # 6 hours before NOW
    r = abstain(
        match_role=role("ST", observed=old),
        timestamps={"lineupAtUtc": "2026-11-29T17:50:00Z", "statsAtUtc": NOW},
    )
    assert r.reasons == ["The lineup information is too old (older than 120 minutes)."]


def test_abstains_on_stale_lineup_time_even_with_a_fresh_role() -> None:
    r = abstain(timestamps={"lineupAtUtc": "2026-11-29T12:00:00Z", "statsAtUtc": NOW})
    assert r.reasons == ["The lineup information is too old (older than 120 minutes)."]


def test_lineup_exactly_at_the_limit_is_still_fresh() -> None:
    edge = "2026-11-29T16:00:00Z"  # exactly 120 minutes
    signal(match_role=role("ST", observed=edge), timestamps={"lineupAtUtc": edge, "statsAtUtc": NOW})


def test_abstains_on_stale_stats() -> None:
    r = abstain(timestamps={"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": "2026-11-14T17:00:00Z"})
    assert r.reasons == ["The player statistics are too old (older than 14 days)."]


def test_abstains_on_missing_stats_date() -> None:
    r = abstain(timestamps={"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": None})
    assert r.reasons == ["We have no player statistics with a known date."]


def test_abstains_without_any_lineup() -> None:
    r = abstain(lineup_status="UNKNOWN")
    assert "There is no lineup yet, not even an expected one." in r.reasons


def test_abstains_on_uncertain_role_with_unofficial_lineup() -> None:
    r = abstain(match_role=role("ST", "UNCERTAIN"), lineup_status="EXPECTED")
    assert r.reasons == ["We are unsure about his role and the lineup is not official yet."]


def test_abstains_on_too_little_career_time() -> None:
    short = dict(MID_HISTORY, minutes=400, appearances=5)
    r = abstain(history={"MIDFIELD": short})
    assert r.reasons == ["Not enough past playing time to judge him (400 minutes, we need 450)."]


def test_abstains_when_minutes_are_too_uncertain_or_too_few() -> None:
    r = abstain(expected_minutes={"minutes": 80, "certainty": "0.4"})
    assert r.reasons == ["We are too unsure how long he will play."]
    r = abstain(expected_minutes={"minutes": 20, "certainty": "0.8"})
    assert r.reasons == ["He is expected to play fewer than 30 minutes."]


def test_abstains_on_data_dated_after_the_decision_time() -> None:
    future = {"lineupAtUtc": "2026-11-29T18:30:00Z", "statsAtUtc": "2026-11-28T06:00:00Z"}
    r = abstain(timestamps=future)
    assert (
        r.reasons[0]
        == "Some data is dated after the decision time. We never use information from the future."
    )


def test_abstains_on_future_role_observation() -> None:
    r = abstain(match_role=role("ST", observed="2026-11-29T18:05:00Z"))
    assert "We never use information from the future" in r.reasons[0]


def test_abstains_on_future_dated_optional_input_too() -> None:
    snapshot = {
        "bookmaker": "DemoBook Alpha",
        "market": "PLAYER_SHOTS",
        "line": "0.5",
        "selection": "OVER",
        "odds": "1.80",
        "marketStatus": "OPEN",
        "dataSource": "DEMO",
        "capturedAtUtc": "2026-11-29T18:01:00Z",
    }
    r = abstain(odds_snapshots=[snapshot])
    assert "We never use information from the future" in r.reasons[0]
    snapshot["capturedAtUtc"] = "2026-11-29T17:59:00Z"
    signal(odds_snapshots=[snapshot])


def test_lists_every_failing_reason_at_once() -> None:
    r = abstain(
        lineup_status="UNKNOWN",
        timestamps={"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": None},
        history={"MIDFIELD": dict(MID_HISTORY, minutes=100)},
    )
    # No stats date, no lineup, short history. No minutes history either, but the no-lineup
    # reason already covers that, so it is not repeated.
    assert len(r.reasons) == 3
    assert not any("no past minutes" in reason for reason in r.reasons)


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented_and_on_by_default() -> None:
    meta = get_strategy_meta("position-mismatch")
    assert meta is not None
    assert meta.status == "IMPLEMENTED" and meta.version == "1.1.0"
    assert get_strategy_skill("position-mismatch") is POSITION_MISMATCH
    assert IMPLEMENTED_SKILLS["position-mismatch"] is POSITION_MISMATCH
    assert default_strategy_toggles()["position-mismatch"] is True
    assert list(meta.relevant_markets) == list(POSITION_MISMATCH.relevant_markets)
    assert len(STRATEGY_REGISTRY) == 11


def test_texts_use_no_dashes_as_punctuation() -> None:
    texts = [POSITION_MISMATCH.description, POSITION_MISMATCH.plain_description]
    for r in (signal(), signal("ST", "CB", history={"ATTACKING": dict(ATT_HISTORY)})):
        texts += [s.headline for s in r.signals] + [e.text for e in r.evidence]
    texts += abstain(lineup_status="UNKNOWN").reasons + abstain("CB", "LB").reasons
    for text in texts:
        assert re.search("[–—]|--", text) is None, text
