"""Benchmarks (closing line, leave-one-out consensus, Kaunitz rule), isotonic recalibration,
walk-forward folds and the CLV and odds band breakdowns. Hand-made fictional DEMO records only."""

from __future__ import annotations

import dataclasses
import datetime as dt
from decimal import Decimal

import pytest

from betai.core.bootstrap import Interval
from betai.core.odds import margin_adjusted_probabilities
from betai.evaluation.baselines import devig_pair, leave_one_out_consensus
from betai.evaluation.benchmarks import (
    NO_EDGE_YET,
    beats_consensus,
    closing_benchmark,
    closing_verdict,
    consensus_rule,
)
from betai.evaluation.calibrate import fit_isotonic, recalibration_report
from betai.evaluation.dataset import SettledDecision
from betai.evaluation.pit import LeakageError
from betai.evaluation.records import FixtureRecord, OddsRecord
from betai.evaluation.report import (
    NOT_VALIDATED,
    Thresholds,
    build_report,
    clv_deciles,
    ev_by_odds_band,
    odds_band,
)
from betai.evaluation.walkforward import (
    WalkForwardConfig,
    check_folds,
    make_walk_forward_folds,
    relabel,
    walk_forward,
)
from support.evaluation import T0, dataset, decision

KEY = ("PLAYER_SHOTS", Decimal("1.5"), "OVER")


def _odds(book: str, selection: str, odds: str, minute: int = 0, status: str = "OPEN") -> OddsRecord:
    return OddsRecord(
        fixture_id="fx-1",
        player_id="pl-1",
        market="PLAYER_SHOTS",
        line=Decimal("1.5"),
        selection=selection,
        bookmaker=book,
        odds=Decimal(odds),
        market_status=status,
        captured_at=T0 + dt.timedelta(minutes=minute),
    )


def _with(d: SettledDecision, **kw: object) -> SettledDecision:
    rec_fields = ("consensus_probability", "strategy_key", "split", "line", "fixture_id", "kickoff_at")
    rec_kw = {k: v for k, v in kw.items() if k in rec_fields}
    top_kw = {k: v for k, v in kw.items() if k not in rec_kw}
    return dataclasses.replace(d, record=dataclasses.replace(d.record, **rec_kw), **top_kw)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# De-vig and consensus
# ---------------------------------------------------------------------------


def test_devig_pair_matches_the_core_margin_adjustment() -> None:
    p = devig_pair(Decimal("1.90"), Decimal("1.90"))
    assert p == Decimal("0.5")
    assert devig_pair(Decimal("1.80"), Decimal("2.10")) == Decimal(
        margin_adjusted_probabilities(["1.80", "2.10"])[0]
    )


def test_consensus_leaves_the_taken_bookmaker_out_and_averages_the_rest() -> None:
    rows = [
        _odds("Demo Book Alpha", "OVER", "3.00"),
        _odds("Demo Book Alpha", "UNDER", "1.40"),
        _odds("Demo Book Beta", "OVER", "1.90"),
        _odds("Demo Book Beta", "UNDER", "1.90"),
        _odds("Demo Book Gamma", "OVER", "1.80", minute=1),
        _odds("Demo Book Gamma", "UNDER", "2.10", minute=2),
    ]
    c = leave_one_out_consensus(rows, KEY, exclude_bookmaker="Demo Book Alpha", min_books=2)
    assert c is not None and c.books == 2
    expected = (Decimal("0.5") + devig_pair(Decimal("1.80"), Decimal("2.10"))) / 2
    assert abs(c.probability - expected) < Decimal("1e-20")
    assert c.latest_at == T0 + dt.timedelta(minutes=2)
    # Fewer books than required gives no consensus at all.
    assert leave_one_out_consensus(rows, KEY, exclude_bookmaker="Demo Book Alpha", min_books=3) is None
    # The allowed list narrows the books.
    only = leave_one_out_consensus(
        rows, KEY, exclude_bookmaker=None, min_books=1, allowed_bookmakers=["Demo Book Beta"]
    )
    assert only is not None and only.books == 1 and only.probability == Decimal("0.5")


def test_consensus_skips_one_sided_closed_and_unknown_markets_and_uses_the_latest_price() -> None:
    rows = [
        _odds("Demo Book Beta", "OVER", "1.90"),  # no UNDER price: cannot be de-vigged
        _odds("Demo Book Gamma", "OVER", "2.00"),
        _odds("Demo Book Gamma", "UNDER", "2.00", status="SUSPENDED"),
        _odds("Demo Book Delta", "OVER", "3.00"),
        _odds("Demo Book Delta", "UNDER", "1.30"),
        _odds("Demo Book Delta", "OVER", "2.00", minute=5),
        _odds("Demo Book Delta", "UNDER", "2.00", minute=5),
    ]
    c = leave_one_out_consensus(rows, KEY, exclude_bookmaker=None, min_books=1)
    assert c is not None and c.books == 1 and c.probability == Decimal("0.5")
    assert leave_one_out_consensus(rows, ("X", None, "HOME"), exclude_bookmaker=None, min_books=1) is None


# ---------------------------------------------------------------------------
# Verdicts and the rule
# ---------------------------------------------------------------------------


def _iv(lo: str, hi: str) -> Interval:
    return Interval(Decimal(lo), Decimal(hi), 100, 1)


def test_closing_verdict_says_no_edge_yet_when_the_closing_line_scores_better_at_any_size() -> None:
    assert closing_verdict(5, Decimal("0.60"), Decimal("0.55"), None, 200) == NO_EDGE_YET
    assert closing_verdict(5000, Decimal("0.55"), Decimal("0.55"), _iv("-1", "-0.5"), 200) == NO_EDGE_YET
    assert closing_verdict(5, Decimal("0.50"), Decimal("0.55"), None, 200).startswith("TOO EARLY")
    assert "better" in closing_verdict(500, Decimal("0.50"), Decimal("0.55"), _iv("-0.02", "-0.01"), 200)
    assert closing_verdict(500, Decimal("0.50"), Decimal("0.55"), _iv("-0.02", "0.01"), 200).startswith(
        "INCONCLUSIVE"
    )
    # Lower log loss but a Brier interval wholly above zero: mixed, not "includes zero".
    mixed = closing_verdict(500, Decimal("0.50"), Decimal("0.55"), _iv("0.01", "0.02"), 200)
    assert mixed.startswith("MIXED") and "includes zero" not in mixed


def test_beats_consensus_column() -> None:
    assert beats_consensus(500, Decimal("0.6"), Decimal("0.5"), _iv("-1", "-0.1"), 200) == "NO"
    assert beats_consensus(500, Decimal("0.4"), Decimal("0.5"), _iv("0.01", "0.1"), 200) == "NO"
    assert beats_consensus(10, Decimal("0.4"), Decimal("0.5"), _iv("-1", "-0.1"), 200) == "TOO EARLY TO TELL"
    assert beats_consensus(500, Decimal("0.4"), Decimal("0.5"), _iv("-1", "-0.1"), 200) == "YES"
    assert beats_consensus(500, Decimal("0.4"), Decimal("0.5"), _iv("-1", "0.1"), 200) == "UNCLEAR"


def test_consensus_rule_bets_only_prices_above_the_threshold_and_counts_each_event_once() -> None:
    # Consensus 0.55 -> threshold odds 1 / 0.50 = 2.00. Price 2.20 qualifies, 2.00 does not.
    win = _with(decision(1, odds="2.20", outcome=1), consensus_probability=Decimal("0.55"))
    twin = _with(win, strategy_key="other-skill")  # same event seen by a second skill
    lose = _with(decision(2, odds="2.50", outcome=0), consensus_probability=Decimal("0.55"))
    at_line = _with(decision(3, odds="2.00", outcome=1), consensus_probability=Decimal("0.55"))
    no_consensus = decision(4, odds="9.00", outcome=1)
    out = consensus_rule([win, twin, lose, at_line, no_consensus], seed=1, resamples=50)
    assert out["events_with_consensus"] == 3
    assert out["bets"] == 2
    assert out["profit_units"] == "0.2000"  # +1.20 and -1.00
    assert out["yield"] == "0.1000"
    assert out["hit_rate"] == "0.5000"


def test_closing_benchmark_rows_per_skill_with_all_skills_first() -> None:
    rows = [
        dataclasses.replace(decision(i, p="0.7", outcome=i % 2), closing_probability=Decimal("0.5"))
        for i in range(1, 11)
    ]
    out = closing_benchmark(rows, seed=1, resamples=50, min_n=200)
    assert [r["strategy"] for r in out["rows"]] == ["all skills", "demo-strategy@1.0.0"]
    # Half win at 0.7 versus a flat 0.5: the closing line scores better, so no edge yet.
    assert out["rows"][0]["verdict"] == NO_EDGE_YET
    assert out["rows"][0]["n"] == 10


def test_closing_benchmark_pools_models_only_but_keeps_the_market_derived_row() -> None:
    model = [
        dataclasses.replace(decision(i, p="0.7", outcome=i % 2), closing_probability=Decimal("0.5"))
        for i in range(1, 11)
    ]
    market = [
        _with(
            dataclasses.replace(decision(i, p="0.5", outcome=i % 2), closing_probability=Decimal("0.5")),
            strategy_key="odds-comparison",
        )
        for i in range(11, 16)
    ]
    out = closing_benchmark(model + market, seed=1, resamples=50, min_n=200)
    by = {r["strategy"]: r for r in out["rows"]}
    assert by["all skills"]["n"] == 10  # the market-derived skill is left out of the pooled row
    assert by["odds-comparison@1.0.0"]["n"] == 5  # but keeps its own diagnostic row
    assert "odds-comparison" in out["note"]


# ---------------------------------------------------------------------------
# Isotonic recalibration
# ---------------------------------------------------------------------------


def test_pool_adjacent_violators_gives_a_monotone_map() -> None:
    pairs = [(Decimal("0.1"), 0), (Decimal("0.2"), 1), (Decimal("0.3"), 0), (Decimal("0.4"), 1)]
    m = fit_isotonic(pairs, floor=Decimal(0))
    # 0.2 (y=1) and 0.3 (y=0) violate the order and pool to 0.5.
    assert m.values == (Decimal(0), Decimal("0.5"), Decimal(1))
    assert m.lower == (Decimal("0.1"), Decimal("0.2"), Decimal("0.4"))
    assert m.upper == (Decimal("0.1"), Decimal("0.3"), Decimal("0.4"))
    assert m.apply(Decimal("0.05")) == 0 and m.apply(Decimal("0.9")) == 1
    assert m.apply(Decimal("0.25")) == Decimal("0.5")
    assert m.apply(Decimal("0.15")) == Decimal("0.25")  # halfway between 0 and 0.5
    assert all(a <= b for a, b in zip(m.values, m.values[1:], strict=False))
    assert m.n == 4


def test_equal_inputs_share_a_block_and_the_floor_keeps_log_loss_finite() -> None:
    pairs = [(Decimal("0.3"), 1), (Decimal("0.3"), 0), (Decimal("0.3"), 1), (Decimal("0.2"), 0)]
    m = fit_isotonic(pairs)
    assert len(m.values) == 2
    assert m.values[0] == Decimal("0.005")  # floored, not 0
    assert abs(m.values[1] - Decimal(2) / 3) < Decimal("1e-20")


def test_recalibration_fits_on_validation_only_and_scores_test() -> None:
    val = [decision(i, p="0.8", outcome=i % 2, split="VALIDATION") for i in range(40)]
    test = [decision(100 + i, p="0.8", outcome=i % 2, split="TEST") for i in range(10)]
    out = recalibration_report(val, test)
    row = out["by_strategy"][0]
    assert row["n_fit"] == 40 and row["n_test"] == 10 and row["blocks"] == 1
    # Overconfident 0.8 on a coin flip: the map moves it to 0.5 and both scores improve.
    assert Decimal(row["brier_after"]) < Decimal(row["brier_before"])
    assert Decimal(row["log_loss_after"]) < Decimal(row["log_loss_before"])
    assert out["total"]["helped"] is True and out["applied_live"] is False
    # Changing TEST outcomes never changes the fitted map (it only sees validation rows).
    flipped = [dataclasses.replace(d, outcome=1 - (d.outcome or 0)) for d in test]
    assert recalibration_report(val, flipped)["by_strategy"][0]["blocks"] == 1
    few = recalibration_report(val[:5], test)["by_strategy"][0]
    assert few["blocks"] is None and "Not fitted" in few["note"]


# ---------------------------------------------------------------------------
# Walk-forward
# ---------------------------------------------------------------------------


def _fixtures(n: int) -> list[FixtureRecord]:
    return [
        FixtureRecord(f"fx-{i}", "Demo League", "A", "B", T0 + dt.timedelta(days=3 * i), "FINISHED")
        for i in range(n)
    ]


def test_expanding_folds_move_forward_and_never_overlap() -> None:
    fx = _fixtures(60)
    folds = make_walk_forward_folds(fx, WalkForwardConfig(n_folds=3, purge_gap=dt.timedelta(days=4)))
    assert len(folds) == 3
    starts = [f.plan.test_start for f in folds]
    assert starts == sorted(starts) and len(set(starts)) == 3
    for f in folds:
        p = f.plan
        assert p.train_end < p.validation_start <= p.validation_end < p.test_start
        assert f.train_start == fx[0].kickoff_at  # expanding: always from the start
        assert "PURGED" in p.assignments.values()
    # Test windows tile the remaining fixtures without overlap, the last fold takes the rest.
    tests = [{k for k, v in f.plan.assignments.items() if v == "TEST"} for f in folds]
    assert not (tests[0] & tests[1]) and not (tests[1] & tests[2])
    assert "fx-59" in tests[2]
    decs = [decision(i, decided_at=f.kickoff_at - dt.timedelta(minutes=30)) for i, f in enumerate(fx)]
    decs = [_with(d, fixture_id=f"fx-{i}") for i, d in enumerate(decs)]
    assert check_folds(folds, decs) == []


def test_rolling_folds_keep_a_fixed_train_window() -> None:
    fx = _fixtures(60)
    folds = make_walk_forward_folds(fx, WalkForwardConfig(n_folds=3, mode="rolling"))
    assert folds[0].train_start == fx[0].kickoff_at
    assert folds[1].train_start > folds[0].train_start
    assert folds[2].train_start > folds[1].train_start


def test_walk_forward_rejects_impossible_configs() -> None:
    with pytest.raises(ValueError):
        make_walk_forward_folds(_fixtures(4), WalkForwardConfig(n_folds=4))
    with pytest.raises(ValueError):
        make_walk_forward_folds(_fixtures(40), WalkForwardConfig(n_folds=0))
    with pytest.raises(ValueError):
        make_walk_forward_folds(_fixtures(40), WalkForwardConfig(initial_fraction="1.2"))


def test_relabel_uses_the_fold_split_and_a_mislabelled_record_is_a_finding() -> None:
    fx = _fixtures(40)
    folds = make_walk_forward_folds(fx, WalkForwardConfig(n_folds=2, purge_gap=dt.timedelta(0)))
    d = decision(1)
    d = _with(d, fixture_id="fx-39", kickoff_at=fx[39].kickoff_at)
    assert relabel([d], folds[0]) == []  # outside the first fold's window
    assert relabel([d], folds[1])[0].record.split == "TEST"
    # A record whose kickoff lies outside its labelled period trips check_split_disjoint.
    bad = _with(d, kickoff_at=fx[0].kickoff_at)
    assert any(f.check == "split-membership" for f in check_folds(folds, [bad]))


def test_walk_forward_reports_each_fold_and_a_stability_verdict() -> None:
    fx = _fixtures(40)
    decs = []
    for i, f in enumerate(fx):
        d = decision(i, p="0.7", outcome=i % 2, decided_at=f.kickoff_at - dt.timedelta(minutes=30))
        rec = dataclasses.replace(d.record, fixture_id=f.id, kickoff_at=f.kickoff_at)
        decs.append(dataclasses.replace(d, record=rec, closing_probability=Decimal("0.5")))
    out = walk_forward(decs, fx, WalkForwardConfig(n_folds=2), resamples=20)
    assert len(out["folds"]) == 2 and out["leakage_findings"] == []
    assert out["stability"]["folds_beating_closing_line"] == "0 of 2"
    assert "no edge yet" in out["stability"]["verdict"]


def test_walk_forward_fails_the_run_on_a_leakage_finding_unless_told_not_to() -> None:
    fx = _fixtures(40)
    d = decision(1)
    # Kickoff of the first fixture but labelled with the last one: trips split-membership.
    bad = _with(d, fixture_id="fx-39", kickoff_at=fx[0].kickoff_at)
    with pytest.raises(LeakageError):
        walk_forward([bad], fx, WalkForwardConfig(n_folds=2, purge_gap=dt.timedelta(0)), resamples=20)
    out = walk_forward(
        [bad],
        fx,
        WalkForwardConfig(n_folds=2, purge_gap=dt.timedelta(0), fail_on_leakage=False),
        resamples=20,
    )
    assert any(x.startswith("split-membership") for x in out["leakage_findings"])


# ---------------------------------------------------------------------------
# Report breakdowns
# ---------------------------------------------------------------------------


def test_odds_bands_and_clv_deciles() -> None:
    assert odds_band(Decimal("1.49")) == "1.01 to 1.49"
    assert odds_band(Decimal("1.50")) == "1.50 to 1.99"
    assert odds_band(Decimal("7")) == "5.00 and up"
    rows = [
        decision(i, odds="2.00", closing=str(Decimal("1.80") + Decimal(i) / 100), outcome=i % 2)
        for i in range(20)
    ]
    deciles = clv_deciles(rows, seed=1, th=Thresholds(resamples=20))
    assert len(deciles) == 10 and all(r["n"] == 2 for r in deciles)
    assert [Decimal(r["clv_from"]) for r in deciles] == sorted(Decimal(r["clv_from"]) for r in deciles)
    bands = ev_by_odds_band(rows, seed=1, th=Thresholds(resamples=20))
    assert [b["band"] for b in bands] == ["2.00 to 2.99"]
    assert bands[0]["n"] == 20 and bands[0]["hit_rate"] == "0.5000"
    assert bands[0]["flat_yield"] == "0.0000"  # ten wins at 2.00 and ten losses


def test_report_carries_benchmarks_and_marks_demo_breakdowns_not_validated() -> None:
    rows = [
        dataclasses.replace(decision(i, p="0.7", outcome=i % 2), closing_probability=Decimal("0.5"))
        for i in range(1, 11)
    ]
    rep = build_report(dataset(rows), seed=1, thresholds=Thresholds(resamples=20), headline_split="TEST")
    md = rep.to_markdown()
    assert "Benchmark: the closing line" in md and "Kaunitz" in md
    assert NOT_VALIDATED in md
    assert rep.data["baselines"]["closing_market"]["n"] == 10
    assert "NO EDGE YET" in rep.data["headline"]["verdict"]
    assert rep.data["value_breakdowns"]["validated"] is False
    assert rep.data["recalibration"] is not None and rep.data["walk_forward"] is None
