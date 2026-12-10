"""odds-comparison skill: triggers, equivalence, consensus, abstain reasons, leakage.

All bookmakers, clubs and players are fictional DEMO entities.
"""

from __future__ import annotations

import random
import re
from decimal import Decimal
from typing import Any

import pytest

from betai.core.decimals import dec
from betai.core.odds import margin_adjusted_probabilities
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    OC_THRESHOLDS,
    ODDS_COMPARISON,
    STRATEGY_REGISTRY,
    MarketEstimate,
    StrategyAbstain,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input

RULES = "DEMO rules: void if the player does not start."
FRESH = "2026-11-29T17:59:30Z"  # 30 seconds before NOW
ALPHA, BETA, GAMMA = "DemoBook Alpha", "DemoBook Beta", "DemoBook Gamma"


def quote(
    bookmaker: str,
    odds: str,
    *,
    market: str = "PLAYER_SHOTS",
    line: str | None = "1.5",
    selection: str = "OVER",
    rules: str | None = RULES,
    at: str = FRESH,
    status: str = "OPEN",
    in_play: bool = False,
    data_source: str = "DEMO",
) -> dict[str, Any]:
    return {
        "bookmaker": bookmaker,
        "market": market,
        "line": line,
        "selection": selection,
        "odds": odds,
        "marketStatus": status,
        "settlementRules": rules,
        "inPlay": in_play,
        "dataSource": data_source,
        "capturedAtUtc": at,
    }


def two_sided(bookmaker: str, over: str, under: str, **kw: Any) -> list[dict[str, Any]]:
    return [quote(bookmaker, over, **kw), quote(bookmaker, under, selection="UNDER", **kw)]


def run(snapshots: list[dict[str, Any]], **over: Any) -> StrategyAbstain | StrategySignalResult:
    return ODDS_COMPARISON.evaluate(demo_strategy_input(odds_snapshots=snapshots, **over))


def signal(snapshots: list[dict[str, Any]], **over: Any) -> StrategySignalResult:
    r = run(snapshots, **over)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(snapshots: list[dict[str, Any]], **over: Any) -> StrategyAbstain:
    r = run(snapshots, **over)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def has_feature(r: StrategySignalResult, key: str) -> bool:
    return any(f.key == key for f in r.features)


def reasons_text(r: StrategyAbstain) -> str:
    return " ".join(r.reasons)


# ---------------------------------------------------------------------------
# Triggers
# ---------------------------------------------------------------------------


def test_fires_when_two_bookmakers_price_the_same_bet_and_picks_the_best_price() -> None:
    r = signal([quote(ALPHA, "2.40"), quote(BETA, "2.60")])
    s = "PLAYER_SHOTS:OVER:1.5"
    assert feature(r, f"market.best_price:{s}") == "2.6"
    assert feature(r, f"market.best_bookmaker:{s}") == BETA
    assert feature(r, f"market.lowest_price:{s}") == "2.4"
    assert feature(r, f"market.price_improvement:{s}") == "0.0833"
    assert feature(r, f"market.bookmaker_count:{s}") == 2
    assert feature(r, "market.comparable_bets") == 1
    assert feature(r, "market.bookmakers_compared") == 2
    assert r.signals[0].key == "odds-comparison"
    assert r.signals[0].headline == (
        "Best price for Tom Ashby over 1.5 shots: 2.6 at DemoBook Beta (2 bookmakers compared)."
    )
    # One-sided quotes: no consensus probability, so no estimate.
    assert r.estimates == []
    assert not has_feature(r, f"market.consensus_probability:{s}")


@pytest.mark.parametrize(
    ("market", "line", "selection", "words"),
    [
        ("ANYTIME_GOALSCORER", None, "YES", "to score at any time"),
        ("ANYTIME_GOALSCORER", None, "NO", "not to score"),
        ("PLAYER_ASSIST", None, "YES", "to get an assist"),
        ("PLAYER_SHOTS", "0.5", "OVER", "over 0.5 shots"),
        ("PLAYER_SHOTS_ON_TARGET", "1.5", "UNDER", "under 1.5 shots on target"),
        ("PLAYER_PASSES", "40.5", "OVER", "over 40.5 passes"),
        ("PLAYER_TACKLES", "2.5", "OVER", "over 2.5 tackles"),
    ],
)
def test_fires_for_every_player_market(market: str, line: str | None, selection: str, words: str) -> None:
    kw: dict[str, Any] = {"market": market, "line": line, "selection": selection}
    r = signal([quote(ALPHA, "1.90", **kw), quote(BETA, "2.05", **kw)])
    assert words in r.signals[0].headline
    assert market in ODDS_COMPARISON.relevant_markets


def test_line_strings_are_compared_as_numbers() -> None:
    r = signal([quote(ALPHA, "2.40", line="1.5"), quote(BETA, "2.50", line="1.50")])
    assert feature(r, "market.bookmaker_count:PLAYER_SHOTS:OVER:1.5") == 2


def test_rules_text_whitespace_does_not_matter() -> None:
    r = signal(
        [
            quote(ALPHA, "2.40"),
            quote(BETA, "2.50", rules="  DEMO rules:  void if the player\ndoes not start."),
        ]
    )
    assert feature(r, "market.bookmaker_count:PLAYER_SHOTS:OVER:1.5") == 2


def test_tied_best_prices_list_every_bookmaker_alphabetically() -> None:
    r = signal([quote(GAMMA, "2.60"), quote(ALPHA, "2.60"), quote(BETA, "2.40")])
    assert feature(r, "market.best_bookmaker:PLAYER_SHOTS:OVER:1.5") == f"{ALPHA}, {GAMMA}"


def test_one_signal_per_comparable_bet_in_a_stable_order() -> None:
    r = signal(
        [
            quote(ALPHA, "2.40"),
            quote(BETA, "2.50"),
            quote(ALPHA, "1.80", market="ANYTIME_GOALSCORER", line=None, selection="YES"),
            quote(BETA, "1.70", market="ANYTIME_GOALSCORER", line=None, selection="YES"),
            # Only one bookmaker for this bet: not compared.
            quote(ALPHA, "3.10", line="2.5"),
        ]
    )
    assert feature(r, "market.comparable_bets") == 2
    assert [s.headline.split(":")[0] for s in r.signals] == [
        "Best price for Tom Ashby to score at any time",
        "Best price for Tom Ashby over 1.5 shots",
    ]


def test_latest_snapshot_per_bookmaker_is_the_offer_now() -> None:
    older = "2026-11-29T17:58:30Z"
    r = signal([quote(ALPHA, "3.00", at=older), quote(ALPHA, "2.40"), quote(BETA, "2.50")])
    assert feature(r, "market.best_price:PLAYER_SHOTS:OVER:1.5") == "2.5"
    assert feature(r, "market.lowest_price:PLAYER_SHOTS:OVER:1.5") == "2.4"


def test_newer_in_play_quote_replaces_the_pre_match_quote() -> None:
    pre = "2026-11-29T17:59:00Z"
    live = "2026-11-29T17:59:50Z"
    r = abstain(
        [
            quote(ALPHA, "2.40", at=pre),
            quote(ALPHA, "1.50", at=live, in_play=True),
            quote(BETA, "2.60", at=pre),
            quote(BETA, "1.40", at=live, in_play=True),
        ]
    )
    assert "In-play" in reasons_text(r)


def test_one_in_play_bookmaker_leaves_too_few_to_compare() -> None:
    pre = "2026-11-29T17:59:00Z"
    live = "2026-11-29T17:59:50Z"
    r = abstain(
        [
            quote(ALPHA, "2.40", at=pre),
            quote(BETA, "2.60", at=pre),
            quote(BETA, "1.40", at=live, in_play=True),
        ]
    )
    assert "In-play" in reasons_text(r)


def test_same_time_in_play_quote_wins_over_pre_match() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(ALPHA, "1.50", in_play=True), quote(BETA, "2.60")])
    assert "In-play" in reasons_text(r)


def test_same_time_duplicate_keeps_the_lower_price() -> None:
    r = signal([quote(ALPHA, "3.00"), quote(ALPHA, "2.40"), quote(BETA, "2.50")])
    assert feature(r, "market.lowest_price:PLAYER_SHOTS:OVER:1.5") == "2.4"


# ---------------------------------------------------------------------------
# Consensus probability (margin removal)
# ---------------------------------------------------------------------------


def test_consensus_is_the_average_margin_adjusted_probability() -> None:
    snaps = two_sided(ALPHA, "2.00", "1.80") + two_sided(BETA, "2.20", "1.65")
    r = signal(snaps)
    a = dec(margin_adjusted_probabilities(["2.00", "1.80"])[0])
    b = dec(margin_adjusted_probabilities(["2.20", "1.65"])[0])
    expected = f"{(a + b) / 2:.4f}"
    over = next(e for e in r.estimates if e.selection == "OVER")
    under = next(e for e in r.estimates if e.selection == "UNDER")
    assert over.probability == expected
    assert feature(r, "market.consensus_probability:PLAYER_SHOTS:OVER:1.5") == expected
    assert abs(dec(over.probability) + dec(under.probability) - 1) <= Decimal("0.0001")
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        assert Decimal(0) <= dec(e.probability) <= Decimal(1)
        MarketEstimate.model_validate(e.model_dump(by_alias=True))


def test_consensus_needs_two_complete_markets() -> None:
    # Beta prices only OVER, so only Alpha has a complete market.
    r = signal([*two_sided(ALPHA, "2.00", "1.80"), quote(BETA, "2.20")])
    assert r.estimates == []
    assert not has_feature(r, "market.consensus_probability:PLAYER_SHOTS:OVER:1.5")


def test_consensus_ignores_the_other_side_under_different_rules() -> None:
    snaps = [
        quote(ALPHA, "2.00"),
        quote(ALPHA, "1.80", selection="UNDER", rules="Other DEMO rules."),
        *two_sided(BETA, "2.20", "1.65"),
        *two_sided(GAMMA, "2.10", "1.70"),
    ]
    r = signal(snaps)
    over = next(e for e in r.estimates if e.selection == "OVER")
    b = dec(margin_adjusted_probabilities(["2.20", "1.65"])[0])
    g = dec(margin_adjusted_probabilities(["2.10", "1.70"])[0])
    assert over.probability == f"{(b + g) / 2:.4f}"


@pytest.mark.parametrize("raised", ["2.10", "2.30", "2.60", "3.00"])
def test_consensus_over_probability_falls_as_an_over_price_rises(raised: str) -> None:
    def p(over_odds: str) -> Decimal:
        r = signal(two_sided(ALPHA, over_odds, "1.80") + two_sided(BETA, "2.20", "1.65"))
        return dec(next(e for e in r.estimates if e.selection == "OVER").probability)

    assert p(raised) < p("2.00")
    assert p("3.00") <= p(raised)


def test_margins_are_shown_as_statistic_evidence() -> None:
    r = signal(two_sided(ALPHA, "2.00", "1.80") + two_sided(BETA, "2.20", "1.65"))
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert stats and "not a promise" in stats[0].text
    assert "DemoBook Alpha 0.0556" in stats[0].text


# ---------------------------------------------------------------------------
# Evidence
# ---------------------------------------------------------------------------


def test_evidence_kinds_sources_and_times() -> None:
    r = signal([quote(ALPHA, "2.40"), quote(BETA, "2.60")])
    market = [e for e in r.evidence if e.kind == "MARKET"]
    per_book = [e for e in market if e.source in (ALPHA, BETA)]
    assert {e.source for e in per_book} == {ALPHA, BETA}
    assert all(e.observed_at_utc == FRESH for e in per_book)
    inference = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inference) == 1 and "our check" in inference[0].text
    assert inference[0].source == "odds-comparison v1.0.1"
    # Prices are market data, never presented as FACT.
    assert not [e for e in r.evidence if e.kind == "FACT"]
    for e in r.evidence:
        Evidence.model_validate(e.model_dump(by_alias=True))


def test_output_validates_and_feature_keys_are_unique() -> None:
    r = signal(two_sided(ALPHA, "2.00", "1.80") + two_sided(BETA, "2.20", "1.65"))
    again = StrategySignalResult.model_validate(r.model_dump(by_alias=True))
    assert again == r
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))


OTHER_RULES = "DEMO rules: other wording."


def test_bet_with_two_comparable_rules_groups_is_left_out() -> None:
    r = abstain(
        [
            quote(ALPHA, "2.40"),
            quote(BETA, "2.60"),
            quote(GAMMA, "2.50", rules=OTHER_RULES),
            quote("DemoBook Delta", "2.70", rules=OTHER_RULES),
        ]
    )
    assert "more than one set of settlement rules" in reasons_text(r)


def test_two_rules_groups_on_both_sides_give_no_conflicting_estimates() -> None:
    snaps = [
        *two_sided(ALPHA, "2.00", "1.80"),
        *two_sided(BETA, "2.10", "1.70"),
        *two_sided(GAMMA, "1.90", "1.90", rules=OTHER_RULES),
        *two_sided("DemoBook Delta", "2.00", "1.80", rules=OTHER_RULES),
    ]
    abstain(snaps)
    # With another, unambiguous bet present, that bet still compares and keys stay unique.
    r = signal([*snaps, quote(ALPHA, "3.00", line="2.5"), quote(BETA, "3.20", line="2.5")])
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))
    assert feature(r, "market.comparable_bets") == 1
    assert has_feature(r, "market.best_price:PLAYER_SHOTS:OVER:2.5")
    assert not has_feature(r, "market.best_price:PLAYER_SHOTS:OVER:1.5")
    assert r.estimates == []


def test_no_dashes_or_guarantee_claims_in_text() -> None:
    r = signal(two_sided(ALPHA, "2.00", "1.80") + two_sided(BETA, "2.20", "1.65"))
    texts = [s.headline for s in r.signals] + [e.text for e in r.evidence]
    texts += [ODDS_COMPARISON.description, ODDS_COMPARISON.plain_description]
    for t in texts:
        assert re.search("[–—]|--", t) is None
        assert "guaranteed" not in t.lower()


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def test_abstains_without_any_prices() -> None:
    assert "no prices" in reasons_text(abstain([]))


def test_abstains_with_only_one_bookmaker_like_the_paper_setup() -> None:
    r = abstain(two_sided(ALPHA, "2.00", "1.80"))
    assert "Only one bookmaker" in reasons_text(r)


def test_abstains_when_settlement_rules_differ() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", rules="DEMO rules: action if he plays 1 minute.")])
    assert "different settlement rules" in reasons_text(r)


def test_abstains_when_rules_are_missing() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", rules=None)])
    assert "without settlement rules" in reasons_text(r)


def test_abstains_when_quotes_are_stale() -> None:
    stale = "2026-11-29T17:57:59Z"  # 2 minutes 1 second old
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", at=stale)])
    assert f"older than {OC_THRESHOLDS.max_quote_age_minutes} minutes" in reasons_text(r)


def test_quote_exactly_at_the_freshness_limit_is_used() -> None:
    signal([quote(ALPHA, "2.40"), quote(BETA, "2.60", at="2026-11-29T17:58:00Z")])


def test_stale_quote_is_left_out_but_the_rest_still_compares() -> None:
    r = signal([quote(ALPHA, "2.40"), quote(BETA, "2.60"), quote(GAMMA, "5.00", at="2026-11-29T17:50:00Z")])
    assert feature(r, "market.best_bookmaker:PLAYER_SHOTS:OVER:1.5") == BETA
    assert feature(r, "market.quotes_left_out") == 1


def test_abstains_when_the_market_is_suspended_or_closed() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", status="SUSPENDED")])
    assert "suspended or closed" in reasons_text(r)
    r = abstain([quote(ALPHA, "2.40", status="CLOSED"), quote(BETA, "2.60")])
    assert "suspended or closed" in reasons_text(r)


def test_abstains_on_in_play_prices() -> None:
    r = abstain([quote(ALPHA, "2.40", in_play=True), quote(BETA, "2.60", in_play=True)])
    assert "In-play" in reasons_text(r)


def test_abstains_when_bookmakers_price_different_bets() -> None:
    r = abstain([quote(ALPHA, "2.40", line="1.5"), quote(BETA, "3.60", line="2.5")])
    assert "No two bookmakers offer exactly the same bet" in reasons_text(r)
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "1.60", selection="UNDER")])
    assert "No two bookmakers offer exactly the same bet" in reasons_text(r)


def test_abstains_when_demo_and_live_prices_are_mixed() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", data_source="LIVE")])
    assert "mix DEMO and real data" in reasons_text(r)


# ---------------------------------------------------------------------------
# Leakage
# ---------------------------------------------------------------------------


def test_abstains_on_a_price_captured_after_now() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60", at="2026-11-29T18:00:01Z")])
    assert "after the decision time" in reasons_text(r)


def test_abstains_on_any_other_input_dated_after_now() -> None:
    future = {"lineupAtUtc": "2026-11-29T18:30:00Z", "statsAtUtc": "2026-11-28T06:00:00Z"}
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60")], timestamps=future)
    assert "after the decision time" in reasons_text(r)


def test_abstains_on_an_invalid_decision_time() -> None:
    r = abstain([quote(ALPHA, "2.40"), quote(BETA, "2.60")], now="not a time")
    assert "not a valid time" in reasons_text(r)


# ---------------------------------------------------------------------------
# Determinism, purity, registry
# ---------------------------------------------------------------------------


def test_result_does_not_depend_on_input_order() -> None:
    snaps = (
        two_sided(ALPHA, "2.00", "1.80")
        + two_sided(BETA, "2.20", "1.65")
        + two_sided(GAMMA, "2.10", "1.70")
        + [quote(ALPHA, "1.85", market="PLAYER_ASSIST", line=None, selection="YES")]
        + [quote(BETA, "1.95", market="PLAYER_ASSIST", line=None, selection="YES")]
    )
    first = signal(snaps)
    rng = random.Random(7)
    for _ in range(5):
        shuffled = list(snaps)
        rng.shuffle(shuffled)
        assert signal(shuffled) == first
    assert signal(snaps) == first


def test_ignores_player_role_and_lineup_fields() -> None:
    snaps = [quote(ALPHA, "2.40"), quote(BETA, "2.60")]
    base = signal(snaps)
    changed = signal(snaps, lineup_status="UNKNOWN", history={})
    assert changed.features == base.features
    assert changed.estimates == base.estimates


def test_no_float_anywhere_in_the_output() -> None:
    r = signal(two_sided(ALPHA, "2.00", "1.80") + two_sided(BETA, "2.20", "1.65"))
    for f in r.features:
        assert not isinstance(f.value, float)
    for e in r.estimates:
        assert isinstance(e.probability, str)


def test_float_odds_are_rejected_by_the_input_contract() -> None:
    with pytest.raises(ValueError):
        demo_strategy_input(odds_snapshots=[{**quote(ALPHA, "2.40"), "odds": 2.4}])


def test_registered_as_implemented_and_on_by_default() -> None:
    assert IMPLEMENTED_SKILLS["odds-comparison"] is ODDS_COMPARISON
    assert get_strategy_skill("odds-comparison") is ODDS_COMPARISON
    meta = get_strategy_meta("odds-comparison")
    assert meta is not None and meta.status == "IMPLEMENTED" and meta.version == "1.0.1"
    assert meta.relevant_markets == list(ODDS_COMPARISON.relevant_markets)
    assert default_strategy_toggles()["odds-comparison"] is True
    assert sum(1 for s in STRATEGY_REGISTRY if s.key == "odds-comparison") == 1
    assert ODDS_COMPARISON.version == "1.0.1"
    assert NOW == "2026-11-29T18:00:00Z"
