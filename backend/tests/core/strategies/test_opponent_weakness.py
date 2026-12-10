"""Tests for the opponent-weakness strategy skill (docs/STRATEGY_SKILLS.md, section 9).

All entities are fictional DEMO data.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    OPPONENT_WEAKNESS,
    OW_THRESHOLDS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategyResult,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input_data

ZONE_SRC = "DEMO zone feed"
FRESH = "2026-11-28T06:00:00Z"  # 1.5 days before NOW
STALE = "2026-11-21T06:00:00Z"  # more than 7 days before NOW
FUTURE = "2026-11-29T18:30:00Z"  # after NOW

WINGER_HISTORY = {
    "appearances": 30,
    "minutes": 2400,
    "shots": 64,
    "shotsOnTarget": 24,
    "goals": 8,
    "assists": 6,
}


def weakness(
    zone: str = "RIGHT_WING",
    metric: str = "SHOTS",
    index: str = "1.4",
    matches: int = 10,
    observed: str = FRESH,
) -> dict[str, Any]:
    return {
        "zone": zone,
        "metric": metric,
        "weaknessIndex": index,
        "matches": matches,
        "source": ZONE_SRC,
        "observedAtUtc": observed,
    }


def usage(zone: str, share: str, matches: int = 12, observed: str = FRESH) -> dict[str, Any]:
    return {
        "zone": zone,
        "share": share,
        "matches": matches,
        "source": "DEMO player tracking",
        "observedAtUtc": observed,
    }


DEFAULT_USAGE = [
    usage("RIGHT_WING", "0.6"),
    usage("RIGHT_HALF_SPACE", "0.2"),
    usage("CENTRE", "0.2"),
]
DEFAULT_WEAKNESS = [
    weakness(metric="SHOTS", index="1.4"),
    weakness(metric="SHOTS_ON_TARGET", index="1.3"),
    weakness(metric="GOALS", index="1.3"),
    weakness(metric="CHANCES_CREATED", index="1.2"),
]


def data(**over: Any) -> dict[str, Any]:
    """A right winger facing an opponent that concedes many shots down its left side."""
    d = demo_strategy_input_data()
    d["player"] = {**d["player"], "name": "Leo Marsh", "usualPosition": "RW"}
    d["matchRole"] = {**d["matchRole"], "position": "RW", "roleDescription": "Right winger"}
    d["history"] = {"ATTACKING": dict(WINGER_HISTORY)}
    d["zoneUsage"] = [dict(u) for u in DEFAULT_USAGE]
    d["opponent"] = {**d["opponent"], "zoneWeakness": [dict(w) for w in DEFAULT_WEAKNESS]}
    d.update(over)
    return d


def run(d: dict[str, Any] | None = None, **over: Any) -> StrategyAbstain | StrategySignalResult:
    return OPPONENT_WEAKNESS.evaluate(StrategyInput.model_validate(d if d is not None else data(**over)))


def signal(d: dict[str, Any] | None = None, **over: Any) -> StrategySignalResult:
    r = run(d, **over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(d: dict[str, Any] | None = None, **over: Any) -> StrategyAbstain:
    r = run(d, **over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def reasons(d: dict[str, Any] | None = None, **over: Any) -> str:
    return " ".join(abstain(d, **over).reasons)


def with_weakness(*items: dict[str, Any], **over: Any) -> dict[str, Any]:
    d = data(**over)
    d["opponent"]["zoneWeakness"] = list(items)
    return d


def prob(r: StrategySignalResult, market: str, line: str | None = None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


# Triggers -----------------------------------------------------------------


def test_fires_for_a_right_winger_against_a_weak_left_side_with_valid_output() -> None:
    r = signal()
    assert [s.key for s in r.signals] == ["opponent-weakness"]
    assert "Eastvale Rovers" in r.signals[0].headline
    assert "right wing" in r.signals[0].headline
    assert [f"{e.market}:{e.line}:{e.selection}" for e in r.estimates] == [
        "PLAYER_SHOTS:0.5:OVER",
        "PLAYER_SHOTS:1.5:OVER",
        "PLAYER_SHOTS:2.5:OVER",
        "PLAYER_SHOTS_ON_TARGET:0.5:OVER",
        "PLAYER_SHOTS_ON_TARGET:1.5:OVER",
        "ANYTIME_GOALSCORER:None:YES",
    ]
    # Chances created is only 20% above average (below the trigger), so no assist estimate.
    for e in r.estimates:
        assert re.fullmatch(r"[01]\.\d{4}", e.probability)
        assert Decimal(0) <= Decimal(e.probability) <= Decimal(1)
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    # The whole result round trips through the discriminated result type.
    TypeAdapter(StrategyResult).validate_python(r.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "opponent.zone") == "RIGHT_WING"
    assert feature(r, "opponent.zone_weakness") == "1.4000"
    assert feature(r, "opponent.zone_metric") == "SHOTS"
    assert "model.assumption_sensitivity" in keys


def test_matches_a_hand_calculation() -> None:
    r = signal()
    # Shots index 1.4 over 10 matches shrinks to 1 + 0.4 * 10 / 20 = 1.2 in RIGHT_WING (share 0.6).
    # The other zones have no data and count as league average: 0.6 * 1.2 + 0.4 = 1.12.
    assert feature(r, "opponent.zone_multiplier_shots") == "1.1200"
    # Own rate: 64 shots in 2400 minutes = 2.4 per 90, blended with the ATTACKING prior 2.2
    # at weight 2400 / (2400 + 900) = 8 / 11. Lambda = rate * 80 / 90 * 1.12.
    w = Decimal(2400) / Decimal(3300)
    rate = w * Decimal("2.4") + (1 - w) * Decimal("2.2")
    assert feature(r, "history.shots_per90") == str(rate.quantize(Decimal("0.0001")))
    assert feature(r, "model.history_weight") == str(w.quantize(Decimal("0.0001")))
    lam = rate * Decimal(80) / Decimal(90) * Decimal("1.12")
    assert feature(r, "opponent.lambda_shots") == str(lam.quantize(Decimal("0.0001")))
    expected = 1 - (-lam).exp()
    assert prob(r, "PLAYER_SHOTS", "0.5") == expected.quantize(Decimal("0.0001"))


def test_triggers_at_exactly_25_percent_above_average_but_not_below() -> None:
    assert signal(with_weakness(weakness(index="1.25"))).kind == "SIGNAL"
    text = reasons(with_weakness(weakness(index="1.24")))
    assert "not clearly weak" in text


@pytest.mark.parametrize(
    ("metric", "markets"),
    [
        ("SHOTS", ["PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER"]),
        ("SHOTS_ON_TARGET", ["PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER"]),
        ("GOALS", ["ANYTIME_GOALSCORER"]),
        ("CHANCES_CREATED", ["PLAYER_ASSIST"]),
        ("CROSSES", ["PLAYER_ASSIST"]),
    ],
)
def test_each_metric_triggers_and_only_moves_its_markets(metric: str, markets: list[str]) -> None:
    r = signal(with_weakness(weakness(metric=metric, index="1.5")))
    assert sorted({e.market for e in r.estimates}) == sorted(markets)
    assert feature(r, "opponent.zone_metric") == metric


def test_trigger_metric_drives_its_own_market_when_metrics_are_mixed() -> None:
    # Crosses are the weakness. Chances created is below average and must not drive the estimate.
    r = signal(
        with_weakness(
            weakness(metric="CROSSES", index="1.5"),
            weakness(metric="CHANCES_CREATED", index="0.8"),
        )
    )
    assert "crosses" in r.signals[0].headline
    assert feature(r, "opponent.zone_metric_assists") == "CROSSES"
    assert Decimal(feature(r, "opponent.zone_multiplier_assists")) > 1
    # The sensitivity is computed on the trigger metric, so it is not zero.
    assert Decimal(feature(r, "model.assumption_sensitivity")) > 0
    assert {e.market for e in r.estimates} == {"PLAYER_ASSIST"}


def test_trigger_metric_wins_over_a_weaker_preferred_metric_for_the_same_market() -> None:
    r = signal(
        with_weakness(
            weakness(metric="CROSSES", index="1.6"),
            weakness(metric="CHANCES_CREATED", index="1.3"),
        )
    )
    assert feature(r, "opponent.zone_metric") == "CROSSES"
    assert feature(r, "opponent.zone_metric_assists") == "CROSSES"


def test_markets_without_a_weakness_get_no_estimate() -> None:
    # Crosses are weak but shots are below average: no shots, shots on target or goalscorer estimate.
    r = signal(
        with_weakness(
            weakness(metric="CROSSES", index="1.5"),
            weakness(metric="SHOTS", index="0.7"),
        )
    )
    assert {e.market for e in r.estimates} == {"PLAYER_ASSIST"}
    keys = {f.key for f in r.features}
    assert "opponent.zone_multiplier_shots" not in keys
    assert "opponent.lambda_goals" not in keys


def test_a_second_weak_metric_adds_its_markets() -> None:
    r = signal(
        with_weakness(
            weakness(metric="CROSSES", index="1.5"),
            weakness(metric="SHOTS", index="1.3"),
        )
    )
    assert {e.market for e in r.estimates} == {
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST",
    }
    assert feature(r, "opponent.zone_metric_goals") == "SHOTS"


def test_abstains_when_strong_zones_elsewhere_cancel_the_weakness() -> None:
    d = with_weakness(
        weakness(zone="RIGHT_WING", index="1.3", matches=6),
        weakness(zone="CENTRE", index="0.4"),
    )
    d["zoneUsage"] = [usage("RIGHT_WING", "0.4"), usage("CENTRE", "0.35"), usage("LEFT_WING", "0.25")]
    assert "not in his favour" in reasons(d)


def test_short_history_is_pulled_towards_the_role_prior_and_never_gives_0_or_1() -> None:
    d = with_weakness(
        weakness(metric="SHOTS", index="1.4"),
        weakness(metric="GOALS", index="1.3"),
        weakness(metric="CHANCES_CREATED", index="1.5"),
    )
    d["history"] = {
        "ATTACKING": {
            "appearances": 5,
            "minutes": 450,
            "shots": 20,
            "shotsOnTarget": 10,
            "goals": 5,
            "assists": 0,
        }
    }
    r = signal(d)
    # Raw rates would be 1.0 goals per 90 (P about 0.62) and 0 assists (P exactly 0).
    assert Decimal("0") < prob(r, "PLAYER_ASSIST") < Decimal("0.2")
    assert prob(r, "ANYTIME_GOALSCORER") < Decimal("0.5")
    assert feature(r, "model.history_weight") == "0.3333"
    for e in r.estimates:
        assert Decimal("0.0001") <= Decimal(e.probability) <= Decimal("0.9999")


def test_weakness_outside_his_main_zone_does_not_trigger() -> None:
    text = reasons(with_weakness(weakness(zone="LEFT_WING", index="1.8")))
    assert "no data on what the opponent concedes in the right wing" in text


def test_main_zone_is_the_largest_share() -> None:
    d = with_weakness(weakness(zone="CENTRE", index="1.5"))
    d["zoneUsage"] = [usage("CENTRE", "0.5"), usage("RIGHT_WING", "0.3")]
    r = signal(d)
    assert feature(r, "opponent.zone") == "CENTRE"
    assert "centre" in r.signals[0].headline


# Abstain reasons ----------------------------------------------------------


def test_abstains_without_any_zone_data() -> None:
    assert "no zone data" in reasons(with_weakness())


def test_abstains_when_player_zone_is_unknown() -> None:
    assert "which part of the pitch" in reasons(zoneUsage=[])


@pytest.mark.parametrize(
    "zones",
    [
        [usage("RIGHT_WING", "0.4"), usage("CENTRE", "0.4")],  # tie at the top
        [usage("RIGHT_WING", "0.2"), usage("CENTRE", "0.2"), usage("LEFT_WING", "0.2")],  # too spread
        [usage("RIGHT_WING", "1.2")],  # impossible share
        [usage("RIGHT_WING", "-0.1"), usage("CENTRE", "0.5")],  # impossible share
    ],
)
def test_abstains_when_player_zone_is_ambiguous_or_invalid(zones: list[dict[str, Any]]) -> None:
    assert "which part of the pitch" in reasons(zoneUsage=zones)


def test_abstains_with_fewer_than_6_opponent_matches() -> None:
    text = reasons(with_weakness(weakness(matches=5)))
    assert "too few matches (fewer than 6)" in text
    assert signal(with_weakness(weakness(matches=6))).kind == "SIGNAL"


def test_abstains_when_the_zone_figures_cover_more_than_10_matches() -> None:
    assert "more than their last 10" in reasons(with_weakness(weakness(matches=11)))


def test_abstains_on_negative_weakness_index() -> None:
    assert "negative" in reasons(with_weakness(weakness(index="-0.5")))


def test_unusable_metric_in_main_zone_is_ignored_when_another_metric_is_usable() -> None:
    r = signal(with_weakness(weakness(metric="SHOTS", matches=4), weakness(metric="GOALS", index="1.5")))
    assert feature(r, "opponent.zone_metric") == "GOALS"
    assert {e.market for e in r.estimates} == {"ANYTIME_GOALSCORER"}


def test_abstains_on_stale_player_stats() -> None:
    d = data()
    d["timestamps"] = {**d["timestamps"], "statsAtUtc": STALE}
    assert "player statistics are too old (older than 7 days)" in reasons(d)


def test_abstains_on_missing_player_stats_date() -> None:
    d = data()
    d["timestamps"] = {**d["timestamps"], "statsAtUtc": None}
    assert "no player statistics with a known date" in reasons(d)


def test_abstains_on_stale_opponent_zone_figures() -> None:
    assert "opponent's zone figures are too old" in reasons(with_weakness(weakness(observed=STALE)))


def test_abstains_on_stale_player_zone_figures() -> None:
    assert "His zone figures are too old" in reasons(zoneUsage=[usage("RIGHT_WING", "0.6", observed=STALE)])


def test_stats_just_inside_7_days_are_fresh() -> None:
    edge = "2026-11-22T18:00:00Z"  # exactly 7 days before NOW
    d = with_weakness(weakness(observed=edge))
    d["zoneUsage"] = [usage("RIGHT_WING", "0.6", observed=edge)]
    d["timestamps"] = {**d["timestamps"], "statsAtUtc": edge}
    assert signal(d).kind == "SIGNAL"


def test_a_newer_entry_supersedes_an_older_stale_one() -> None:
    r = signal(with_weakness(weakness(index="1.1", observed=STALE), weakness(index="1.5")))
    assert feature(r, "opponent.zone_weakness") == "1.5000"


def test_abstains_on_stale_lineup() -> None:
    d = data()
    d["timestamps"] = {**d["timestamps"], "lineupAtUtc": "2026-11-29T15:00:00Z"}
    assert "lineup information is too old" in reasons(d)


def test_abstains_without_any_lineup() -> None:
    assert "no lineup yet" in reasons(lineupStatus="UNKNOWN")


def test_abstains_on_uncertain_role_with_unofficial_lineup() -> None:
    d = data(lineupStatus="EXPECTED")
    d["matchRole"] = {**d["matchRole"], "certainty": "UNCERTAIN"}
    assert "unsure about his role" in reasons(d)


def test_abstains_on_uncertain_minutes_and_short_minutes() -> None:
    assert "too unsure how long" in reasons(expectedMinutes={"minutes": 80, "certainty": "0.4"})
    assert "fewer than 30 minutes" in reasons(expectedMinutes={"minutes": 20, "certainty": "0.9"})


def test_abstains_without_enough_history_in_the_match_role() -> None:
    short = {**WINGER_HISTORY, "minutes": 300}
    assert "Not enough past playing time" in reasons(history={"ATTACKING": short})
    # History in another role group does not count for a winger's rates.
    assert "Not enough past playing time" in reasons(history={"DEFENSIVE": dict(WINGER_HISTORY)})


def test_abstains_for_a_goalkeeper() -> None:
    d = data(history={"GOALKEEPER": dict(WINGER_HISTORY)})
    d["matchRole"] = {**d["matchRole"], "position": "GK"}
    assert "Goalkeepers are not covered" in reasons(d)


# Leakage ------------------------------------------------------------------


def test_abstains_when_zone_weakness_is_dated_after_now() -> None:
    assert "dated after the decision time" in reasons(with_weakness(weakness(observed=FUTURE)))


def test_abstains_when_zone_usage_is_dated_after_now() -> None:
    assert "dated after the decision time" in reasons(zoneUsage=[usage("RIGHT_WING", "0.6", observed=FUTURE)])


def test_abstains_when_any_other_input_is_dated_after_now() -> None:
    snapshot = {
        "bookmaker": "DemoBook Alpha",
        "market": "PLAYER_SHOTS",
        "line": "0.5",
        "selection": "OVER",
        "odds": "1.80",
        "marketStatus": "OPEN",
        "dataSource": "DEMO",
        "capturedAtUtc": FUTURE,
    }
    assert "dated after the decision time" in reasons(oddsSnapshots=[snapshot])
    d = data()
    d["timestamps"] = {**d["timestamps"], "lineupAtUtc": FUTURE}
    assert "dated after the decision time" in reasons(d)


# Probabilities ------------------------------------------------------------


def test_probabilities_are_ordered_across_lines() -> None:
    r = signal()
    assert prob(r, "PLAYER_SHOTS", "0.5") > prob(r, "PLAYER_SHOTS", "1.5") > prob(r, "PLAYER_SHOTS", "2.5")
    assert prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5") > prob(r, "PLAYER_SHOTS_ON_TARGET", "1.5")
    assert prob(r, "PLAYER_SHOTS", "0.5") >= prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5")


def test_probability_rises_with_the_weakness_index() -> None:
    previous = Decimal(0)
    for index in ("1.25", "1.4", "1.6", "2.0", "2.5"):
        p = prob(signal(with_weakness(weakness(index=index))), "PLAYER_SHOTS", "0.5")
        assert p > previous
        previous = p


def test_more_opponent_matches_means_more_trust_in_the_index() -> None:
    p6 = prob(signal(with_weakness(weakness(index="1.5", matches=6))), "PLAYER_SHOTS", "0.5")
    p10 = prob(signal(with_weakness(weakness(index="1.5", matches=10))), "PLAYER_SHOTS", "0.5")
    assert p10 > p6


def test_bigger_share_in_the_weak_zone_raises_the_probability() -> None:
    low = signal(zoneUsage=[usage("RIGHT_WING", "0.4"), usage("CENTRE", "0.3")])
    high = signal(zoneUsage=[usage("RIGHT_WING", "0.8"), usage("CENTRE", "0.2")])
    assert prob(high, "PLAYER_SHOTS", "0.5") > prob(low, "PLAYER_SHOTS", "0.5")


def test_probability_rises_with_expected_minutes() -> None:
    previous = Decimal(0)
    for minutes in (30, 45, 60, 75, 90):
        p = prob(signal(expectedMinutes={"minutes": minutes, "certainty": "0.8"}), "ANYTIME_GOALSCORER")
        assert p > previous
        previous = p


def test_zone_multiplier_is_capped() -> None:
    d = with_weakness(weakness(index="9"))
    d["zoneUsage"] = [usage("RIGHT_WING", "1")]
    r = signal(d)
    assert feature(r, "opponent.zone_multiplier_shots") == "1.6000"


def test_does_not_stack_with_the_generic_context_multiplier() -> None:
    base = signal()
    d = data()
    d["team"] = {**d["team"], "attackIndex": "1.5"}
    d["opponent"]["defenceWeaknessIndex"] = "1.5"
    other = signal(d)
    assert base.estimates == other.estimates
    assert all(f.key != "context.multiplier" for f in base.features)


def test_is_deterministic_and_independent_of_list_order() -> None:
    a = signal()
    b = signal()
    assert a == b
    d = data()
    d["zoneUsage"] = list(reversed(d["zoneUsage"]))
    d["opponent"]["zoneWeakness"] = list(reversed(d["opponent"]["zoneWeakness"]))
    assert signal(d) == a


# Evidence -----------------------------------------------------------------


def test_confirmed_lineup_and_role_is_a_fact_and_zone_data_is_a_statistic() -> None:
    r = signal()
    kinds = [e.kind for e in r.evidence]
    assert "FACT" in kinds and "INFERENCE" in kinds
    fact = next(e for e in r.evidence if e.kind == "FACT")
    assert "official lineup lists Leo Marsh as right winger" in fact.text
    zone = r.evidence[0]
    assert zone.kind == "STATISTIC"
    assert zone.source == ZONE_SRC and zone.observed_at_utc == FRESH
    assert "40% more shots" in zone.text
    tactical = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert any("not a confirmed fact" in e.text for e in tactical)


def test_confirmed_lineup_with_inferred_role_separates_fact_from_inference() -> None:
    d = data()
    d["matchRole"] = {**d["matchRole"], "certainty": "INFERRED"}
    r = signal(d)
    facts = [e.text for e in r.evidence if e.kind == "FACT"]
    assert facts == ["Leo Marsh is in the official starting lineup."]
    assert any("does not say this directly" in e.text for e in r.evidence if e.kind == "INFERENCE")


def test_expected_lineup_is_never_a_fact() -> None:
    d = data(lineupStatus="EXPECTED")
    d["matchRole"] = {**d["matchRole"], "certainty": "INFERRED"}
    r = signal(d)
    assert all(e.kind != "FACT" for e in r.evidence)
    assert any("not official yet" in e.text for e in r.evidence)


def test_texts_use_plain_punctuation_and_no_profit_claims() -> None:
    r = signal()
    texts = [r.signals[0].headline, *(e.text for e in r.evidence), OPPONENT_WEAKNESS.plain_description]
    texts += [OPPONENT_WEAKNESS.description, *abstain(with_weakness()).reasons]
    for t in texts:
        assert re.search(r"[\u2013\u2014]|-{2}", t) is None, t
        assert "guarantee" not in t.lower()


# No float -----------------------------------------------------------------


def test_rejects_float_inputs_and_emits_no_floats() -> None:
    with pytest.raises(ValidationError):
        StrategyInput.model_validate(with_weakness(weakness(index=1.4)))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        StrategyInput.model_validate(data(zoneUsage=[usage("RIGHT_WING", 0.6)]))  # type: ignore[arg-type]
    r = signal()
    for f in r.features:
        assert not isinstance(f.value, float), f.key
    for e in r.estimates:
        assert isinstance(e.probability, str)


# Registry -----------------------------------------------------------------


def test_registered_as_implemented_and_on_by_default() -> None:
    meta = get_strategy_meta("opponent-weakness")
    assert meta is not None and meta.status == "IMPLEMENTED" and meta.version == "1.1.0"
    assert get_strategy_skill("opponent-weakness") is OPPONENT_WEAKNESS
    assert IMPLEMENTED_SKILLS["opponent-weakness"] is OPPONENT_WEAKNESS
    assert default_strategy_toggles()["opponent-weakness"] is True
    assert list(meta.relevant_markets) == list(OPPONENT_WEAKNESS.relevant_markets)
    assert len(STRATEGY_REGISTRY) == 11


def test_thresholds_match_the_spec() -> None:
    assert OW_THRESHOLDS.trigger_index == Decimal("1.25")
    assert OW_THRESHOLDS.min_opponent_matches == 6
    assert OW_THRESHOLDS.max_opponent_matches == 10
    assert OW_THRESHOLDS.max_stats_age_days == 7


def test_now_is_the_demo_decision_time() -> None:
    # Guards the fixture: every fresh time above is before NOW.
    assert NOW == "2026-11-29T18:00:00Z"
