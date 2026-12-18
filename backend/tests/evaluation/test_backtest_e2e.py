"""End to end: synthetic league -> backtest -> report -> CLI."""

from __future__ import annotations

import dataclasses
import json
from decimal import Decimal
from functools import cache
from pathlib import Path

import pytest

from betai.core.settings import default_settings, merge_settings
from betai.core.strategies import IMPLEMENTED_SKILLS, is_in_play_skill
from betai.evaluation.backtest import BacktestConfig, BacktestResult, clv_of, run_backtest
from betai.evaluation.cli import main
from betai.evaluation.pit import InMemoryHistoryStore
from betai.evaluation.report import DEMO_BANNER, Thresholds, build_report
from betai.evaluation.synthetic import SyntheticConfig, generate

SMALL = SyntheticConfig(seed=1, n_teams=8, n_seasons=1)


@cache
def _store() -> InMemoryHistoryStore:
    return generate(SMALL)


@cache
def _result() -> BacktestResult:
    return run_backtest(_store())


def test_synthetic_data_is_deterministic_and_labelled_demo() -> None:
    a, b = generate(SMALL), generate(SMALL)
    assert [f.id for f in a.fixtures()] == [f.id for f in b.fixtures()]
    assert a.data_source == "DEMO"
    assert all(f.data_source == "DEMO" and "fictional" in f.competition for f in a.fixtures())
    assert a.player("demo-p-00-00") is not None and "DEMO" in a.player("demo-p-00-00").name  # type: ignore[union-attr]
    other = generate(dataclasses.replace(SMALL, seed=2))
    assert a.player("demo-p-00-00").name != other.player("demo-p-00-00").name  # type: ignore[union-attr]


def test_synthetic_prices_carry_a_margin_and_are_decimal() -> None:
    store = _store()
    fx = store.fixtures()[10]
    rows = []
    for pid in (f"demo-p-{t:02d}-{p:02d}" for t in range(8) for p in range(14)):
        rows += store.odds(fx.id, pid, fx.kickoff_at)
    assert rows and all(isinstance(r.odds, Decimal) and r.odds > 1 and r.data_source == "DEMO" for r in rows)
    pair = {}
    for r in rows:
        if r.bookmaker == "Demo Book Alpha" and r.market == "PLAYER_SHOTS" and r.line == Decimal("0.5"):
            pair.setdefault((r.player_id, r.captured_at), {})[r.selection] = r.odds
    overround = [1 / v["OVER"] + 1 / v["UNDER"] for v in pair.values() if len(v) == 2]
    assert overround and all(o > Decimal("1.03") for o in overround)  # margin is built in


def test_pipeline_runs_end_to_end_and_covers_every_fixture() -> None:
    res = _result()
    ds = res.dataset
    assert ds.mode == "BACKTEST" and ds.data_source == "DEMO"
    assert ds.n_fixtures == len(_store().fixtures()) == 56
    assert len(ds.decisions) > 20 and ds.n_abstained > 0
    assert sum(res.plan.counts().values()) == ds.n_fixtures  # every fixture has a split
    assert ds.meta["leakage_findings"] == "0"
    assert {d.record.split for d in ds.decisions} <= {"TRAIN", "VALIDATION", "TEST", "PURGED"}
    assert any(d.is_bet for d in ds.decisions)


def test_every_record_is_demo_versioned_hashed_and_immutable() -> None:
    for d in _result().dataset.decisions:
        r = d.record
        assert r.data_source == "DEMO"
        skill = IMPLEMENTED_SKILLS[r.strategy_key]
        assert not is_in_play_skill(r.strategy_key) and r.strategy_version == skill.version
        assert r.model_version.endswith(f"@{skill.version}") and r.feature_version.startswith("f-")
        assert len(r.inputs_hash) == 64 and r.decided_at < r.kickoff_at
        assert r.latest_input_at() is None or r.latest_input_at() <= r.decided_at  # type: ignore[operator]
    d = _result().dataset.decisions[0]
    with pytest.raises(dataclasses.FrozenInstanceError):
        d.record.probability = Decimal("0.99")  # type: ignore[misc]
    with pytest.raises(dataclasses.FrozenInstanceError):
        d.profit = Decimal("1")  # type: ignore[misc]


def test_same_seed_gives_identical_results_and_other_seed_differs() -> None:
    again = run_backtest(generate(SMALL))
    assert again.dataset.fingerprint() == _result().dataset.fingerprint()
    other = run_backtest(generate(dataclasses.replace(SMALL, seed=5)))
    assert other.dataset.fingerprint() != _result().dataset.fingerprint()


def test_production_rules_are_applied_to_recommendations() -> None:
    s = default_settings()
    min_ev, min_conf = Decimal(s.picks.min_expected_value), s.picks.min_confidence
    kinds = set()
    for d in _result().dataset.decisions:
        r = d.record
        kinds.add(r.outcome_kind)
        if r.outcome_kind == "RECOMMEND":
            assert r.expected_value is not None and r.expected_value >= min_ev
            assert r.confidence is not None and r.confidence >= min_conf
        elif r.outcome_kind == "NO_BET":
            assert r.expected_value is None and r.user_action == "NONE" and r.stake == 0
    assert {"RECOMMEND", "NO_BET"} <= kinds


def test_settlement_uses_the_recorded_result() -> None:
    store = _store()
    checked = 0
    for d in _result().dataset.decisions:
        r = d.record
        stat = store.result(r.fixture_id, r.player_id)
        if stat is None or r.market != "PLAYER_SHOTS" or r.line is None:
            continue
        expected_win = stat.shots > r.line if r.selection == "OVER" else stat.shots < r.line
        assert d.outcome == int(expected_win)
        checked += 1
    assert checked > 5


def test_rejected_recommendations_stay_in_the_dataset_and_out_of_pnl() -> None:
    ds = _result().dataset
    rec = [d for d in ds.decisions if d.record.outcome_kind == "RECOMMEND"]
    accepted = [d for d in rec if d.record.user_action == "ACCEPT"]
    rejected = [d for d in rec if d.record.user_action == "REJECT"]
    assert rejected, "the default policy rejects doubled-up bets on the same player"
    assert len(rec) == len(accepted) + len(rejected)  # nothing disappears
    for d in rejected:
        assert d.record.stake == 0 and d.profit == 0 and d.payout == 0 and not d.is_bet
        assert d.record.reject_reason
        assert d.outcome is not None or d.result == "VOID"  # still settled for evaluation
    for d in accepted:
        assert d.profit == d.payout - d.record.stake and d.record.stake > 0


def test_property_rejecting_everything_never_shrinks_the_dataset() -> None:
    base = _result().dataset
    rejecting = run_backtest(_store(), BacktestConfig(user_rejects=lambda rec: "USER_SAYS_NO")).dataset
    assert len(rejecting.decisions) == len(base.decisions)
    assert [d.record.record_id for d in rejecting.decisions] == [d.record.record_id for d in base.decisions]
    assert not any(d.is_bet for d in rejecting.decisions)
    assert sum(d.profit for d in rejecting.decisions) == 0
    # Same estimates, same probabilities: only the user's action differs.
    assert [d.record.probability for d in rejecting.decisions] == [
        d.record.probability for d in base.decisions
    ]


def test_user_settings_drive_the_simulated_bets() -> None:
    limited = merge_settings(default_settings(), {"money": {"limits": {"maxBetsPerDay": 1}}})
    res = run_backtest(_store(), BacktestConfig(settings=limited, one_bet_per_player=False)).dataset
    reasons = {d.record.reject_reason for d in res.decisions if d.record.user_action == "REJECT"}
    assert "DAILY_BET_LIMIT" in reasons
    per_day: dict[object, int] = {}
    for d in res.decisions:
        if d.is_bet:
            per_day[d.record.decided_at.date()] = per_day.get(d.record.decided_at.date(), 0) + 1
    assert per_day and max(per_day.values()) == 1
    strict = merge_settings(default_settings(), {"picks": {"minConfidence": 100}})
    none = run_backtest(_store(), BacktestConfig(settings=strict)).dataset
    assert not any(d.record.outcome_kind == "RECOMMEND" for d in none.decisions)  # all NO_BET
    assert len(none.decisions) == len(_result().dataset.decisions)
    stake_cap = merge_settings(default_settings(), {"money": {"limits": {"maxStakePerBet": "2.00"}}})
    capped = run_backtest(_store(), BacktestConfig(settings=stake_cap)).dataset
    assert all(d.record.stake <= Decimal("2.00") for d in capped.decisions)


def test_global_stop_and_live_mode_are_respected() -> None:
    stopped = merge_settings(default_settings(), {"money": {"globalStop": True}})
    ds = run_backtest(_store(), BacktestConfig(settings=stopped)).dataset
    assert not any(d.is_bet for d in ds.decisions)
    assert {d.record.reject_reason for d in ds.decisions if d.record.user_action == "REJECT"} == {
        "GLOBAL_STOP"
    }
    live = merge_settings(default_settings(), {"money": {"mode": "LIVE"}})
    with pytest.raises(ValueError, match="PAPER"):
        run_backtest(_store(), BacktestConfig(settings=live))


def test_postponed_fixtures_settle_as_void() -> None:
    store = generate(dataclasses.replace(SMALL, postpone_prob="0.2"))
    ds = run_backtest(store).dataset
    voids = [d for d in ds.decisions if d.result == "VOID"]
    assert voids
    for d in voids:
        assert d.outcome is None and d.profit == 0  # stake returned
        assert d.payout == d.record.stake


def test_closing_line_value_only_uses_later_prices() -> None:
    with_clv = [d for d in _result().dataset.decisions if d.closing_odds is not None]
    assert with_clv
    for d in with_clv:
        assert d.closing_captured_at is not None and d.record.quote_captured_at is not None
        assert d.closing_captured_at > d.record.quote_captured_at >= d.record.decided_at - dt_minutes(30)
        assert d.closing_captured_at >= d.record.decided_at
        assert clv_of(d) is not None


def dt_minutes(n: int):  # type: ignore[no-untyped-def]
    import datetime as dt

    return dt.timedelta(minutes=n)


def test_report_on_synthetic_data_says_demo_and_too_early() -> None:
    rep = build_report(_result().dataset, seed=1, thresholds=Thresholds(resamples=100), headline_split="TEST")
    md = rep.to_markdown()
    assert DEMO_BANNER in md and "TOO EARLY TO TELL" in md
    assert rep.data["banner"] == DEMO_BANNER and rep.data["data_source"] == "DEMO"
    for part in ("Reliability curve", "Closing line value", "By market", "By confidence band", "By period"):
        assert part in md
    assert (
        rep.data["baselines"]["market"] is not None and rep.data["baselines"]["league_base_rate"] is not None
    )


def test_cli_backtest_writes_markdown_and_json(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    code = main(
        ["backtest", "--dataset", "synthetic", "--seed", "1", "--teams", "8", "--seasons", "1",
         "--resamples", "50", "--out", str(tmp_path), "--name", "t", "--walk-forward", "--folds", "2",
         "--consensus-min-books", "1"]
    )  # fmt: skip
    assert code == 0
    md = (tmp_path / "t.md").read_text(encoding="utf-8")
    data = json.loads((tmp_path / "t.json").read_text(encoding="utf-8"))
    assert DEMO_BANNER in md and data["banner"] == DEMO_BANNER
    assert "Walk-forward folds" in md and len(data["walk_forward"]["folds"]) == 2
    assert data["walk_forward"]["leakage_findings"] == []
    assert data["meta"]["consensus_min_books"] == "1" and data["benchmarks"]["consensus"]["rows"]
    assert DEMO_BANNER in capsys.readouterr().out
    # `report --input` re-renders the saved JSON.
    assert main(["report", "--input", str(tmp_path / "t.json")]) == 0
    assert DEMO_BANNER in capsys.readouterr().out
    with pytest.raises(SystemExit) as refused:
        main(["backtest", "--dataset", "real", "--out", str(tmp_path)])
    assert refused.value.code == 2
    assert "synthetic" in capsys.readouterr().err


def test_backtest_never_selects_in_play_skills() -> None:
    from betai.evaluation.backtest import _select_skills

    key = "substitution-tactical-change"
    settings = default_settings()
    settings.picks.strategies[key] = True
    chosen = {s.key for s in _select_skills(BacktestConfig(settings=settings))}
    assert key not in chosen and "defender-to-attacker" in chosen
    chosen = {s.key for s in _select_skills(BacktestConfig(strategies=(key, "defender-to-attacker")))}
    assert chosen == {"defender-to-attacker"}


def test_closing_probability_is_the_margin_free_closing_line_of_both_sides() -> None:
    from betai.evaluation.backtest import closing_probability

    store = _store()
    with_p = [d for d in _result().dataset.decisions if d.closing_probability is not None]
    assert with_p
    for d in with_p[:50]:
        assert Decimal(0) < d.closing_probability < Decimal(1)  # type: ignore[operator]
    # Priced decisions without a closing price on one side have none (no one-sided de-vig).
    no_quote = [d for d in _result().dataset.decisions if d.record.odds is None]
    assert all(d.closing_probability is None for d in no_quote)
    # Recomputing from the store gives the same number.
    d = with_p[0]
    assert d.record.bookmaker is not None and d.record.odds is not None
    rows = store.odds(d.record.fixture_id, d.record.player_id, d.record.decided_at)
    quote = next(
        r
        for r in rows
        if r.bookmaker == d.record.bookmaker
        and (r.market, r.line, r.selection) == (d.record.market, d.record.line, d.record.selection)
    )
    assert closing_probability(store, d.record, quote) == d.closing_probability


def test_consensus_needs_enough_other_bookmakers() -> None:
    # Most synthetic matches have two bookmakers, so leaving one out never reaches the default
    # minimum of 3. The fresh-price matches have four, so leaving one out leaves exactly 3.
    strict = _result().dataset.decisions
    strict_c = [d for d in strict if d.record.consensus_probability is not None]
    assert strict_c and all(d.record.consensus_books == 3 for d in strict_c)
    assert any(d.record.bookmaker is not None and d.record.consensus_probability is None for d in strict)
    loose = _consensus_result().dataset.decisions
    with_c = [d for d in loose if d.record.consensus_probability is not None]
    assert len(with_c) > len(strict_c)
    assert {d.record.consensus_books for d in with_c} == {1, 3}
    for d in with_c:
        assert d.record.bookmaker is not None
        assert any(n == "consensus_quotes" and t <= d.record.decided_at for n, t in d.record.input_timestamps)
    # The consensus is a benchmark only: it changes no decision.
    assert [d.record.record_id for d in loose] == [d.record.record_id for d in _result().dataset.decisions]
    assert _consensus_result().dataset.fingerprint() == _result().dataset.fingerprint()


@cache
def _consensus_result() -> BacktestResult:
    return run_backtest(_store(), BacktestConfig(consensus_min_books=1))


@cache
def _unblended() -> BacktestResult:
    return run_backtest(_store(), BacktestConfig(blend=None))


@cache
def _proportional() -> BacktestResult:
    # With proportional margin removal the fair price the blend reads is exactly the record's
    # margin-adjusted market probability, so the test can recompute the blend from the record.
    settings = merge_settings(default_settings(), {"picks": {"devigMethod": "PROPORTIONAL"}})
    return run_backtest(_store(), BacktestConfig(settings=settings))


def test_backtest_decides_and_stakes_on_the_blend_like_the_engine() -> None:
    from betai.core.blend import DEFAULT_BLEND, blend_estimate
    from betai.core.strategies import is_market_derived_skill

    blended = 0
    for d in _proportional().dataset.decisions:
        r = d.record
        if r.odds is None:
            assert r.decision_probability is None
            continue
        assert r.probability is not None and r.decision_probability is not None
        if is_market_derived_skill(r.strategy_key) or r.market_probability_kind != "MARGIN_ADJUSTED":
            # No fair market at that bookmaker, or the skill already reads the prices: no blend.
            assert r.decision_probability == r.probability
            continue
        assert r.market_probability is not None
        # The decision probability is the live blend of the model and the fair market price.
        expected = blend_estimate(
            str(r.probability), str(r.market_probability), market_derived=False, params=DEFAULT_BLEND
        )
        assert r.decision_probability == Decimal(expected.probability)
        lo, hi = sorted((r.probability, r.market_probability))
        assert lo - Decimal("0.0001") <= r.decision_probability <= hi + Decimal("0.0001")
        blended += r.decision_probability != r.probability
        if r.outcome_kind == "RECOMMEND":
            # Expected value is worked out on the decision probability, not the model's.
            assert r.expected_value is not None
            assert abs(r.expected_value - (r.decision_probability * r.odds - 1)) <= Decimal("0.0001")
    assert blended > 0


def test_unblended_rule_is_only_a_comparison_and_is_looser() -> None:
    live = {d.record.record_id: d.record for d in _result().dataset.decisions}
    old = {d.record.record_id: d.record for d in _unblended().dataset.decisions}
    assert live.keys() == old.keys()
    for r in old.values():
        assert r.decision_probability is None or r.decision_probability == r.probability
    # Scoring always uses the model's own probability, whichever rule decided.
    assert all(live[k].probability == old[k].probability for k in live)
    live_recs = sum(1 for r in live.values() if r.outcome_kind == "RECOMMEND")
    old_recs = sum(1 for r in old.values() if r.outcome_kind == "RECOMMEND")
    assert live_recs != old_recs
