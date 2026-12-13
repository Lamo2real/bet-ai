"""goalkeeper-change skill: trigger, abstain reasons, FACT versus INFERENCE, model, leakage.

All clubs, players and sources are fictional DEMO data.
"""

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
    GK_THRESHOLDS,
    GOALKEEPER_CHANGE,
    IMPLEMENTED_SKILLS,
    SPECIFICITY_ORDER,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input_data

PLAYER = "pl-demo-9"
USUAL_GK = "pl-ev-gk1"
BACKUP_GK = "pl-ev-gk2"
LINEUP_SOURCE = "DEMO official team sheet"
GK_SOURCE = "DEMO lineups and match statistics"
STATS_AT = "2026-11-28T06:00:00Z"
FUTURE = "2026-11-29T18:30:00Z"


def _keeper(pid: str, name: str, usual: bool, starts: int, n: int, sot: int, goals: int) -> dict[str, Any]:
    return {
        "playerId": pid,
        "playerName": name,
        "isUsualStarter": usual,
        "startsLast10": starts,
        "windowMatches": 10,
        "matchesInGoal": n,
        "shotsOnTargetFaced": sot,
        "goalsConceded": goals,
        "source": GK_SOURCE,
        "observedAtUtc": STATS_AT,
    }


def base_data() -> dict[str, Any]:
    data = demo_strategy_input_data()
    data["player"] = {"id": PLAYER, "name": "Marlon Keddie", "team": "Northbridge FC", "usualPosition": "ST"}
    data["matchRole"] = {
        "position": "ST",
        "roleDescription": "Striker",
        "certainty": "CONFIRMED",
        "source": "DEMO lineup feed",
        "observedAtUtc": "2026-11-29T17:45:00Z",
    }
    data["history"] = {
        "ATTACKING": {
            "appearances": 30,
            "minutes": 2400,
            "shots": 90,
            "shotsOnTarget": 36,
            "goals": 12,
            "assists": 4,
        }
    }
    data["expectedMinutes"] = {"minutes": 85, "certainty": "0.9"}
    data["opponent"] = {
        "name": "Eastvale Rovers",
        "defenceWeaknessIndex": 1,
        "lineup": {
            "status": "CONFIRMED",
            "starterIds": [BACKUP_GK, "pl-ev-2", "pl-ev-3"],
            "substituteIds": ["pl-ev-12"],
            "source": LINEUP_SOURCE,
            "publishedAtUtc": "2026-11-29T17:40:00Z",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
        "goalkeepers": [
            _keeper(USUAL_GK, "Piet Lorrimer", True, 9, 9, 40, 9),
            _keeper(BACKUP_GK, "Ansel Brightwater", False, 1, 1, 5, 1),
        ],
    }
    return data


def make(mutate: Any = None) -> StrategyInput:
    data = base_data()
    if mutate is not None:
        mutate(data)
    return StrategyInput.model_validate(data)


def run(mutate: Any = None) -> StrategyAbstain | StrategySignalResult:
    return GOALKEEPER_CHANGE.evaluate(make(mutate))


def signal(mutate: Any = None) -> StrategySignalResult:
    r = run(mutate)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def reasons(mutate: Any = None) -> str:
    r = run(mutate)
    assert isinstance(r, StrategyAbstain), f"expected ABSTAIN, got {r}"
    return " ".join(r.reasons)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def p_goal(r: StrategySignalResult) -> Decimal:
    return Decimal(r.estimates[0].probability)


# ---------------------------------------------------------------------------
# Signal, output shape, FACT versus INFERENCE
# ---------------------------------------------------------------------------


def test_fires_when_the_official_lineup_names_the_stand_in_keeper() -> None:
    r = signal()
    assert r.signals[0].key == "goalkeeper-change"
    assert "Ansel Brightwater" in r.signals[0].headline and "Piet Lorrimer" in r.signals[0].headline
    assert [(e.market, e.line, e.selection) for e in r.estimates] == [("ANYTIME_GOALSCORER", None, "YES")]
    e = r.estimates[0]
    assert re.fullmatch(r"\d\.\d{4}", e.probability)
    OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
        assert re.search("[–—]|--", ev.text) is None
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))
    assert feature(r, "opponent.goalkeeper_change") is True
    assert feature(r, "opponent.goalkeeper_in_goal") == BACKUP_GK
    assert feature(r, "opponent.goalkeeper_usual") == USUAL_GK
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))


def test_the_lineup_is_fact_the_records_are_statistics_and_the_effect_is_inference() -> None:
    r = signal()
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert facts[0].source == LINEUP_SOURCE and "official lineup names Ansel Brightwater" in facts[0].text
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert len(stats) == 2 and all(e.source == GK_SOURCE for e in stats)
    inference = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inference) == 1
    assert inference[0].source == "goalkeeper-change v1.0.0"
    assert "not a fact" in inference[0].text and inference[0].observed_at_utc == NOW


# ---------------------------------------------------------------------------
# Model
# ---------------------------------------------------------------------------


def test_matches_the_documented_formula() -> None:
    r = signal()
    t = GK_THRESHOLDS
    usual = (Decimal(9) + t.prior_goals_per_sot * 40) / (Decimal(40) + 40)
    backup = (Decimal(1) + t.prior_goals_per_sot * t.backup_prior_uplift * 40) / (Decimal(5) + 40)
    factor = min(backup / usual, t.max_factor)
    w = Decimal(2400) / (Decimal(2400) + 900)
    sot90 = w * (Decimal(36) / 2400 * 90) + (1 - w) * t.prior_sot90
    conversion = (Decimal(12) + t.prior_conversion * 10) / (Decimal(36) + 10)
    lam = sot90 * Decimal(85) / 90 * conversion * factor
    assert feature(r, "opponent.goalkeeper_usual_goals_per_sot") == f"{to_places(usual, 4)}"
    assert feature(r, "opponent.goalkeeper_backup_goals_per_sot") == f"{to_places(backup, 4)}"
    assert feature(r, "opponent.goalkeeper_factor") == f"{to_places(factor, 4)}"
    assert p_goal(r) == to_places(1 - (-lam).exp(), 4)
    assert Decimal(feature(r, "model.goalkeeper_goal_uplift")) > 0


def test_the_factor_is_capped() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][1].update(shotsOnTargetFaced=40, goalsConceded=30)

    r = signal(m)
    assert Decimal(feature(r, "opponent.goalkeeper_raw_factor")) > GK_THRESHOLDS.max_factor
    assert feature(r, "opponent.goalkeeper_factor") == "1.2500"


def test_a_stand_in_with_no_record_is_shrunk_to_a_slightly_worse_prior() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][1].update(matchesInGoal=0, shotsOnTargetFaced=0, goalsConceded=0)
        d["opponent"]["goalkeepers"][0].update(shotsOnTargetFaced=40, goalsConceded=12)

    r = signal(m)
    assert feature(r, "opponent.goalkeeper_backup_goals_per_sot") == "0.3300"
    assert feature(r, "opponent.goalkeeper_usual_goals_per_sot") == "0.3000"
    assert feature(r, "opponent.goalkeeper_factor") == "1.1000"


def test_abstains_when_the_stand_in_is_not_clearly_weaker() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][1].update(shotsOnTargetFaced=60, goalsConceded=6)

    assert "does not look clearly weaker" in reasons(m)


def test_a_stronger_effect_or_more_minutes_means_a_higher_chance() -> None:
    def weaker(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][1].update(shotsOnTargetFaced=20, goalsConceded=9)

    assert p_goal(signal(weaker)) > p_goal(signal())

    def minutes(n: int) -> Any:
        return lambda d: d.update(expectedMinutes={"minutes": n, "certainty": "0.9"})

    assert p_goal(signal(minutes(90))) > p_goal(signal(minutes(50)))


# ---------------------------------------------------------------------------
# Abstain
# ---------------------------------------------------------------------------


def test_abstains_without_an_opponent_lineup() -> None:
    assert "no lineup yet" in reasons(lambda d: d["opponent"].pop("lineup"))


def test_abstains_on_an_expected_lineup_because_only_the_official_sheet_is_a_fact() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["lineup"]["status"] = "EXPECTED"

    assert "not official yet" in reasons(m)


def test_abstains_when_the_usual_keeper_starts() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["lineup"]["starterIds"] = [USUAL_GK, "pl-ev-2"]

    assert "the usual goalkeeper, starts in goal" in reasons(m)


def test_abstains_without_a_keeper_record_or_with_two_keepers_named() -> None:
    assert "does not name a goalkeeper" in reasons(lambda d: d["opponent"].update(goalkeepers=[]))

    def two(d: dict[str, Any]) -> None:
        d["opponent"]["lineup"]["starterIds"] = [USUAL_GK, BACKUP_GK]

    assert "more than one goalkeeper" in reasons(two)


def test_abstains_when_the_usual_keeper_is_unknown() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][0]["isUsualStarter"] = False

    assert "usual goalkeeper is" in reasons(m)


def test_abstains_when_the_usual_keeper_started_too_few_matches() -> None:
    def m(d: dict[str, Any]) -> None:
        d["opponent"]["goalkeepers"][0]["startsLast10"] = 4

    assert "too few recent matches" in reasons(m)


def test_abstains_on_stale_data() -> None:
    def old_keepers(d: dict[str, Any]) -> None:
        for g in d["opponent"]["goalkeepers"]:
            g["observedAtUtc"] = "2026-10-01T00:00:00Z"

    assert "goalkeeper records are too old" in reasons(old_keepers)

    def old_lineup(d: dict[str, Any]) -> None:
        d["opponent"]["lineup"]["observedAtUtc"] = "2026-11-29T10:00:00Z"
        d["opponent"]["lineup"]["publishedAtUtc"] = "2026-11-29T10:00:00Z"

    assert "opponent's lineup information is too old" in reasons(old_lineup)
    assert "player statistics are too old" in reasons(
        lambda d: d["timestamps"].update(statsAtUtc="2026-10-01T00:00:00Z")
    )


@pytest.mark.parametrize(
    ("position", "group"),
    [("CB", "DEFENSIVE"), ("CM", "MIDFIELD")],
)
def test_abstains_for_players_not_in_an_attacking_role(position: str, group: str) -> None:
    def m(d: dict[str, Any]) -> None:
        d["matchRole"]["position"] = position
        d["history"] = {group: d["history"]["ATTACKING"]}

    assert "only covers attacking roles" in reasons(m)


def test_abstains_on_an_uncertain_role_short_minutes_or_thin_history() -> None:
    assert "unsure about his role" in reasons(lambda d: d["matchRole"].update(certainty="UNCERTAIN"))
    assert "fewer than 30 minutes" in reasons(
        lambda d: d.update(expectedMinutes={"minutes": 20, "certainty": "0.9"})
    )
    assert "too unsure how long" in reasons(
        lambda d: d.update(expectedMinutes={"minutes": 85, "certainty": "0.3"})
    )
    assert "Not enough past playing time" in reasons(lambda d: d["history"]["ATTACKING"].update(minutes=300))


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d["opponent"]["lineup"].update(observedAtUtc=FUTURE),
        lambda d: d["opponent"]["goalkeepers"][1].update(observedAtUtc=FUTURE),
        lambda d: d["timestamps"].update(statsAtUtc=FUTURE),
    ],
)
def test_abstains_on_data_dated_after_the_decision_time(mutate: Any) -> None:
    assert "dated after the decision time" in reasons(mutate)


def test_now_is_the_reference_time() -> None:
    data = copy.deepcopy(base_data())
    data["now"] = "2026-11-29T17:50:00Z"
    assert isinstance(GOALKEEPER_CHANGE.evaluate(StrategyInput.model_validate(data)), StrategySignalResult)


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented_on_by_default_and_ranked_before_opponent_weakness() -> None:
    meta = get_strategy_meta("goalkeeper-change")
    assert meta is not None and meta.status == "IMPLEMENTED" and meta.version == "1.0.0"
    assert list(meta.relevant_markets) == ["ANYTIME_GOALSCORER"]
    assert get_strategy_skill("goalkeeper-change") is GOALKEEPER_CHANGE
    assert IMPLEMENTED_SKILLS["goalkeeper-change"] is GOALKEEPER_CHANGE
    assert default_strategy_toggles()["goalkeeper-change"] is True
    assert any(s.key == "goalkeeper-change" for s in STRATEGY_REGISTRY)
    order = list(SPECIFICITY_ORDER)
    assert (
        order.index("formation-change") < order.index("goalkeeper-change") < order.index("opponent-weakness")
    )
    assert re.search("[–—]|--", GOALKEEPER_CHANGE.plain_description) is None
    assert re.search("[–—]|--", GOALKEEPER_CHANGE.description) is None
