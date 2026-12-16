"""Splits with purge gap, settlement edge cases and baselines (hand-computed values)."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

from betai.evaluation.backtest import build_history
from betai.evaluation.baselines import BaseRateTracker, compare_to_baseline, market_baseline, market_pick
from betai.evaluation.records import FixtureRecord, StatRecord
from betai.evaluation.settlement import payout_for, profit_for, settle_selection
from betai.evaluation.splits import make_time_splits
from support.evaluation import T0, decision

# ---------------------------------------------------------------------------
# Splits
# ---------------------------------------------------------------------------


def _fixtures(n: int = 100) -> list[FixtureRecord]:
    return [
        FixtureRecord(f"fx{i:03d}", "Demo League", "A", "B", T0 + dt.timedelta(days=i), "FINISHED")
        for i in range(n)
    ]


def test_splits_are_ordered_in_time_and_never_shuffled() -> None:
    fixtures = _fixtures()
    plan = make_time_splits(fixtures)
    order = {"TRAIN": 0, "PURGED": 1, "VALIDATION": 2, "TEST": 3}
    seq = [order[plan.split_of(f.id)] for f in sorted(fixtures, key=lambda f: f.kickoff_at)]
    # Labels never go backwards, except purge sits between neighbours.
    labels = [plan.split_of(f.id) for f in sorted(fixtures, key=lambda f: f.kickoff_at)]
    collapsed = [x for i, x in enumerate(labels) if i == 0 or x != labels[i - 1]]
    assert collapsed == ["TRAIN", "PURGED", "VALIDATION", "PURGED", "TEST"]
    assert seq[0] == 0 and seq[-1] == 3


def test_purge_gap_separates_the_splits() -> None:
    fixtures = _fixtures()
    gap = dt.timedelta(days=7)
    plan = make_time_splits(fixtures, purge_gap=gap)
    by = {f.id: f for f in fixtures}
    train = [by[i].kickoff_at for i, s in plan.assignments.items() if s == "TRAIN"]
    val = [by[i].kickoff_at for i, s in plan.assignments.items() if s == "VALIDATION"]
    test = [by[i].kickoff_at for i, s in plan.assignments.items() if s == "TEST"]
    assert min(val) - max(train) >= gap
    assert min(test) - max(val) >= gap
    assert max(train) < min(val) and max(val) < min(test)
    purged = [i for i, s in plan.assignments.items() if s == "PURGED"]
    assert len(purged) >= 12  # about 7 days after each of the two cuts
    assert sum(plan.counts().values()) == 100  # nothing silently dropped


def test_zero_gap_has_no_purged_fixtures() -> None:
    plan = make_time_splits(_fixtures(), purge_gap=dt.timedelta(0))
    assert plan.counts()["PURGED"] == 0


def test_splits_are_deterministic_and_validate_inputs() -> None:
    a = make_time_splits(_fixtures())
    b = make_time_splits(list(reversed(_fixtures())))
    assert a.assignments == b.assignments
    with pytest.raises(ValueError):
        make_time_splits(_fixtures(), train_fraction="0.8", validation_fraction="0.3")
    with pytest.raises(ValueError):
        make_time_splits(_fixtures(2))


# ---------------------------------------------------------------------------
# Settlement
# ---------------------------------------------------------------------------


def _stat(shots: int = 0, goals: int = 0, minutes: int = 90, assists: int = 0, sot: int = 0) -> StatRecord:
    return StatRecord("fx", "pl", "T", "ST", minutes, shots, sot, goals, assists, T0, T0)


def test_over_under_whole_and_half_lines() -> None:
    assert settle_selection("PLAYER_SHOTS", Decimal("1.5"), "OVER", _stat(shots=2)).result == "WON"
    assert settle_selection("PLAYER_SHOTS", Decimal("1.5"), "OVER", _stat(shots=1)).result == "LOST"
    assert settle_selection("PLAYER_SHOTS", Decimal("1.5"), "UNDER", _stat(shots=1)).result == "WON"
    won = settle_selection("PLAYER_SHOTS", Decimal("1.5"), "OVER", _stat(shots=2))
    assert won.outcome == 1
    lost = settle_selection("PLAYER_SHOTS", Decimal("1.5"), "OVER", _stat(shots=0))
    assert lost.outcome == 0


def test_push_on_a_whole_line_is_void() -> None:
    s = settle_selection("PLAYER_SHOTS", Decimal("2"), "OVER", _stat(shots=2))
    assert s.result == "VOID" and s.outcome is None
    assert settle_selection("PLAYER_SHOTS", Decimal("2"), "UNDER", _stat(shots=2)).result == "VOID"


@pytest.mark.parametrize(
    ("line", "selection", "shots", "expected"),
    [
        ("1.75", "OVER", 2, "HALF_WON"),  # wins 1.5, pushes 2.0
        ("1.75", "OVER", 1, "LOST"),
        ("1.75", "OVER", 3, "WON"),
        ("1.25", "OVER", 1, "HALF_LOST"),  # pushes 1.0, loses 1.5
        ("1.25", "OVER", 2, "WON"),
        ("1.25", "OVER", 0, "LOST"),
        ("1.75", "UNDER", 2, "HALF_LOST"),
        ("1.25", "UNDER", 1, "HALF_WON"),
    ],
)
def test_quarter_lines_give_half_win_and_half_loss(
    line: str, selection: str, shots: int, expected: str
) -> None:
    s = settle_selection("PLAYER_SHOTS", Decimal(line), selection, _stat(shots=shots))
    assert s.result == expected
    if expected.startswith("HALF"):
        assert s.outcome is None  # partial results are not a clean yes or no


def test_yes_no_markets() -> None:
    assert settle_selection("ANYTIME_GOALSCORER", None, "YES", _stat(goals=1)).result == "WON"
    assert settle_selection("ANYTIME_GOALSCORER", None, "YES", _stat(goals=0)).result == "LOST"
    assert settle_selection("ANYTIME_GOALSCORER", None, "NO", _stat(goals=0)).result == "WON"
    assert settle_selection("PLAYER_ASSIST", None, "YES", _stat(assists=2)).result == "WON"


def test_void_rules() -> None:
    assert settle_selection("PLAYER_SHOTS", Decimal("0.5"), "OVER", None).result == "VOID"
    assert (
        settle_selection("PLAYER_SHOTS", Decimal("0.5"), "OVER", _stat(shots=5, minutes=0)).result == "VOID"
    )
    assert (
        settle_selection("PLAYER_SHOTS", Decimal("0.5"), "OVER", _stat(shots=5), "POSTPONED").result == "VOID"
    )
    assert (
        settle_selection("PLAYER_SHOTS", Decimal("0.5"), "OVER", _stat(shots=5), "CANCELLED").result == "VOID"
    )
    # No passes recorded: cannot settle, stake returned.
    assert settle_selection("PLAYER_PASSES", Decimal("20.5"), "OVER", _stat()).result == "VOID"


def test_payouts_and_profit_for_every_result() -> None:
    stake, odds = Decimal("10"), Decimal("2.50")
    assert payout_for(stake, odds, "WON") == Decimal("25.0")
    assert payout_for(stake, odds, "LOST") == 0
    assert payout_for(stake, odds, "VOID") == 10
    assert payout_for(stake, odds, "HALF_WON") == Decimal("17.50")  # 5 * 2.5 + 5 back
    assert payout_for(stake, odds, "HALF_LOST") == 5
    assert profit_for(stake, odds, "HALF_WON") == Decimal("7.50")
    assert profit_for(stake, odds, "HALF_LOST") == -5
    assert profit_for(stake, odds, "VOID") == 0
    assert profit_for(stake, odds, "LOST") == -10


# ---------------------------------------------------------------------------
# Baselines
# ---------------------------------------------------------------------------


def test_market_baseline_removes_the_margin() -> None:
    assert market_baseline(Decimal("2.00"), Decimal("2.00")) == (Decimal("0.5000"), "MARGIN_ADJUSTED")
    # 1/1.8 = 0.5556, 1/2.2 = 0.4545, sum 1.0101: fair probability 0.55 exactly.
    p, kind = market_baseline(Decimal("1.80"), Decimal("2.20"))
    assert (p, kind) == (Decimal("0.5500"), "MARGIN_ADJUSTED")
    # Incomplete market: raw implied probability.
    assert market_baseline(Decimal("4.00"), None) == (Decimal("0.2500"), "RAW_IMPLIED")


def _rows(shots: list[int], position: str = "ST") -> list[StatRecord]:
    return [
        StatRecord(f"f{i}", f"p{i}", "T", position, 90, s, 0, 0, 0, T0, T0)  # type: ignore[arg-type]
        for i, s in enumerate(shots)
    ]


def test_base_rate_by_position_group_hand_computed() -> None:
    tracker = BaseRateTracker()
    tracker.update(_rows([0] * 10 + [2] * 20))
    # 20 of 30 went over 0.5: Laplace (20 + 1) / (30 + 2) = 0.65625
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "OVER", "ST") == Decimal(21) / Decimal(32)
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "UNDER", "ST") == Decimal(11) / Decimal(32)
    # Same group (FWD) for another forward position, different group for a defender.
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "OVER", "LW") == Decimal(21) / Decimal(32)
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "OVER", "CB") is None
    assert tracker.probability("PLAYER_PASSES", Decimal("0.5"), "OVER", "ST") is None


def test_base_rate_needs_a_minimum_sample_and_ignores_unused_minutes() -> None:
    tracker = BaseRateTracker()
    tracker.update(_rows([1] * 19))
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "OVER", "ST") is None
    bench = [
        StatRecord("fb", "pb", "T", "ST", 0, 9, 0, 0, 0, T0, T0)  # type: ignore[arg-type]
    ]
    tracker.update(bench)
    assert tracker.probability("PLAYER_SHOTS", Decimal("0.5"), "OVER", "ST") is None


def test_brier_skill_against_the_market_baseline_hand_computed() -> None:
    rows = [
        decision(1, p="0.8", outcome=1, market_p="0.5"),
        decision(2, p="0.2", outcome=0, market_p="0.5"),
    ]
    cmp = compare_to_baseline("market", rows, market_pick, seed=1, resamples=50)
    assert cmp is not None and cmp.n == 2
    assert cmp.model_brier == "0.0400" and cmp.baseline_brier == "0.2500"
    assert cmp.brier_skill == "0.8400"  # 1 - 0.04 / 0.25
    assert cmp.model_log_loss == "0.2231" and cmp.baseline_log_loss == "0.6931"
    assert cmp.log_loss_skill == "0.6781"  # 1 - 0.2231 / 0.6931 using unrounded values


def test_baseline_comparison_uses_only_rows_where_both_have_a_probability() -> None:
    rows = [decision(1, p="0.8", outcome=1, market_p="0.5"), decision(2, p="0.9", outcome=1, market_p=None)]
    cmp = compare_to_baseline("market", rows, market_pick, seed=1, resamples=10)
    assert cmp is not None and cmp.n == 1
    assert compare_to_baseline("market", [decision(3, p="0.5")], market_pick, seed=1, resamples=10) is None


def test_void_and_partial_results_are_not_scored_as_probabilities() -> None:
    rows = [decision(1, p="0.8", outcome=None, result="VOID", market_p="0.5")]
    assert compare_to_baseline("market", rows, market_pick, seed=1, resamples=10) is None


def test_backtest_history_totals_passes_and_tackles_only_when_every_match_has_them() -> None:
    full = [
        StatRecord("f1", "p", "T", "CM", 90, 1, 0, 0, 0, T0, T0, passes=40, tackles=2),
        StatRecord("f2", "p", "T", "CM", 80, 0, 0, 0, 0, T0, T0, passes=35, tackles=1),
    ]
    mid = next(iter(build_history(full).values()))
    assert (mid.passes, mid.tackles) == (75, 3)
    gap = [*full, StatRecord("f3", "p", "T", "CM", 90, 0, 0, 0, 0, T0, T0, passes=None, tackles=4)]
    mid = next(iter(build_history(gap).values()))
    assert (mid.passes, mid.tackles) == (None, 7)
