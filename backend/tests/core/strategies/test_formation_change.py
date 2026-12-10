"""Tests for the formation-change strategy skill. All teams and players are fictional DEMO data."""

from __future__ import annotations

import copy
import re
from decimal import Decimal
from typing import Any

import pytest

from betai.core.decimals import to_places
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    FC_THRESHOLDS,
    FORMATION_CHANGE,
    IMPLEMENTED_SKILLS,
    SLOT_LOADS,
    STRATEGY_REGISTRY,
    SUPPORTED_FORMATIONS,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    formation_change_triggers,
    get_strategy_meta,
    get_strategy_skill,
    slot_of,
    usual_formation,
)
from demo import NOW, demo_strategy_input_data

FULL_BACK_HISTORY = {
    "appearances": 40,
    "minutes": 3500,
    "shots": 20,
    "shotsOnTarget": 6,
    "goals": 1,
    "assists": 5,
    "passes": 1400,
    "tackles": 70,
}


def _record(n: int, formation: str, day: int) -> dict[str, Any]:
    kickoff = f"2026-11-{day:02d}T15:00:00Z"
    return {
        "fixtureId": f"fx-past-{n}",
        "kickoffUtc": kickoff,
        "formation": formation,
        "source": "DEMO shape feed",
        "observedAtUtc": f"2026-11-{day:02d}T18:00:00Z",
    }


#: Newest last: 4-3-3 in 4 of the last 5 matches.
HISTORY_433 = [
    _record(1, "4-4-2", 1),
    _record(2, "4-3-3", 5),
    _record(3, "4-3-3", 9),
    _record(4, "4-2-3-1", 13),
    _record(5, "4-3-3", 17),
    _record(6, "4-3-3", 21),
]


def base_data() -> dict[str, Any]:
    data = demo_strategy_input_data()
    data["player"] = {
        "id": "pl-demo-7",
        "name": "Leo Marwick",
        "team": "Northbridge FC",
        "usualPosition": "RB",
    }
    data["matchRole"] = {
        "position": "RWB",
        "roleDescription": "Right wing-back",
        "certainty": "CONFIRMED",
        "source": "DEMO lineup feed",
        "observedAtUtc": "2026-11-29T17:45:00Z",
    }
    data["history"] = {"DEFENSIVE": dict(FULL_BACK_HISTORY)}
    data["expectedMinutes"] = {"minutes": 85, "certainty": "0.8"}
    data["team"] = {
        "name": "Northbridge FC",
        "attackIndex": 1,
        "formation": {
            "formation": "3-5-2",
            "certainty": "CONFIRMED",
            "source": "DEMO lineup feed",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
        "formationHistory": copy.deepcopy(HISTORY_433),
        "lineup": {
            "status": "CONFIRMED",
            "starterIds": ["pl-demo-7", "pl-demo-8"],
            "substituteIds": ["pl-demo-9"],
            "source": "DEMO lineup feed",
            "publishedAtUtc": "2026-11-29T17:40:00Z",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
    }
    return data


def make(mutate: Any = None) -> StrategyInput:
    data = base_data()
    if mutate is not None:
        mutate(data)
    return StrategyInput.model_validate(data)


def run(mutate: Any = None) -> StrategyAbstain | StrategySignalResult:
    return FORMATION_CHANGE.evaluate(make(mutate))


def signal(mutate: Any = None) -> StrategySignalResult:
    r = run(mutate)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(mutate: Any = None) -> StrategyAbstain:
    r = run(mutate)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def prob(r: StrategySignalResult, market: str, line: str | None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


# Triggers and the positive case --------------------------------------------------------------


def test_full_back_in_a_switch_to_a_back_three_fires_with_valid_estimates() -> None:
    r = signal()
    assert [s.key for s in r.signals] == ["formation-change"]
    assert "4-3-3 to 3-5-2" in r.signals[0].headline
    assert "wing-back" in r.signals[0].headline
    assert [f"{e.market}:{e.line}" for e in r.estimates] == [
        "PLAYER_SHOTS:0.5",
        "PLAYER_SHOTS:1.5",
        "PLAYER_PASSES:29.5",
        "PLAYER_PASSES:39.5",
        "PLAYER_TACKLES:0.5",
        "PLAYER_TACKLES:1.5",
        "PLAYER_TACKLES:2.5",
        "PLAYER_ASSIST:None",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert 0 <= Decimal(e.probability) <= 1
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
        assert e.selection == ("YES" if e.line is None else "OVER")
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "team.formation_change") is True
    assert feature(r, "team.formation_from") == "4-3-3"
    assert feature(r, "team.formation_to") == "3-5-2"
    assert feature(r, "team.formation_usual_count") == 4
    assert feature(r, "formation.usual_slot") == "FULL_BACK"
    assert feature(r, "formation.match_slot") == "WING_BACK"
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))


def test_trigger_function() -> None:
    assert formation_change_triggers(make()) is True

    def same(d: dict[str, Any]) -> None:
        d["team"]["formation"]["formation"] = "4-3-3"

    def no_shape(d: dict[str, Any]) -> None:
        d["team"]["formation"] = None

    def short(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = d["team"]["formationHistory"][:4]

    assert formation_change_triggers(make(same)) is False
    assert formation_change_triggers(make(no_shape)) is False
    assert formation_change_triggers(make(short)) is False


def test_usual_shape_is_the_team_usual_shape_so_it_abstains() -> None:
    def same(d: dict[str, Any]) -> None:
        d["team"]["formation"]["formation"] = "4-3-3"

    r = abstain(same)
    assert r.reasons == ["The team is set to use its usual shape (4-3-3), so nothing changes."]


def test_usual_formation_uses_only_the_last_five_matches() -> None:
    def old_majority(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [
            _record(1, "4-4-2", 1),
            _record(2, "4-4-2", 2),
            _record(3, "4-4-2", 3),
            _record(4, "4-3-3", 10),
            _record(5, "4-3-3", 11),
            _record(6, "4-3-3", 12),
            _record(7, "4-2-3-1", 13),
            _record(8, "4-2-3-1", 14),
        ]

    assert usual_formation(make(old_majority)) == ("4-3-3", 3)


def test_usual_formation_tie_goes_to_the_most_recent_shape() -> None:
    def tie(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [
            _record(1, "4-3-3", 1),
            _record(2, "4-2-3-1", 2),
            _record(3, "4-3-3", 3),
            _record(4, "4-2-3-1", 4),
            _record(5, "5-3-2", 5),
        ]

    assert usual_formation(make(tie)) == ("4-2-3-1", 2)


def test_usual_formation_counts_each_fixture_once_and_ignores_order() -> None:
    def dupes(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = list(reversed(HISTORY_433)) + [_record(6, "4-3-3", 21)]

    assert usual_formation(make(dupes)) == usual_formation(make())

    def dupes_short(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [_record(1, "4-3-3", 1)] * 5

    assert usual_formation(make(dupes_short)) is None


def test_usual_formation_with_a_corrected_record_does_not_depend_on_order() -> None:
    # fx-past-5 appears twice: first as 4-3-3, then corrected to 4-2-3-1 (observed later).
    base = [
        _record(1, "4-3-3", 1),
        _record(2, "4-3-3", 5),
        _record(3, "4-2-3-1", 9),
        _record(4, "4-2-3-1", 13),
        _record(5, "4-3-3", 17),
    ]
    correction = {**_record(5, "4-2-3-1", 17), "observedAtUtc": "2026-11-18T09:00:00Z"}

    def last(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [*copy.deepcopy(base), dict(correction)]
        d["team"]["formation"]["formation"] = "4-3-3"

    def first(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [dict(correction), *copy.deepcopy(base)]
        d["team"]["formation"]["formation"] = "4-3-3"

    assert usual_formation(make(last)) == ("4-2-3-1", 3)
    assert usual_formation(make(first)) == ("4-2-3-1", 3)
    assert run(last).model_dump() == run(first).model_dump()

    def same_time_other_shape(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [_record(5, "4-2-3-1", 17), *copy.deepcopy(base)]

    def same_time_other_shape_reversed(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = [*copy.deepcopy(base), _record(5, "4-2-3-1", 17)]

    assert usual_formation(make(same_time_other_shape)) == usual_formation(
        make(same_time_other_shape_reversed)
    )


@pytest.mark.parametrize(
    ("formation", "position", "slot"),
    [
        ("4-3-3", "CB", "CENTRE_BACK_PAIR"),
        ("4-3-3", "RB", "FULL_BACK"),
        ("4-3-3", "DM", "SINGLE_PIVOT"),
        ("4-3-3", "CM", "NUMBER_EIGHT"),
        ("4-3-3", "LW", "WINGER"),
        ("4-3-3", "ST", "LONE_STRIKER"),
        ("4-4-2", "CM", "CENTRAL_PAIR"),
        ("4-4-2", "RM", "WIDE_MIDFIELDER"),
        ("4-4-2", "ST", "STRIKE_PARTNER"),
        ("4-2-3-1", "DM", "DOUBLE_PIVOT"),
        ("4-2-3-1", "AM", "NUMBER_TEN"),
        ("4-2-3-1", "RW", "WINGER"),
        ("3-5-2", "CB", "CENTRE_BACK_TRIO"),
        ("3-5-2", "RWB", "WING_BACK"),
        ("3-5-2", "LM", "WING_BACK"),
        ("3-5-2", "ST", "STRIKE_PARTNER"),
        ("3-4-3", "LW", "WINGER"),
        ("3-4-2-1", "AM", "NUMBER_TEN"),
        ("5-3-2", "LWB", "WING_BACK_DEEP"),
        ("5-4-1", "ST", "LONE_STRIKER"),
        ("4-4-1-1", "SS", "SECOND_STRIKER"),
        ("4-3-1-2", "AM", "NUMBER_TEN"),
    ],
)
def test_slot_mapping_for_common_formations(formation: str, position: str, slot: str) -> None:
    assert slot_of(formation, position) == slot  # type: ignore[arg-type]


def test_slot_mapping_returns_none_for_unknown_shapes_and_positions() -> None:
    assert slot_of("4-6-0-0", "CB") is None
    assert slot_of("2-3-5", "CB") is None
    assert slot_of("4-3-3", "GK") is None
    assert slot_of("4-4-2", "AM") is None
    assert slot_of("3-5-2", "LW") is None
    for f in SUPPORTED_FORMATIONS:
        for pos in ("CB", "ST"):
            assert slot_of(f, pos) in SLOT_LOADS  # type: ignore[arg-type]


# Abstain reasons ----------------------------------------------------------------------------


def _has(r: StrategyAbstain, text: str) -> bool:
    return any(text in reason for reason in r.reasons)


def test_abstains_without_a_shape_for_this_match() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"] = None

    assert _has(abstain(f), "We do not know the team's shape for this match.")


def test_abstains_when_the_shape_source_is_unknown() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["source"] = "  "

    assert _has(abstain(f), "source of the team's shape")


def test_abstains_when_the_shape_is_uncertain() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["certainty"] = "UNCERTAIN"

    assert _has(abstain(f), "unsure which shape")


def test_abstains_when_the_shape_is_stale() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["observedAtUtc"] = "2026-11-29T15:59:00Z"

    assert _has(abstain(f), "shape for this match is too old")


def test_shape_just_inside_the_freshness_limit_is_fine() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["observedAtUtc"] = "2026-11-29T16:00:00Z"

    signal(f)


def test_abstains_with_fewer_than_five_past_shapes() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formationHistory"] = d["team"]["formationHistory"][-4:]

    r = abstain(f)
    assert _has(r, "only 4 past matches, we need 5")


def test_abstains_when_the_lineup_is_stale() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["lineup"]["observedAtUtc"] = "2026-11-29T15:30:00Z"

    assert _has(abstain(f), "lineup information is too old")


def test_abstains_when_the_lineup_is_stale_without_a_team_lineup() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["lineup"] = None
        d["timestamps"]["lineupAtUtc"] = "2026-11-29T15:30:00Z"

    assert _has(abstain(f), "lineup information is too old")


def test_abstains_when_there_is_no_lineup() -> None:
    def f(d: dict[str, Any]) -> None:
        d["lineupStatus"] = "UNKNOWN"

    assert _has(abstain(f), "no lineup yet")


def test_abstains_when_he_is_not_a_starter() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["lineup"]["starterIds"] = ["pl-demo-8"]

    assert _has(abstain(f), "not in the team's starting lineup")


def test_abstains_when_he_is_injured() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["availability"] = [
            {
                "playerId": "pl-demo-7",
                "status": "INJURED",
                "certainty": "CONFIRMED",
                "source": "DEMO news feed",
                "observedAtUtc": "2026-11-29T12:00:00Z",
            }
        ]

    assert _has(abstain(f), "injured or suspended")


def test_abstains_on_uncertain_role_with_an_unofficial_lineup() -> None:
    def f(d: dict[str, Any]) -> None:
        d["matchRole"]["certainty"] = "UNCERTAIN"
        d["lineupStatus"] = "EXPECTED"

    assert _has(abstain(f), "unsure about his role")


def test_abstains_on_missing_or_stale_stats() -> None:
    def missing(d: dict[str, Any]) -> None:
        d["timestamps"]["statsAtUtc"] = None

    def stale(d: dict[str, Any]) -> None:
        d["timestamps"]["statsAtUtc"] = "2026-11-10T06:00:00Z"

    assert _has(abstain(missing), "no player statistics")
    assert _has(abstain(stale), "statistics are too old")


def test_abstains_on_unsure_or_short_minutes() -> None:
    def unsure(d: dict[str, Any]) -> None:
        d["expectedMinutes"] = {"minutes": 85, "certainty": "0.4"}

    def short(d: dict[str, Any]) -> None:
        d["expectedMinutes"] = {"minutes": 20, "certainty": "0.9"}

    assert _has(abstain(unsure), "too unsure how long")
    assert _has(abstain(short), "fewer than 30 minutes")


def test_abstains_on_a_short_playing_history() -> None:
    def f(d: dict[str, Any]) -> None:
        d["history"] = {"DEFENSIVE": dict(FULL_BACK_HISTORY, minutes=400, appearances=5)}

    assert _has(abstain(f), "Not enough past playing time")


def test_abstains_on_a_shape_we_cannot_map() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["formation"] = "4-1-2-1-2"

    assert _has(abstain(f), "cannot map players to slots")


def test_abstains_when_his_position_has_no_slot_in_the_new_shape() -> None:
    def f(d: dict[str, Any]) -> None:
        d["player"]["usualPosition"] = "RW"
        d["matchRole"]["position"] = "RW"

    assert _has(abstain(f), "cannot tell which job he has")


def test_abstains_when_the_new_shape_does_not_change_his_job() -> None:
    def f(d: dict[str, Any]) -> None:
        # A striker alone up front in 4-3-3 is still alone up front in 4-2-3-1.
        d["player"]["usualPosition"] = "ST"
        d["matchRole"]["position"] = "ST"
        d["team"]["formation"]["formation"] = "4-2-3-1"

    r = abstain(f)
    assert _has(r, "does not change his job enough")


# Leakage ------------------------------------------------------------------------------------

FUTURE = "2026-11-29T18:30:00Z"


@pytest.mark.parametrize(
    "where",
    ["formation", "history_kickoff", "history_observed", "lineup_published", "odds", "role"],
)
def test_future_dated_data_abstains(where: str) -> None:
    def f(d: dict[str, Any]) -> None:
        if where == "formation":
            d["team"]["formation"]["observedAtUtc"] = FUTURE
        elif where == "history_kickoff":
            d["team"]["formationHistory"][-1]["kickoffUtc"] = FUTURE
        elif where == "history_observed":
            d["team"]["formationHistory"][-1]["observedAtUtc"] = FUTURE
        elif where == "lineup_published":
            d["team"]["lineup"]["publishedAtUtc"] = FUTURE
        elif where == "odds":
            d["oddsSnapshots"] = [
                {
                    "bookmaker": "DemoBook Alpha",
                    "market": "PLAYER_SHOTS",
                    "line": "0.5",
                    "selection": "OVER",
                    "odds": "2.10",
                    "marketStatus": "OPEN",
                    "dataSource": "DEMO",
                    "capturedAtUtc": FUTURE,
                }
            ]
        else:
            d["matchRole"]["observedAtUtc"] = FUTURE

    r = abstain(f)
    assert r.reasons[0].startswith("Some data is dated after the decision time.")


# Evidence: FACT versus INFERENCE -------------------------------------------------------------


def test_announced_shape_is_a_fact_and_the_slot_is_an_inference() -> None:
    r = signal()
    kinds = [e.kind for e in r.evidence]
    assert kinds[0] == "STATISTIC"
    assert "4-3-3 in 4 of its last 5 matches" in r.evidence[0].text
    shape = r.evidence[1]
    assert shape.kind == "FACT" and "announced shape" in shape.text and "3-5-2" in shape.text
    assert shape.source == "DEMO lineup feed"
    slot = next(e for e in r.evidence if "our reading of the shape" in e.text)
    assert slot.kind == "INFERENCE"
    assert slot.source == "formation-change v1.0.2"
    assert slot.observed_at_utc == NOW
    for e in r.evidence:
        assert e.source
        assert e.observed_at_utc


def test_inferred_shape_is_never_a_fact() -> None:
    def f(d: dict[str, Any]) -> None:
        d["team"]["formation"]["certainty"] = "INFERRED"

    r = signal(f)
    assert not any(e.kind == "FACT" and "shape" in e.text for e in r.evidence)
    inferred = next(e for e in r.evidence if "has not been announced" in e.text)
    assert inferred.kind == "INFERENCE"


def test_expected_lineup_role_is_an_inference_only() -> None:
    def f(d: dict[str, Any]) -> None:
        d["lineupStatus"] = "EXPECTED"
        d["matchRole"]["certainty"] = "INFERRED"

    r = signal(f)
    role = [e for e in r.evidence if "lineup" in e.text and "Leo Marwick" in e.text]
    assert role and all(e.kind == "INFERENCE" for e in role)


# Probabilities ------------------------------------------------------------------------------


def test_matches_the_documented_formula_for_shots_over_half() -> None:
    r = signal()
    # 20 shots in 3500 minutes, full-back (1.0) to wing-back (1.4), 85 minutes, context 1.
    rate = Decimal(20) / Decimal(3500) * 90 * Decimal("1.4")
    lam = rate * 85 / 90
    assert prob(r, "PLAYER_SHOTS", "0.5") == to_places(1 - (-lam).exp(), 4)
    assert feature(r, "formation.shots_ratio") == "1.4000"


def test_lines_are_ordered() -> None:
    r = signal()
    for market, lines in (
        ("PLAYER_SHOTS", ("0.5", "1.5", "2.5")),
        ("PLAYER_PASSES", ("19.5", "29.5", "39.5", "49.5", "59.5")),
        ("PLAYER_TACKLES", ("0.5", "1.5", "2.5")),
    ):
        present = {e.line for e in r.estimates if e.market == market}
        ps = [prob(r, market, line) for line in lines if line in present]
        assert len(ps) >= 2
        assert ps == sorted(ps, reverse=True)


def test_more_minutes_means_higher_probabilities() -> None:
    def short(d: dict[str, Any]) -> None:
        d["expectedMinutes"] = {"minutes": 45, "certainty": "0.8"}

    a, b = signal(short), signal()
    # Lines outside the 0.05 to 0.95 band are left out, so compare the lines both runs kept.
    short_p = {(e.market, e.line): Decimal(e.probability) for e in a.estimates}
    long_p = {(e.market, e.line): Decimal(e.probability) for e in b.estimates}
    shared = short_p.keys() & long_p.keys()
    assert len(shared) >= 5
    for k in shared:
        assert long_p[k] >= short_p[k]
    assert prob(b, "PLAYER_SHOTS", "0.5") > prob(a, "PLAYER_SHOTS", "0.5")


def test_direction_follows_the_slot_change() -> None:
    r = signal()
    # A wing-back shoots and assists more than a full-back, and tackles less.
    assert Decimal(feature(r, "formation.shots_ratio")) > 1
    assert Decimal(feature(r, "formation.assists_ratio")) > 1
    assert Decimal(feature(r, "formation.tackles_ratio")) < 1

    def to_back_five(d: dict[str, Any]) -> None:
        d["team"]["formation"]["formation"] = "5-3-2"

    deep = signal(to_back_five)
    assert prob(deep, "PLAYER_SHOTS", "0.5") < prob(r, "PLAYER_SHOTS", "0.5")


def test_sensitivity_does_not_depend_on_the_direction_of_the_change() -> None:
    up = signal()

    def mirror(d: dict[str, Any]) -> None:
        # Usual shape 3-5-2 with him at RWB, now 4-3-3 with him at RB: shots fall.
        d["player"]["usualPosition"] = "RWB"
        d["matchRole"]["position"] = "RB"
        d["team"]["formation"]["formation"] = "4-3-3"
        for rec in d["team"]["formationHistory"]:
            rec["formation"] = "3-5-2"

    down = signal(mirror)
    assert Decimal(feature(down, "formation.shots_ratio")) < 1
    s_up = Decimal(feature(up, "model.assumption_sensitivity"))
    s_down = Decimal(feature(down, "model.assumption_sensitivity"))
    assert s_down > 0
    # A fall is as uncertain as a rise: the two must be of the same size, not 5 times apart.
    assert s_down * 2 > s_up
    assert s_up * 2 > s_down


def test_ratio_is_clamped() -> None:
    def f(d: dict[str, Any]) -> None:
        d["player"]["usualPosition"] = "DM"
        d["matchRole"]["position"] = "ST"
        d["history"] = {"MIDFIELD": dict(FULL_BACK_HISTORY)}

    r = signal(f)
    for key in ("shots", "passes", "tackles", "assists"):
        ratio = Decimal(feature(r, f"formation.{key}_ratio"))
        assert FC_THRESHOLDS.ratio_min <= ratio <= FC_THRESHOLDS.ratio_max


def test_without_pass_and_tackle_counts_only_shots_and_assists_are_estimated() -> None:
    def f(d: dict[str, Any]) -> None:
        h = dict(FULL_BACK_HISTORY)
        del h["passes"]
        del h["tackles"]
        d["history"] = {"DEFENSIVE": h}

    r = signal(f)
    assert {e.market for e in r.estimates} == {"PLAYER_SHOTS", "PLAYER_ASSIST"}


def test_only_markets_that_move_get_estimates() -> None:
    def f(d: dict[str, Any]) -> None:
        # Centre-back from a back four to a back three: shots -10%, passes +15%,
        # tackles -10%, assists +10%. All move by at least 10%.
        d["player"]["usualPosition"] = "CB"
        d["matchRole"]["position"] = "CB"

    r = signal(f)
    assert {e.market for e in r.estimates} == {
        "PLAYER_SHOTS",
        "PLAYER_PASSES",
        "PLAYER_TACKLES",
        "PLAYER_ASSIST",
    }

    def g(d: dict[str, Any]) -> None:
        # Holding midfielder from 4-3-3 (alone) to 4-2-3-1 (one of two): passes -8%, so no pass estimate.
        d["player"]["usualPosition"] = "DM"
        d["matchRole"]["position"] = "DM"
        d["team"]["formation"]["formation"] = "4-2-3-1"

    r2 = signal(g)
    assert "PLAYER_PASSES" not in {e.market for e in r2.estimates}
    assert "PLAYER_TACKLES" in {e.market for e in r2.estimates}


def test_deterministic_and_history_order_does_not_matter() -> None:
    a = signal()
    b = signal()
    assert a.model_dump() == b.model_dump()

    def shuffled(d: dict[str, Any]) -> None:
        h = d["team"]["formationHistory"]
        d["team"]["formationHistory"] = [h[3], h[0], h[5], h[1], h[4], h[2]]

    assert signal(shuffled).model_dump() == a.model_dump()


def test_no_floats_anywhere_in_the_output() -> None:
    r = signal()
    for e in r.estimates:
        assert isinstance(e.probability, str)
    for f in r.features:
        assert not isinstance(f.value, float)


def test_rejects_float_numbers_in_the_input() -> None:
    from pydantic import ValidationError

    def f(d: dict[str, Any]) -> None:
        d["team"]["attackIndex"] = 1.1

    with pytest.raises(ValidationError):
        make(f)


def test_text_has_no_dashes_used_as_punctuation() -> None:
    r = signal()
    texts = [s.headline for s in r.signals] + [e.text for e in r.evidence]
    texts += [FORMATION_CHANGE.plain_description, FORMATION_CHANGE.description]

    def everything_wrong(d: dict[str, Any]) -> None:
        d["team"]["formation"] = None
        d["team"]["formationHistory"] = []

    texts += abstain(everything_wrong).reasons
    for t in texts:
        assert re.search("[\u2013\u2014]|--", t) is None, t


# Registry -----------------------------------------------------------------------------------


def test_registered_as_implemented() -> None:
    meta = get_strategy_meta("formation-change")
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == "1.0.2" == FORMATION_CHANGE.version
    assert list(meta.relevant_markets) == list(FORMATION_CHANGE.relevant_markets)
    assert IMPLEMENTED_SKILLS["formation-change"] is FORMATION_CHANGE
    assert get_strategy_skill("formation-change") is FORMATION_CHANGE
    assert default_strategy_toggles()["formation-change"] is True
    assert len(STRATEGY_REGISTRY) == 11


def test_old_inputs_without_formation_data_simply_abstain() -> None:
    from demo import demo_strategy_input

    r = FORMATION_CHANGE.evaluate(demo_strategy_input())
    assert isinstance(r, StrategyAbstain)


# Probability limits ---------------------------------------------------------------------------


def test_no_estimate_is_ever_near_certain() -> None:
    def heavy_passer(d: dict[str, Any]) -> None:
        d["history"]["DEFENSIVE"]["passes"] = 4800  # about 123 per 90: every low line is a lock

    r = signal(heavy_passer)
    cap = FC_THRESHOLDS.max_estimate_probability
    for e in r.estimates:
        assert Decimal(e.probability) <= cap
        if e.line is not None:
            assert FC_THRESHOLDS.line_band_min <= Decimal(e.probability) <= FC_THRESHOLDS.line_band_max
    assert not any(e.market == "PLAYER_PASSES" and e.line == "19.5" for e in r.estimates)
