"""The extended strategy input contract: old inputs still validate, new fields round-trip.

All data is fictional DEMO data.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.strategies import (
    DEFENDER_TO_ATTACKER,
    StrategyInput,
    StrategySignalResult,
    input_observation_times,
)
from demo import NOW, demo_strategy_input, demo_strategy_input_data

OBS = "2026-11-29T17:40:00Z"


def _extended_data() -> dict[str, Any]:
    data = demo_strategy_input_data()
    data["history"]["DEFENSIVE"].update({"passes": 2100, "tackles": 140, "crosses": 35, "keyPasses": 22})
    data["team"].update(
        {
            "formation": {
                "formation": "3-5-2",
                "certainty": "CONFIRMED",
                "source": "DEMO lineup feed",
                "observedAtUtc": OBS,
            },
            "formationHistory": [
                {
                    "fixtureId": "fx-demo-past-1",
                    "kickoffUtc": "2026-11-22T15:00:00Z",
                    "formation": "4-2-3-1",
                    "source": "DEMO stats feed",
                    "observedAtUtc": "2026-11-23T06:00:00Z",
                }
            ],
            "lineup": {
                "status": "CONFIRMED",
                "starterIds": ["pl-demo-1", "pl-demo-2"],
                "substituteIds": ["pl-demo-9"],
                "source": "DEMO lineup feed",
                "publishedAtUtc": "2026-11-29T17:30:00Z",
                "observedAtUtc": OBS,
            },
            "availability": [
                {
                    "playerId": "pl-demo-9",
                    "status": "DOUBTFUL",
                    "certainty": "INFERRED",
                    "source": "DEMO news feed",
                    "observedAtUtc": "2026-11-29T10:00:00Z",
                }
            ],
            "setPieceTakers": [
                {
                    "kind": "PENALTY",
                    "playerId": "pl-demo-9",
                    "playerName": "Demo Taker",
                    "taken": 7,
                    "scored": 6,
                    "windowMatches": 76,
                    "windowStartUtc": "2024-08-01T00:00:00Z",
                    "windowEndUtc": "2026-11-28T00:00:00Z",
                    "lastTakenAtUtc": "2026-11-15T15:00:00Z",
                    "source": "DEMO stats feed",
                    "observedAtUtc": "2026-11-28T06:00:00Z",
                }
            ],
            "setPieceOrders": [
                {
                    "kind": "PENALTY",
                    "playerIds": ["pl-demo-9", "pl-demo-1"],
                    "certainty": "INFERRED",
                    "source": "DEMO stats feed",
                    "observedAtUtc": "2026-11-28T06:00:00Z",
                }
            ],
            "setPieceVolume": {
                "matches": 10,
                "minutes": 900,
                "penaltiesWon": 2,
                "cornersWon": 54,
                "freeKicksWon": 31,
                "windowStartUtc": "2026-09-01T00:00:00Z",
                "windowEndUtc": "2026-11-28T00:00:00Z",
                "source": "DEMO stats feed",
                "observedAtUtc": "2026-11-28T06:00:00Z",
            },
        }
    )
    data["opponent"]["zoneWeakness"] = [
        {
            "zone": "RIGHT_WING",
            "metric": "SHOTS",
            "weaknessIndex": "1.30",
            "matches": 10,
            "source": "DEMO stats feed",
            "observedAtUtc": "2026-11-28T06:00:00Z",
        }
    ]
    data["roleInstructions"] = [
        {
            "flag": "OVERLAPPING",
            "description": "Pushes high on the right",
            "certainty": "INFERRED",
            "source": "DEMO lineup feed",
            "observedAtUtc": OBS,
        }
    ]
    data["minutesHistory"] = [
        {
            "fixtureId": "fx-demo-past-1",
            "kickoffUtc": "2026-11-22T15:00:00Z",
            "started": False,
            "minutes": 18,
            "source": "DEMO stats feed",
            "observedAtUtc": "2026-11-23T06:00:00Z",
        }
    ]
    data["zoneUsage"] = [
        {
            "zone": "RIGHT_WING",
            "share": "0.55",
            "matches": 8,
            "source": "DEMO stats feed",
            "observedAtUtc": "2026-11-28T06:00:00Z",
        }
    ]
    data["oddsSnapshots"] = [
        {
            "bookmaker": "DemoBook Alpha",
            "market": "PLAYER_SHOTS",
            "line": "0.5",
            "selection": "OVER",
            "odds": "1.80",
            "marketStatus": "OPEN",
            "settlementRules": "DEMO rules: player must start",
            "dataSource": "DEMO",
            "capturedAtUtc": "2026-11-29T17:41:00Z",
        },
        {
            "bookmaker": "DemoBook Beta",
            "market": "ANYTIME_GOALSCORER",
            "line": None,
            "selection": "YES",
            "odds": "6.50",
            "marketStatus": "OPEN",
            "inPlay": False,
            "dataSource": "DEMO",
            "capturedAtUtc": "2026-11-29T17:42:00Z",
        },
    ]
    data["live"] = {
        "matchMinute": 0,
        "feedDelaySeconds": "4.5",
        "events": [
            {
                "kind": "SUBSTITUTION",
                "matchMinute": 0,
                "team": "Northbridge FC",
                "playerInId": "pl-demo-1",
                "playerOutId": "pl-demo-2",
                "newPosition": "ST",
                "source": "DEMO live feed",
                "occurredAtUtc": "2026-11-29T17:44:00Z",
                "observedAtUtc": "2026-11-29T17:44:05Z",
            }
        ],
        "source": "DEMO live feed",
        "observedAtUtc": "2026-11-29T17:44:05Z",
    }
    return data


def test_old_input_still_validates_with_empty_defaults() -> None:
    inp = demo_strategy_input()
    assert inp.role_instructions == []
    assert inp.minutes_history == []
    assert inp.zone_usage == []
    assert inp.odds_snapshots == []
    assert inp.live is None
    assert inp.team.formation is None
    assert inp.team.formation_history == []
    assert inp.team.lineup is None
    assert inp.team.availability == []
    assert inp.team.set_piece_takers == []
    assert inp.team.set_piece_orders == []
    assert inp.team.set_piece_volume is None
    assert inp.opponent.zone_weakness == []
    assert inp.opponent.lineup is None
    assert inp.opponent.goalkeepers == []
    assert inp.referee is None
    assert inp.history["DEFENSIVE"].passes is None
    assert inp.history["DEFENSIVE"].key_passes is None


def test_existing_skill_output_is_unchanged_by_new_fields() -> None:
    base = DEFENDER_TO_ATTACKER.evaluate(demo_strategy_input())
    extended = DEFENDER_TO_ATTACKER.evaluate(StrategyInput.model_validate(_extended_data()))
    assert isinstance(base, StrategySignalResult)
    assert isinstance(extended, StrategySignalResult)
    # The one past match is a bench appearance and he starts this one, so the minutes mixture still
    # sits at his expected minutes: the probabilities do not move. Only the minutes source (HISTORY
    # instead of POINT) and the minutes evidence are new.
    assert base.estimates == extended.estimates
    assert {f.key: f.value for f in extended.features}["minutes.source"] == "HISTORY"
    assert [f for f in base.features if f.key != "minutes.source"] == [
        f for f in extended.features if f.key != "minutes.source"
    ]


def test_new_fields_validate_and_round_trip() -> None:
    inp = StrategyInput.model_validate(_extended_data())
    assert inp.team.formation is not None and inp.team.formation.formation == "3-5-2"
    assert inp.opponent.zone_weakness[0].weakness_index == Decimal("1.30")
    assert inp.live is not None and inp.live.feed_delay_seconds == Decimal("4.5")
    assert inp.odds_snapshots[1].line is None
    wire = inp.model_dump(by_alias=True, mode="json")
    assert wire["team"]["setPieceOrders"][0]["playerIds"] == ["pl-demo-9", "pl-demo-1"]
    assert StrategyInput.model_validate(wire) == inp
    assert StrategyInput.model_validate_json(inp.model_dump_json(by_alias=True)) == inp


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("team", "formation", "formation"), "433"),
        (("team", "formation", "formation"), "4-3-3-1-1-1"),
        (("opponent", "zoneWeakness", 0, "weaknessIndex"), 1.3),
        (("zoneUsage", 0, "zone"), "LEFT_BACK_POST"),
        (("oddsSnapshots", 0, "odds"), "1.00"),
        (("oddsSnapshots", 0, "capturedAtUtc"), "yesterday"),
        (("live", "feedDelaySeconds"), 4.5),
        (("roleInstructions", 0, "flag"), "ATTACK_ALWAYS"),
        (("team", "setPieceTakers", 0, "kind"), "THROW_IN"),
    ],
)
def test_bad_new_values_are_rejected(path: tuple[Any, ...], value: Any) -> None:
    data = _extended_data()
    target: Any = data
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        StrategyInput.model_validate(data)


def test_observation_times_cover_new_fields_and_catch_leakage() -> None:
    old = input_observation_times(demo_strategy_input())
    assert len(old) == 3
    inp = StrategyInput.model_validate(_extended_data())
    times = input_observation_times(inp)
    assert "2026-11-29T17:42:00Z" in times  # odds snapshot
    assert "2026-11-29T17:44:05Z" in times  # live event
    assert "2026-11-15T15:00:00Z" in times  # last penalty taken
    assert all(t <= NOW for t in times)

    future = _extended_data()
    future["oddsSnapshots"][0]["capturedAtUtc"] = "2026-11-29T23:00:00Z"
    leaked = input_observation_times(StrategyInput.model_validate(future))
    assert any(t > NOW for t in leaked)


def _keeper_and_referee_data() -> dict[str, Any]:
    data = _extended_data()
    data["opponent"]["lineup"] = {
        "status": "CONFIRMED",
        "starterIds": ["pl-ev-gk2"],
        "substituteIds": [],
        "source": "DEMO official team sheet",
        "publishedAtUtc": "2026-11-29T17:40:00Z",
        "observedAtUtc": "2026-11-29T17:41:00Z",
    }
    data["opponent"]["goalkeepers"] = [
        {
            "playerId": "pl-ev-gk2",
            "playerName": "Ansel Brightwater",
            "isUsualStarter": False,
            "startsLast10": 0,
            "windowMatches": 10,
            "matchesInGoal": 0,
            "shotsOnTargetFaced": 0,
            "goalsConceded": 0,
            "source": "DEMO lineups and match statistics",
            "observedAtUtc": "2026-11-27T21:00:00Z",
        }
    ]
    data["referee"] = {
        "refereeId": "ref-demo-1",
        "name": "Corin Ashdale",
        "assignedAtUtc": "2026-11-26T19:00:00Z",
        "matches": 4,
        "penaltiesAwarded": 8,
        "leagueMatches": 30,
        "leaguePenaltiesPerMatch": "0.8000",
        "windowStartUtc": "2026-09-01T15:00:00Z",
        "windowEndUtc": "2026-11-20T15:00:00Z",
        "source": "DEMO referee assignments and match events",
        "observedAtUtc": "2026-11-26T19:00:00Z",
    }
    return data


def test_keeper_and_referee_fields_validate_round_trip_and_count_for_leakage() -> None:
    inp = StrategyInput.model_validate(_keeper_and_referee_data())
    assert inp.referee is not None and inp.referee.league_penalties_per_match == Decimal("0.8")
    assert inp.opponent.goalkeepers[0].is_usual_starter is False
    assert StrategyInput.model_validate(inp.model_dump(by_alias=True, mode="json")) == inp
    times = input_observation_times(inp)
    for stamp in (
        "2026-11-29T17:41:00Z",
        "2026-11-27T21:00:00Z",
        "2026-11-26T19:00:00Z",
        "2026-11-20T15:00:00Z",
    ):
        assert stamp in times


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("referee", "leaguePenaltiesPerMatch"), 0.8),
        (("referee", "assignedAtUtc"), "last week"),
        (("opponent", "goalkeepers", 0, "startsLast10"), "ten"),
    ],
)
def test_bad_keeper_and_referee_values_are_rejected(path: tuple[Any, ...], value: Any) -> None:
    data = _keeper_and_referee_data()
    target: Any = data
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        StrategyInput.model_validate(data)
