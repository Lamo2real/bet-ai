"""Live paper trading evaluation from the database.

Builds the same ``EvaluationDataset`` as the backtest, from what the platform recorded:

* every PAPER recommendation (accepted, rejected, expired or still open), settled from
  the recorded match statistics so rejected ones stay in the evaluation set;
* model predictions that never became recommendations (NO_BET, INSUFFICIENT_DATA, NO_PRICE
  strategy runs), kept for probability scoring;
* P&L comes only from accepted bets. Rejected recommendations have stake 0, so they can
  never enter P&L. Paper is never mixed with real: only ``mode = 'PAPER'`` rows are read
  and a PAPER recommendation with a LIVE bet intent raises ``ModeMixError``.

An accepted bet uses the recorded ``settlements`` row when there is one, otherwise it is
settled here from the match statistics with the same rules as the backtest.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
from collections.abc import Mapping
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.services.closing import closing_snapshot

from .dataset import DecisionRecord, EvaluationDataset, OutcomeKind, SettledDecision
from .pit import LeakageError
from .records import DataSource, OddsRecord
from .report import Report, Thresholds, build_report
from .settlement import Result, payout_for, settle_selection


class ModeMixError(RuntimeError):
    """Paper and real records were about to be mixed."""


def _utc(value: dt.datetime) -> dt.datetime:
    return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


def _hash(payload: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


def load_paper_dataset(session: Session, *, user_id: str | None = None) -> EvaluationDataset:
    """All PAPER recommendations and unrecommended predictions as an evaluation dataset."""
    q = (
        select(
            m.Recommendation,
            m.MarketSelection,
            m.Market,
            m.DataProvider.name,
            m.OddsSnapshot,
            m.Fixture,
            m.Competition.name,
            m.StrategyRun,
        )
        .join(m.MarketSelection, m.MarketSelection.id == m.Recommendation.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .join(m.DataProvider, m.DataProvider.id == m.Market.bookmaker_provider_id)
        .join(m.OddsSnapshot, m.OddsSnapshot.id == m.Recommendation.odds_snapshot_id)
        .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
        .join(m.Competition, m.Competition.id == m.Fixture.competition_id)
        .join(m.StrategyRun, m.StrategyRun.id == m.Recommendation.strategy_run_id)
        .where(m.Recommendation.mode == "PAPER")
        .order_by(m.Recommendation.created_at, m.Recommendation.id)
    )
    if user_id is not None:
        q = q.where(m.Recommendation.user_id == user_id)
    decisions: list[SettledDecision] = []
    sources: set[str] = set()
    currency = "EUR"
    for rec, sel, mk, book, snap, fx, comp, run in session.execute(q).all():
        sources.add(rec.data_source)
        currency = rec.currency
        decisions.append(_from_recommendation(session, rec, sel, mk, book, snap, fx, comp, run))

    # Predictions that never became a recommendation: kept for probability scoring.
    referenced = select(m.Recommendation.model_prediction_id)
    pq = (
        select(m.ModelPrediction, m.StrategyRun, m.Fixture, m.Competition.name, m.ModelVersion.version)
        .join(m.StrategyRun, m.StrategyRun.id == m.ModelPrediction.strategy_run_id)
        .join(m.Fixture, m.Fixture.id == m.ModelPrediction.fixture_id)
        .join(m.Competition, m.Competition.id == m.Fixture.competition_id)
        .join(m.ModelVersion, m.ModelVersion.id == m.ModelPrediction.model_version_id)
        .where(m.ModelPrediction.id.not_in(referenced), m.StrategyRun.outcome != "RECOMMENDED")
        .order_by(m.ModelPrediction.predicted_at, m.ModelPrediction.id)
    )
    if user_id is not None:
        pq = pq.where(m.StrategyRun.user_id == user_id)
    for pred, run, fx, comp, mv in session.execute(pq).all():
        sources.add(pred.data_source)
        decisions.append(_from_prediction(session, pred, run, fx, comp, mv))

    ds: DataSource = "LIVE" if "LIVE" in sources else "DEMO"
    n_fixtures = len(session.scalars(select(m.Fixture.id)).all())
    return EvaluationDataset(
        decisions=tuple(decisions),
        data_source=ds,
        mode="PAPER",
        currency=currency,
        n_fixtures=n_fixtures,
        meta={"source": "database (PAPER mode only)", "leakage_findings": "0"},
    )


def _outcome(
    session: Session, fixture: m.Fixture, player_id: str, market: str, line: Decimal | None, selection: str
) -> tuple[Result | None, int | None, str]:
    """Settle from recorded statistics. ``None`` result means the match has not been settled yet."""
    stat_row = session.scalars(
        select(m.PlayerMatchStatistic).where(
            m.PlayerMatchStatistic.fixture_id == fixture.id, m.PlayerMatchStatistic.player_id == player_id
        )
    ).first()
    if fixture.status not in ("FINISHED", "POSTPONED", "CANCELLED"):
        return None, None, "Match not finished yet."
    from .records import StatRecord

    stat = None
    if stat_row is not None:
        stat = StatRecord(
            stat_row.fixture_id,
            stat_row.player_id,
            "",
            cast(Any, stat_row.position_played),
            stat_row.minutes,
            stat_row.shots,
            stat_row.shots_on_target,
            stat_row.goals,
            stat_row.assists,
            _utc(stat_row.recorded_at),
            _utc(fixture.kickoff_at),
            stat_row.passes,
            stat_row.tackles,
        )
    s = settle_selection(market, line, selection, stat, fixture.status)
    return s.result, s.outcome, s.reason


def _closing(
    session: Session, snap: m.OddsSnapshot, fixture: m.Fixture, placed_at: dt.datetime | None
) -> tuple[Decimal | None, dt.datetime | None]:
    """Closing price with the shared live definition (``services.closing.closing_snapshot``).

    For a placed bet the clock starts at placement; for a tip that was never placed it starts at the
    quote the tip was built on.
    """
    start = placed_at if placed_at is not None else snap.captured_at
    row = closing_snapshot(session, snap.market_selection_id, start, fixture.kickoff_at)
    return (None, None) if row is None else (row.odds, _utc(row.captured_at))


def _from_recommendation(
    session: Session,
    rec: m.Recommendation,
    sel: m.MarketSelection,
    mk: m.Market,
    book: str,
    snap: m.OddsSnapshot,
    fx: m.Fixture,
    comp: str,
    run: m.StrategyRun,
) -> SettledDecision:
    decision = session.scalars(
        select(m.RecommendationDecision).where(m.RecommendationDecision.recommendation_id == rec.id)
    ).first()
    intent = session.scalars(
        select(m.BetIntent).where(
            m.BetIntent.recommendation_id == rec.id,
            m.BetIntent.state.not_in(("FAILED", "BOOKMAKER_REJECTED")),
        )
    ).first()
    if intent is not None and intent.mode != "PAPER":
        raise ModeMixError(
            f"Recommendation {rec.id} is PAPER but its bet intent {intent.id} is {intent.mode}."
        )
    bet = session.scalars(select(m.Bet).where(m.Bet.bet_intent_id == intent.id)).first() if intent else None
    if bet is not None and bet.mode != "PAPER":
        raise ModeMixError(f"Bet {bet.id} is {bet.mode}, not PAPER.")
    result, outcome, note = _outcome(session, fx, rec.player_id, mk.market_type, mk.line, sel.selection)

    action = "NONE"
    reason = None
    if decision is not None:
        action = decision.decision
        reason = decision.reason
    is_bet = action == "ACCEPT" and (bet is not None or intent is not None)
    stake = Decimal(0)
    odds = snap.odds
    payout = Decimal(0)
    profit = Decimal(0)
    if is_bet:
        if bet is not None:
            stake, odds = bet.stake, bet.accepted_odds
        else:
            assert intent is not None
            stake, odds = intent.stake, intent.accepted_odds or intent.requested_odds
        settlement = (
            session.scalars(select(m.Settlement).where(m.Settlement.bet_id == bet.id)).first()
            if bet is not None
            else None
        )
        if settlement is not None:
            result = cast(Result, settlement.result)
            payout, profit = settlement.payout, settlement.profit
            outcome = 1 if result == "WON" else 0 if result == "LOST" else None
            note = "Recorded paper settlement."
        elif result is not None:
            payout = payout_for(stake, odds, result)
            profit = payout - stake
    closing, closing_at = _closing(session, snap, fx, bet.placed_at if bet is not None else None)
    stamps = [("quote", _utc(snap.captured_at)), ("odds_checked", _utc(rec.odds_checked_at))]
    if rec.lineup_at is not None:
        stamps.append(("lineup", _utc(rec.lineup_at)))
    if rec.stats_at is not None:
        stamps.append(("stats", _utc(rec.stats_at)))
    record = DecisionRecord(
        record_id=rec.id,
        fixture_id=rec.fixture_id,
        player_id=rec.player_id,
        competition=comp,
        split="PAPER",
        strategy_key=run.strategy_key,
        strategy_version=run.strategy_version,
        model_version=rec.model_version,
        feature_version="paper-live",
        inputs_hash=_hash(
            {
                "role": rec.match_role,
                "prices": rec.comparable_prices,
                "factors": rec.confidence_factors,
                "snapshot": rec.odds_snapshot_id,
                "prediction": rec.model_prediction_id,
            }
        ),
        decided_at=_utc(rec.created_at),
        kickoff_at=_utc(fx.kickoff_at),
        market=mk.market_type,
        line=mk.line,
        selection=sel.selection,
        # Score the skill's own estimate. estimated_probability is the decision probability (the
        # blend with the market for a model skill), which would mix the market into the skill's
        # Brier score, log loss and market comparison.
        probability=rec.model_probability,
        decision_probability=rec.estimated_probability,
        outcome_kind="RECOMMEND",
        bookmaker=book,
        odds=snap.odds,
        quote_captured_at=_utc(snap.captured_at),
        market_probability=rec.margin_adjusted_probability
        if rec.margin_adjusted_probability is not None
        else rec.implied_probability,
        market_probability_kind="MARGIN_ADJUSTED"
        if rec.margin_adjusted_probability is not None
        else "RAW_IMPLIED",
        base_rate_probability=None,
        confidence=rec.confidence,
        expected_value=rec.expected_value,
        input_timestamps=tuple(stamps),
        feature_keys=(),
        reasons=tuple(str(x) for x in (rec.reasons or [])),
        user_action=cast(Any, action),
        reject_reason=reason,
        stake=stake if is_bet else Decimal(0),
        currency=rec.currency,
        data_source=cast(DataSource, rec.data_source),
    )
    return SettledDecision(record, result, outcome, payout, profit, closing, closing_at, note)


def _from_prediction(
    session: Session,
    pred: m.ModelPrediction,
    run: m.StrategyRun,
    fx: m.Fixture,
    comp: str,
    model_version: str,
) -> SettledDecision:
    result, outcome, note = _outcome(session, fx, pred.player_id, pred.market_type, pred.line, pred.selection)
    kind = cast(
        OutcomeKind, run.outcome if run.outcome in ("NO_BET", "INSUFFICIENT_DATA", "NO_PRICE") else "NO_BET"
    )
    record = DecisionRecord(
        record_id=pred.id,
        fixture_id=pred.fixture_id,
        player_id=pred.player_id,
        competition=comp,
        split="PAPER",
        strategy_key=run.strategy_key,
        strategy_version=run.strategy_version,
        model_version=model_version,
        feature_version="paper-live",
        inputs_hash=_hash({"features": run.features, "prediction": pred.id}),
        decided_at=_utc(pred.predicted_at),
        kickoff_at=_utc(fx.kickoff_at),
        market=pred.market_type,
        line=pred.line,
        selection=pred.selection,
        probability=pred.probability,
        outcome_kind=kind,
        bookmaker=None,
        odds=None,
        quote_captured_at=None,
        market_probability=None,
        market_probability_kind="NONE",
        base_rate_probability=None,
        confidence=None,
        expected_value=None,
        input_timestamps=(),
        feature_keys=(),
        reasons=tuple(str(x) for x in (run.reasons or [])),
        user_action="NONE",
        reject_reason=None,
        stake=Decimal(0),
        currency="EUR",
        data_source=cast(DataSource, pred.data_source),
    )
    return SettledDecision(record, result, outcome, Decimal(0), Decimal(0), None, None, note)


def paper_report(
    session: Session, *, seed: int = 1, thresholds: Thresholds | None = None, user_id: str | None = None
) -> Report:
    ds = load_paper_dataset(session, user_id=user_id)
    from .leakage import assert_clean, run_all

    assert_clean(run_all(ds.decisions, None, ()))
    return build_report(
        ds, seed=seed, thresholds=thresholds, headline_split=None, title="Live paper trading evaluation"
    )


__all__ = ["LeakageError", "ModeMixError", "OddsRecord", "load_paper_dataset", "paper_report"]
