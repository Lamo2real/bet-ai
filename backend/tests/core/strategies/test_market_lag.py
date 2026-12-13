"""Tests for the market-lag strategy skill (docs/STRATEGY_SKILLS.md, section 10).

All bookmakers, clubs and prices are fictional DEMO data.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from betai.core.odds import fair_probabilities_dec
from betai.core.opportunity import OpportunityEstimate
from betai.core.schemas import Evidence
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    MARKET_LAG,
    ML_THRESHOLDS,
    STRATEGY_REGISTRY,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
)
from demo import demo_strategy_input, demo_strategy_input_data

NEWS = "2026-11-29T17:50:00Z"
ALPHA, BETA, GAMMA = "DemoBook Alpha", "DemoBook Beta", "DemoBook Gamma"
GOAL = "ANYTIME_GOALSCORER"


def _t(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp)


def _iso(d: datetime) -> str:
    return d.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def path(
    bookmaker: str,
    before: str,
    after: str,
    *,
    market: str = GOAL,
    line: str | None = None,
    selection: str = "YES",
    start: str = "2026-11-29T17:49:30Z",
    end: str = "2026-11-29T17:59:30Z",
    step_seconds: int = 30,
    move_at: str = "2026-11-29T17:50:30Z",
    status_after: str = "OPEN",
    rules: str | None = "DEMO rules: void if he does not play",
    in_play: bool = False,
) -> list[dict[str, Any]]:
    """A price path: ``before`` until ``move_at``, then ``after``, one snapshot every ``step_seconds``."""
    out: list[dict[str, Any]] = []
    at, stop, move = _t(start), _t(end), _t(move_at)
    while at <= stop:
        moved = at >= move
        out.append(
            {
                "bookmaker": bookmaker,
                "market": market,
                "line": line,
                "selection": selection,
                "odds": after if moved else before,
                "marketStatus": status_after if moved else "OPEN",
                "settlementRules": rules,
                "inPlay": in_play,
                "dataSource": "DEMO",
                "capturedAtUtc": _iso(at),
            }
        )
        at += timedelta(seconds=step_seconds)
    return out


def lineup(**over: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "status": "CONFIRMED",
        "starterIds": ["pl-demo-1"],
        "substituteIds": [],
        "source": "DEMO lineup feed",
        "publishedAtUtc": NEWS,
        "observedAtUtc": "2026-11-29T17:50:20Z",
    }
    data.update(over)
    return data


def base_snapshots() -> list[dict[str, Any]]:
    """Alpha stays at 5.00 on YES. Beta and Gamma shorten and price both sides."""
    return [
        *path(ALPHA, "5.00", "5.00"),
        *path(BETA, "5.00", "4.50"),
        *path(GAMMA, "5.20", "4.70"),
        *path(BETA, "1.16", "1.18", selection="NO"),
        *path(GAMMA, "1.15", "1.17", selection="NO"),
    ]


def make(
    snapshots: list[dict[str, Any]] | None = None, team_lineup: dict[str, Any] | None = None, **over: Any
) -> StrategyInput:
    data = demo_strategy_input_data()
    data["team"] = {"name": "Northbridge FC", "attackIndex": 1, "lineup": team_lineup or lineup()}
    data["oddsSnapshots"] = base_snapshots() if snapshots is None else snapshots
    for k, v in over.items():
        data[k] = v
    return StrategyInput.model_validate(data)


def signal(inp: StrategyInput) -> StrategySignalResult:
    r = MARKET_LAG.evaluate(inp)
    assert isinstance(r, StrategySignalResult), f"expected SIGNAL, got {r}"
    return r


def abstain(inp: StrategyInput) -> StrategyAbstain:
    r = MARKET_LAG.evaluate(inp)
    assert isinstance(r, StrategyAbstain), "expected ABSTAIN"
    return r


def feature(r: StrategySignalResult, key: str) -> Any:
    return next(f.value for f in r.features if f.key == key)


def fair(yes_odds: list[str], no_odds: list[str], method: str = "SHIN") -> Decimal:
    """Mean fair probability with the given margin removal method (SHIN is the default setting)."""
    parts = [
        fair_probabilities_dec([y, n], method)[0]  # type: ignore[arg-type]
        for y, n in zip(yes_odds, no_odds, strict=True)
    ]
    return sum(parts, Decimal(0)) / len(parts)


# ---------------------------------------------------------------------------
# Trigger
# ---------------------------------------------------------------------------


def test_fires_when_one_bookmaker_keeps_the_old_price_after_the_lineup_news() -> None:
    r = signal(make())
    assert r.signals[0].key == "market-lag"
    assert ALPHA in r.signals[0].headline
    assert "Tom Ashby" in r.signals[0].headline
    assert re.search("[–—]|--", r.signals[0].headline) is None
    assert feature(r, "market.lagging_bookmaker") == ALPHA
    assert feature(r, "market.minutes_since_news") == Decimal("10.00")
    assert feature(r, "market.lag_minutes") == Decimal("9.50")
    # Beta 5.00 to 4.50 (-10%), Gamma 5.20 to 4.70 (-9.6154%), mean -9.8077%
    expected_move = ((Decimal("4.50") / Decimal("5.00") - 1) + (Decimal("4.70") / Decimal("5.20") - 1)) / 2
    assert feature(r, "market.move_elsewhere") == f"{expected_move:.4f}"
    assert feature(r, "market.bookmakers_compared") == 3
    assert feature(r, "market.lagging_selections") == 1
    assert feature(r, "market.has_fair_estimate") is True
    assert feature(r, "lineup.status") == "CONFIRMED"


def test_estimate_is_the_margin_free_consensus_of_the_bookmakers_that_moved() -> None:
    r = signal(make())
    assert len(r.estimates) == 1
    e = r.estimates[0]
    assert (e.market, e.line, e.selection) == (GOAL, None, "YES")
    assert e.probability == f"{fair(['4.50', '4.70'], ['1.18', '1.17']):.4f}"
    assert re.fullmatch(r"\d\.\d{4}", e.probability)
    assert Decimal("0") <= Decimal(e.probability) <= Decimal("1")
    OpportunityEstimate.model_validate(e.model_dump(by_alias=True))
    # With proportional margin removal the fair chance is above what the lagging price implies
    # (1 / 5.00 = 0.20). Shin puts more of the margin on this longshot, so there it is below: the
    # method matters, and the value check against the price decides.
    proportional = signal(make(devigMethod="PROPORTIONAL")).estimates[0]
    assert Decimal(proportional.probability) > Decimal("0.2")
    assert Decimal(e.probability) < Decimal("0.2")


@pytest.mark.parametrize("method", ["PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO"])
def test_estimate_follows_the_devig_method(method: str) -> None:
    r = signal(make(devigMethod=method))
    assert r.estimates[0].probability == f"{fair(['4.50', '4.70'], ['1.18', '1.17'], method):.4f}"
    assert feature(r, "market.devig_method") == method
    stats = next(e for e in r.evidence if e.kind == "STATISTIC")
    assert "method" in stats.text


def test_shin_shades_the_longshot_below_proportional() -> None:
    shin = Decimal(signal(make()).estimates[0].probability)
    proportional = Decimal(signal(make(devigMethod="PROPORTIONAL")).estimates[0].probability)
    assert shin < proportional


def test_evidence_separates_fact_market_statistic_and_inference() -> None:
    r = signal(make())
    for ev in r.evidence:
        Evidence.model_validate(ev.model_dump(by_alias=True))
        assert re.search("[–—]|--", ev.text) is None
    facts = [e for e in r.evidence if e.kind == "FACT"]
    assert len(facts) == 1
    assert facts[0].source == "DEMO lineup feed"
    assert NEWS in facts[0].text and "starting lineup" in facts[0].text
    market = [e for e in r.evidence if e.kind == "MARKET"]
    assert {e.source for e in market} == {
        f"{ALPHA} prices (DEMO)",
        f"{BETA} prices (DEMO)",
        f"{GAMMA} prices (DEMO)",
    }
    assert any("still offers 5.00" in e.text for e in market)
    assert any("from 5.00 to 4.50" in e.text for e in market)
    inferences = [e for e in r.evidence if e.kind == "INFERENCE"]
    assert len(inferences) == 1
    assert "not a confirmed fact" in inferences[0].text
    assert inferences[0].source == "market-lag v1.1.0"
    stats = [e for e in r.evidence if e.kind == "STATISTIC"]
    assert len(stats) == 1 and "margin removed" in stats[0].text
    # Nothing our skill concludes is labelled as a fact.
    assert all(e.source != "market-lag v1.1.0" for e in facts + market)


def test_substitute_and_unlisted_players_are_described_as_the_lineup_says() -> None:
    sub = signal(make(team_lineup=lineup(starterIds=[], substituteIds=["pl-demo-1"])))
    assert "as a substitute" in next(e for e in sub.evidence if e.kind == "FACT").text
    gone = signal(make(team_lineup=lineup(starterIds=["pl-other"])))
    assert "is not listed" in next(e for e in gone.evidence if e.kind == "FACT").text


def test_line_markets_work_and_lines_are_normalised() -> None:
    snaps = [
        *path(ALPHA, "2.10", "2.10", market="PLAYER_SHOTS", line="0.50", selection="OVER"),
        *path(BETA, "2.10", "1.80", market="PLAYER_SHOTS", line="0.5", selection="OVER"),
        *path(BETA, "1.70", "2.00", market="PLAYER_SHOTS", line="0.5", selection="UNDER"),
    ]
    r = signal(make(snaps))
    assert [(e.market, e.line, e.selection) for e in r.estimates] == [("PLAYER_SHOTS", "0.5", "OVER")]
    assert r.estimates[0].probability == f"{fair(['1.80'], ['2.00']):.4f}"
    assert any("over 0.5 shots" in e.text for e in r.evidence)


def test_signal_without_a_complete_market_elsewhere_has_no_estimate() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "4.50")]
    r = signal(make(snaps))
    assert r.estimates == []
    assert feature(r, "market.has_fair_estimate") is False
    assert not any(e.kind == "STATISTIC" for e in r.evidence)


def test_several_lagging_bookmakers_are_all_named() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00"),
        *path("DemoBook Delta", "5.00", "5.00"),
        *path(BETA, "5.00", "4.00"),
        *path(GAMMA, "5.00", "4.00"),
    ]
    r = signal(make(snaps))
    assert feature(r, "market.lagging_bookmaker") == f"{ALPHA}, DemoBook Delta"
    assert "have not moved" in r.signals[0].headline


def test_feature_keys_are_unique_and_values_contain_no_float() -> None:
    r = signal(make())
    keys = [f.key for f in r.features]
    assert len(keys) == len(set(keys))

    def walk(value: Any) -> None:
        assert not isinstance(value, float)
        if isinstance(value, dict):
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    walk(r.model_dump())


def test_float_odds_are_rejected_by_the_input_contract() -> None:
    snaps = base_snapshots()
    snaps[0] = {**snaps[0], "odds": 5.0}
    with pytest.raises(ValidationError):
        make(snaps)


# ---------------------------------------------------------------------------
# Monotonicity and determinism
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("pair", [("4.80", "4.50"), ("4.50", "4.00"), ("4.00", "3.50")])
def test_bigger_drop_elsewhere_means_higher_fair_probability_and_bigger_move(pair: tuple[str, str]) -> None:
    def run(after: str) -> StrategySignalResult:
        snaps = [
            *path(ALPHA, "5.00", "5.00"),
            *path(BETA, "5.00", after),
            *path(BETA, "1.16", "1.18", selection="NO"),
        ]
        return signal(make(snaps))

    small, big = run(pair[0]), run(pair[1])
    assert Decimal(big.estimates[0].probability) > Decimal(small.estimates[0].probability)
    assert Decimal(feature(big, "market.move_elsewhere")) < Decimal(feature(small, "market.move_elsewhere"))


def test_output_is_deterministic_and_ignores_snapshot_order() -> None:
    a = MARKET_LAG.evaluate(make())
    b = MARKET_LAG.evaluate(make())
    c = MARKET_LAG.evaluate(make(list(reversed(base_snapshots()))))
    assert a == b == c


# ---------------------------------------------------------------------------
# Abstain reasons
# ---------------------------------------------------------------------------


def _has(r: StrategyAbstain, text: str) -> bool:
    return any(text in reason for reason in r.reasons)


def test_abstains_without_any_lineup() -> None:
    r = abstain(demo_strategy_input(odds_snapshots=base_snapshots()))
    assert _has(r, "no team lineup")


def test_abstains_on_the_plain_demo_input_without_the_optional_fields() -> None:
    r = abstain(demo_strategy_input())
    assert _has(r, "no team lineup") and _has(r, "no pre-match price history")


def test_abstains_when_the_lineup_is_not_official() -> None:
    assert _has(abstain(make(team_lineup=lineup(status="EXPECTED"))), "not official yet")


def test_abstains_when_the_news_time_is_unknown() -> None:
    assert _has(abstain(make(team_lineup=lineup(publishedAtUtc=None))), "do not know when")


def test_abstains_when_the_news_is_too_old() -> None:
    old = "2026-11-29T17:29:00Z"
    snaps = [
        *path(ALPHA, "5.00", "5.00", start="2026-11-29T17:28:30Z", move_at="2026-11-29T17:29:30Z"),
        *path(BETA, "5.00", "4.50", start="2026-11-29T17:28:30Z", move_at="2026-11-29T17:29:30Z"),
    ]
    r = abstain(make(snaps, team_lineup=lineup(publishedAtUtc=old, observedAtUtc=old)))
    assert _has(r, f"older than {ML_THRESHOLDS.max_news_age_minutes} minutes")


def test_news_exactly_at_the_age_limit_is_still_usable() -> None:
    at_limit = "2026-11-29T17:30:00Z"
    snaps = [
        *path(ALPHA, "5.00", "5.00", start="2026-11-29T17:29:30Z", move_at="2026-11-29T17:30:30Z"),
        *path(BETA, "5.00", "4.50", start="2026-11-29T17:29:30Z", move_at="2026-11-29T17:30:30Z"),
    ]
    signal(make(snaps, team_lineup=lineup(publishedAtUtc=at_limit, observedAtUtc=at_limit)))


def test_abstains_without_price_history() -> None:
    assert _has(abstain(make([])), "no pre-match price history")


def test_in_play_prices_are_ignored() -> None:
    snaps = [{**s, "inPlay": True} for s in base_snapshots()]
    assert _has(abstain(make(snaps)), "no pre-match price history")


def test_abstains_when_only_one_bookmaker_is_connected() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(ALPHA, "1.16", "1.16", selection="NO")]
    assert _has(abstain(make(snaps)), "Only one bookmaker")


def test_abstains_when_snapshots_are_too_sparse() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00", step_seconds=90), *path(BETA, "5.00", "4.50", step_seconds=90)]
    assert _has(abstain(make(snaps)), "too far apart")


def test_a_gap_of_exactly_one_minute_is_dense_enough() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00", step_seconds=60), *path(BETA, "5.00", "4.50", step_seconds=60)]
    signal(make(snaps))


def test_abstains_when_the_latest_prices_are_stale() -> None:
    end = "2026-11-29T17:57:30Z"  # 150 seconds before now
    snaps = [*path(ALPHA, "5.00", "5.00", end=end), *path(BETA, "5.00", "4.50", end=end)]
    assert _has(abstain(make(snaps)), "too old")


def test_abstains_without_a_price_from_before_the_news() -> None:
    start = "2026-11-29T17:50:30Z"
    snaps = [*path(ALPHA, "5.00", "5.00", start=start), *path(BETA, "5.00", "4.50", start=start)]
    assert _has(abstain(make(snaps)), "before the lineup news")


def test_abstains_when_the_market_is_suspended() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00", status_after="SUSPENDED"),
        *path(BETA, "5.00", "4.50", status_after="SUSPENDED"),
    ]
    assert _has(abstain(make(snaps)), "suspended or closed")


def test_a_bookmaker_that_suspended_after_the_news_did_react_so_it_is_not_lagging() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00", status_after="SUSPENDED", end="2026-11-29T17:52:00Z"),
        *path(ALPHA, "5.00", "5.00", start="2026-11-29T17:52:30Z"),
        *path(BETA, "5.00", "4.50"),
    ]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_no_lag_when_the_old_price_lasted_only_three_minutes() -> None:
    news = "2026-11-29T17:56:30Z"
    snaps = [
        *path(ALPHA, "5.00", "5.00", start="2026-11-29T17:56:00Z", move_at="2026-11-29T17:57:00Z"),
        *path(BETA, "5.00", "4.50", start="2026-11-29T17:56:00Z", move_at="2026-11-29T17:57:00Z"),
    ]
    # Last snapshot 17:59:30 is exactly 3 minutes after the news: not MORE than 3.
    r = abstain(make(snaps, team_lineup=lineup(publishedAtUtc=news, observedAtUtc=news)))
    assert _has(r, "No bookmaker is lagging")


def test_no_lag_when_the_lagging_bookmaker_moved_too() -> None:
    snaps = [*path(ALPHA, "5.00", "4.90"), *path(BETA, "5.00", "4.50")]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_no_lag_when_prices_elsewhere_moved_less_than_the_tolerance() -> None:
    # 5.00 to 4.90 is -2%, below the 3% tolerance.
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "4.90")]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_a_drop_of_exactly_the_tolerance_does_not_count() -> None:
    # 5.00 to 4.85 is exactly -3%: the spec needs a move of MORE than the tolerance.
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "4.85")]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_a_drop_just_beyond_the_tolerance_counts() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "4.84")]
    signal(make(snaps))


def test_no_signal_when_prices_elsewhere_went_up() -> None:
    # The unchanged price is then worse than elsewhere, not better.
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "5.50")]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_no_signal_when_bookmakers_elsewhere_disagree() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00"), *path(BETA, "5.00", "4.00"), *path(GAMMA, "5.00", "5.20")]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_another_unchanged_bookmaker_dilutes_the_move() -> None:
    # Delta also kept 5.00, so the average move elsewhere is only -2.5% (0% and -5%).
    snaps = [
        *path(ALPHA, "5.00", "5.00"),
        *path("DemoBook Delta", "5.00", "5.00"),
        *path(BETA, "5.00", "4.75"),
    ]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_different_settlement_rules_are_never_compared() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00", rules="DEMO rules A"),
        *path(BETA, "5.00", "4.50", rules="DEMO rules B"),
    ]
    assert _has(abstain(make(snaps)), "No bookmaker is lagging")


def test_missing_settlement_rules_are_never_treated_as_the_same_rules() -> None:
    snaps = [*path(ALPHA, "5.00", "5.00", rules=None), *path(BETA, "5.00", "4.50", rules=None)]
    r = abstain(make(snaps))
    assert _has(r, "did not tell us their settlement rules")
    assert not _has(r, "each one reacted")


@pytest.mark.parametrize("missing", [ALPHA, BETA])
def test_missing_rules_on_one_side_are_not_compared(missing: str) -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00", rules=None if missing == ALPHA else "DEMO rules A"),
        *path(BETA, "5.00", "4.50", rules=None if missing == BETA else "DEMO rules A"),
    ]
    assert _has(abstain(make(snaps)), "did not tell us their settlement rules")


def test_peer_with_missing_rules_is_left_out_of_the_move_and_the_estimate() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00"),
        *path(BETA, "5.00", "4.50"),
        *path(BETA, "1.16", "1.18", selection="NO"),
        *path(GAMMA, "5.20", "3.00", rules=None),
        *path(GAMMA, "1.15", "1.40", selection="NO", rules=None),
    ]
    r = signal(make(snaps))
    assert feature(r, "market.bookmakers_compared") == 2
    assert feature(r, "market.move_elsewhere") == "-0.1000"
    assert r.estimates[0].probability == f"{fair(['4.50'], ['1.18']):.4f}"
    assert not any(GAMMA in e.text for e in r.evidence)


def test_no_estimate_when_the_other_side_has_unknown_rules() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00"),
        *path(BETA, "5.00", "4.50"),
        *path(BETA, "1.16", "1.18", selection="NO", rules=None),
    ]
    r = signal(make(snaps))
    assert r.estimates == []
    assert feature(r, "market.has_fair_estimate") is False


def test_a_lagging_bookmaker_with_unusable_data_is_named_not_called_reacted() -> None:
    # Alpha holds 5.00 but its snapshots are 90 seconds apart, so we cannot verify it.
    snaps = [
        *path(ALPHA, "5.00", "5.00", step_seconds=90),
        *path(BETA, "5.00", "4.50"),
        *path(GAMMA, "5.20", "4.70"),
    ]
    r = abstain(make(snaps))
    assert _has(r, "too far apart")
    assert _has(r, "among the prices we could check")


def test_bookmakers_on_different_bets_are_not_compared() -> None:
    snaps = [
        *path(ALPHA, "5.00", "5.00"),
        *path(BETA, "2.00", "1.80", market="PLAYER_SHOTS", line="0.5", selection="OVER"),
    ]
    assert _has(abstain(make(snaps)), "No two bookmakers price the same bet")


# ---------------------------------------------------------------------------
# Leakage
# ---------------------------------------------------------------------------


def test_abstains_on_a_price_captured_after_now() -> None:
    snaps = base_snapshots()
    snaps.append({**snaps[0], "capturedAtUtc": "2026-11-29T18:00:30Z"})
    assert _has(abstain(make(snaps)), "dated after the decision time")


def test_abstains_on_a_lineup_published_after_now() -> None:
    late = "2026-11-29T18:05:00Z"
    r = abstain(make(team_lineup=lineup(publishedAtUtc=late, observedAtUtc=late)))
    assert _has(r, "dated after the decision time")


def test_abstains_on_any_other_input_dated_after_now() -> None:
    r = abstain(
        make(timestamps={"lineupAtUtc": "2026-11-29T18:01:00Z", "statsAtUtc": "2026-11-28T06:00:00Z"})
    )
    assert _has(r, "dated after the decision time")


def test_abstains_on_an_invalid_decision_time() -> None:
    assert _has(abstain(make(now="not a time")), "not a valid timestamp")


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------


def test_registered_as_implemented_and_switched_on_by_default() -> None:
    meta = get_strategy_meta("market-lag")
    assert meta is not None
    assert meta.status == "IMPLEMENTED" and meta.version == "1.1.0" == MARKET_LAG.version
    assert list(meta.relevant_markets) == list(MARKET_LAG.relevant_markets)
    assert IMPLEMENTED_SKILLS["market-lag"] is MARKET_LAG
    assert get_strategy_skill("market-lag") is MARKET_LAG
    assert default_strategy_toggles()["market-lag"] is True
    assert len(STRATEGY_REGISTRY) == 12
    assert re.search("[–—]|--", MARKET_LAG.description + MARKET_LAG.plain_description) is None
