"""set-piece-responsibility skill: triggers, abstain reasons, evidence, model and registry.

All data is fictional DEMO data (clubs, players and sources are made up).
"""

from __future__ import annotations

import copy
import re
from collections.abc import Callable
from decimal import Decimal
from typing import Any

from betai.core.decimals import fmt4
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    SET_PIECE_ASSIST_PRIORS,
    SET_PIECE_RESPONSIBILITY,
    SPR_THRESHOLDS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
    set_piece_responsibility_triggers,
)
from demo import NOW, demo_strategy_input_data

PLAYER = "pl-demo-1"  # Tom Ashby, the stand-in
USUAL = "pl-demo-2"  # Leo Marsh, the usual taker
OTHER = "pl-demo-3"  # Sam Pryor
LINEUP_AT = "2026-11-29T17:40:00Z"
DATA_AT = "2026-11-28T06:00:00Z"
WINDOW = {
    "windowMatches": 10,
    "windowStartUtc": "2026-09-20T00:00:00Z",
    "windowEndUtc": "2026-11-28T00:00:00Z",
    "source": "DEMO stats feed",
    "observedAtUtc": DATA_AT,
}
MID_HISTORY = {
    "appearances": 40,
    "minutes": 3200,
    "shots": 40,
    "shotsOnTarget": 14,
    "goals": 3,
    "assists": 6,
}

Data = dict[str, Any]


def _taker(kind: str, pid: str, name: str, taken: int, assists: int | None = None) -> Data:
    return {"kind": kind, "playerId": pid, "playerName": name, "taken": taken, "assists": assists, **WINDOW}


def base_data() -> Data:
    data = demo_strategy_input_data()
    data["player"].update({"usualPosition": "CM"})
    data["matchRole"].update({"position": "CM", "roleDescription": "Central midfielder"})
    data["history"] = {"MIDFIELD": dict(MID_HISTORY)}
    data["team"].update(
        {
            "lineup": {
                "status": "CONFIRMED",
                "starterIds": [PLAYER, OTHER, "pl-demo-4"],
                "substituteIds": ["pl-demo-9"],
                "source": "DEMO lineup feed",
                "publishedAtUtc": "2026-11-29T17:30:00Z",
                "observedAtUtc": LINEUP_AT,
            },
            "setPieceTakers": [
                _taker("CORNER", USUAL, "Leo Marsh", 38, 2),
                _taker("CORNER", PLAYER, "Tom Ashby", 9, 1),
                _taker("CORNER", OTHER, "Sam Pryor", 3, 0),
                _taker("FREE_KICK", USUAL, "Leo Marsh", 14, 1),
                _taker("FREE_KICK", PLAYER, "Tom Ashby", 4, 0),
                _taker("FREE_KICK", OTHER, "Sam Pryor", 2, 0),
            ],
            "setPieceVolume": {
                "matches": 10,
                "minutes": 900,
                "penaltiesWon": 2,
                "cornersWon": 52,
                "freeKicksWon": 22,
                "windowStartUtc": "2026-09-20T00:00:00Z",
                "windowEndUtc": "2026-11-28T00:00:00Z",
                "source": "DEMO stats feed",
                "observedAtUtc": DATA_AT,
            },
        }
    )
    return data


def build(edit: Callable[[Data], None] | None = None) -> StrategyInput:
    data = base_data()
    if edit is not None:
        edit(data)
    return StrategyInput.model_validate(data)


def run(edit: Callable[[Data], None] | None = None) -> StrategyAbstain | StrategySignalResult:
    return SET_PIECE_RESPONSIBILITY.evaluate(build(edit))


def signal(edit: Callable[[Data], None] | None = None) -> StrategySignalResult:
    r = run(edit)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(edit: Callable[[Data], None] | None = None) -> StrategyAbstain:
    r = run(edit)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def reasons(edit: Callable[[Data], None] | None = None) -> str:
    return " ".join(abstain(edit).reasons)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def prob(r: StrategySignalResult, market: str, line: str | None = None) -> Decimal:
    return Decimal(next(e.probability for e in r.estimates if e.market == market and e.line == line))


def takers(data: Data) -> list[Data]:
    result: list[Data] = data["team"]["setPieceTakers"]
    return result


def only_kind(kind: str) -> Callable[[Data], None]:
    def edit(d: Data) -> None:
        d["team"]["setPieceTakers"] = [t for t in takers(d) if t["kind"] == kind]

    return edit


def set_order(kind: str, ids: list[str], certainty: str, observed: str = LINEUP_AT) -> Callable[[Data], None]:
    def edit(d: Data) -> None:
        d["team"]["setPieceOrders"] = [
            *d["team"].get("setPieceOrders", []),
            {
                "kind": kind,
                "playerIds": ids,
                "certainty": certainty,
                "source": "DEMO club news",
                "observedAtUtc": observed,
            },
        ]

    return edit


def both(*edits: Callable[[Data], None]) -> Callable[[Data], None]:
    def edit(d: Data) -> None:
        for e in edits:
            e(d)

    return edit


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


def test_fires_for_both_corners_and_free_kicks_and_outputs_valid_estimates() -> None:
    r = signal()
    assert r.signals[0].key == "set-piece-responsibility"
    assert "Tom Ashby" in r.signals[0].headline and "Leo Marsh" in r.signals[0].headline
    assert "corners and free kicks" in r.signals[0].headline
    assert [f"{e.market}:{e.line}" for e in r.estimates] == [
        "PLAYER_ASSIST:None",
        "PLAYER_SHOTS:0.5",
        "PLAYER_SHOTS:1.5",
        "PLAYER_SHOTS_ON_TARGET:0.5",
    ]
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert 0 <= Decimal(e.probability) <= 1
        OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
    keys = [f.key for f in r.features]
    assert len(set(keys)) == len(keys)
    assert feature(r, "setpiece.corner_taker_change") is True
    assert feature(r, "setpiece.freekick_taker_change") is True
    assert feature(r, "setpiece.corner_assignment") == "HISTORY"
    assert set_piece_responsibility_triggers(build()) is True


def test_corners_only_gives_an_assist_estimate_only() -> None:
    r = signal(only_kind("CORNER"))
    assert [e.market for e in r.estimates] == ["PLAYER_ASSIST"]
    assert feature(r, "setpiece.corner_taker_change") is True
    assert feature(r, "setpiece.freekick_taker_change") is False
    assert feature(r, "setpiece.freekick_assignment") == "NONE"
    assert "the corners while" in r.signals[0].headline


def test_free_kicks_only_adds_shot_markets() -> None:
    r = signal(only_kind("FREE_KICK"))
    assert [e.market for e in r.estimates] == [
        "PLAYER_ASSIST",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
    ]
    assert feature(r, "setpiece.corner_taker_change") is False


def test_one_kind_can_fire_while_the_other_does_not() -> None:
    def usual_takes_free_kicks_but_not_corners(d: Data) -> None:
        for t in takers(d):
            if t["kind"] == "FREE_KICK" and t["playerId"] == USUAL:
                t["playerId"] = "pl-demo-4"  # a starter takes the free kicks
                t["playerName"] = "Ned Fallow"

    r = signal(usual_takes_free_kicks_but_not_corners)
    assert feature(r, "setpiece.corner_taker_change") is True
    assert feature(r, "setpiece.freekick_taker_change") is False


def test_matches_the_documented_formula_for_the_assist_probability() -> None:
    r = signal(only_kind("CORNER"))
    t = SPR_THRESHOLDS
    # Open play: 6 assists minus 1 past corner assist over 3200 minutes.
    open_assists = Decimal(5) / Decimal(3200) * 90
    share = Decimal(9) / Decimal(12)  # his takes among the starters who took corners
    takes = Decimal(52) / Decimal(900) * 90 * Decimal(80) / 90 * share
    v = Decimal(9) / (Decimal(9) + t.assist_prior_strength_takes)
    per_take = v * (Decimal(1) / Decimal(9)) + (1 - v) * SET_PIECE_ASSIST_PRIORS["CORNER"]
    lam = open_assists * Decimal(80) / 90 + takes * per_take
    assert prob(r, "PLAYER_ASSIST") == Decimal(fmt4(1 - (-lam).exp()))
    assert feature(r, "setpiece.corner_take_share") == "0.7500"
    assert feature(r, "setpiece.corner_previous_share") == fmt4(Decimal(9) / Decimal(50))


def test_falls_back_to_taker_counts_without_team_totals() -> None:
    def no_volume(d: Data) -> None:
        d["team"]["setPieceVolume"] = None

    r = signal(no_volume)
    assert feature(r, "setpiece.corners_per90") == "5.0000"  # 50 takes in 10 matches


def test_confirmed_club_order_is_a_fact_and_sets_the_confirmed_share() -> None:
    r = signal(set_order("CORNER", [USUAL, PLAYER, OTHER], "CONFIRMED"))
    assert feature(r, "setpiece.corner_assignment") == "CONFIRMED_ORDER"
    assert feature(r, "setpiece.corner_take_share") == fmt4(SPR_THRESHOLDS.confirmed_take_share)
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert any("club has named Tom Ashby" in e.text and e.source == "DEMO club news" for e in facts)


def test_confirmed_order_wins_over_history_for_a_player_with_no_takes() -> None:
    def player_never_took_corners(d: Data) -> None:
        d["team"]["setPieceTakers"] = [
            t for t in takers(d) if not (t["kind"] == "CORNER" and t["playerId"] == PLAYER)
        ]

    r = signal(
        both(
            only_kind("CORNER"), player_never_took_corners, set_order("CORNER", [USUAL, PLAYER], "CONFIRMED")
        )
    )
    assert feature(r, "setpiece.corner_assignment") == "CONFIRMED_ORDER"
    assert feature(r, "setpiece.corner_previous_share") == "0.0000"


def test_inferred_order_is_an_inference_never_a_fact() -> None:
    r = signal(set_order("CORNER", [USUAL, PLAYER], "INFERRED"))
    assert feature(r, "setpiece.corner_assignment") == "INFERRED_ORDER"
    assert not any("club has named" in e.text for e in r.evidence)
    inference = [e for e in r.evidence if e.kind == "INFERENCE" and "next in line for corners" in e.text]
    assert inference and "not announced" in inference[0].text


def test_uncertain_order_is_ignored_and_history_decides() -> None:
    r = signal(set_order("CORNER", [USUAL, OTHER], "UNCERTAIN"))
    assert feature(r, "setpiece.corner_assignment") == "HISTORY"


def test_history_stand_in_is_a_statistic_plus_an_inference() -> None:
    r = signal(only_kind("CORNER"))
    assert any(e.kind == "STATISTIC" and "took 9 of the team's corners" in e.text for e in r.evidence)
    assert any(e.kind == "INFERENCE" and "not a confirmed fact" in e.text for e in r.evidence)
    facts = [e.text for e in r.evidence if e.kind == "FACT"]
    assert facts == [
        "Tom Ashby is in the official starting lineup.",
        "Leo Marsh is not in the official starting lineup.",
    ]


def test_expected_lineup_has_no_fact_about_the_lineup() -> None:
    def expected(d: Data) -> None:
        d["team"]["lineup"]["status"] = "EXPECTED"

    r = signal(expected)
    assert [e for e in r.evidence if e.kind == "FACT"] == []
    assert any(e.kind == "INFERENCE" and "leaves out Leo Marsh" in e.text for e in r.evidence)


def test_injury_news_is_fact_when_confirmed_and_inference_when_not() -> None:
    def news(certainty: str) -> Callable[[Data], None]:
        def edit(d: Data) -> None:
            d["team"]["availability"] = [
                {
                    "playerId": USUAL,
                    "status": "INJURED",
                    "certainty": certainty,
                    "source": "DEMO news feed",
                    "observedAtUtc": "2026-11-29T10:00:00Z",
                }
            ]

        return edit

    confirmed = signal(news("CONFIRMED"))
    assert any(e.kind == "FACT" and e.text == "Leo Marsh is injured." for e in confirmed.evidence)
    inferred = signal(news("INFERRED"))
    assert any(e.kind == "INFERENCE" and "not confirmed" in e.text for e in inferred.evidence)
    assert not any(e.kind == "FACT" and "injured" in e.text for e in inferred.evidence)


def test_evidence_text_has_no_dashes_or_guarantees() -> None:
    r = signal(set_order("FREE_KICK", [USUAL, PLAYER], "INFERRED"))
    texts = [e.text for e in r.evidence] + [s.headline for s in r.signals]
    texts += [SET_PIECE_RESPONSIBILITY.plain_description, SET_PIECE_RESPONSIBILITY.description]
    for text in texts:
        assert re.search("[–—]|--", text) is None, text
        assert "guaranteed" not in text.lower()


# ---------------------------------------------------------------------------
# Monotonic behaviour and model sanity
# ---------------------------------------------------------------------------


def test_set_pieces_raise_the_assist_chance_compared_with_before() -> None:
    r = signal()
    assert prob(r, "PLAYER_ASSIST") > Decimal(str(feature(r, "model.assist_probability_before")))


def test_more_expected_minutes_means_higher_probabilities() -> None:
    def minutes(n: int) -> Callable[[Data], None]:
        def edit(d: Data) -> None:
            d["expectedMinutes"] = {"minutes": n, "certainty": "0.8"}

        return edit

    a, b = signal(minutes(45)), signal(minutes(90))
    for market, line in (("PLAYER_ASSIST", None), ("PLAYER_SHOTS", "0.5"), ("PLAYER_SHOTS_ON_TARGET", "0.5")):
        assert prob(b, market, line) > prob(a, market, line)


def test_more_corners_won_means_a_higher_assist_chance() -> None:
    def corners(n: int) -> Callable[[Data], None]:
        def edit(d: Data) -> None:
            d["team"]["setPieceVolume"]["cornersWon"] = n

        return edit

    assert prob(signal(corners(80)), "PLAYER_ASSIST") > prob(signal(corners(40)), "PLAYER_ASSIST")


def test_confirmed_order_gives_a_higher_share_than_history() -> None:
    history = signal(only_kind("CORNER"))
    confirmed = signal(both(only_kind("CORNER"), set_order("CORNER", [USUAL, PLAYER], "CONFIRMED")))
    assert prob(confirmed, "PLAYER_ASSIST") > prob(history, "PLAYER_ASSIST")


def test_lines_are_ordered_and_on_target_below_shots() -> None:
    r = signal()
    assert prob(r, "PLAYER_SHOTS", "0.5") > prob(r, "PLAYER_SHOTS", "1.5")
    assert prob(r, "PLAYER_SHOTS", "0.5") >= prob(r, "PLAYER_SHOTS_ON_TARGET", "0.5")


def test_is_deterministic() -> None:
    a = SET_PIECE_RESPONSIBILITY.evaluate(build())
    b = SET_PIECE_RESPONSIBILITY.evaluate(build())
    assert a.model_dump(mode="json") == b.model_dump(mode="json")


def test_no_float_in_the_output() -> None:
    r = signal()
    for f in r.features:
        assert not isinstance(f.value, float), f.key
    for e in r.estimates:
        assert isinstance(e.probability, str)


def test_does_not_mutate_the_input() -> None:
    inp = build()
    before = copy.deepcopy(inp.model_dump())
    SET_PIECE_RESPONSIBILITY.evaluate(inp)
    assert inp.model_dump() == before


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def test_abstains_when_the_usual_taker_starts() -> None:
    def usual_starts(d: Data) -> None:
        d["team"]["lineup"]["starterIds"].append(USUAL)

    text = reasons(usual_starts)
    assert "Leo Marsh, who usually takes the corners, is in the starting lineup." in text
    assert set_piece_responsibility_triggers(build(usual_starts)) is False


def test_abstains_when_he_is_already_the_usual_taker() -> None:
    def he_is_usual(d: Data) -> None:
        for t in takers(d):
            if t["playerId"] == PLAYER:
                t["taken"] = 60

    assert "already the usual corner taker" in reasons(he_is_usual)


def test_abstains_when_someone_else_is_the_more_likely_stand_in() -> None:
    def other_took_more(d: Data) -> None:
        for t in takers(d):
            if t["playerId"] == OTHER:
                t["taken"] = 12

    assert "Sam Pryor is the more likely stand-in" in reasons(other_took_more)


def test_abstains_when_the_stand_in_role_is_shared() -> None:
    def close_second(d: Data) -> None:
        for t in takers(d):
            if t["playerId"] == OTHER:
                t["taken"] = 7 if t["kind"] == "CORNER" else 3

    assert "shared between several players" in reasons(close_second)


def test_abstains_when_there_is_no_clear_usual_taker() -> None:
    def spread(d: Data) -> None:
        d["team"]["setPieceTakers"] = [
            _taker("CORNER", USUAL, "Leo Marsh", 20),
            _taker("CORNER", PLAYER, "Tom Ashby", 18),
            _taker("CORNER", OTHER, "Sam Pryor", 12),
        ]

    assert "no clear usual taker" in reasons(spread)


def test_abstains_when_no_starter_has_taken_them_before() -> None:
    def only_usual(d: Data) -> None:
        d["team"]["setPieceTakers"] = [_taker("CORNER", USUAL, "Leo Marsh", 40)]

    assert "stand-in is unclear" in reasons(only_usual)


def test_abstains_when_the_order_names_someone_else() -> None:
    text = reasons(
        both(
            set_order("CORNER", [USUAL, OTHER], "CONFIRMED"),
            set_order("FREE_KICK", [USUAL, OTHER], "INFERRED"),
        )
    )
    assert "corner taker order names someone else" in text
    assert "free-kick taker order names someone else" in text


def test_abstains_without_set_piece_data() -> None:
    def none(d: Data) -> None:
        d["team"]["setPieceTakers"] = []

    assert "no corner or free-kick taker data" in reasons(none)


def test_penalty_data_alone_is_not_enough() -> None:
    def penalties_only(d: Data) -> None:
        d["team"]["setPieceTakers"] = [_taker("PENALTY", USUAL, "Leo Marsh", 5)]

    assert "no corner or free-kick taker data" in reasons(penalties_only)


def test_abstains_without_a_team_lineup() -> None:
    def no_lineup(d: Data) -> None:
        d["team"]["lineup"] = None

    assert "no team lineup yet" in reasons(no_lineup)


def test_abstains_when_the_lineup_is_unknown() -> None:
    def unknown(d: Data) -> None:
        d["team"]["lineup"]["status"] = "UNKNOWN"

    assert "not even an expected one" in reasons(unknown)


def test_abstains_on_a_stale_lineup() -> None:
    def later(d: Data) -> None:
        d["now"] = "2026-11-29T20:00:00Z"

    assert "lineup information is too old" in reasons(later)


def test_abstains_when_he_is_not_starting() -> None:
    def benched(d: Data) -> None:
        d["team"]["lineup"]["starterIds"] = [OTHER]

    assert "Tom Ashby is not in the starting lineup." in reasons(benched)


def test_abstains_when_role_is_uncertain_and_lineup_not_official() -> None:
    def uncertain(d: Data) -> None:
        d["team"]["lineup"]["status"] = "EXPECTED"
        d["matchRole"]["certainty"] = "UNCERTAIN"

    assert "unsure about his role" in reasons(uncertain)


def test_abstains_on_stale_set_piece_data() -> None:
    def stale(d: Data) -> None:
        for t in takers(d):
            t["observedAtUtc"] = "2026-11-01T00:00:00Z"

    text = reasons(stale)
    assert "corner taker data is too old" in text
    assert "free-kick taker data is too old" in text


def test_abstains_when_the_window_does_not_reach_recent_matches() -> None:
    def old_window(d: Data) -> None:
        for t in takers(d):
            t["windowEndUtc"] = "2026-10-01T00:00:00Z"

    assert "does not cover recent matches" in reasons(old_window)


def test_abstains_when_the_window_is_too_short() -> None:
    def short(d: Data) -> None:
        for t in takers(d):
            t["windowMatches"] = 3

    assert "covers only 3 matches" in reasons(short)


def test_abstains_when_there_are_too_few_set_pieces() -> None:
    def few(d: Data) -> None:
        d["team"]["setPieceTakers"] = [
            _taker("CORNER", USUAL, "Leo Marsh", 6),
            _taker("CORNER", PLAYER, "Tom Ashby", 2),
        ]

    assert "Too few corners in the data" in reasons(few)


def test_abstains_on_a_stale_taker_order() -> None:
    text = reasons(
        both(
            set_order("CORNER", [USUAL, PLAYER], "CONFIRMED", "2026-11-01T00:00:00Z"),
            set_order("FREE_KICK", [USUAL, PLAYER], "CONFIRMED", "2026-11-01T00:00:00Z"),
        )
    )
    assert "taker order is too old" in text


def test_abstains_on_stale_or_short_team_totals() -> None:
    def stale(d: Data) -> None:
        d["team"]["setPieceVolume"]["observedAtUtc"] = "2026-11-01T00:00:00Z"

    def short(d: Data) -> None:
        d["team"]["setPieceVolume"]["matches"] = 2

    assert "team set-piece totals are too old" in reasons(stale)
    assert "team set-piece totals cover fewer than 5 matches" in reasons(short)


def test_abstains_on_stale_or_missing_stats() -> None:
    def stale(d: Data) -> None:
        d["timestamps"]["statsAtUtc"] = "2026-11-01T00:00:00Z"

    def missing(d: Data) -> None:
        d["timestamps"]["statsAtUtc"] = None

    assert "player statistics are too old" in reasons(stale)
    assert "no player statistics with a known date" in reasons(missing)


def test_abstains_when_minutes_are_too_uncertain_or_too_few() -> None:
    def unsure(d: Data) -> None:
        d["expectedMinutes"] = {"minutes": 80, "certainty": "0.3"}

    def short(d: Data) -> None:
        d["expectedMinutes"] = {"minutes": 20, "certainty": "0.9"}

    assert "too unsure how long he will play" in reasons(unsure)
    assert "fewer than 30 minutes" in reasons(short)


def test_abstains_on_insufficient_history() -> None:
    def short(d: Data) -> None:
        d["history"] = {"MIDFIELD": {**MID_HISTORY, "minutes": 300, "appearances": 4}}

    assert "Not enough past playing time" in reasons(short)


# ---------------------------------------------------------------------------
# Leakage: anything dated after the decision time makes the skill abstain
# ---------------------------------------------------------------------------

FUTURE = "2026-11-29T18:30:00Z"


def test_abstains_when_a_taker_record_is_from_the_future() -> None:
    def future(d: Data) -> None:
        takers(d)[0]["observedAtUtc"] = FUTURE

    assert "dated after the decision time" in reasons(future)


def test_abstains_when_the_lineup_is_from_the_future() -> None:
    def future(d: Data) -> None:
        d["team"]["lineup"]["observedAtUtc"] = FUTURE

    assert "dated after the decision time" in reasons(future)


def test_abstains_when_an_order_or_team_total_is_from_the_future() -> None:
    def future_volume(d: Data) -> None:
        d["team"]["setPieceVolume"]["windowEndUtc"] = FUTURE

    assert "dated after the decision time" in reasons(
        set_order("CORNER", [USUAL, PLAYER], "CONFIRMED", FUTURE)
    )
    assert "dated after the decision time" in reasons(future_volume)


def test_abstains_when_any_other_input_is_from_the_future() -> None:
    def future_news(d: Data) -> None:
        d["team"]["availability"] = [
            {
                "playerId": "pl-demo-9",
                "status": "AVAILABLE",
                "certainty": "CONFIRMED",
                "source": "DEMO news feed",
                "observedAtUtc": FUTURE,
            }
        ]

    assert "dated after the decision time" in reasons(future_news)


def test_the_demo_now_is_the_decision_time() -> None:
    assert build().now == NOW


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented() -> None:
    meta = get_strategy_meta("set-piece-responsibility")
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == "1.0.0" == SET_PIECE_RESPONSIBILITY.version
    assert meta.relevant_markets == list(SET_PIECE_RESPONSIBILITY.relevant_markets)
    assert get_strategy_skill("set-piece-responsibility") is SET_PIECE_RESPONSIBILITY
    assert IMPLEMENTED_SKILLS["set-piece-responsibility"] is SET_PIECE_RESPONSIBILITY
    assert default_strategy_toggles()["set-piece-responsibility"] is True
    assert len(STRATEGY_REGISTRY) == 11


# ---------------------------------------------------------------------------
# Review fixes
# ---------------------------------------------------------------------------


def test_confirmed_order_with_a_higher_ranked_non_starter_is_an_inference() -> None:
    r = signal(set_order("CORNER", [USUAL, "pl-demo-9", PLAYER], "CONFIRMED"))
    assert feature(r, "setpiece.corner_assignment") == "CONFIRMED_ORDER_NEXT_STARTER"
    assert not any("club has named" in e.text for e in r.evidence)
    share = Decimal(feature(r, "setpiece.corner_take_share"))
    assert share < SPR_THRESHOLDS.confirmed_take_share
    assert share <= SPR_THRESHOLDS.max_inferred_take_share
    assert any(e.kind == "INFERENCE" and "next starter in the club's order" in e.text for e in r.evidence)
    assert any(e.kind == "FACT" and "ranks other players ahead of Tom Ashby" in e.text for e in r.evidence)


def test_set_piece_features_pass_the_backtest_leakage_allowlist() -> None:
    from betai.evaluation.leakage import check_feature_allowlist

    assert check_feature_allowlist([f.key for f in signal().features]) == []


def test_per90_without_team_totals_uses_each_record_over_its_own_window() -> None:
    def shorter_window(d: Data) -> None:
        d["team"]["setPieceVolume"] = None
        for t in takers(d):
            if t["playerId"] == OTHER:
                t["windowMatches"] = 5

    r = signal(shorter_window)
    # 38/10 + 9/10 + 3/5 corners per match.
    assert feature(r, "setpiece.corners_per90") == "5.3000"
    assert any("in the last 5 to 10 matches" in e.text for e in r.evidence)


def test_abstains_when_team_totals_do_not_cover_recent_matches() -> None:
    def old_window(d: Data) -> None:
        d["team"]["setPieceVolume"]["windowStartUtc"] = "2024-01-01T00:00:00Z"
        d["team"]["setPieceVolume"]["windowEndUtc"] = "2024-06-01T00:00:00Z"

    assert "team set-piece totals do not cover recent matches" in reasons(old_window)


def test_headline_is_grammatical_with_two_absent_usual_takers() -> None:
    def second_free_kick_taker(d: Data) -> None:
        d["team"]["setPieceTakers"] = [t for t in takers(d) if t["kind"] == "CORNER"] + [
            _taker("FREE_KICK", "pl-demo-5", "Rob Ellery", 14, 1),
            _taker("FREE_KICK", PLAYER, "Tom Ashby", 4, 0),
            _taker("FREE_KICK", OTHER, "Sam Pryor", 2, 0),
        ]

    two = signal(second_free_kick_taker).signals[0].headline
    assert two.endswith("while Leo Marsh and Rob Ellery are not starting.")
    assert signal().signals[0].headline.endswith("while Leo Marsh is not starting.")


def test_same_usual_taker_for_both_kinds_is_described_once() -> None:
    def injured(d: Data) -> None:
        d["team"]["availability"] = [
            {
                "playerId": USUAL,
                "status": "INJURED",
                "certainty": "CONFIRMED",
                "source": "DEMO news feed",
                "observedAtUtc": "2026-11-29T10:00:00Z",
            }
        ]

    texts = [e.text for e in signal(injured).evidence]
    assert texts.count("Leo Marsh is not in the official starting lineup.") == 1
    assert texts.count("Leo Marsh is injured.") == 1
