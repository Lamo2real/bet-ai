"""Report numbers against hand-computed values, bootstrap determinism, TOO EARLY TO TELL rule."""

from __future__ import annotations

import dataclasses
import json
from decimal import Decimal

from betai.core.bootstrap import bootstrap_interval, mean_interval, yield_interval
from betai.evaluation.report import (
    DEMO_BANNER,
    TOO_EARLY,
    Thresholds,
    build_report,
    summarize,
    write_report,
)
from support.evaluation import dataset, decision

# Four scored predictions: Brier = (0.04 + 0.16 + 0.09 + 0.01) / 4 = 0.0750
# Log loss = -(ln 0.8 + ln 0.6 + ln 0.7 + ln 0.9) / 4 = 1.196006 / 4 = 0.2990
# Three bets of 10 at 2.00: WON, LOST, LOST -> profit +10 - 10 - 10 = -10, staked 30, yield -0.3333
HAND = [
    decision(1, p="0.8", outcome=1, odds="2.00"),
    decision(2, p="0.6", outcome=1, odds="2.00", action="REJECT"),
    decision(3, p="0.3", outcome=0, odds="2.00"),
    decision(4, p="0.1", outcome=0, odds="2.00"),
]


def test_summary_matches_hand_computed_values() -> None:
    th = Thresholds(resamples=50)
    s = summarize(HAND, seed=1, th=th)
    assert s["n_scored"] == 4
    assert s["brier"] == "0.0750"
    assert s["log_loss"] == "0.2990"
    assert s["mean_predicted"] == "0.4500"
    assert s["observed_frequency"] == "0.5000"
    assert s["n_bets"] == 3  # the rejected recommendation is not a bet
    assert s["staked"] == "30.00"
    assert s["profit"] == "-10.00"
    assert s["yield"] == "-0.3333"
    assert s["hit_rate"] == "0.3333"


def test_rejected_recommendations_are_scored_but_never_in_pnl() -> None:
    th = Thresholds(resamples=20)
    without = summarize([d for d in HAND if d.record.user_action != "REJECT"], seed=1, th=th)
    with_rejected = summarize(HAND, seed=1, th=th)
    assert with_rejected["profit"] == without["profit"] and with_rejected["staked"] == without["staked"]
    assert with_rejected["n_scored"] == without["n_scored"] + 1
    assert with_rejected["n_decisions"] == 4


def test_report_headline_numbers_and_roi_on_bankroll() -> None:
    rep = build_report(dataset(HAND), seed=1, thresholds=Thresholds(resamples=50), headline_split="TEST")
    head = rep.data["headline"]["summary"]
    assert head["profit"] == "-10.00" and head["roi_on_bankroll"] == "-0.0100"  # -10 / 1000
    assert rep.data["coverage"]["by_user_action"] == {"ACCEPT": 3, "REJECT": 1}
    assert rep.data["coverage"]["decisions"] == 4


def test_reliability_buckets_hand_computed() -> None:
    rep = build_report(dataset(HAND), seed=1, thresholds=Thresholds(resamples=20), headline_split="TEST")
    buckets = {b["bin"]: b for b in rep.data["reliability"]}
    assert buckets[8]["count"] == 1 and buckets[8]["observed_frequency"] == "1.0000"  # p 0.8
    assert buckets[6]["count"] == 1 and buckets[6]["mean_predicted"] == "0.6000"
    assert buckets[1]["observed_frequency"] == "0.0000"  # p 0.1
    assert sum(b["count"] for b in rep.data["reliability"]) == 4


def test_closing_line_value_hand_computed() -> None:
    rows = [
        decision(1, outcome=1, odds="2.00", closing="1.80"),  # 2.00 / 1.80 - 1 = 0.1111
        decision(2, outcome=0, odds="2.00", closing="2.20"),  # 2.00 / 2.20 - 1 = -0.0909
        decision(3, outcome=0, odds="2.00"),  # no comparable closing price
    ]
    clv = build_report(dataset(rows), thresholds=Thresholds(resamples=20), headline_split="TEST").data[
        "closing_line_value"
    ]["bets"]
    assert clv["n"] == 2 and clv["mean"] == "0.0101"
    assert clv["share_positive"] == "0.5000"


def test_bootstrap_is_deterministic_with_a_seed() -> None:
    stakes = [Decimal(10)] * 40
    profits = [Decimal(10) if i % 3 == 0 else Decimal(-10) for i in range(40)]
    a = yield_interval(stakes, profits, seed=7, resamples=200)
    b = yield_interval(stakes, profits, seed=7, resamples=200)
    c = yield_interval(stakes, profits, seed=8, resamples=200)
    assert a is not None and a == b
    assert c is not None and (c.lower, c.upper) != (a.lower, a.upper)
    assert a.lower < a.upper


def test_bootstrap_interval_cut_points_and_small_samples() -> None:
    values = [Decimal(i) for i in range(1, 21)]
    iv = mean_interval(values, seed=3, resamples=400)
    assert iv is not None and iv.lower < Decimal("10.5") < iv.upper  # mean of 1 to 20 is 10.5
    assert mean_interval([Decimal(1)], seed=1) is None
    assert bootstrap_interval(5, lambda idx: None, seed=1, resamples=10) is None


def test_report_is_identical_for_the_same_seed() -> None:
    th = Thresholds(resamples=100)
    one = build_report(dataset(HAND), seed=4, thresholds=th, headline_split="TEST")
    two = build_report(dataset(HAND), seed=4, thresholds=th, headline_split="TEST")
    assert one.to_json() == two.to_json() and one.to_markdown() == two.to_markdown()


def test_too_early_to_tell_below_the_documented_threshold() -> None:
    rows = [decision(i, outcome=1, odds="3.00") for i in range(40)]  # 40 winning bets: looks amazing
    rep = build_report(dataset(rows), thresholds=Thresholds(), headline_split="TEST")  # default: 300 bets
    verdict = rep.data["headline"]["verdict"]
    assert verdict.startswith(TOO_EARLY)
    assert "40 settled bets" in verdict and "300" in verdict
    assert TOO_EARLY in rep.to_markdown()
    assert "above zero" not in rep.data["headline"]["summary"]["yield_verdict"]


def test_verdict_changes_once_the_sample_is_large_enough() -> None:
    rows = [decision(i, outcome=1, odds="3.00") for i in range(40)]
    rep = build_report(dataset(rows), thresholds=Thresholds(min_bets=30, min_predictions=30, resamples=100))
    assert "above zero" in rep.data["headline"]["summary"]["yield_verdict"]
    mixed = [decision(i, outcome=i % 2, odds="2.00") for i in range(40)]  # break even
    inc = build_report(dataset(mixed), thresholds=Thresholds(min_bets=30, min_predictions=30, resamples=100))
    assert inc.data["headline"]["summary"]["yield_verdict"].startswith("INCONCLUSIVE")


def test_every_slice_inherits_the_sample_size_rule() -> None:
    rows = [
        decision(i, outcome=1, odds="3.00", market="PLAYER_SHOTS" if i % 2 else "PLAYER_ASSIST")
        for i in range(40)
    ]
    rep = build_report(dataset(rows), thresholds=Thresholds(), headline_split="TEST")
    for name in ("market", "competition", "bookmaker", "strategy", "confidence_band", "period"):
        assert rep.data["breakdowns"][name], name
        for row in rep.data["breakdowns"][name]:
            assert row["yield_verdict"].startswith(TOO_EARLY)


def test_breakdown_dimensions_group_correctly() -> None:
    rows = [
        decision(1, market="PLAYER_SHOTS", bookmaker="Demo Book Alpha", confidence=45),
        decision(2, market="PLAYER_ASSIST", bookmaker="Demo Book Beta", confidence=85),
        decision(3, market="PLAYER_ASSIST", bookmaker="Demo Book Beta", confidence=85),
    ]
    bd = build_report(dataset(rows), thresholds=Thresholds(resamples=20), headline_split="TEST").data[
        "breakdowns"
    ]
    assert {r["slice"]: r["n_decisions"] for r in bd["bookmaker"]} == {
        "Demo Book Alpha": 1,
        "Demo Book Beta": 2,
    }
    assert {r["slice"]: r["n_decisions"] for r in bd["confidence_band"]} == {"40 to 59": 1, "80 to 100": 2}
    assert {r["slice"] for r in bd["market"]} == {"PLAYER_SHOTS 0.5", "PLAYER_ASSIST 0.5"}
    assert {r["slice"] for r in bd["period"]} == {"2026-03"}


def test_demo_data_carries_the_banner_and_live_data_does_not() -> None:
    demo = build_report(dataset(HAND), thresholds=Thresholds(resamples=10), headline_split="TEST")
    assert demo.data["banner"] == DEMO_BANNER == "DEMO DATA, NOT EVIDENCE OF AN EDGE"
    assert "DEMO DATA, NOT EVIDENCE OF AN EDGE" in demo.to_markdown()
    live_rows = [
        dataclasses.replace(d, record=dataclasses.replace(d.record, data_source="LIVE")) for d in HAND
    ]
    live = build_report(
        dataset(live_rows, source="LIVE"), thresholds=Thresholds(resamples=10), headline_split="TEST"
    )
    assert live.data["banner"] is None and "DEMO DATA" not in live.to_markdown()


def test_headline_slice_selects_only_that_split() -> None:
    rows = [decision(1, split="TRAIN"), decision(2, split="TEST"), decision(3, split="TEST")]
    rep = build_report(dataset(rows), thresholds=Thresholds(resamples=10), headline_split="TEST")
    assert rep.data["headline"]["summary"]["n_decisions"] == 2
    assert rep.data["all_decisions"]["n_decisions"] == 3
    assert {r["slice"] for r in rep.data["breakdowns"]["split"]} == {"TRAIN", "TEST"}


def test_json_output_roundtrips_and_has_no_floats_for_money() -> None:
    rep = build_report(dataset(HAND), thresholds=Thresholds(resamples=10), headline_split="TEST")
    parsed = json.loads(rep.to_json())
    assert parsed == json.loads(json.dumps(rep.data))
    assert isinstance(parsed["headline"]["summary"]["profit"], str)
    assert isinstance(parsed["headline"]["summary"]["yield"], str)


def test_markdown_has_no_dashes_as_punctuation_and_states_no_advice(tmp_path) -> None:  # type: ignore[no-untyped-def]
    rep = build_report(dataset(HAND), thresholds=Thresholds(resamples=10), headline_split="TEST")
    md_path, js_path = write_report(rep, tmp_path / "out", "x")
    md = md_path.read_text(encoding="utf-8")
    assert chr(0x2014) not in md and chr(0x2013) not in md and (" " + "-" * 2 + " ") not in md
    assert "not financial advice" in md and js_path.exists()
