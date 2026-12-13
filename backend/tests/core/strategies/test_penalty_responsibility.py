"""penalty-responsibility skill: triggers, abstain reasons, FACT versus INFERENCE, model, leakage.

All clubs, players and sources are fictional DEMO data.
"""

from __future__ import annotations

import copy
import re
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.decimals import to_places
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    DEFENDER_TO_ATTACKER,
    IMPLEMENTED_SKILLS,
    PENALTY_RESPONSIBILITY,
    PR_THRESHOLDS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input, demo_strategy_input_data

PLAYER = "pl-demo-2"
USUAL = "pl-demo-9"
OTHER = "pl-demo-3"
SOURCE = "DEMO set-piece feed"
STATS_AT = "2026-11-28T06:00:00Z"
WINDOW = {
    "windowMatches": 76,
    "windowStartUtc": "2024-08-01T00:00:00Z",
    "windowEndUtc": "2026-11-22T17:00:00Z",
}


def _taker(pid: str, name: str, taken: int, scored: int | None, last: str | None) -> dict[str, Any]:
    return {
        "kind": "PENALTY",
        "playerId": pid,
        "playerName": name,
        "taken": taken,
        "scored": scored,
        "lastTakenAtUtc": last,
        **WINDOW,
        "source": SOURCE,
        "observedAtUtc": STATS_AT,
    }


def base_data() -> dict[str, Any]:
    data = demo_strategy_input_data()
    data["player"] = {"id": PLAYER, "name": "Jonah Pell", "team": "Northbridge FC", "usualPosition": "CM"}
    data["matchRole"] = {
        "position": "CM",
        "roleDescription": "Central midfielder",
        "certainty": "CONFIRMED",
        "source": "DEMO lineup feed",
        "observedAtUtc": "2026-11-29T17:45:00Z",
    }
    data["history"] = {
        "MIDFIELD": {
            "appearances": 50,
            "minutes": 4000,
            "shots": 80,
            "shotsOnTarget": 30,
            "goals": 8,
            "assists": 6,
        }
    }
    data["team"] = {
        "name": "Northbridge FC",
        "attackIndex": 1,
        "lineup": {
            "status": "CONFIRMED",
            "starterIds": [PLAYER, OTHER, "pl-demo-4", "pl-demo-5"],
            "substituteIds": ["pl-demo-20"],
            "source": "DEMO lineup feed",
            "publishedAtUtc": "2026-11-29T17:40:00Z",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
        "setPieceTakers": [
            _taker(USUAL, "Rory Venn", 6, 5, "2026-11-22T15:00:00Z"),
            _taker(PLAYER, "Jonah Pell", 2, 2, "2026-10-04T15:00:00Z"),
            _taker(OTHER, "Leo Marsh", 1, 1, "2026-09-10T15:00:00Z"),
        ],
        "setPieceVolume": {
            "matches": 76,
            "minutes": 6840,
            "penaltiesWon": 12,
            "cornersWon": 380,
            "freeKicksWon": 150,
            "windowStartUtc": WINDOW["windowStartUtc"],
            "windowEndUtc": WINDOW["windowEndUtc"],
            "source": SOURCE,
            "observedAtUtc": STATS_AT,
        },
    }
    return data


def make(mutate: Any = None) -> StrategyInput:
    data = base_data()
    if mutate is not None:
        mutate(data)
    return StrategyInput.model_validate(data)


def run(mutate: Any = None) -> StrategyAbstain | StrategySignalResult:
    return PENALTY_RESPONSIBILITY.evaluate(make(mutate))


def signal(mutate: Any = None) -> StrategySignalResult:
    r = run(mutate)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(mutate: Any = None) -> StrategyAbstain:
    r = run(mutate)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def reasons(mutate: Any = None) -> str:
    return " ".join(abstain(mutate).reasons)


def prob(r: StrategySignalResult, market: str, line: str | None = None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def set_order(certainty: str, ids: list[str] | None = None) -> Any:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceOrders"] = [
            {
                "kind": "PENALTY",
                "playerIds": ids if ids is not None else [USUAL, PLAYER, OTHER],
                "certainty": certainty,
                "source": "DEMO club news",
                "observedAtUtc": STATS_AT,
            }
        ]

    return m


def expected_lineup(
    status: str | None, certainty: str = "CONFIRMED", at: str = "2026-11-29T10:00:00Z"
) -> Any:
    def m(d: dict[str, Any]) -> None:
        d["team"]["lineup"]["status"] = "EXPECTED"
        if status is not None:
            d["team"]["availability"] = [
                {
                    "playerId": USUAL,
                    "status": status,
                    "certainty": certainty,
                    "source": "DEMO injury news",
                    "observedAtUtc": at,
                }
            ]

    return m


# ---------------------------------------------------------------------------
# Signal, output shape, FACT versus INFERENCE
# ---------------------------------------------------------------------------


def test_fires_when_the_usual_taker_is_missing_and_he_is_next_in_history() -> None:
    r = signal()
    assert r.signals[0].key == "penalty-responsibility"
    assert "Rory Venn usually takes the penalties" in r.signals[0].headline
    assert [f"{e.market}:{e.line}" for e in r.estimates] == [
        "ANYTIME_GOALSCORER:None",
        "PLAYER_SHOTS_ON_TARGET:0.5",
        "PLAYER_SHOTS_ON_TARGET:1.5",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert Decimal(0) <= Decimal(e.probability) <= Decimal(1)
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "setpiece.penalty_taker_change") is True
    assert feature(r, "setpiece.penalty_order_basis") == "HISTORY"
    assert feature(r, "setpiece.usual_penalty_taker") == USUAL
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))


def test_history_based_taker_is_inference_and_missing_usual_taker_is_fact() -> None:
    r = signal()
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert [e.text for e in facts] == [
        "Rory Venn is not in the official matchday squad.",
        "Jonah Pell is in the official starting lineup.",
    ]
    assert all(e.source == "DEMO lineup feed" for e in facts)
    assert not any("taker list" in e.text for e in facts)
    inference = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inference) == 1
    assert "not a confirmed fact" in inference[0].text
    assert inference[0].source == "penalty-responsibility v1.1.0"
    assert any(e.kind == "STATISTIC" and e.source == SOURCE for e in r.evidence)


def test_confirmed_taker_list_is_a_fact_with_the_club_source() -> None:
    r = signal(set_order("CONFIRMED"))
    fact = [e for e in r.evidence if e.kind == "FACT" and "taker list" in e.text]
    assert len(fact) == 1
    assert fact[0].source == "DEMO club news"
    assert feature(r, "setpiece.penalty_order_basis") == "CONFIRMED_ORDER"
    assert feature(r, "setpiece.penalty_take_share") == "0.9000"


def test_inferred_taker_list_is_inference_never_fact() -> None:
    r = signal(set_order("INFERRED"))
    assert not any(e.kind == "FACT" and "taker list" in e.text for e in r.evidence)
    inf = [e for e in r.evidence if e.kind == "INFERENCE" and "taker list" in e.text]
    assert len(inf) == 1
    assert "has not confirmed" in inf[0].text
    assert feature(r, "setpiece.penalty_order_basis") == "INFERRED_ORDER"


def test_expected_lineup_is_inference_and_confirmed_injury_news_is_fact() -> None:
    r = signal(expected_lineup("INJURED"))
    assert feature(r, "setpiece.usual_penalty_taker_absence") == "AVAILABILITY"
    assert any(e.kind == "FACT" and "reported injured" in e.text for e in r.evidence)
    assert any(e.kind == "INFERENCE" and "expected lineup" in e.text for e in r.evidence)
    assert not any(e.kind == "FACT" and "official" in e.text for e in r.evidence)


def test_inferred_suspension_news_is_inference() -> None:
    r = signal(expected_lineup("SUSPENDED", certainty="INFERRED"))
    assert not any(e.kind == "FACT" and "suspended" in e.text for e in r.evidence)
    assert any(e.kind == "INFERENCE" and "suspended" in e.text for e in r.evidence)


# ---------------------------------------------------------------------------
# Model
# ---------------------------------------------------------------------------


def test_matches_the_documented_formula() -> None:
    r = signal()
    t = PR_THRESHOLDS
    pens90 = (Decimal(12) + t.prior_penalties_per90 * 10) / (Decimal(6840) / 90 + 10)
    conversion = (Decimal(2) + t.prior_conversion * 10) / (Decimal(2) + 10)
    share = Decimal(3) / Decimal(5)  # (2 + 1) / (3 penalties by starters + 2 candidates)
    open90 = Decimal(8 - 2) / 4000 * 90
    exposure = Decimal(80) / 90
    lam = open90 * exposure + pens90 * exposure * share * conversion
    assert prob(r, "ANYTIME_GOALSCORER") == to_places(1 - (-lam).exp(), 4)
    assert feature(r, "setpiece.penalty_take_share") == "0.6000"
    assert feature(r, "model.penalty_conversion") == "0.8000"


def test_shots_on_target_formula_takes_out_saved_penalties_too() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"][1].update(taken=4, scored=2)

    r = signal(m)
    t = PR_THRESHOLDS
    pens90 = (Decimal(12) + t.prior_penalties_per90 * 10) / (Decimal(6840) / 90 + 10)
    share = Decimal(5) / Decimal(7)  # (4 + 1) / (5 penalties by starters + 2 candidates)
    exposure = Decimal(80) / 90
    # 2 scored and 2 saved: about 4 * 0.92 of his shots on target were penalties.
    open_sot90 = (Decimal(30) - Decimal(4) * t.penalty_on_target_rate) / 4000 * 90
    lam = open_sot90 * exposure + pens90 * exposure * share * t.penalty_on_target_rate
    assert prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5") == to_places(1 - (-lam).exp(), 4)


def test_zero_count_taker_rows_do_not_change_the_take_share() -> None:
    def m(d: dict[str, Any]) -> None:
        for pid in ("pl-demo-4", "pl-demo-5", "pl-demo-6"):
            d["team"]["setPieceTakers"].append(_taker(pid, "Demo Player", 0, 0, None))
        d["team"]["lineup"]["starterIds"].append("pl-demo-6")

    base = signal()
    r = signal(m)
    assert feature(r, "setpiece.penalty_take_share") == "0.6000"
    assert feature(r, "setpiece.penalty_candidates") == feature(base, "setpiece.penalty_candidates")
    assert prob(r, "ANYTIME_GOALSCORER") == prob(base, "ANYTIME_GOALSCORER")


def test_penalty_duty_adds_to_the_open_play_goal_chance() -> None:
    r = signal()
    assert Decimal(feature(r, "model.penalty_goal_uplift")) > 0
    assert prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5") > prob(r, "PLAYER_SHOTS_ON_TARGET", "1.5")


def test_confirmed_taker_has_a_higher_goal_chance_than_inferred() -> None:
    assert prob(signal(set_order("CONFIRMED")), "ANYTIME_GOALSCORER") > prob(signal(), "ANYTIME_GOALSCORER")


def test_more_minutes_means_higher_probabilities() -> None:
    def minutes(n: int) -> Any:
        return lambda d: d.update(expectedMinutes={"minutes": n, "certainty": "0.8"})

    low, high = signal(minutes(45)), signal(minutes(90))
    for market, line in (("ANYTIME_GOALSCORER", None), ("PLAYER_SHOTS_ON_TARGET", "0.5")):
        assert prob(high, market, line) > prob(low, market, line)


def test_more_penalties_won_means_a_higher_goal_chance() -> None:
    def pens(n: int) -> Any:
        return lambda d: d["team"]["setPieceVolume"].update(penaltiesWon=n)

    assert prob(signal(pens(20)), "ANYTIME_GOALSCORER") > prob(signal(pens(5)), "ANYTIME_GOALSCORER")


def test_unknown_scored_count_falls_back_to_the_conversion_prior() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"][1]["scored"] = None

    assert feature(signal(m), "model.penalty_conversion") == "0.7600"


def test_is_deterministic() -> None:
    a = signal().model_dump(by_alias=True, mode="json")
    b = signal().model_dump(by_alias=True, mode="json")
    assert a == b


def test_no_float_in_the_output_and_floats_rejected_in_the_input() -> None:
    r = signal()
    assert all(not isinstance(f.value, float) for f in r.features)
    assert all(isinstance(e.probability, str) for e in r.estimates)
    data = base_data()
    data["team"]["setPieceVolume"]["minutes"] = 6840.0
    with pytest.raises(ValidationError):
        StrategyInput.model_validate(data)


# ---------------------------------------------------------------------------
# Triggers that do not apply
# ---------------------------------------------------------------------------


def test_abstains_when_the_usual_taker_starts() -> None:
    assert "is in the starting lineup" in reasons(lambda d: d["team"]["lineup"]["starterIds"].append(USUAL))


def test_abstains_when_the_usual_taker_is_on_the_bench() -> None:
    assert "on the bench" in reasons(lambda d: d["team"]["lineup"]["substituteIds"].append(USUAL))


def test_abstains_for_the_usual_taker_himself() -> None:
    def m(d: dict[str, Any]) -> None:
        d["player"]["id"] = USUAL

    assert "already the usual penalty taker" in reasons(m)


def test_abstains_when_someone_else_is_next_in_history() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"][2]["taken"] = 4

    assert "Leo Marsh is more likely" in reasons(m)


def test_abstains_when_someone_else_is_first_on_the_taker_list() -> None:
    assert "ahead of him" in reasons(set_order("CONFIRMED", [USUAL, OTHER, PLAYER]))


def test_skips_list_entries_who_do_not_start() -> None:
    r = signal(set_order("CONFIRMED", [USUAL, "pl-demo-77", PLAYER]))
    assert feature(r, "setpiece.penalty_order_basis") == "CONFIRMED_ORDER"


def test_abstains_when_nobody_on_the_list_starts() -> None:
    assert "Nobody else" in reasons(set_order("CONFIRMED", [USUAL, "pl-demo-77"]))


def test_abstains_when_the_list_is_uncertain() -> None:
    assert "marked as uncertain" in reasons(set_order("UNCERTAIN"))


def test_abstains_when_he_does_not_start() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["lineup"]["starterIds"].remove(PLAYER)
        d["team"]["lineup"]["substituteIds"].append(PLAYER)

    assert "not in the starting lineup" in reasons(m)


def test_defender_to_attacker_demo_input_without_new_fields_abstains() -> None:
    r = PENALTY_RESPONSIBILITY.evaluate(demo_strategy_input())
    assert isinstance(r, StrategyAbstain)
    assert "no team lineup" in " ".join(r.reasons)


# ---------------------------------------------------------------------------
# Abstain reasons from the spec and the data gates
# ---------------------------------------------------------------------------


def test_abstains_without_taker_history() -> None:
    assert "no penalty taker history" in reasons(lambda d: d["team"].update(setPieceTakers=[]))


def test_abstains_when_nobody_took_a_penalty() -> None:
    def m(d: dict[str, Any]) -> None:
        for r in d["team"]["setPieceTakers"]:
            r.update(taken=0, scored=0, lastTakenAtUtc=None)

    assert "no penalty taker history" in reasons(m)


def test_corner_records_are_not_penalty_history() -> None:
    def m(d: dict[str, Any]) -> None:
        for r in d["team"]["setPieceTakers"]:
            r["kind"] = "CORNER"

    assert "no penalty taker history" in reasons(m)


def test_abstains_when_the_usual_taker_cannot_be_told_apart() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"].append(_taker("pl-demo-8", "Ezra Holt", 6, 5, "2026-11-22T15:00:00Z"))

    assert "cannot tell who the usual penalty taker is" in reasons(m)


def test_abstains_with_two_equally_likely_candidates() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"][2]["taken"] = 2

    assert "equally likely" in reasons(m)


def test_abstains_when_no_other_starter_has_taken_one() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"] = d["team"]["setPieceTakers"][:1]

    assert "No one else in the starting lineup" in reasons(m)


def test_abstains_when_usual_taker_status_is_unknown() -> None:
    assert "do not know whether Rory Venn" in reasons(expected_lineup(None))


@pytest.mark.parametrize("status", ["DOUBTFUL", "AVAILABLE", "UNKNOWN"])
def test_abstains_when_the_news_does_not_rule_him_out(status: str) -> None:
    assert "do not know whether" in reasons(expected_lineup(status))


def test_abstains_on_uncertain_injury_news() -> None:
    assert "do not know whether" in reasons(expected_lineup("INJURED", certainty="UNCERTAIN"))


def test_abstains_on_stale_injury_news() -> None:
    assert "do not know whether" in reasons(expected_lineup("INJURED", at="2026-11-27T10:00:00Z"))


def test_abstains_without_a_lineup() -> None:
    assert "no team lineup" in reasons(lambda d: d["team"].pop("lineup"))


def test_abstains_on_unknown_lineup_status() -> None:
    assert "no team lineup" in reasons(lambda d: d["team"]["lineup"].update(status="UNKNOWN"))


def test_abstains_on_stale_lineup() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["lineup"].update(observedAtUtc="2026-11-29T15:00:00Z", publishedAtUtc=None)

    assert "lineup information is too old" in reasons(m)


def test_abstains_without_dated_stats() -> None:
    assert "no player statistics" in reasons(lambda d: d["timestamps"].update(statsAtUtc=None))


def test_abstains_on_stale_stats() -> None:
    assert "statistics are too old" in reasons(
        lambda d: d["timestamps"].update(statsAtUtc="2026-11-01T00:00:00Z")
    )


def test_abstains_on_stale_taker_records() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"][0]["observedAtUtc"] = "2026-11-01T00:00:00Z"

    assert "taker history is out of date" in reasons(m)


def test_abstains_when_the_taker_window_ended_long_ago() -> None:
    def m(d: dict[str, Any]) -> None:
        for r in d["team"]["setPieceTakers"]:
            r["windowEndUtc"] = "2026-06-01T00:00:00Z"

    assert "taker history is out of date" in reasons(m)


def test_abstains_on_stale_taker_list() -> None:
    def m(d: dict[str, Any]) -> None:
        set_order("CONFIRMED")(d)
        d["team"]["setPieceOrders"][0]["observedAtUtc"] = "2026-11-01T00:00:00Z"

    assert "taker list is too old" in reasons(m)


def test_abstains_without_team_penalty_volume() -> None:
    assert "how often the team wins penalties" in reasons(lambda d: d["team"].pop("setPieceVolume"))


def test_abstains_on_too_few_volume_matches() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceVolume"].update(matches=6, minutes=540)

    assert "too few matches" in reasons(m)


def test_abstains_on_stale_volume() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceVolume"]["observedAtUtc"] = "2026-11-01T00:00:00Z"

    assert "penalty count is out of date" in reasons(m)


def test_abstains_on_uncertain_or_few_minutes() -> None:
    assert "too unsure how long" in reasons(
        lambda d: d.update(expectedMinutes={"minutes": 80, "certainty": "0.3"})
    )
    assert "fewer than 30 minutes" in reasons(
        lambda d: d.update(expectedMinutes={"minutes": 20, "certainty": "0.8"})
    )


def test_abstains_on_short_history() -> None:
    def m(d: dict[str, Any]) -> None:
        d["history"]["MIDFIELD"]["minutes"] = 300

    assert "Not enough past playing time" in reasons(m)


def test_abstains_when_the_take_share_is_too_low() -> None:
    def m(d: dict[str, Any]) -> None:
        takers = d["team"]["setPieceTakers"]
        takers[1]["taken"] = 3
        takers[2]["taken"] = 2
        for pid in ("pl-demo-4", "pl-demo-5"):
            takers.append(_taker(pid, "Demo Player", 2, 1, "2026-08-01T15:00:00Z"))

    assert "too unsure that he will be the one" in reasons(m)


# ---------------------------------------------------------------------------
# Leakage
# ---------------------------------------------------------------------------

FUTURE = "2026-11-29T18:30:00Z"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d["team"]["lineup"].update(observedAtUtc=FUTURE),
        lambda d: d["team"]["lineup"].update(publishedAtUtc=FUTURE),
        lambda d: d["team"]["setPieceTakers"][0].update(observedAtUtc=FUTURE),
        lambda d: d["team"]["setPieceTakers"][0].update(lastTakenAtUtc=FUTURE),
        lambda d: d["team"]["setPieceVolume"].update(windowEndUtc=FUTURE),
        lambda d: d["timestamps"].update(statsAtUtc=FUTURE),
        lambda d: (set_order("CONFIRMED")(d), d["team"]["setPieceOrders"][0].update(observedAtUtc=FUTURE)),
    ],
)
def test_abstains_on_data_dated_after_the_decision_time(mutate: Any) -> None:
    assert "dated after the decision time" in reasons(mutate)


def test_leakage_is_reported_even_when_another_gate_fails_first() -> None:
    def m(d: dict[str, Any]) -> None:
        d["team"]["setPieceTakers"] = []
        d["timestamps"]["statsAtUtc"] = FUTURE

    assert "dated after the decision time" in reasons(m)


def test_now_is_the_reference_time() -> None:
    assert NOW == "2026-11-29T18:00:00Z"
    data = copy.deepcopy(base_data())
    data["now"] = "2026-11-29T17:50:00Z"
    r = PENALTY_RESPONSIBILITY.evaluate(StrategyInput.model_validate(data))
    assert isinstance(r, StrategySignalResult)


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented_and_on_by_default() -> None:
    meta = get_strategy_meta("penalty-responsibility")
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == "1.1.0"
    assert list(meta.relevant_markets) == ["ANYTIME_GOALSCORER", "PLAYER_SHOTS_ON_TARGET"]
    assert get_strategy_skill("penalty-responsibility") is PENALTY_RESPONSIBILITY
    assert IMPLEMENTED_SKILLS["penalty-responsibility"] is PENALTY_RESPONSIBILITY
    assert default_strategy_toggles()["penalty-responsibility"] is True
    assert any(s.key == "penalty-responsibility" for s in STRATEGY_REGISTRY)
    assert DEFENDER_TO_ATTACKER.key in IMPLEMENTED_SKILLS
    assert re.search("[–—]|--", PENALTY_RESPONSIBILITY.plain_description) is None
    assert re.search("[–—]|--", PENALTY_RESPONSIBILITY.description) is None


# ---------------------------------------------------------------------------
# Referee (v1.1.0): a shrunk, capped factor on the team's penalty rate
# ---------------------------------------------------------------------------


def with_referee(**over: Any) -> Any:
    def m(d: dict[str, Any]) -> None:
        ref: dict[str, Any] = {
            "refereeId": "ref-demo-1",
            "name": "Corin Ashdale",
            "assignedAtUtc": "2026-11-26T12:00:00Z",
            "matches": 20,
            "penaltiesAwarded": 12,
            "leagueMatches": 200,
            "leaguePenaltiesPerMatch": "0.3000",
            "windowStartUtc": "2026-01-10T15:00:00Z",
            "windowEndUtc": "2026-11-22T15:00:00Z",
            "source": "DEMO referee assignments and match events",
            "observedAtUtc": "2026-11-26T12:00:00Z",
        }
        ref.update(over)
        d["referee"] = ref

    return m


def test_without_a_referee_the_factor_is_one_and_v1_0_numbers_stay() -> None:
    r = signal()
    assert feature(r, "referee.used") is False
    assert feature(r, "referee.penalty_factor") == "1.0000"
    assert not any(f.key == "referee.id" for f in r.features)
    assert not any("referee" in e.text for e in r.evidence)


def test_a_strict_referee_raises_the_penalty_rate_with_shrinkage() -> None:
    r = signal(with_referee())
    t = PR_THRESHOLDS
    league = Decimal("0.3")
    rate = (Decimal(12) + league * t.referee_prior_matches) / (Decimal(20) + t.referee_prior_matches)
    factor = rate / league  # 0.45 / 0.3 = 1.5, capped
    assert factor > t.referee_factor_max
    assert feature(r, "referee.used") is True
    assert feature(r, "referee.penalty_factor") == "1.2500"
    assert feature(r, "referee.penalties_per_match") == "0.4500"
    assert prob(r, "ANYTIME_GOALSCORER") > prob(signal(), "ANYTIME_GOALSCORER")
    pens90 = (Decimal(12) + t.prior_penalties_per90 * 10) / (Decimal(6840) / 90 + 10)
    assert feature(r, "team.penalties_per90") == f"{to_places(pens90 * Decimal('1.25'), 4)}"


def test_a_lenient_referee_lowers_the_penalty_rate_but_not_below_the_floor() -> None:
    mild = signal(with_referee(penaltiesAwarded=4))  # (4 + 6) / 40 = 0.25 -> 0.8333
    assert feature(mild, "referee.penalty_factor") == "0.8333"
    floor = signal(with_referee(matches=200, penaltiesAwarded=0))  # shrunk 0.0273 -> floor 0.8
    assert feature(floor, "referee.penalty_factor") == "0.8000"
    assert prob(floor, "ANYTIME_GOALSCORER") < prob(signal(), "ANYTIME_GOALSCORER")


def test_few_matches_are_pulled_toward_the_league_average() -> None:
    r = signal(with_referee(matches=2, penaltiesAwarded=2))  # (2 + 6) / 22 = 0.3636 -> 1.2121
    assert feature(r, "referee.penalty_factor") == "1.2121"


@pytest.mark.parametrize(
    "over",
    [
        {"leagueMatches": 10},
        {"leaguePenaltiesPerMatch": "0"},
        {"observedAtUtc": "2026-10-01T00:00:00Z"},
        {"matches": 0, "penaltiesAwarded": 0, "windowStartUtc": None, "windowEndUtc": None},
    ],
)
def test_unusable_referee_data_is_ignored_and_never_makes_it_abstain(over: dict[str, Any]) -> None:
    r = signal(with_referee(**over))
    assert feature(r, "referee.used") is False
    assert feature(r, "referee.penalty_factor") == "1.0000"
    assert not any(f.key == "referee.id" for f in r.features)
    assert not any("referee" in e.text for e in r.evidence)


def test_referee_evidence_separates_fact_statistic_and_inference() -> None:
    r = signal(with_referee())
    facts = [e for e in r.evidence if e.kind == "FACT" and "referee" in e.text]
    assert [e.text for e in facts] == ["Corin Ashdale is the assigned referee."]
    assert facts[0].observed_at_utc == "2026-11-26T12:00:00Z"
    stats = [e for e in r.evidence if e.kind == "STATISTIC" and "Corin Ashdale gave" in e.text]
    assert len(stats) == 1 and "12 penalties in his last 20 matches" in stats[0].text
    inference = [e for e in r.evidence if e.kind == "INFERENCE" and "typical referee" in e.text]
    assert len(inference) == 1 and "not a fact" in inference[0].text
    for e in r.evidence:
        assert re.search("[–—]|--", e.text) is None


@pytest.mark.parametrize(
    "over",
    [{"assignedAtUtc": "2026-11-29T18:30:00Z"}, {"observedAtUtc": "2026-11-29T18:30:00Z"}],
)
def test_a_referee_assignment_dated_after_now_is_leakage(over: dict[str, Any]) -> None:
    assert "dated after the decision time" in reasons(with_referee(**over))
