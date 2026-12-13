"""Port of defenderToAttacker.test.ts (poisson helpers, the skill, the registry)."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

from betai.core.decimals import to_places
from betai.core.schemas import Evidence, Probability, Selection  # noqa: F401
from betai.core.strategies import (
    ATTACKING_ROLE_PRIORS,
    DEFENDER_TO_ATTACKER,
    DTA_THRESHOLDS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategySignalResult,
    default_strategy_toggles,
    defender_to_attacker_triggers,
    get_strategy_skill,
    is_in_play_skill,
    over_line_threshold,
    poisson_at_least,
    poisson_pmf,
)
from demo import demo_strategy_input

DEF_HISTORY = {
    "appearances": 60,
    "minutes": 5200,
    "shots": 52,
    "shotsOnTarget": 18,
    "goals": 6,
    "assists": 2,
}


def run(**over: Any) -> StrategyAbstain | StrategySignalResult:
    return DEFENDER_TO_ATTACKER.evaluate(demo_strategy_input(**over))


def signal(**over: Any) -> StrategySignalResult:
    r = run(**over)
    assert isinstance(r, StrategySignalResult), "expected SIGNAL"
    return r


def abstain(**over: Any) -> StrategyAbstain:
    r = run(**over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def test_poisson_known_values() -> None:
    def six(d: Decimal) -> str:
        return format(to_places(d, 6), "f")

    assert six(poisson_pmf("1", 0)) == "0.367879"
    assert six(poisson_at_least("1", 1)) == "0.632121"
    assert six(poisson_at_least("2", 2)) == "0.593994"
    assert poisson_at_least("0", 1) == 0
    assert poisson_at_least("3", 0) == 1
    assert over_line_threshold("0.5") == 1
    assert over_line_threshold("2.5") == 3


def test_triggers_for_a_centre_back_starting_as_striker_and_outputs_valid_estimates() -> None:
    r = signal()
    assert r.signals[0].key == "defender-to-attacker"
    assert [f"{e.market}:{e.line}" for e in r.estimates] == [
        "PLAYER_SHOTS:0.5",
        "PLAYER_SHOTS:1.5",
        "PLAYER_SHOTS:2.5",
        "PLAYER_SHOTS_ON_TARGET:0.5",
        "PLAYER_SHOTS_ON_TARGET:1.5",
        "ANYTIME_GOALSCORER:None",
        "PLAYER_ASSIST:None",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        # round trip through the wire contract validates market, selection and probability
        from betai.core.opportunity import OpportunityEstimate

        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
        assert 0 <= Decimal(e.probability) <= 1
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)


def test_probabilities_are_ordered_sensibly() -> None:
    r = signal()

    def p(market: str, line: str | None) -> Decimal:
        return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)

    assert p("PLAYER_SHOTS", "0.5") > p("PLAYER_SHOTS", "1.5")
    assert p("PLAYER_SHOTS", "1.5") > p("PLAYER_SHOTS", "2.5")
    assert p("PLAYER_SHOTS", "0.5") >= p("PLAYER_SHOTS_ON_TARGET", "0.5")
    assert p("PLAYER_SHOTS_ON_TARGET", "0.5") > p("ANYTIME_GOALSCORER", None)


def test_matches_the_documented_formula_for_shots_over_half() -> None:
    r = signal()
    # attacking minutes 270, weight 270 / 1170; history 7 shots in 270 min = 2.3333 per 90
    w = Decimal(270) / Decimal(1170)
    prior = ATTACKING_ROLE_PRIORS["ST"].shots * DTA_THRESHOLDS.defender_volume_adjustment
    rate = w * (Decimal(7) / Decimal(270) * 90) + (1 - w) * prior
    lam = rate * 80 / 90
    expected = format(to_places(1 - (-lam).exp(), 4), "f")
    assert r.estimates[0].probability == expected


def test_more_expected_minutes_means_higher_probabilities() -> None:
    a = signal(expected_minutes={"minutes": 45, "certainty": "0.8"})
    b = signal(expected_minutes={"minutes": 90, "certainty": "0.8"})
    assert Decimal(b.estimates[0].probability) > Decimal(a.estimates[0].probability)


def test_confirmed_lineup_and_role_position_is_a_fact_tactics_are_inference() -> None:
    r = signal()
    facts = [e for e in r.evidence if e.kind == "FACT"]
    inferences = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(facts) == 1
    assert "official lineup lists" in facts[0].text
    assert facts[0].source == "DEMO lineup feed"
    assert any("not a confirmed fact" in e.text for e in inferences)


def test_confirmed_lineup_but_inferred_role_only_the_selection_is_a_fact() -> None:
    base = demo_strategy_input()
    r = signal(match_role=base.match_role.model_copy(update={"certainty": "INFERRED"}))
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert "is in the official starting lineup" in facts[0].text
    assert "striker" not in facts[0].text
    assert any(e.kind == "INFERENCE" and "shape of the lineup" in e.text for e in r.evidence)


def test_expected_lineup_has_no_fact_about_the_lineup_at_all() -> None:
    base = demo_strategy_input()
    r = signal(
        lineup_status="EXPECTED",
        match_role=base.match_role.model_copy(update={"certainty": "INFERRED"}),
    )
    assert [e for e in r.evidence if e.kind == "FACT"] == []
    assert any(e.kind == "INFERENCE" and "not official yet" in e.text for e in r.evidence)


def test_does_not_trigger_for_a_defender_staying_in_defence_or_a_natural_striker() -> None:
    base = demo_strategy_input()
    assert run(match_role=base.match_role.model_copy(update={"position": "CB"})).kind == "ABSTAIN"
    assert run(player=base.player.model_copy(update={"usual_position": "ST"})).kind == "ABSTAIN"
    assert run(match_role=base.match_role.model_copy(update={"position": "CM"})).kind == "ABSTAIN"
    wing_back = demo_strategy_input(
        player=base.player.model_copy(update={"usual_position": "RWB"}),
        match_role=base.match_role.model_copy(update={"position": "RW"}),
    )
    assert defender_to_attacker_triggers(wing_back) is True


def test_abstains_on_stale_lineup() -> None:
    r = abstain(now="2026-11-29T20:00:00Z")
    assert "lineup information is too old" in " ".join(r.reasons)


def test_abstains_on_stale_or_missing_stats() -> None:
    stale = {"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": "2026-11-01T00:00:00Z"}
    missing = {"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": None}
    assert run(timestamps=stale).kind == "ABSTAIN"
    assert run(timestamps=missing).kind == "ABSTAIN"


def test_abstains_when_minutes_are_too_uncertain_or_too_few() -> None:
    assert run(expected_minutes={"minutes": 80, "certainty": "0.3"}).kind == "ABSTAIN"
    assert run(expected_minutes={"minutes": 20, "certainty": "0.9"}).kind == "ABSTAIN"


def test_abstains_when_the_role_is_uncertain_and_the_lineup_is_not_confirmed() -> None:
    base = demo_strategy_input()
    uncertain = base.match_role.model_copy(update={"certainty": "UNCERTAIN"})
    inferred = base.match_role.model_copy(update={"certainty": "INFERRED"})
    assert run(lineup_status="EXPECTED", match_role=uncertain).kind == "ABSTAIN"
    assert run(lineup_status="UNKNOWN", match_role=inferred).kind == "ABSTAIN"


def test_abstains_on_insufficient_history() -> None:
    r = abstain(
        history={
            "DEFENSIVE": {
                "appearances": 3,
                "minutes": 270,
                "shots": 2,
                "shotsOnTarget": 1,
                "goals": 0,
                "assists": 0,
            }
        }
    )
    assert "Not enough past playing time" in " ".join(r.reasons)


def test_abstains_when_data_is_dated_after_the_decision_time_no_leakage() -> None:
    future = {"lineupAtUtc": "2026-11-29T18:30:00Z", "statsAtUtc": "2026-11-28T06:00:00Z"}
    assert run(timestamps=future).kind == "ABSTAIN"


def test_works_without_any_attacking_history_prior_only() -> None:
    r = signal(history={"DEFENSIVE": DEF_HISTORY})
    weight = next(f for f in r.features if f.key == "model.history_weight")
    assert weight.value == "0.0000"


def test_registry_lists_all_12_skills_and_every_implemented_one_runs() -> None:
    assert len(STRATEGY_REGISTRY) == 12
    assert len({s.key for s in STRATEGY_REGISTRY}) == 12
    implemented = [s for s in STRATEGY_REGISTRY if s.status == "IMPLEMENTED"]
    assert "defender-to-attacker" in [s.key for s in implemented]
    for meta in implemented:
        skill = get_strategy_skill(meta.key)
        assert skill is not None and skill.version == meta.version
    for meta in STRATEGY_REGISTRY:
        assert (meta.status == "IMPLEMENTED") == (get_strategy_skill(meta.key) is not None)
    assert [s.key for s in implemented] == [
        "position-mismatch",
        "defender-to-attacker",
        "advanced-full-back",
        "formation-change",
        "penalty-responsibility",
        "set-piece-responsibility",
        "expected-minutes-mismatch",
        "substitution-tactical-change",
        "opponent-weakness",
        "goalkeeper-change",
        "market-lag",
        "odds-comparison",
    ]
    assert get_strategy_skill("defender-to-attacker") is DEFENDER_TO_ATTACKER
    assert default_strategy_toggles()["defender-to-attacker"] is True
    for s in STRATEGY_REGISTRY:
        skill = get_strategy_skill(s.key)
        if s.status == "IMPLEMENTED":
            assert skill is not None and skill.version == s.version
        else:
            assert skill is None
        assert default_strategy_toggles()[s.key] is (
            s.status == "IMPLEMENTED" and not is_in_play_skill(s.key)
        )
    for s in STRATEGY_REGISTRY:
        assert len(s.plain_description) > 10
        assert re.search("[–—]|--", s.plain_description) is None
        assert len(s.relevant_markets) > 0
