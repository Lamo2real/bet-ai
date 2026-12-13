"""Database history store (point in time) and live paper trading evaluation."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from dbload import load_into_db, uid
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.evaluation.backtest import BacktestConfig, run_backtest
from betai.evaluation.db_store import DbHistoryStore
from betai.evaluation.paper import ModeMixError, load_paper_dataset, paper_report
from betai.evaluation.pit import LeakageError, PointInTimeView
from betai.evaluation.report import DEMO_BANNER, Thresholds
from betai.evaluation.synthetic import SyntheticConfig, generate

H = dt.timedelta(hours=1)
NOW = dt.datetime(2026, 11, 30, 12, 0, tzinfo=dt.UTC)


def test_db_store_returns_only_data_known_at_the_time(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    fx = session.get(m.Fixture, chain.fixture_id)
    assert fx is not None
    team_id = fx.home_team_id
    session.add_all(
        [
            m.Lineup(
                id="lu-exp",
                fixture_id=fx.id,
                team_id=team_id,
                status="EXPECTED",
                published_at=NOW - 24 * H,
                source="s",
                data_source="DEMO",
            ),
            m.Lineup(
                id="lu-conf",
                fixture_id=fx.id,
                team_id=team_id,
                status="CONFIRMED",
                published_at=NOW + H,
                source="s",
                data_source="DEMO",
            ),
        ]
    )
    session.flush()
    session.add_all(
        [
            m.PlayerMatchStatistic(
                id=uid(),
                fixture_id=fx.id,
                player_id=chain.player_id,
                team_id=team_id,
                position_played="ST",
                minutes=90,
                shots=3,
                shots_on_target=1,
                goals=1,
                assists=0,
                recorded_at=NOW + 4 * H,
                data_source="DEMO",
            ),
        ]
    )
    session.flush()
    store = DbHistoryStore(session)
    team_name = session.get(m.Team, team_id).name  # type: ignore[union-attr]
    # Before the confirmed lineup was published only the expected one is visible.
    assert store.lineup(fx.id, team_name, NOW).status == "EXPECTED"  # type: ignore[union-attr]
    assert store.lineup(fx.id, team_name, NOW + 2 * H).status == "CONFIRMED"  # type: ignore[union-attr]
    # The snapshot was captured at NOW: invisible one second earlier.
    assert store.odds(fx.id, chain.player_id, NOW - dt.timedelta(seconds=1)) == []
    assert len(store.odds(fx.id, chain.player_id, NOW)) == 1
    assert store.stats_history(chain.player_id, NOW + H) == []
    assert len(store.stats_history(chain.player_id, NOW + 5 * H)) == 1
    view = PointInTimeView(store, NOW + H)
    assert view.team_context(team_name) is None  # database indices carry no timestamp
    with pytest.raises(LeakageError):
        view.result(fx.id, chain.player_id)
    assert store.result(fx.id, chain.player_id) is not None  # settlement can read it
    assert store.data_source == "DEMO"


def test_backtest_over_the_database_matches_the_in_memory_run(session: Session) -> None:
    # Four teams (12 fixtures) keep the database run short in CI while every skill still runs.
    mem = generate(SyntheticConfig(seed=1, n_teams=4, n_seasons=1))
    load_into_db(session, mem)
    cfg = BacktestConfig(allow_undated_team_indices=True)
    a = run_backtest(mem, cfg).dataset
    b = run_backtest(DbHistoryStore(session), cfg).dataset
    assert len(a.decisions) > 5
    assert a.fingerprint() == b.fingerprint()
    assert a.n_fixtures == b.n_fixtures == 12


# ---------------------------------------------------------------------------
# Paper trading evaluation
# ---------------------------------------------------------------------------


def _finish_match(session: Session, chain, shots_on_target: int) -> None:  # type: ignore[no-untyped-def]
    fx = session.get(m.Fixture, chain.fixture_id)
    assert fx is not None
    session.execute(
        update(m.Fixture).where(m.Fixture.id == fx.id).values(kickoff_at=NOW + 2 * H, status="FINISHED")
    )
    session.execute(
        update(m.Market).where(m.Market.fixture_id == fx.id).values(market_type="PLAYER_SHOTS_ON_TARGET")
    )
    session.add(
        m.PlayerMatchStatistic(
            id=uid(),
            fixture_id=fx.id,
            player_id=chain.player_id,
            team_id=fx.home_team_id,
            position_played="ST",
            minutes=90,
            shots=3,
            shots_on_target=shots_on_target,
            goals=0,
            assists=0,
            recorded_at=NOW + 5 * H,
            data_source="DEMO",
        )
    )
    session.flush()
    session.expire_all()


def _decide(session: Session, chain, rec_id: str, decision: str) -> None:  # type: ignore[no-untyped-def]
    session.add(
        m.RecommendationDecision(
            id=uid(),
            recommendation_id=rec_id,
            user_id=chain.user_id,
            decision=decision,
            reason="OTHER" if decision == "REJECT" else None,
            decided_at=NOW + dt.timedelta(minutes=5),
        )
    )
    session.flush()


def test_paper_dataset_keeps_rejected_out_of_pnl(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    _finish_match(session, chain, shots_on_target=1)  # OVER 0.5 wins
    rejected = chain.add_recommendation()
    accepted = chain.add_recommendation()
    _decide(session, chain, rejected, "REJECT")
    _decide(session, chain, accepted, "ACCEPT")
    intent = chain.add_intent(accepted, state="BOOKMAKER_ACCEPTED")
    session.add(
        m.Bet(
            id=uid(),
            bet_intent_id=intent.id,
            account_id=chain.account_id,
            mode="PAPER",
            platform_reference="paper-1",
            accepted_odds=Decimal("2.10"),
            stake=Decimal("10.00"),
            potential_return=Decimal("21.00"),
            currency="EUR",
            status="OPEN",
            placed_at=NOW + dt.timedelta(minutes=6),
        )
    )
    session.flush()

    ds = load_paper_dataset(session)
    assert ds.mode == "PAPER" and ds.data_source == "DEMO"
    assert len(ds.decisions) == 3  # undecided, rejected and accepted are all kept
    by_id = {d.record.record_id: d for d in ds.decisions}
    rej = by_id[rejected]
    assert rej.record.user_action == "REJECT" and rej.record.stake == 0 and rej.profit == 0
    assert rej.result == "WON" and rej.outcome == 1  # still settled for evaluation
    undecided = by_id[chain.recommendation_id]
    assert undecided.record.user_action == "NONE" and not undecided.is_bet
    acc = by_id[accepted]
    assert (
        acc.is_bet and acc.record.stake == Decimal("10.00") and acc.profit == Decimal("11.00")
    )  # 10 * 2.10 - 10

    rep = paper_report(session, thresholds=Thresholds(resamples=20))
    head = rep.data["headline"]["summary"]
    assert head["n_bets"] == 1 and head["profit"] == "11.00" and head["staked"] == "10.00"
    assert head["n_scored"] == 3 and rep.data["banner"] == DEMO_BANNER
    assert rep.data["mode"] == "PAPER" and "never real money" in rep.data["pnl_kind"]
    assert "TOO EARLY TO TELL" in rep.data["headline"]["verdict"]


def test_recorded_paper_settlement_is_used_for_accepted_bets(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    _finish_match(session, chain, shots_on_target=0)  # the match says LOST ...
    rid = chain.recommendation_id
    _decide(session, chain, rid, "ACCEPT")
    intent = chain.add_intent(rid, state="SETTLED")
    bet_id = uid()
    session.add(
        m.Bet(
            id=bet_id,
            bet_intent_id=intent.id,
            account_id=chain.account_id,
            mode="PAPER",
            platform_reference="p2",
            accepted_odds=Decimal("2.10"),
            stake=Decimal("10.00"),
            potential_return=Decimal("21.00"),
            currency="EUR",
            status="SETTLED",
            placed_at=NOW + dt.timedelta(minutes=6),
        )
    )
    session.flush()
    session.add(
        m.Settlement(
            id=uid(),
            bet_id=bet_id,
            result="VOID",
            payout=Decimal("10.00"),
            profit=Decimal("0.00"),
            currency="EUR",
            source="paper",
            settled_at=NOW + 6 * H,
        )
    )
    session.flush()
    d = load_paper_dataset(session).decisions[0]
    assert d.result == "VOID" and d.profit == 0 and d.settle_note == "Recorded paper settlement."


def test_unfinished_matches_are_not_settled(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    ds = load_paper_dataset(session)  # fixture is still SCHEDULED
    assert len(ds.decisions) == 1 and ds.decisions[0].result is None and ds.decisions[0].outcome is None


def test_predictions_that_never_became_recommendations_are_kept(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    _finish_match(session, chain, shots_on_target=0)
    run_id = uid()
    session.add(
        m.StrategyRun(
            id=run_id,
            user_id=chain.user_id,
            strategy_key="demo",
            strategy_version="1",
            fixture_id=chain.fixture_id,
            player_id=chain.player_id,
            outcome="NO_BET",
            reasons=["price too low"],
            features=[],
            ran_at=NOW,
            data_source="DEMO",
        )
    )
    session.flush()
    model_id = session.scalars(select(m.ModelVersion.id)).first()
    session.add(
        m.ModelPrediction(
            id=uid(),
            model_version_id=model_id,
            strategy_run_id=run_id,
            fixture_id=chain.fixture_id,
            player_id=chain.player_id,
            market_type="PLAYER_SHOTS_ON_TARGET",
            line=Decimal("0.50"),
            selection="OVER",
            probability=Decimal("0.30"),
            predicted_at=NOW,
            data_source="DEMO",
        )
    )
    session.flush()
    ds = load_paper_dataset(session)
    kinds = sorted(d.record.outcome_kind for d in ds.decisions)
    assert kinds == ["NO_BET", "RECOMMEND"]
    no_bet = next(d for d in ds.decisions if d.record.outcome_kind == "NO_BET")
    assert no_bet.outcome == 0 and no_bet.record.stake == 0 and no_bet.record.odds is None


def test_paper_is_never_mixed_with_real(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    _finish_match(session, chain, shots_on_target=1)
    _decide(session, chain, chain.recommendation_id, "ACCEPT")
    intent = chain.add_intent(chain.recommendation_id, state="BOOKMAKER_ACCEPTED")
    intent.mode = "LIVE"
    session.flush()
    with pytest.raises(ModeMixError):
        load_paper_dataset(session)


def test_live_mode_recommendations_are_excluded(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    session.execute(
        update(m.Recommendation).where(m.Recommendation.id == chain.recommendation_id).values(mode="LIVE")
    )
    session.flush()
    session.expire_all()
    assert load_paper_dataset(session).decisions == ()


def test_paper_scores_the_model_probability_not_the_blend(session: Session, chain) -> None:  # type: ignore[no-untyped-def]
    # A blended tip: the decision probability is the blend, but the skill is scored on its own
    # estimate, so the market is not mixed into its Brier score, log loss or market comparison.
    session.execute(
        update(m.Recommendation)
        .where(m.Recommendation.id == chain.recommendation_id)
        .values(
            model_probability=Decimal("0.60000000"),
            market_probability=Decimal("0.48000000"),
            blended_probability=Decimal("0.51400000"),
            estimated_probability=Decimal("0.51400000"),
            blend_version="benter-blend-0.1.0",
        )
    )
    session.flush()
    rec = load_paper_dataset(session).decisions[0].record
    assert rec.probability == Decimal("0.60000000")
    assert rec.decision_probability == Decimal("0.51400000")
