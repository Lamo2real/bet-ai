"""Expected-minutes mismatch skill (docs/STRATEGY_SKILLS.md, section 7).

All data is fictional DEMO data: clubs, players and bookmakers are invented.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    EMM_THRESHOLDS,
    EXPECTED_MINUTES_MISMATCH,
    IMPLEMENTED_SKILLS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    expected_minutes_mismatch_triggers,
    get_strategy_meta,
    get_strategy_skill,
    poisson_at_least,
)
from betai.core.strategies.expected_minutes_mismatch import (
    implied_lambda,
    market_implied_minutes,
    poisson_tail,
)
from demo import NOW, demo_strategy_input_data

PLAYER = "pl-demo-7"
LINEUP_AT = "2026-11-29T17:40:00Z"
PRICE_AT = "2026-11-29T17:55:00Z"
BOOK_A = "DemoBook Alpha"
BOOK_B = "DemoBook Beta"
#: Fictional DEMO settlement rules that do not need him to start.
RULES = (
    "DEMO rules: counts if he plays. Only the 90 minutes plus stoppage time count. Void if he does not play."
)
STARTER_RULES = "DEMO rules: the player must start the match. If he does not start, the bet is void."

#: Career totals: 2.25 shots, 0.9 shots on target, 0.4 goals, 30 passes, 1.5 tackles per 90.
HISTORY = {
    "appearances": 40,
    "minutes": 1800,
    "shots": 45,
    "shotsOnTarget": 18,
    "goals": 8,
    "assists": 3,
    "passes": 600,
    "tackles": 30,
}

SUB_MINUTES = (20, 15, 30, 0, 25)  # average 18, no starts
STARTER_MINUTES = (90, 90, 85, 90, 78)  # started all five


def _minutes_history(minutes: tuple[int, ...], started: bool) -> list[dict[str, Any]]:
    return [
        {
            "fixtureId": f"fx-demo-past-{i + 1}",
            "kickoffUtc": f"2026-11-{28 - 2 * i:02d}T15:00:00Z",
            "started": started,
            "minutes": m,
            "source": "DEMO stats feed",
            "observedAtUtc": f"2026-11-{29 - 2 * i:02d}T06:00:00Z",
        }
        for i, m in enumerate(minutes)
    ]


def _price(
    market: str,
    line: str | None,
    selection: str,
    odds: str,
    *,
    book: str = BOOK_A,
    at: str = PRICE_AT,
    status: str = "OPEN",
    in_play: bool = False,
    rules: str | None = RULES,
) -> dict[str, Any]:
    return {
        "settlementRules": rules,
        "bookmaker": book,
        "market": market,
        "line": line,
        "selection": selection,
        "odds": odds,
        "marketStatus": status,
        "inPlay": in_play,
        "dataSource": "DEMO",
        "capturedAtUtc": at,
    }


#: Prices that assume roughly 25 minutes for a usual substitute.
SUB_PRICES = [
    _price("PLAYER_SHOTS", "0.5", "OVER", "2.00"),
    _price("PLAYER_SHOTS", "0.5", "UNDER", "1.80"),
    _price("PLAYER_SHOTS", "1.5", "OVER", "5.50"),
    _price("PLAYER_SHOTS", "1.5", "UNDER", "1.14"),
    _price("PLAYER_PASSES", "9.5", "OVER", "3.00"),
    _price("PLAYER_PASSES", "9.5", "UNDER", "1.36"),
    _price("ANYTIME_GOALSCORER", None, "YES", "6.00"),
]

#: Prices that assume roughly a full match for a usual starter.
STARTER_PRICES = [
    _price("PLAYER_SHOTS", "0.5", "OVER", "1.25"),
    _price("PLAYER_SHOTS", "0.5", "UNDER", "3.80"),
    _price("ANYTIME_GOALSCORER", None, "YES", "3.20"),
    _price("ANYTIME_GOALSCORER", None, "NO", "1.33"),
]


def _data(direction: str = "MORE") -> dict[str, Any]:
    data = demo_strategy_input_data()
    more = direction == "MORE"
    data["player"] = {"id": PLAYER, "name": "Ivo Marlow", "team": "Northbridge FC", "usualPosition": "ST"}
    data["matchRole"] = {
        "position": "ST",
        "roleDescription": "Striker",
        "certainty": "CONFIRMED",
        "source": "DEMO lineup feed",
        "observedAtUtc": LINEUP_AT,
    }
    data["lineupStatus"] = "CONFIRMED"
    data["history"] = {"ATTACKING": dict(HISTORY)}
    data["expectedMinutes"] = {"minutes": 75 if more else 20, "certainty": "0.75"}
    data["timestamps"] = {"lineupAtUtc": LINEUP_AT, "statsAtUtc": "2026-11-28T06:00:00Z"}
    data["team"]["lineup"] = {
        "status": "CONFIRMED",
        "starterIds": [PLAYER, "pl-demo-2"] if more else ["pl-demo-2"],
        "substituteIds": ["pl-demo-9"] if more else [PLAYER, "pl-demo-9"],
        "source": "DEMO lineup feed",
        "publishedAtUtc": "2026-11-29T17:30:00Z",
        "observedAtUtc": LINEUP_AT,
    }
    data["minutesHistory"] = (
        _minutes_history(SUB_MINUTES, False) if more else _minutes_history(STARTER_MINUTES, True)
    )
    data["oddsSnapshots"] = [dict(p) for p in (SUB_PRICES if more else STARTER_PRICES)]
    return data


def build(direction: str = "MORE", **over: Any) -> StrategyInput:
    data = _data(direction)
    data.update(over)
    return StrategyInput.model_validate(data)


def with_team(direction: str = "MORE", **team: Any) -> StrategyInput:
    data = _data(direction)
    data["team"].update(team)
    return StrategyInput.model_validate(data)


def with_lineup(direction: str = "MORE", **lineup: Any) -> StrategyInput:
    data = _data(direction)
    data["team"]["lineup"].update(lineup)
    return StrategyInput.model_validate(data)


def signal(inp: StrategyInput) -> StrategySignalResult:
    r = EXPECTED_MINUTES_MISMATCH.evaluate(inp)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def reasons(inp: StrategyInput) -> list[str]:
    r = EXPECTED_MINUTES_MISMATCH.evaluate(inp)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    assert r.reasons
    return r.reasons


def has_reason(inp: StrategyInput, fragment: str) -> bool:
    return any(fragment in r for r in reasons(inp))


def prob(r: StrategySignalResult, market: str, line: str | None) -> Decimal:
    return Decimal(next(e for e in r.estimates if e.market == market and e.line == line).probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


def test_usual_substitute_in_the_official_starting_eleven_fires_over_and_yes() -> None:
    r = signal(build())
    assert r.signals[0].key == "expected-minutes-mismatch"
    assert "starts today" in r.signals[0].headline
    assert [(e.market, e.line, e.selection) for e in r.estimates] == [
        ("PLAYER_SHOTS", "0.5", "OVER"),
        ("PLAYER_SHOTS", "1.5", "OVER"),
        ("PLAYER_PASSES", "9.5", "OVER"),
        ("ANYTIME_GOALSCORER", None, "YES"),
    ]
    assert feature(r, "minutes.direction") == "MORE"
    assert feature(r, "lineup.squad_role") == "STARTER"


def test_usual_starter_on_the_official_bench_fires_under_and_no() -> None:
    r = signal(build("LESS"))
    assert "on the bench" in r.signals[0].headline
    assert [(e.market, e.line, e.selection) for e in r.estimates] == [
        ("PLAYER_SHOTS", "0.5", "UNDER"),
        ("ANYTIME_GOALSCORER", None, "NO"),
    ]
    assert feature(r, "minutes.direction") == "LESS"
    assert feature(r, "lineup.squad_role") == "SUBSTITUTE"


def test_trigger_helper() -> None:
    assert expected_minutes_mismatch_triggers(build()) == "MORE"
    assert expected_minutes_mismatch_triggers(build("LESS")) == "LESS"
    regular_starter_starts = build(minutesHistory=_minutes_history(STARTER_MINUTES, True))
    assert expected_minutes_mismatch_triggers(regular_starter_starts) is None
    rare_starter_on_bench = build("LESS", minutesHistory=_minutes_history(SUB_MINUTES, False))
    assert expected_minutes_mismatch_triggers(rare_starter_on_bench) is None


def test_average_exactly_45_minutes_is_not_a_usual_substitute() -> None:
    at_limit = build(minutesHistory=_minutes_history((45, 45, 45, 45, 45), False))
    assert expected_minutes_mismatch_triggers(at_limit) is None
    just_below = build(minutesHistory=_minutes_history((45, 45, 45, 45, 44), False))
    assert expected_minutes_mismatch_triggers(just_below) == "MORE"


def test_three_starts_out_of_five_is_not_a_usual_starter() -> None:
    hist = _minutes_history(STARTER_MINUTES, True)
    hist[0]["started"] = False
    hist[1]["started"] = False
    assert expected_minutes_mismatch_triggers(build("LESS", minutesHistory=hist)) is None
    hist[1]["started"] = True
    assert expected_minutes_mismatch_triggers(build("LESS", minutesHistory=hist)) == "LESS"


def test_only_the_last_five_matches_count() -> None:
    hist = _minutes_history(SUB_MINUTES + (90, 90, 90, 90, 90), False)
    assert expected_minutes_mismatch_triggers(build(minutesHistory=hist)) == "MORE"
    # The same matches in a shuffled order give the same answer.
    assert expected_minutes_mismatch_triggers(build(minutesHistory=list(reversed(hist)))) == "MORE"


def test_not_a_mismatch_abstains_with_a_plain_reason() -> None:
    assert has_reason(build(minutesHistory=_minutes_history(STARTER_MINUTES, True)), "not a minutes mismatch")
    assert has_reason(
        build("LESS", minutesHistory=_minutes_history(SUB_MINUTES, False)), "not a minutes mismatch"
    )


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def test_abstains_without_a_lineup() -> None:
    assert has_reason(with_team(lineup=None), "no official lineup")


@pytest.mark.parametrize("status", ["EXPECTED", "UNKNOWN"])
def test_never_fires_on_an_expected_lineup(status: str) -> None:
    assert has_reason(with_lineup(status=status), "not official yet")
    assert has_reason(build(lineupStatus=status), "not official yet")


def test_abstains_on_a_stale_lineup() -> None:
    limit = EMM_THRESHOLDS.max_lineup_age_minutes
    assert limit == 60
    assert has_reason(with_lineup(observedAtUtc="2026-11-29T16:59:00Z"), "lineup information is too old")
    signal(with_lineup(observedAtUtc="2026-11-29T17:00:00Z", publishedAtUtc="2026-11-29T16:55:00Z"))


def test_abstains_when_not_in_the_matchday_squad() -> None:
    assert has_reason(
        with_lineup(starterIds=["pl-demo-2"], substituteIds=[]), "not in the official matchday squad"
    )


def test_abstains_when_listed_as_both_starter_and_substitute() -> None:
    assert has_reason(with_lineup(substituteIds=[PLAYER]), "both as a starter and as a substitute")


def test_abstains_with_fewer_than_five_past_matches() -> None:
    assert has_reason(
        build(minutesHistory=_minutes_history(SUB_MINUTES[:4], False)), "at least 5 past matches"
    )
    assert has_reason(build(minutesHistory=[]), "(we have 0)")


def test_abstains_when_minutes_certainty_is_below_0_6() -> None:
    assert has_reason(build(expectedMinutes={"minutes": 75, "certainty": "0.59"}), "too unsure how long")
    signal(build(expectedMinutes={"minutes": 75, "certainty": "0.6"}))


@pytest.mark.parametrize(
    ("status", "certainty", "fragment"),
    [
        ("DOUBTFUL", "INFERRED", "injury news about him is unclear"),
        ("UNKNOWN", "INFERRED", "injury news about him is unclear"),
        ("AVAILABLE", "UNCERTAIN", "injury news about him is unclear"),
        ("INJURED", "CONFIRMED", "cannot play"),
        ("SUSPENDED", "CONFIRMED", "cannot play"),
    ],
)
def test_abstains_when_injury_news_is_unclear(status: str, certainty: str, fragment: str) -> None:
    news = [
        {
            "playerId": PLAYER,
            "status": status,
            "certainty": certainty,
            "source": "DEMO news feed",
            "observedAtUtc": "2026-11-29T12:00:00Z",
        }
    ]
    assert has_reason(with_team(availability=news), fragment)


def test_only_the_latest_injury_news_counts_and_other_players_are_ignored() -> None:
    news = [
        {
            "playerId": PLAYER,
            "status": "DOUBTFUL",
            "certainty": "INFERRED",
            "source": "DEMO news feed",
            "observedAtUtc": "2026-11-28T12:00:00Z",
        },
        {
            "playerId": PLAYER,
            "status": "AVAILABLE",
            "certainty": "CONFIRMED",
            "source": "DEMO news feed",
            "observedAtUtc": "2026-11-29T12:00:00Z",
        },
        {
            "playerId": "pl-demo-9",
            "status": "INJURED",
            "certainty": "CONFIRMED",
            "source": "DEMO news feed",
            "observedAtUtc": "2026-11-29T12:00:00Z",
        },
    ]
    signal(with_team(availability=news))


def test_abstains_on_missing_or_stale_stats() -> None:
    assert has_reason(
        build(timestamps={"lineupAtUtc": LINEUP_AT, "statsAtUtc": None}), "no player statistics"
    )
    stale = {"lineupAtUtc": LINEUP_AT, "statsAtUtc": "2026-11-15T17:59:00Z"}
    assert has_reason(build(timestamps=stale), "statistics are too old")


def test_abstains_on_stale_minutes_history() -> None:
    hist = _minutes_history(SUB_MINUTES, False)
    for h in hist:
        h["observedAtUtc"] = "2026-11-15T06:00:00Z"
    assert has_reason(build(minutesHistory=hist), "recent minutes are too old")


def test_abstains_with_too_little_career_time() -> None:
    small = dict(HISTORY, minutes=400)
    assert has_reason(build(history={"ATTACKING": small}), "Not enough past playing time")


def test_abstains_when_our_minutes_do_not_move_the_usual_way() -> None:
    assert has_reason(build(expectedMinutes={"minutes": 18, "certainty": "0.8"}), "longer than usual")
    assert has_reason(build("LESS", expectedMinutes={"minutes": 90, "certainty": "0.8"}), "less than usual")


def test_abstains_without_usable_prices() -> None:
    fragment = "no fresh price"
    assert has_reason(build(oddsSnapshots=[]), fragment)
    stale = [dict(p, capturedAtUtc="2026-11-29T17:49:00Z") for p in SUB_PRICES]
    assert has_reason(build(oddsSnapshots=stale), fragment)
    suspended = [dict(p, marketStatus="SUSPENDED") for p in SUB_PRICES]
    assert has_reason(build(oddsSnapshots=suspended), fragment)
    in_play = [dict(p, inPlay=True) for p in SUB_PRICES]
    assert has_reason(build(oddsSnapshots=in_play), fragment)
    assists_only = [_price("PLAYER_ASSIST", None, "YES", "4.00")]
    assert has_reason(build(oddsSnapshots=assists_only), fragment)


def test_abstains_when_a_market_has_no_rate_to_compare() -> None:
    no_passes = {k: v for k, v in HISTORY.items() if k not in ("passes", "tackles")}
    passes_only = [p for p in SUB_PRICES if p["market"] == "PLAYER_PASSES"]
    assert has_reason(build(history={"ATTACKING": no_passes}, oddsSnapshots=passes_only), "no fresh price")


def test_the_latest_snapshot_per_selection_is_the_current_offer() -> None:
    # An older OPEN price followed by a newer SUSPENDED one: the market is suspended now.
    prices = [
        _price("PLAYER_SHOTS", "0.5", "OVER", "2.00", at="2026-11-29T17:52:00Z"),
        _price("PLAYER_SHOTS", "0.5", "OVER", "2.00", at="2026-11-29T17:56:00Z", status="SUSPENDED"),
    ]
    assert has_reason(build(oddsSnapshots=prices), "no fresh price")


def test_abstains_when_the_price_already_assumes_the_right_minutes() -> None:
    # Over 0.5 shots at 1.25 / 4.50 assumes roughly a full match.
    prices = [
        _price("PLAYER_SHOTS", "0.5", "OVER", "1.25"),
        _price("PLAYER_SHOTS", "0.5", "UNDER", "4.50"),
    ]
    assert has_reason(build(oddsSnapshots=prices), "already seem to allow")


def test_only_markets_with_a_big_enough_gap_get_an_estimate() -> None:
    prices = [*SUB_PRICES, _price("PLAYER_SHOTS_ON_TARGET", "0.5", "OVER", "1.30")]
    r = signal(build(oddsSnapshots=prices))
    assert all(e.market != "PLAYER_SHOTS_ON_TARGET" for e in r.estimates)


# ---------------------------------------------------------------------------
# Leakage: anything dated after the decision time
# ---------------------------------------------------------------------------

LEAK = "dated after the decision time"
FUTURE = "2026-11-29T18:05:00Z"


def test_future_lineup_is_rejected() -> None:
    assert has_reason(with_lineup(observedAtUtc=FUTURE), LEAK)
    assert has_reason(with_lineup(publishedAtUtc=FUTURE), LEAK)


def test_future_price_is_rejected() -> None:
    assert has_reason(
        build(oddsSnapshots=[*SUB_PRICES, _price("PLAYER_SHOTS", "0.5", "OVER", "1.50", at=FUTURE)]), LEAK
    )


def test_future_minutes_record_is_rejected() -> None:
    hist = _minutes_history(SUB_MINUTES, False)
    hist[0]["observedAtUtc"] = FUTURE
    assert has_reason(build(minutesHistory=hist), LEAK)
    hist = _minutes_history(SUB_MINUTES, False)
    hist.append(dict(hist[0], fixtureId="fx-demo-later", kickoffUtc=FUTURE, observedAtUtc=NOW))
    assert has_reason(build(minutesHistory=hist), LEAK)


def test_future_injury_news_and_stats_are_rejected() -> None:
    news = [
        {
            "playerId": "pl-demo-9",
            "status": "AVAILABLE",
            "certainty": "CONFIRMED",
            "source": "DEMO news feed",
            "observedAtUtc": FUTURE,
        }
    ]
    assert has_reason(with_team(availability=news), LEAK)
    assert has_reason(build(timestamps={"lineupAtUtc": LINEUP_AT, "statsAtUtc": FUTURE}), LEAK)


# ---------------------------------------------------------------------------
# Evidence: FACT versus INFERENCE
# ---------------------------------------------------------------------------


def test_official_lineup_is_a_fact_our_minutes_are_an_inference() -> None:
    r = signal(build())
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert "official lineup lists Ivo Marlow among the starting eleven" in facts[0].text
    assert facts[0].source == "DEMO lineup feed"
    assert facts[0].observed_at_utc == LINEUP_AT
    inferences = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert any(
        "We expect him to play about 75 minutes" in e.text and "not a confirmed fact" in e.text
        for e in inferences
    )
    assert all("not a confirmed fact" in e.text or "not confirmed" in e.text for e in inferences)
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert any("last 5 matches he started 0 and played on average 18 minutes" in e.text for e in stats)


def test_market_evidence_names_the_bookmaker_and_the_margin_treatment() -> None:
    r = signal(build())
    market = [e for e in r.evidence if e.kind == "MARKET"]
    assert len(market) == len(r.estimates)
    assert all(e.source == BOOK_A and e.observed_at_utc == PRICE_AT for e in market)
    shots = next(e for e in market if "over 0.5 shots" in e.text)
    assert "margin removed" in shots.text
    goal = next(e for e in market if "to score at any time" in e.text)
    assert "margin still included" in goal.text


def test_two_bookmakers_are_averaged_and_both_named() -> None:
    prices = [*SUB_PRICES, _price("PLAYER_SHOTS", "0.5", "OVER", "2.10", book=BOOK_B)]
    r = signal(build(oddsSnapshots=prices))
    shots = next(e for e in r.evidence if e.kind == "MARKET" and "over 0.5 shots" in e.text)
    assert shots.source == f"{BOOK_A}, {BOOK_B}"
    assert "2 bookmakers" in shots.text
    assert "margin still included" in shots.text


@pytest.mark.parametrize(("certainty", "kind"), [("CONFIRMED", "FACT"), ("INFERRED", "INFERENCE")])
def test_availability_news_is_labelled_by_certainty(certainty: str, kind: str) -> None:
    news = [
        {
            "playerId": PLAYER,
            "status": "AVAILABLE",
            "certainty": certainty,
            "source": "DEMO news feed",
            "observedAtUtc": "2026-11-29T12:00:00Z",
        }
    ]
    r = signal(with_team(availability=news))
    item = next(e for e in r.evidence if e.source == "DEMO news feed")
    assert item.kind == kind


def test_bench_case_fact_says_substitutes() -> None:
    r = signal(build("LESS"))
    fact = next(e for e in r.evidence if e.kind == "FACT")
    assert "among the substitutes" in fact.text


# ---------------------------------------------------------------------------
# Probabilities and the price inversion
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("direction", ["MORE", "LESS"])
def test_output_validates_and_probabilities_are_4dp_in_range(direction: str) -> None:
    r = signal(build(direction))
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert Decimal(0) <= Decimal(e.probability) <= Decimal(1)
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
        assert re.search("[–—]|--", ev.text) is None
    assert re.search("[–—]|--", r.signals[0].headline) is None
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    StrategySignalResult.model_validate(r.model_dump(by_alias=True))


def test_matches_a_hand_calculation() -> None:
    r = signal(build())
    # 45 shots in 1800 minutes = 2.25 per 90; 75 expected minutes gives lambda 1.875.
    lam = Decimal("2.25") * 75 / 90
    assert prob(r, "PLAYER_SHOTS", "0.5") == Decimal(1 - (-lam).exp()).quantize(Decimal("0.0001"))
    # Our estimate is above what the price implies (0.5 / (0.5 + 1 / 1.8)).
    assert prob(r, "PLAYER_SHOTS", "0.5") > Decimal("0.4737")


def test_lines_are_ordered() -> None:
    r = signal(build())
    assert prob(r, "PLAYER_SHOTS", "0.5") > prob(r, "PLAYER_SHOTS", "1.5")


def test_more_expected_minutes_means_higher_over_probability() -> None:
    a = signal(build(expectedMinutes={"minutes": 60, "certainty": "0.8"}))
    b = signal(build(expectedMinutes={"minutes": 90, "certainty": "0.8"}))
    for market, line in [("PLAYER_SHOTS", "0.5"), ("PLAYER_SHOTS", "1.5"), ("ANYTIME_GOALSCORER", None)]:
        assert prob(b, market, line) > prob(a, market, line)


def test_fewer_expected_minutes_means_higher_under_probability() -> None:
    a = signal(build("LESS", expectedMinutes={"minutes": 30, "certainty": "0.8"}))
    b = signal(build("LESS", expectedMinutes={"minutes": 10, "certainty": "0.8"}))
    assert prob(b, "PLAYER_SHOTS", "0.5") > prob(a, "PLAYER_SHOTS", "0.5")
    assert prob(b, "ANYTIME_GOALSCORER", None) > prob(a, "ANYTIME_GOALSCORER", None)


def test_features_report_expected_market_implied_and_gap() -> None:
    r = signal(build())
    assert feature(r, "minutes.expected") == Decimal(75)
    implied = Decimal(feature(r, "minutes.market_implied"))
    gap = Decimal(feature(r, "minutes.gap"))
    assert implied < 60
    assert gap == Decimal(75) - implied
    shots = Decimal(feature(r, "minutes.market_implied.PLAYER_SHOTS.0.5"))
    assert Decimal(25) < shots < Decimal(27)
    assert feature(r, "minutes.recent_average") == "18.0000"
    assert feature(r, "minutes.recent_starts") == 0
    assert feature(r, "model.career_per90.PLAYER_SHOTS") == "2.2500"
    assert Decimal(feature(r, "model.assumption_sensitivity")) > 0


def test_poisson_tail_matches_the_shared_helper() -> None:
    for lam, k in [("0.5", 1), ("1.875", 2), ("8.3", 10), ("30", 31)]:
        assert abs(poisson_tail(Decimal(lam), k) - poisson_at_least(lam, k)) < Decimal("1e-30")


@pytest.mark.parametrize(
    ("rate", "k", "minutes"), [("2.25", 1, 25), ("2.25", 2, 40), ("30", 10, 33), ("0.4", 1, 70)]
)
def test_inversion_recovers_the_minutes_behind_a_fair_price(rate: str, k: int, minutes: int) -> None:
    r = Decimal(rate)
    p = poisson_tail(r * minutes / 90, k)
    back = market_implied_minutes(p, k, r)
    assert abs(back - minutes) < Decimal("0.0001")
    assert abs(implied_lambda(p, k) - r * minutes / 90) < Decimal("0.000001")


def test_inversion_is_capped_at_90_minutes() -> None:
    assert market_implied_minutes(Decimal("0.99"), 1, Decimal("0.4")) == 90


# ---------------------------------------------------------------------------
# Determinism, no float, registry
# ---------------------------------------------------------------------------


def test_is_deterministic_and_ignores_input_order() -> None:
    a = EXPECTED_MINUTES_MISMATCH.evaluate(build())
    b = EXPECTED_MINUTES_MISMATCH.evaluate(build())
    assert a == b
    shuffled = build(
        oddsSnapshots=list(reversed(SUB_PRICES)),
        minutesHistory=list(reversed(_minutes_history(SUB_MINUTES, False))),
    )
    assert EXPECTED_MINUTES_MISMATCH.evaluate(shuffled) == a


def test_no_float_anywhere_in_the_output() -> None:
    r = signal(build())

    def walk(value: Any) -> None:
        assert not isinstance(value, float)
        if isinstance(value, dict):
            for v in value.values():
                walk(v)
        if isinstance(value, list):
            for v in value:
                walk(v)

    walk(r.model_dump())
    for e in r.estimates:
        assert isinstance(e.probability, str)


def test_float_inputs_are_rejected() -> None:
    with pytest.raises(ValidationError):
        build(expectedMinutes={"minutes": 75.0, "certainty": "0.8"})


def test_registry_marks_it_implemented() -> None:
    meta = get_strategy_meta("expected-minutes-mismatch")
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == "1.1.0" == EXPECTED_MINUTES_MISMATCH.version
    assert list(meta.relevant_markets) == list(EXPECTED_MINUTES_MISMATCH.relevant_markets)
    assert IMPLEMENTED_SKILLS["expected-minutes-mismatch"] is EXPECTED_MINUTES_MISMATCH
    assert get_strategy_skill("expected-minutes-mismatch") is EXPECTED_MINUTES_MISMATCH
    assert default_strategy_toggles()["expected-minutes-mismatch"] is True
    assert len(STRATEGY_REGISTRY) == 11


def test_abstains_on_the_plain_demo_input_without_the_new_fields() -> None:
    # The engine does not fill the optional fields yet, so the skill must stay quiet.
    r = EXPECTED_MINUTES_MISMATCH.evaluate(StrategyInput.model_validate(demo_strategy_input_data()))
    assert isinstance(r, StrategyAbstain)
    assert any("no official lineup" in x for x in r.reasons)


# ---------------------------------------------------------------------------
# Review fixes (v1.1.0): no certainty, settlement rules, one-sided margin
# ---------------------------------------------------------------------------


def test_estimates_never_round_to_certainty() -> None:
    # A usual starter on the bench, 20 expected minutes, 45 passes per 90, line 29.5 at 1.90 / 1.90.
    history = dict(HISTORY, passes=900)
    prices = [
        _price("PLAYER_PASSES", "29.5", "OVER", "1.90"),
        _price("PLAYER_PASSES", "29.5", "UNDER", "1.90"),
    ]
    r = signal(build("LESS", history={"ATTACKING": history}, oddsSnapshots=prices))
    assert prob(r, "PLAYER_PASSES", "29.5") == Decimal("0.9900")
    # A high-volume OVER in the MORE case is capped the same way.
    prices = [
        _price("PLAYER_PASSES", "0.5", "OVER", "3.00"),
        _price("PLAYER_PASSES", "0.5", "UNDER", "1.36"),
    ]
    r = signal(build(oddsSnapshots=prices))
    assert prob(r, "PLAYER_PASSES", "0.5") == Decimal("0.9900")


def test_prices_with_unknown_settlement_rules_are_not_used() -> None:
    prices = [dict(p, settlementRules=None) for p in SUB_PRICES]
    assert has_reason(build(oddsSnapshots=prices), "do not say how the bet is settled")


def test_prices_under_different_settlement_rules_are_not_mixed() -> None:
    prices = [
        *(p for p in STARTER_PRICES if p["market"] == "PLAYER_SHOTS"),
        _price("PLAYER_SHOTS", "0.5", "OVER", "1.20", book=BOOK_B, rules="DEMO rules: other wording."),
        _price("PLAYER_SHOTS", "0.5", "UNDER", "4.50", book=BOOK_B, rules="DEMO rules: other wording."),
    ]
    assert has_reason(build("LESS", oddsSnapshots=prices), "different rules")
    # The same rules at both bookmakers are fine.
    same = [dict(p, settlementRules=RULES) for p in prices]
    r = signal(build("LESS", oddsSnapshots=same))
    shots = next(e for e in r.evidence if e.kind == "MARKET" and "under 0.5 shots" in e.text)
    assert shots.source == f"{BOOK_A}, {BOOK_B}"


def test_starter_only_rules_are_void_for_a_benched_player() -> None:
    prices = [dict(p, settlementRules=STARTER_RULES) for p in STARTER_PRICES]
    assert has_reason(build("LESS", oddsSnapshots=prices), "would be void")
    # He starts in the MORE case, so the same rules are fine there.
    more = [dict(p, settlementRules=STARTER_RULES) for p in SUB_PRICES]
    assert signal(build(oddsSnapshots=more)).estimates


def test_a_one_sided_price_never_creates_the_gap() -> None:
    # LESS case: a YES only goalscorer price carries the margin, which would push the implied
    # minutes up and make the gap look bigger. It is left out.
    yes_only = [_price("ANYTIME_GOALSCORER", None, "YES", "3.20")]
    assert has_reason(build("LESS", oddsSnapshots=yes_only), "priced only one side")
    # MORE case: an UNDER only price would push the implied minutes down. It is left out too.
    under_only = [_price("PLAYER_SHOTS", "0.5", "UNDER", "1.80")]
    assert has_reason(build(oddsSnapshots=under_only), "priced only one side")
    # The side whose margin works against the signal is still used.
    no_only = [_price("ANYTIME_GOALSCORER", None, "NO", "1.30")]
    r = signal(build("LESS", oddsSnapshots=no_only))
    assert [(e.market, e.selection) for e in r.estimates] == [("ANYTIME_GOALSCORER", "NO")]
