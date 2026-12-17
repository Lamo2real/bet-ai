"""Leakage errors and automated leakage checks. Deliberately leaky fixtures must be caught."""

from __future__ import annotations

import dataclasses
import datetime as dt
from decimal import Decimal

import pytest

from betai.evaluation.backtest import BacktestConfig, run_backtest
from betai.evaluation.leakage import (
    assert_clean,
    check_feature_allowlist,
    check_inputs_predate_decision,
    check_odds_predate_decision,
    check_split_disjoint,
    label_shuffle_check,
    run_all,
)
from betai.evaluation.pit import InMemoryHistoryStore, LeakageError, PointInTimeView
from betai.evaluation.records import OddsRecord, StatRecord, TeamRecord
from betai.evaluation.splits import SplitPlan
from betai.evaluation.synthetic import SyntheticConfig, generate
from support.evaluation import T0, decision

H = dt.timedelta(hours=1)


def _odds(at: dt.datetime) -> OddsRecord:
    return OddsRecord(
        "fx", "pl", "PLAYER_SHOTS", Decimal("0.5"), "OVER", "Demo Book", Decimal("2.00"), "OPEN", at
    )


def _stat(fixture: str, recorded: dt.datetime) -> StatRecord:
    return StatRecord(fixture, "pl", "Team", "ST", 90, 3, 1, 1, 0, recorded, recorded - 3 * H)


def _small_store(
    odds: list[OddsRecord] | None = None, stats: list[StatRecord] | None = None
) -> InMemoryHistoryStore:
    return InMemoryHistoryStore(
        fixtures=[],
        players=[],
        teams=[TeamRecord("Team", Decimal("1.1"), Decimal("0.9"), T0 + H)],
        lineups=[],
        stats=stats or [],
        odds=odds or [],
    )


class LeakyStore(InMemoryHistoryStore):
    """Broken store that ignores ``as_of`` and returns everything."""

    def odds(self, fixture_id: str, player_id: str, as_of: dt.datetime) -> list[OddsRecord]:
        return super().odds(fixture_id, player_id, dt.datetime(2100, 1, 1, tzinfo=dt.UTC))

    def stats_history(self, player_id: str, as_of: dt.datetime) -> list[StatRecord]:
        return super().stats_history(player_id, dt.datetime(2100, 1, 1, tzinfo=dt.UTC))


def test_view_only_returns_data_known_at_decision_time() -> None:
    store = _small_store(
        odds=[_odds(T0 - H), _odds(T0 + H)], stats=[_stat("old", T0 - 2 * H), _stat("new", T0 + H)]
    )
    view = PointInTimeView(store, T0)
    assert [o.captured_at for o in view.odds("fx", "pl")] == [T0 - H]
    assert [s.fixture_id for s in view.stats_history("pl")] == ["old"]


def test_requesting_a_future_read_time_raises() -> None:
    view = PointInTimeView(_small_store(), T0)
    view.read_as_of(T0)  # equal is fine
    with pytest.raises(LeakageError):
        view.read_as_of(T0 + dt.timedelta(seconds=1))


def test_results_and_closing_odds_are_not_readable_for_a_decision() -> None:
    view = PointInTimeView(_small_store(), T0)
    with pytest.raises(LeakageError):
        view.result("fx", "pl")
    with pytest.raises(LeakageError):
        view.closing_odds()


def test_leaky_store_is_caught_by_the_view() -> None:
    leaky = LeakyStore(
        fixtures=[], players=[], teams=[], lineups=[], odds=[_odds(T0 + H)], stats=[_stat("later", T0 + H)]
    )
    view = PointInTimeView(leaky, T0)
    with pytest.raises(LeakageError):
        view.odds("fx", "pl")
    with pytest.raises(LeakageError):
        view.stats_history("pl")


def test_statistics_of_the_predicted_match_in_the_history_raise() -> None:
    store = _small_store(stats=[_stat("this-match", T0 - H)])
    with pytest.raises(LeakageError):
        PointInTimeView(store, T0).stats_history("pl", exclude_fixture="this-match")


def test_undated_team_indices_are_hidden_by_default() -> None:
    store = InMemoryHistoryStore(
        fixtures=[],
        players=[],
        teams=[TeamRecord("Team", Decimal("1.2"), None, None)],
        lineups=[],
        stats=[],
        odds=[],
    )
    assert PointInTimeView(store, T0).team_context("Team") is None
    allowed = PointInTimeView(store, T0, allow_undated_team_indices=True)
    assert allowed.team_context("Team") is not None


def test_team_indices_dated_after_the_decision_are_not_returned() -> None:
    view = PointInTimeView(_small_store(), T0)  # valid_from = T0 + 1h
    assert view.team_context("Team") is None


def test_backtest_on_a_leaky_store_fails_the_run() -> None:
    clean = generate(SyntheticConfig(seed=1, n_teams=6, n_seasons=1))
    with pytest.raises(LeakageError):
        run_backtest(_clone_as_leaky(clean))


def _clone_as_leaky(store: InMemoryHistoryStore) -> LeakyStore:
    leaky = LeakyStore.__new__(LeakyStore)
    leaky.__dict__.update(store.__dict__)
    return leaky


def test_input_timestamp_after_decision_is_a_finding() -> None:
    d = decision(1)
    bad_record = dataclasses.replace(
        d.record, input_timestamps=(("lineup", d.record.decided_at + dt.timedelta(minutes=1)),)
    )
    findings = check_inputs_predate_decision([dataclasses.replace(d, record=bad_record)])
    assert [f.check for f in findings] == ["input-after-decision"]
    with pytest.raises(LeakageError):
        assert_clean(findings)


def test_decision_at_or_after_kickoff_is_a_finding() -> None:
    d = decision(1)
    bad = dataclasses.replace(d.record, kickoff_at=d.record.decided_at)
    assert (
        check_inputs_predate_decision([dataclasses.replace(d, record=bad)])[0].check
        == "decision-after-kickoff"
    )


def test_odds_captured_after_the_decision_are_a_finding() -> None:
    d = decision(1)
    bad = dataclasses.replace(d.record, quote_captured_at=d.record.decided_at + dt.timedelta(minutes=5))
    assert [f.check for f in check_odds_predate_decision([dataclasses.replace(d, record=bad)])] == [
        "odds-after-decision"
    ]


def test_closing_price_that_predates_the_decision_is_a_finding() -> None:
    d = decision(1, closing="1.90")
    bad = dataclasses.replace(d, closing_captured_at=d.record.decided_at - dt.timedelta(minutes=1))
    assert [f.check for f in check_odds_predate_decision([bad])] == ["closing-before-decision"]


def test_clean_decisions_have_no_findings() -> None:
    assert (
        run_all([decision(1, closing="1.90"), decision(2)], None, ["role.certainty", "model.shots_per90"])
        == []
    )


def test_post_match_and_unlisted_features_are_findings() -> None:
    found = check_feature_allowlist(["role.certainty", "result.goals", "history.final_score", "weather.rain"])
    kinds = {f.detail.split("'")[1]: f.check for f in found}
    assert kinds == {
        "result.goals": "post-match-feature",
        "history.final_score": "post-match-feature",
        "weather.rain": "feature-not-allowlisted",
    }


def _plan(train_end: int, val_start: int, val_end: int, test_start: int, gap_days: int = 7) -> SplitPlan:
    d = lambda n: T0 + dt.timedelta(days=n)  # noqa: E731
    return SplitPlan({}, d(train_end), d(val_start), d(val_end), d(test_start), dt.timedelta(days=gap_days))


def test_overlapping_train_and_test_periods_are_findings() -> None:
    assert check_split_disjoint(_plan(10, 20, 30, 40)) == []
    overlap = check_split_disjoint(_plan(25, 20, 30, 40))
    assert any(f.check == "split-overlap" for f in overlap)
    test_overlap = check_split_disjoint(_plan(10, 20, 45, 40))
    assert any(f.check == "split-overlap" for f in test_overlap)
    no_gap = check_split_disjoint(_plan(10, 12, 30, 40))
    assert any(f.check == "purge-gap" for f in no_gap)


def test_record_labelled_train_but_in_test_period_is_a_finding() -> None:
    plan = _plan(10, 20, 30, 40)
    d = decision(1, split="TRAIN")
    bad = dataclasses.replace(d, record=dataclasses.replace(d.record, kickoff_at=T0 + dt.timedelta(days=50)))
    assert check_split_disjoint(plan, [bad])[0].check == "split-membership"


def test_label_shuffle_shows_real_labels_beat_shuffled_ones() -> None:
    rows = [decision(i, p="0.9" if i % 2 else "0.1", outcome=i % 2) for i in range(60)]
    res = label_shuffle_check(rows, seed=1)
    assert res is not None and res.informative
    assert res.real_brier == Decimal("0.01")
    assert label_shuffle_check(rows[:10]) is None


def test_label_shuffle_is_deterministic() -> None:
    rows = [decision(i, p="0.7", outcome=i % 2) for i in range(40)]
    assert label_shuffle_check(rows, seed=5) == label_shuffle_check(rows, seed=5)


def test_backtest_config_default_is_clean_on_clean_data() -> None:
    store = generate(SyntheticConfig(seed=2, n_teams=6, n_seasons=1))
    run_backtest(store, BacktestConfig())  # does not raise
