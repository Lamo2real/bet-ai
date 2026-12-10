"""Tests for the substitution-tactical-change skill (in play). All data is fictional DEMO data."""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.decimals import to_places
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    OUTFIELD_ROLE_PRIORS,
    STC_THRESHOLDS,
    STRATEGY_REGISTRY,
    SUBSTITUTION_TACTICAL_CHANGE,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
    is_in_play_skill,
    substitution_tactical_change_triggers,
)
from demo import demo_strategy_input_data

NOW = "2026-11-29T18:00:00Z"
PLAYER = "pl-demo-1"
TEAM = "Northbridge FC"
FEED = "DEMO live feed"


def event(kind: str = "SUBSTITUTION", **over: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "kind": kind,
        "matchMinute": 60,
        "team": TEAM,
        "source": FEED,
        "occurredAtUtc": "2026-11-29T17:59:30Z",
        "observedAtUtc": "2026-11-29T17:59:33Z",
    }
    if kind == "SUBSTITUTION":
        data.update({"playerInId": PLAYER, "playerOutId": "pl-demo-9", "newPosition": "ST"})
    elif kind == "POSITION_CHANGE":
        data.update({"playerId": PLAYER, "newPosition": "ST"})
    data.update(over)
    return data


def price(market: str, line: str | None, selection: str, **over: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "bookmaker": "DemoBook Alpha",
        "market": market,
        "line": line,
        "selection": selection,
        "odds": "3.10",
        "marketStatus": "OPEN",
        "inPlay": True,
        "dataSource": "DEMO",
        "capturedAtUtc": "2026-11-29T17:59:55Z",
    }
    data.update(over)
    return data


def all_prices(**over: Any) -> list[dict[str, Any]]:
    return [
        price("PLAYER_SHOTS", "1.5", "OVER", **over),
        price("PLAYER_SHOTS", "0.5", "OVER", **over),
        price("PLAYER_SHOTS_ON_TARGET", "0.5", "OVER", **over),
        price("ANYTIME_GOALSCORER", None, "YES", **over),
    ]


def live(events: list[dict[str, Any]] | None = None, **over: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "matchMinute": 61,
        "feedDelaySeconds": "4",
        "events": [event()] if events is None else events,
        "source": FEED,
        "observedAtUtc": "2026-11-29T17:59:58Z",
    }
    data.update(over)
    return data


def make(**over: Any) -> StrategyInput:
    data = demo_strategy_input_data()
    data["live"] = live()
    data["oddsSnapshots"] = all_prices()
    data.update(over)
    return StrategyInput.model_validate(data)


def run(**over: Any) -> StrategyAbstain | StrategySignalResult:
    return SUBSTITUTION_TACTICAL_CHANGE.evaluate(make(**over))


def signal(**over: Any) -> StrategySignalResult:
    r = run(**over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(**over: Any) -> StrategyAbstain:
    r = run(**over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def has_reason(r: StrategyAbstain, fragment: str) -> bool:
    return any(fragment in reason for reason in r.reasons)


def prob(r: StrategySignalResult, market: str, line: str | None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


# Triggers ---------------------------------------------------------------------


def test_substitute_coming_on_in_a_new_role_group_gives_a_valid_signal() -> None:
    r = signal()
    assert r.signals[0].key == "substitution-tactical-change"
    assert r.signals[0].headline == (
        "Tom Ashby came on as a substitute in minute 60 and plays as striker (ST)."
    )
    assert [f"{e.market}:{e.line}:{e.selection}" for e in r.estimates] == [
        "PLAYER_SHOTS:0.5:OVER",
        "PLAYER_SHOTS:1.5:OVER",
        "PLAYER_SHOTS_ON_TARGET:0.5:OVER",
        "ANYTIME_GOALSCORER:None:YES",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert 0 <= Decimal(e.probability) <= 1
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "live.role_change") is True
    assert feature(r, "live.event_kind") == "SUBSTITUTION"
    assert feature(r, "live.previous_position") == "CB"
    assert feature(r, "live.new_position") == "ST"
    assert feature(r, "live.minutes_remaining") == Decimal(29)
    assert substitution_tactical_change_triggers(make())


def test_position_change_from_defence_to_attack_for_a_starter() -> None:
    base = demo_strategy_input_data()
    role = dict(base["matchRole"], position="CB", roleDescription="Centre-back")
    r = signal(matchRole=role, live=live([event("POSITION_CHANGE")]))
    assert r.signals[0].headline == "Tom Ashby moved from centre-back to striker (ST) in minute 60."
    assert feature(r, "live.previous_position") == "CB"
    assert feature(r, "live.event_kind") == "POSITION_CHANGE"
    # His shot count so far is unknown after a position change, so only the goal market is priced.
    assert [e.market for e in r.estimates] == ["ANYTIME_GOALSCORER"]


def test_position_change_alone_without_shot_markets_abstains_when_only_shot_prices_exist() -> None:
    base = demo_strategy_input_data()
    role = dict(base["matchRole"], position="CB")
    r = abstain(
        matchRole=role,
        live=live([event("POSITION_CHANGE")]),
        oddsSnapshots=[price("PLAYER_SHOTS", "0.5", "OVER")],
    )
    assert has_reason(r, "No bookmaker offers in-play prices")


@pytest.mark.parametrize(
    "events",
    [
        [],
        # comes on in his usual kind of role
        [event(newPosition="LB")],
        # another player comes on
        [event(playerInId="pl-demo-7")],
        # he is the one taken off
        [event(playerInId="pl-demo-7", playerOutId=PLAYER)],
        # the feed does not say where he plays
        [event(newPosition=None)],
        # a team shape change alone names no player role
        [event("FORMATION_CHANGE", newFormation="3-5-2")],
        # starter listed as ST moves to ST, then CF: no change of role group
        [
            event("POSITION_CHANGE", newPosition="ST", matchMinute=50),
            event("POSITION_CHANGE", newPosition="CF"),
        ],
        # comes on as goalkeeper
        [event(newPosition="GK")],
    ],
)
def test_no_trigger_cases_abstain(events: list[dict[str, Any]]) -> None:
    inp = make(live=live(events))
    assert not substitution_tactical_change_triggers(inp)
    r = SUBSTITUTION_TACTICAL_CHANGE.evaluate(inp)
    assert isinstance(r, StrategyAbstain)
    assert has_reason(r, "no substitution or position change")


def test_the_latest_move_is_compared_with_his_position_on_the_pitch_before_it() -> None:
    base = demo_strategy_input_data()
    role = dict(base["matchRole"], position="CB")
    events = [
        event("POSITION_CHANGE", matchMinute=55, occurredAtUtc="2026-11-29T17:58:00Z"),
        event("POSITION_CHANGE", newPosition="CB"),
    ]
    r = signal(matchRole=role, live=live(events))
    assert feature(r, "live.previous_position") == "ST"
    assert feature(r, "live.new_position") == "CB"
    assert r.signals[0].headline == "Tom Ashby moved from striker to centre-back (CB) in minute 60."


# Abstain reasons --------------------------------------------------------------


def test_no_live_feed_abstains() -> None:
    r = abstain(live=None)
    assert has_reason(r, "no live match data")
    assert not substitution_tactical_change_triggers(make(live=None))


def test_default_pre_match_input_abstains_because_there_is_no_live_feed() -> None:
    r = SUBSTITUTION_TACTICAL_CHANGE.evaluate(StrategyInput.model_validate(demo_strategy_input_data()))
    assert isinstance(r, StrategyAbstain)
    assert has_reason(r, "no live match data")


@pytest.mark.parametrize("delay", ["10", "12.5", "60"])
def test_latency_gate_abstains_at_or_above_ten_seconds(delay: str) -> None:
    r = abstain(live=live(feedDelaySeconds=delay))
    assert has_reason(r, "live feed is too slow")


def test_latency_just_under_the_gate_is_allowed() -> None:
    signal(live=live(feedDelaySeconds="9.9"))


def test_stale_live_state_abstains() -> None:
    r = abstain(live=live(observedAtUtc="2026-11-29T17:59:45Z"))
    assert has_reason(r, "live match data is too old")


def test_event_delivered_late_abstains() -> None:
    r = abstain(live=live([event(observedAtUtc="2026-11-29T17:59:45Z")]))
    assert has_reason(r, "reported the change too late")


def test_event_too_long_ago_abstains() -> None:
    old = event(occurredAtUtc="2026-11-29T17:57:50Z", observedAtUtc="2026-11-29T17:57:52Z")
    r = abstain(live=live([old]))
    assert has_reason(r, "happened too long ago")


def test_taken_off_again_abstains() -> None:
    off = event(
        playerInId="pl-demo-8",
        playerOutId=PLAYER,
        newPosition="CB",
        matchMinute=61,
        occurredAtUtc="2026-11-29T17:59:40Z",
        observedAtUtc="2026-11-29T17:59:42Z",
    )
    r = abstain(live=live([event(), off]))
    assert has_reason(r, "taken off again")


def test_red_card_abstains() -> None:
    red = event("RED_CARD", playerId="pl-demo-30", team="Eastvale Rovers", matchMinute=40)
    r = abstain(live=live([red, event()]))
    assert has_reason(r, "red card")


def test_already_scored_abstains() -> None:
    goal = event(
        "GOAL",
        playerId=PLAYER,
        matchMinute=61,
        occurredAtUtc="2026-11-29T17:59:50Z",
        observedAtUtc="2026-11-29T17:59:52Z",
    )
    r = abstain(live=live([event(), goal]))
    assert has_reason(r, "already scored")


def test_too_few_minutes_left_abstains() -> None:
    r = abstain(live=live([event(matchMinute=84)], matchMinute=85))
    assert has_reason(r, "minutes of normal time are left")


def test_missing_stats_abstains() -> None:
    r = abstain(timestamps={"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": None})
    assert has_reason(r, "no player statistics")


def test_stale_stats_abstain() -> None:
    r = abstain(timestamps={"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": "2026-11-10T06:00:00Z"})
    assert has_reason(r, "statistics are too old")


def test_short_history_abstains() -> None:
    small = {"appearances": 3, "minutes": 200, "shots": 1, "shotsOnTarget": 0, "goals": 0, "assists": 0}
    r = abstain(history={"DEFENSIVE": small})
    assert has_reason(r, "Not enough past playing time")


def test_no_in_play_prices_abstains() -> None:
    pre_match = [price("PLAYER_SHOTS", "0.5", "OVER", inPlay=False)]
    r = abstain(oddsSnapshots=pre_match)
    assert has_reason(r, "No bookmaker offers in-play prices")
    assert has_reason(abstain(oddsSnapshots=[]), "No bookmaker offers in-play prices")


def test_unpriceable_selections_do_not_count() -> None:
    r = abstain(oddsSnapshots=[price("PLAYER_SHOTS", "0.5", "UNDER"), price("PLAYER_ASSIST", None, "YES")])
    assert has_reason(r, "No bookmaker offers in-play prices")


def test_stale_in_play_prices_abstain() -> None:
    r = abstain(oddsSnapshots=all_prices(capturedAtUtc="2026-11-29T17:59:40Z"))
    assert has_reason(r, "in-play prices are too old")


@pytest.mark.parametrize("status", ["SUSPENDED", "CLOSED"])
def test_suspended_or_closed_markets_abstain(status: str) -> None:
    r = abstain(oddsSnapshots=all_prices(marketStatus=status))
    assert has_reason(r, "suspended or closed")


def test_only_the_latest_price_per_bookmaker_counts() -> None:
    snaps = [
        price("ANYTIME_GOALSCORER", None, "YES", capturedAtUtc="2026-11-29T17:59:52Z"),
        price("ANYTIME_GOALSCORER", None, "YES", marketStatus="SUSPENDED"),
    ]
    assert has_reason(abstain(oddsSnapshots=snaps), "suspended or closed")


@pytest.mark.parametrize("reverse", [False, True])
def test_same_capture_time_prefers_the_suspended_snapshot_in_any_order(reverse: bool) -> None:
    snaps = [
        price("ANYTIME_GOALSCORER", None, "YES"),
        price("ANYTIME_GOALSCORER", None, "YES", marketStatus="SUSPENDED"),
    ]
    if reverse:
        snaps.reverse()
    assert has_reason(abstain(oddsSnapshots=snaps), "suspended or closed")


def test_same_capture_time_and_status_is_independent_of_order() -> None:
    snaps = [
        price("ANYTIME_GOALSCORER", None, "YES", odds="3.10"),
        price("ANYTIME_GOALSCORER", None, "YES", odds="2.90"),
    ]
    a = signal(oddsSnapshots=snaps)
    b = signal(oddsSnapshots=list(reversed(snaps)))
    assert a == b


def test_exposes_the_sensitivity_key_the_engine_and_backtest_read() -> None:
    keys = [f.key for f in signal().features]
    assert "model.assumption_sensitivity" in keys
    assert "live.model.assumption_sensitivity" not in keys


def test_only_open_fresh_markets_get_estimates() -> None:
    snaps = [
        price("PLAYER_SHOTS", "0.5", "OVER", marketStatus="SUSPENDED"),
        price("PLAYER_SHOTS_ON_TARGET", "0.5", "OVER", capturedAtUtc="2026-11-29T17:59:00Z"),
        price("ANYTIME_GOALSCORER", None, "YES", bookmaker="DemoBook Beta"),
    ]
    r = signal(oddsSnapshots=snaps)
    assert [e.market for e in r.estimates] == ["ANYTIME_GOALSCORER"]


def test_several_reasons_are_reported_together() -> None:
    r = abstain(live=live(feedDelaySeconds="15", observedAtUtc="2026-11-29T17:59:00Z"), oddsSnapshots=[])
    assert len(r.reasons) >= 3


# Leakage ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "over",
    [
        {"live": live(observedAtUtc="2026-11-29T18:00:05Z")},
        {"live": live([event(occurredAtUtc="2026-11-29T18:00:01Z", observedAtUtc="2026-11-29T18:00:02Z")])},
        {"oddsSnapshots": all_prices(capturedAtUtc="2026-11-29T18:00:01Z")},
        {"timestamps": {"lineupAtUtc": "2026-11-29T17:45:00Z", "statsAtUtc": "2026-11-30T06:00:00Z"}},
        {
            "minutesHistory": [
                {
                    "fixtureId": "fx-demo-9",
                    "kickoffUtc": "2026-12-05T15:00:00Z",
                    "started": True,
                    "minutes": 90,
                    "source": "DEMO stats",
                    "observedAtUtc": "2026-11-29T10:00:00Z",
                }
            ]
        },
    ],
)
def test_any_data_dated_after_now_abstains(over: dict[str, Any]) -> None:
    r = abstain(**over)
    assert r.reasons == [
        "Some data is dated after the decision time. We never use information from the future."
    ]


# Numbers ----------------------------------------------------------------------


def test_matches_the_documented_formula_for_shots_over_half() -> None:
    r = signal()
    # ATTACKING history: 270 minutes, 7 shots. Remaining 90 - 61 = 29 minutes, context 1.
    w = Decimal(270) / Decimal(270 + STC_THRESHOLDS.prior_strength_minutes)
    rate = w * (Decimal(7) / Decimal(270) * 90) + (1 - w) * OUTFIELD_ROLE_PRIORS["ST"].shots
    lam = rate * 29 / 90
    assert str(prob(r, "PLAYER_SHOTS", "0.5")) == format(to_places(1 - (-lam).exp(), 4), "f")
    assert feature(r, "live.model.history_weight") == format(to_places(w, 4), "f")


def test_probabilities_are_ordered_sensibly() -> None:
    r = signal()
    assert prob(r, "PLAYER_SHOTS", "0.5") > prob(r, "PLAYER_SHOTS", "1.5")
    assert prob(r, "PLAYER_SHOTS", "0.5") >= prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5")
    assert prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5") > prob(r, "ANYTIME_GOALSCORER", None)


def test_more_minutes_left_means_higher_probabilities() -> None:
    early = signal(live=live([event(matchMinute=30)], matchMinute=31))
    late = signal(live=live([event(matchMinute=70)], matchMinute=71))
    for e_early, e_late in zip(early.estimates, late.estimates, strict=True):
        assert Decimal(e_early.probability) > Decimal(e_late.probability)


def test_more_attacking_new_role_means_higher_probabilities() -> None:
    wide = signal(live=live([event(newPosition="LW")]))
    central = signal(live=live([event(newPosition="ST")]))
    assert prob(central, "PLAYER_SHOTS", "0.5") > prob(wide, "PLAYER_SHOTS", "0.5")


def test_context_multiplier_raises_probabilities() -> None:
    weak_opp = signal(opponent={"name": "Eastvale Rovers", "defenceWeaknessIndex": "1.3"})
    normal = signal()
    assert prob(weak_opp, "ANYTIME_GOALSCORER", None) > prob(normal, "ANYTIME_GOALSCORER", None)


def test_signal_expires_shortly_after_the_event() -> None:
    r = signal()
    assert feature(r, "live.expires_at_utc") == "2026-11-29T18:01:30Z"
    assert feature(r, "live.event_age_seconds") == "30.0000"


def test_deterministic_and_independent_of_snapshot_and_event_order() -> None:
    a = run()
    b = run()
    assert a == b
    other = event("FORMATION_CHANGE", newFormation="4-2-3-1", matchMinute=20)
    c = run(oddsSnapshots=list(reversed(all_prices())), live=live([event(), other]))
    d = run(live=live([other, event()]))
    assert isinstance(c, StrategySignalResult) and isinstance(d, StrategySignalResult)
    assert c.estimates == a.estimates == d.estimates  # type: ignore[union-attr]


def test_no_float_values_in_the_output() -> None:
    r = signal()
    for f in r.features:
        assert not isinstance(f.value, float)
    for e in r.estimates:
        assert isinstance(e.probability, str)


def test_float_inputs_are_rejected() -> None:
    with pytest.raises(ValidationError):
        make(live=live(feedDelaySeconds=4.5))


# Evidence ---------------------------------------------------------------------


def test_feed_report_is_a_fact_and_the_tactical_reading_is_an_inference() -> None:
    r = signal()
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 2
    assert all(e.source == FEED for e in facts)
    assert "came on as a substitute in minute 60" in facts[0].text
    assert facts[0].observed_at_utc == "2026-11-29T17:59:33Z"
    inferences = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inferences) == 1 and "not a confirmed fact" in inferences[0].text
    market = [e for e in r.evidence if e.kind == "MARKET"]
    assert len(market) == 1 and market[0].observed_at_utc == "2026-11-29T17:59:55Z"
    assert any(e.kind == "STATISTIC" for e in r.evidence)
    for e in r.evidence:
        assert re.search("[–—]|--", e.text) is None
        assert "guarantee" not in e.text.lower()


# Registry ---------------------------------------------------------------------


def test_registered_as_implemented_and_off_by_default_as_an_in_play_skill() -> None:
    meta = get_strategy_meta("substitution-tactical-change")
    assert meta is not None and meta.status == "IMPLEMENTED" and meta.version == "1.0.0"
    assert get_strategy_skill("substitution-tactical-change") is SUBSTITUTION_TACTICAL_CHANGE
    assert IMPLEMENTED_SKILLS["substitution-tactical-change"] is SUBSTITUTION_TACTICAL_CHANGE
    assert default_strategy_toggles()["substitution-tactical-change"] is False
    assert is_in_play_skill("substitution-tactical-change")
    assert len(STRATEGY_REGISTRY) == 11
    assert re.search("[–—]|--", SUBSTITUTION_TACTICAL_CHANGE.plain_description) is None
    assert list(meta.relevant_markets) == ["PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER"]
