"""odds-comparison skill v1.1.0: outlier rule, leave-one-out consensus, equivalence, abstain reasons.

All bookmakers, clubs and players are fictional DEMO entities.
"""

from __future__ import annotations

import random
import re
from decimal import Decimal
from typing import Any

import pytest

from betai.core.decimals import dec
from betai.core.odds import fair_probabilities
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    OC_THRESHOLDS,
    ODDS_COMPARISON,
    STRATEGY_REGISTRY,
    MarketEstimate,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    evaluate_odds_comparison_with,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import NOW, demo_strategy_input

RULES = "DEMO rules: void if the player does not start."
FRESH = "2026-11-29T17:59:30Z"  # 30 seconds before NOW
ALPHA, BETA, GAMMA = "DemoBook Alpha", "DemoBook Beta", "DemoBook Gamma"
DELTA, EPSILON = "DemoBook Delta", "DemoBook Epsilon"
S = "PLAYER_SHOTS:OVER:1.5"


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


def generous(
    best: str = "2.70",
    best_under: str = "1.47",
    others: tuple[tuple[str, str, str], ...] = (
        (BETA, "2.10", "1.70"),
        (GAMMA, "2.15", "1.68"),
        (DELTA, "2.05", "1.72"),
    ),
    **kw: Any,
) -> list[dict[str, Any]]:
    """DemoBook Alpha pays far more for over 1.5 shots than three other bookmakers."""
    snaps = two_sided(ALPHA, best, best_under, **kw)
    for book, over, under in others:
        snaps += two_sided(book, over, under, **kw)
    return snaps


def consensus_of(pairs: list[tuple[str, str]], method: str = "SHIN") -> Decimal:
    fair = [dec(fair_probabilities([o, u], method)[0]) for o, u in pairs]  # type: ignore[arg-type]
    return sum(fair, Decimal(0)) / len(fair)


OTHERS = [("2.10", "1.70"), ("2.15", "1.68"), ("2.05", "1.72")]


def estimate_for(r: StrategySignalResult, selection: str = "OVER") -> MarketEstimate:
    return next(e for e in r.estimates if e.selection == selection)


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def has_feature(r: StrategySignalResult, key: str) -> bool:
    return any(f.key == key for f in r.features)


def reasons_text(r: StrategyAbstain) -> str:
    return " ".join(r.reasons)


# ---------------------------------------------------------------------------
# Triggers (outlier rule)
# ---------------------------------------------------------------------------


def test_fires_when_one_bookmaker_pays_clearly_more_than_the_consensus_of_the_others() -> None:
    r = signal(generous())
    assert feature(r, f"market.best_price:{S}") == "2.7"
    assert feature(r, f"market.best_bookmaker:{S}") == ALPHA
    assert feature(r, f"market.lowest_price:{S}") == "2.05"
    assert feature(r, f"market.price_improvement:{S}") == "0.3171"
    assert feature(r, f"market.bookmaker_count:{S}") == 4
    assert feature(r, f"market.consensus_bookmakers:{S}") == 3
    assert feature(r, "market.comparable_bets") == 2
    assert feature(r, "market.outlier_bets") == 1
    assert feature(r, "market.bookmakers_compared") == 4
    assert feature(r, "market.devig_method") == "SHIN"
    assert r.signals[0].key == "odds-comparison"
    assert r.signals[0].headline == (
        "DemoBook Alpha pays 2.7 for Tom Ashby over 1.5 shots, clearly more than the other 3 "
        "bookmakers think is fair (4 bookmakers compared)."
    )
    expected = f"{consensus_of(OTHERS):.4f}"
    assert [e.selection for e in r.estimates] == ["OVER"]
    assert estimate_for(r).probability == expected
    assert feature(r, f"market.consensus_probability:{S}") == expected
    edge = dec(expected) * Decimal("2.70") - 1
    assert abs(dec(feature(r, f"market.edge_vs_consensus:{S}")) - edge) <= Decimal("0.0001")


@pytest.mark.parametrize(
    ("market", "line", "selection", "opposite", "words"),
    [
        ("ANYTIME_GOALSCORER", None, "YES", "NO", "to score at any time"),
        ("ANYTIME_GOALSCORER", None, "NO", "YES", "not to score"),
        ("PLAYER_ASSIST", None, "YES", "NO", "to get an assist"),
        ("PLAYER_SHOTS", "0.5", "OVER", "UNDER", "over 0.5 shots"),
        ("PLAYER_SHOTS_ON_TARGET", "1.5", "UNDER", "OVER", "under 1.5 shots on target"),
        ("PLAYER_PASSES", "40.5", "OVER", "UNDER", "over 40.5 passes"),
        ("PLAYER_TACKLES", "2.5", "OVER", "UNDER", "over 2.5 tackles"),
    ],
)
def test_fires_for_every_player_market(
    market: str, line: str | None, selection: str, opposite: str, words: str
) -> None:
    kw: dict[str, Any] = {"market": market, "line": line}
    snaps = [quote(ALPHA, "2.70", selection=selection, **kw), quote(ALPHA, "1.47", selection=opposite, **kw)]
    for book, a, b in ((BETA, "2.10", "1.70"), (GAMMA, "2.15", "1.68"), (DELTA, "2.05", "1.72")):
        snaps += [quote(book, a, selection=selection, **kw), quote(book, b, selection=opposite, **kw)]
    r = signal(snaps)
    assert words in r.signals[0].headline
    assert market in ODDS_COMPARISON.relevant_markets


def test_line_strings_are_compared_as_numbers() -> None:
    snaps = generous()
    for s in snaps:
        if s["bookmaker"] == GAMMA:
            s["line"] = "1.50"
    r = signal(snaps)
    assert feature(r, f"market.bookmaker_count:{S}") == 4


def test_rules_text_whitespace_does_not_matter() -> None:
    snaps = generous()
    for s in snaps:
        if s["bookmaker"] == BETA:
            s["settlementRules"] = "  DEMO rules:  void if the player\ndoes not start."
    r = signal(snaps)
    assert feature(r, f"market.bookmaker_count:{S}") == 4


def test_tied_best_prices_list_every_bookmaker_and_both_are_left_out_of_the_consensus() -> None:
    snaps = generous(others=((GAMMA, "2.70", "1.47"), (BETA, "2.10", "1.70"), (DELTA, "2.05", "1.72")))
    # Only two bookmakers remain for the OVER consensus: too few, so no OVER estimate. (The two
    # generous OVER prices make the UNDER side look generous at Delta; that bet is separate.)
    first = run(snaps)
    assert all(e.selection != "OVER" for e in getattr(first, "estimates", []))
    assert not (isinstance(first, StrategySignalResult) and has_feature(first, f"market.best_price:{S}"))
    snaps += two_sided(EPSILON, "2.15", "1.68")
    r = signal(snaps)
    assert feature(r, f"market.best_bookmaker:{S}") == f"{ALPHA}, {GAMMA}"
    assert feature(r, f"market.consensus_bookmakers:{S}") == 3
    assert estimate_for(r).probability == f"{consensus_of(OTHERS):.4f}"
    assert r.signals[0].headline.startswith(f"{ALPHA}, {GAMMA} pays 2.7")


def test_one_signal_per_outlier_bet_in_a_stable_order() -> None:
    assist: dict[str, Any] = {"market": "ANYTIME_GOALSCORER", "line": None}
    snaps = generous()
    snaps += [quote(ALPHA, "3.40", selection="YES", **assist), quote(ALPHA, "1.30", selection="NO", **assist)]
    for book, yes, no in ((BETA, "2.60", "1.45"), (GAMMA, "2.55", "1.47"), (DELTA, "2.62", "1.44")):
        snaps += [quote(book, yes, selection="YES", **assist), quote(book, no, selection="NO", **assist)]
    # Only one bookmaker for this bet: not compared.
    snaps.append(quote(ALPHA, "3.10", line="2.5"))
    r = signal(snaps)
    assert feature(r, "market.outlier_bets") == 2
    assert [s.headline.split(",")[0] for s in r.signals] == [
        "DemoBook Alpha pays 3.4 for Tom Ashby to score at any time",
        "DemoBook Alpha pays 2.7 for Tom Ashby over 1.5 shots",
    ]


def test_latest_snapshot_per_bookmaker_is_the_offer_now() -> None:
    older = "2026-11-29T17:58:30Z"
    # Alpha's older, even higher price is no longer on offer.
    r = signal([quote(ALPHA, "4.00", at=older), *generous()])
    assert feature(r, f"market.best_price:{S}") == "2.7"
    # A bookmaker whose newest price is ordinary is no outlier any more.
    r = abstain([*generous(), quote(ALPHA, "2.12", at="2026-11-29T17:59:45Z")])
    assert "not clearly above" in reasons_text(r)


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
    r = signal([quote(DELTA, "2.00"), *generous()])
    assert feature(r, f"market.lowest_price:{S}") == "2"


# ---------------------------------------------------------------------------
# Consensus probability (leave one out, margin removal method)
# ---------------------------------------------------------------------------


def test_consensus_leaves_out_the_best_price_bookmaker() -> None:
    base = estimate_for(signal(generous())).probability
    # Alpha's own UNDER price changes Alpha's fair chance, but Alpha is not in the consensus.
    assert estimate_for(signal(generous(best_under="1.30"))).probability == base
    assert estimate_for(signal(generous(best_under="1.60"))).probability == base


@pytest.mark.parametrize("method", ["PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO"])
def test_consensus_uses_the_chosen_devig_method(method: str) -> None:
    r = signal(generous(), devig_method=method)
    assert estimate_for(r).probability == f"{consensus_of(OTHERS, method):.4f}"
    assert feature(r, "market.devig_method") == method
    stats = next(e for e in r.evidence if e.kind == "STATISTIC")
    assert "method" in stats.text


def test_shin_and_proportional_give_different_consensus() -> None:
    shin = estimate_for(signal(generous(), devig_method="SHIN")).probability
    proportional = estimate_for(signal(generous(), devig_method="PROPORTIONAL")).probability
    assert shin != proportional


def test_default_devig_method_is_shin() -> None:
    assert demo_strategy_input().devig_method == "SHIN"
    with pytest.raises(ValueError):
        demo_strategy_input(devig_method="MAGIC")


def test_dispersion_is_the_largest_minus_the_smallest_fair_probability() -> None:
    r = signal(generous())
    fair = [dec(fair_probabilities([o, u], "SHIN")[0]) for o, u in OTHERS]
    assert feature(r, f"market.consensus_dispersion:{S}") == f"{max(fair) - min(fair):.4f}"
    stats = next(e for e in r.evidence if e.kind == "STATISTIC")
    assert f"differ by up to {max(fair) - min(fair):.4f}" in stats.text


def test_abstains_with_fewer_than_three_other_complete_markets() -> None:
    r = abstain(generous(others=((BETA, "2.10", "1.70"), (GAMMA, "2.15", "1.68"))))
    assert "Too few other bookmakers price both sides" in reasons_text(r)
    assert "at least 3 besides the one with the best price" in reasons_text(r)
    # One-sided prices at the others never count for the consensus.
    one_sided = [quote(BETA, "2.10"), quote(GAMMA, "2.15"), quote(DELTA, "2.05")]
    r = abstain([*two_sided(ALPHA, "2.70", "1.47"), *one_sided])
    assert "Too few other bookmakers" in reasons_text(r)


def test_min_consensus_bookmakers_is_configurable() -> None:
    snaps = generous(others=((BETA, "2.10", "1.70"), (GAMMA, "2.15", "1.68")))
    inp = demo_strategy_input(odds_snapshots=snaps)
    assert isinstance(evaluate_odds_comparison_with(inp, OC_THRESHOLDS), StrategyAbstain)
    loose = OC_THRESHOLDS._replace(min_consensus_bookmakers=2)
    r = evaluate_odds_comparison_with(inp, loose)
    assert isinstance(r, StrategySignalResult)
    assert estimate_for(r).probability == f"{consensus_of(OTHERS[:2]):.4f}"


def test_outlier_margin_is_strict_and_configurable() -> None:
    inp: StrategyInput = demo_strategy_input(odds_snapshots=generous())
    r = evaluate_odds_comparison_with(inp, OC_THRESHOLDS)
    assert isinstance(r, StrategySignalResult)
    edge = consensus_of(OTHERS) * Decimal("2.70") - 1
    at_edge = evaluate_odds_comparison_with(inp, OC_THRESHOLDS._replace(outlier_margin=edge))
    assert isinstance(at_edge, StrategyAbstain)
    assert "not clearly above the fair price" in " ".join(at_edge.reasons)
    looser = OC_THRESHOLDS._replace(outlier_margin=edge - Decimal("0.0001"))
    below = evaluate_odds_comparison_with(inp, looser)
    assert isinstance(below, StrategySignalResult)


def test_abstains_when_the_best_price_is_not_clearly_above_the_consensus() -> None:
    r = abstain(generous(best="2.20", best_under="1.66"))
    assert "not clearly above the fair price of the other bookmakers" in reasons_text(r)
    assert "more than 3%" in reasons_text(r)


def test_consensus_ignores_the_other_side_under_different_rules() -> None:
    snaps = [
        *generous(),
        *two_sided(EPSILON, "2.12", "1.69"),
    ]
    # Delta's UNDER is under other rules, so Delta has no complete market for the consensus.
    for s in snaps:
        if s["bookmaker"] == DELTA and s["selection"] == "UNDER":
            s["settlementRules"] = "Other DEMO rules."
    r = signal(snaps)
    pairs = [("2.10", "1.70"), ("2.15", "1.68"), ("2.12", "1.69")]
    assert estimate_for(r).probability == f"{consensus_of(pairs):.4f}"


@pytest.mark.parametrize("raised", ["2.90", "3.20", "3.60"])
def test_consensus_over_probability_falls_as_an_over_price_rises_elsewhere(raised: str) -> None:
    def p(gamma_over: str) -> Decimal:
        others = ((BETA, "2.10", "1.70"), (GAMMA, gamma_over, "1.68"), (DELTA, "2.05", "1.72"))
        r = signal(generous(best="4.00", others=others))
        return dec(estimate_for(r).probability)

    assert p(raised) < p("2.15")
    assert p("3.60") <= p(raised)


def test_margins_and_method_are_shown_as_statistic_evidence() -> None:
    r = signal(generous())
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert stats and "not a promise" in stats[0].text
    assert "DemoBook Beta 0.0644" in stats[0].text
    assert "Leaving out DemoBook Alpha" in stats[0].text
    assert "the Shin method" in stats[0].text
    assert "DemoBook Alpha 0." not in stats[0].text


# ---------------------------------------------------------------------------
# Evidence
# ---------------------------------------------------------------------------


def test_evidence_kinds_sources_and_times() -> None:
    r = signal(generous())
    market = [e for e in r.evidence if e.kind == "MARKET"]
    per_book = [e for e in market if e.source in (ALPHA, BETA, GAMMA, DELTA)]
    assert {e.source for e in per_book} == {ALPHA, BETA, GAMMA, DELTA}
    assert all(e.observed_at_utc == FRESH for e in per_book)
    inference = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inference) == 2 and "our check" in inference[0].text
    assert "can be wrong too" in inference[1].text
    assert {e.source for e in inference} == {"odds-comparison v1.1.0"}
    # Prices are market data, never presented as FACT.
    assert not [e for e in r.evidence if e.kind == "FACT"]
    for e in r.evidence:
        Evidence.model_validate(e.model_dump(by_alias=True))


def test_output_validates_and_feature_keys_are_unique() -> None:
    r = signal(generous())
    again = StrategySignalResult.model_validate(r.model_dump(by_alias=True))
    assert again == r
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))
    for e in r.estimates:
        assert re.fullmatch(r"\d\.\d{4}", e.probability)
        MarketEstimate.model_validate(e.model_dump(by_alias=True))


OTHER_RULES = "DEMO rules: other wording."


def test_bet_with_two_comparable_rules_groups_is_left_out() -> None:
    r = abstain(
        [
            quote(ALPHA, "2.40"),
            quote(BETA, "2.60"),
            quote(GAMMA, "2.50", rules=OTHER_RULES),
            quote(DELTA, "2.70", rules=OTHER_RULES),
        ]
    )
    assert "more than one set of settlement rules" in reasons_text(r)


def test_two_rules_groups_on_both_sides_give_no_conflicting_estimates() -> None:
    snaps = [
        *two_sided(ALPHA, "2.00", "1.80"),
        *two_sided(BETA, "2.10", "1.70"),
        *two_sided(GAMMA, "1.90", "1.90", rules=OTHER_RULES),
        *two_sided(DELTA, "2.00", "1.80", rules=OTHER_RULES),
    ]
    abstain(snaps)
    # With another, unambiguous outlier bet present, that bet still compares and keys stay unique.
    r = signal([*snaps, *generous(line="2.5")])
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))
    assert has_feature(r, "market.best_price:PLAYER_SHOTS:OVER:2.5")
    assert not has_feature(r, f"market.best_price:{S}")
    assert {e.line for e in r.estimates} == {"2.5"}


def test_no_dashes_or_guarantee_claims_in_text() -> None:
    r = signal(generous())
    texts = [s.headline for s in r.signals] + [e.text for e in r.evidence]
    texts += [ODDS_COMPARISON.description, ODDS_COMPARISON.plain_description]
    texts += abstain(generous(best="2.20")).reasons
    texts += abstain(generous(others=((BETA, "2.10", "1.70"),))).reasons
    for t in texts:
        assert re.search("[\u2013\u2014]|--", t) is None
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
    signal(generous(at="2026-11-29T17:58:00Z"))


def test_stale_quote_is_left_out_but_the_rest_still_compares() -> None:
    r = signal([*generous(), quote(EPSILON, "5.00", at="2026-11-29T17:50:00Z")])
    assert feature(r, f"market.best_bookmaker:{S}") == ALPHA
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
        generous()
        + generous(line="2.5", best="5.00", best_under="1.12")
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
    snaps = generous()
    base = signal(snaps)
    changed = signal(snaps, lineup_status="UNKNOWN", history={})
    assert changed.features == base.features
    assert changed.estimates == base.estimates


def test_no_float_anywhere_in_the_output() -> None:
    r = signal(generous())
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
    assert meta is not None and meta.status == "IMPLEMENTED" and meta.version == "1.1.0"
    assert meta.relevant_markets == list(ODDS_COMPARISON.relevant_markets)
    assert default_strategy_toggles()["odds-comparison"] is True
    assert sum(1 for s in STRATEGY_REGISTRY if s.key == "odds-comparison") == 1
    assert ODDS_COMPARISON.version == "1.1.0"
    assert NOW == "2026-11-29T18:00:00Z"
