"""GET /v1/performance: per-strategy results and calibration buckets.

* recommendations / accepted / settled / wins / ROI come from real (paper) bets. Rejected tips
  never count in ROI.
* not taken counts a selection once, however often its tip was offered again: it was skipped or ran
  out of time, was never accepted and has no tip still open.
* Brier score and calibration use every stored model prediction whose match has finished (not
  only the ones that became bets), compared with what happened. VOID outcomes are left out. When the
  same bet was looked at more than once before the match, only the last prediction counts, and a tip
  that was offered again with a fresh price is one recommendation.
* Closing line value compares the odds we took with the closing price of the same selection: the
  last OPEN price after the bet was placed and at or before kick-off (``services.closing``, the same
  definition the paper evaluation and the per-bet record use). The stored per-bet row
  (``bet_closing_lines``) is used when it exists, which also carries fair CLV and the margin; a bet
  without a row falls back to working out the raw CLV here.
* Evidence (ranges, bets needed, the "Is there an edge?" verdict) comes from ``betai.core.evidence``,
  per strategy and once over every finished bet (``overall``, each bet counted once).

All math uses the core metric and evidence functions.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.api.contracts import CalibrationBucketResponse, PerformanceResponse
from betai.core.bootstrap import Interval
from betai.core.decimals import dec, fmt4
from betai.core.evidence import (
    MIN_CLV_SAMPLE,
    MIN_SETTLED_SAMPLE,
    Evidence,
    EvidenceBet,
    evidence,
)
from betai.core.metrics import brier_score, calibration_buckets, closing_line_value, log_loss, roi
from betai.core.schemas import EdgeSummary, StrategyPerformance
from betai.core.strategies import STRATEGY_REGISTRY
from betai.db import models as m
from betai.services.closing import closing_snapshot
from betai.services.execution import blocking_intents
from betai.services.lookups import MARKET_TYPES, SELECTIONS, as_literal
from betai.services.markets import selection_result
from betai.services.recommendations import effective_status
from betai.services.settlement import stat_line
from betai.util import norm_line

__all__ = ["MIN_CLV_SAMPLE", "MIN_SETTLED_SAMPLE", "get_performance"]

_PLACED = ("BOOKMAKER_ACCEPTED", "SETTLED", "VOIDED", "SUBMISSION_UNKNOWN", "SUBMISSION_PENDING")


#: Intent states that prove no bet exists. Any other intent means the person pressed ACCEPT BET.
_NO_BET = ("BOOKMAKER_REJECTED", "FAILED")


@dataclass(frozen=True)
class _Scored:
    strategy_key: str
    probability: str
    outcome: int


def _scored_predictions(session: Session, user_id: str) -> list[_Scored]:
    rows = session.execute(
        select(m.StrategyRun.strategy_key, m.ModelPrediction, m.PlayerMatchStatistic)
        .join(m.StrategyRun, m.StrategyRun.id == m.ModelPrediction.strategy_run_id)
        .join(m.Fixture, m.Fixture.id == m.ModelPrediction.fixture_id)
        .outerjoin(
            m.PlayerMatchStatistic,
            (m.PlayerMatchStatistic.fixture_id == m.ModelPrediction.fixture_id)
            & (m.PlayerMatchStatistic.player_id == m.ModelPrediction.player_id),
        )
        .where(m.StrategyRun.user_id == user_id, m.Fixture.status == "FINISHED")
        .order_by(m.ModelPrediction.predicted_at, m.ModelPrediction.id)
    ).all()
    latest = {
        (key, pred.fixture_id, pred.player_id, pred.market_type, pred.line, pred.selection): (
            key,
            pred,
            stats,
        )
        for key, pred, stats in rows
    }
    out: list[_Scored] = []
    for key, pred, stats in latest.values():
        result = selection_result(
            as_literal(MARKET_TYPES, pred.market_type),
            norm_line(pred.line),
            as_literal(SELECTIONS, pred.selection),
            stat_line(stats),
        )
        if result == "VOID":
            continue
        out.append(_Scored(key, fmt4(pred.probability), 1 if result == "WON" else 0))
    return out


_WON = ("WON", "HALF_WON")


def _iv(interval: Interval | None) -> dict[str, str] | None:
    return interval.as_strings() if interval is not None else None


def _evidence_bet(session: Session, i: Any, rec: Any) -> EvidenceBet | None:
    """One settled intent row as an EvidenceBet. None when stake, odds or profit are missing."""
    if i.stake is None or i.accepted_odds is None or i.profit is None:
        return None
    clv: Decimal | None
    if i.closing_row_id is not None:
        clv = dec(i.clv) if i.clv is not None else None
    elif rec is not None and i.placed_at is not None:
        # No stored row yet (bet settled before the per-bet record existed): work out the raw CLV.
        closing = closing_snapshot(session, rec.market_selection_id, i.placed_at, rec.kickoff_at)
        clv = dec(closing_line_value(i.accepted_odds, closing.odds)) if closing is not None else None
    else:
        clv = None
    return EvidenceBet(
        stake=dec(i.stake),
        profit=dec(i.profit),
        odds=dec(i.accepted_odds),
        won=i.result in _WON,
        clv=clv,
        fair_clv=dec(i.fair_clv) if i.fair_clv is not None else None,
        margin_at_close=dec(i.margin_at_close) if i.margin_at_close is not None else None,
    )


def _summary(ev: Evidence) -> EdgeSummary:
    return EdgeSummary.model_validate(
        {
            "settled": ev.settled,
            "clvCount": ev.clv_count,
            "clvSampleWarning": ev.clv_count < MIN_CLV_SAMPLE,
            "avgClosingLineValue": ev.avg_clv,
            "clvInterval": _iv(ev.clv_interval),
            "fairClvCount": ev.fair_clv_count,
            "fairClvSampleWarning": ev.fair_clv_count < MIN_CLV_SAMPLE,
            "fairClv": ev.fair_clv,
            "fairClvInterval": _iv(ev.fair_clv_interval),
            "beatsMargin": ev.beats_margin,
            "avgOdds": ev.avg_odds,
            "betsNeeded": ev.bets_needed,
            "betsNeededBasis": ev.bets_needed_basis,
            "betsNeededEdge": ev.bets_needed_edge,
            "progress": ev.progress,
            "verdict": ev.verdict,
        }
    )


def get_performance(session: Session, user_id: str, now: dt.datetime) -> PerformanceResponse:
    rec_rows = session.execute(
        select(
            m.Recommendation.id,
            m.Recommendation.strategies,
            m.Recommendation.market_selection_id,
            m.Recommendation.status,
            m.Recommendation.expires_at,
            m.Fixture.kickoff_at,
        )
        .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
        .where(m.Recommendation.user_id == user_id)
    ).all()
    rec_ids = [r.id for r in rec_rows]
    intents = (
        session.execute(
            select(
                m.BetIntent.id.label("intent_id"),
                m.BetIntent.recommendation_id,
                m.BetIntent.state,
                m.Bet.accepted_odds,
                m.Bet.stake,
                m.Bet.placed_at,
                m.Settlement.result,
                m.Settlement.profit,
                m.BetClosingLine.id.label("closing_row_id"),
                m.BetClosingLine.clv,
                m.BetClosingLine.fair_clv,
                m.BetClosingLine.margin_at_close,
            )
            .outerjoin(m.Bet, m.Bet.bet_intent_id == m.BetIntent.id)
            .outerjoin(m.Settlement, m.Settlement.bet_id == m.Bet.id)
            .outerjoin(m.BetClosingLine, m.BetClosingLine.bet_id == m.Bet.id)
            .where(m.BetIntent.recommendation_id.in_(rec_ids), m.BetIntent.mode == "PAPER")
        ).all()
        if rec_ids
        else []
    )
    predictions = _scored_predictions(session, user_id)

    keys: list[str] = [s.key for s in STRATEGY_REGISTRY if s.status == "IMPLEMENTED"]
    for r in rec_rows:
        for s in r.strategies:
            if s["key"] not in keys:
                keys.append(s["key"])

    rec_by_id_all = {r.id: r for r in rec_rows}
    settled_all = [i for i in intents if i.result is not None and i.result != "VOID"]
    evidence_bets: dict[str, EvidenceBet] = {}
    for i in settled_all:
        bet = _evidence_bet(session, i, rec_by_id_all.get(i.recommendation_id))
        if bet is not None:
            evidence_bets[i.intent_id] = bet

    status_by_id = {r.id: effective_status(r.status, r.expires_at, now) for r in rec_rows}
    # A bet still being sent, or one the bookmaker may hold after all, is not a pick left alone.
    all_intents = session.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id.in_(rec_ids))).all()
    taken_ids = {i.recommendation_id for i in all_intents if i.state not in _NO_BET}
    taken_ids |= {i.recommendation_id for i in blocking_intents(session, all_intents)}
    taken_or_open = {
        r.market_selection_id
        for r in rec_rows
        if r.id in taken_ids or status_by_id[r.id] in ("ACCEPTED", "AWAITING_USER")
    }
    skipped = [r for r in rec_rows if status_by_id[r.id] in ("REJECTED", "EXPIRED")]
    not_taken = {r.market_selection_id for r in skipped} - taken_or_open

    strategies: list[StrategyPerformance] = []
    for key in keys:
        meta = next((s for s in STRATEGY_REGISTRY if s.key == key), None)
        recs = [r for r in rec_rows if any(s["key"] == key for s in r.strategies)]
        rec_by_id = {r.id: r for r in recs}
        mine = [i for i in intents if i.recommendation_id in rec_by_id]
        accepted = len({i.recommendation_id for i in mine if i.state in _PLACED})
        settled = [i for i in mine if i.result is not None and i.result != "VOID"]
        profit = sum((dec(i.profit) for i in settled if i.profit is not None), Decimal(0))
        staked = sum((dec(i.stake) for i in settled if i.stake is not None), Decimal(0))

        preds = [p for p in predictions if p.strategy_key == key]
        probs = [p.probability for p in preds]
        outcomes = [p.outcome for p in preds]
        ev = evidence([evidence_bets[i.intent_id] for i in settled if i.intent_id in evidence_bets])

        strategies.append(
            StrategyPerformance.model_validate(
                {
                    "strategyKey": key,
                    "strategyName": meta.name if meta else key,
                    "recommendations": len({r.market_selection_id for r in recs}),
                    "accepted": accepted,
                    "notTaken": len(
                        not_taken & {r.market_selection_id for r in skipped if r.id in rec_by_id}
                    ),
                    "settled": len(settled),
                    "wins": sum(1 for i in settled if i.result in _WON),
                    "roi": roi(profit, staked),
                    "brierScore": brier_score(probs, outcomes) if preds else None,
                    "avgClosingLineValue": ev.avg_clv,
                    "sampleSizeWarning": len(settled) < MIN_SETTLED_SAMPLE,
                    "clvCount": ev.clv_count,
                    "clvSampleWarning": ev.clv_count < MIN_CLV_SAMPLE,
                    "clvSharePositive": ev.clv_share_positive,
                    "clvInterval": _iv(ev.clv_interval),
                    "fairClvCount": ev.fair_clv_count,
                    "fairClvSampleWarning": ev.fair_clv_count < MIN_CLV_SAMPLE,
                    "fairClv": ev.fair_clv,
                    "fairClvInterval": _iv(ev.fair_clv_interval),
                    "avgMarginAtClose": ev.avg_margin_at_close,
                    "beatsMargin": ev.beats_margin,
                    "roiInterval": _iv(ev.roi_interval),
                    "winRateInterval": ev.win_rate_interval,
                    "avgOdds": ev.avg_odds,
                    "betsNeeded": ev.bets_needed,
                    "betsNeededBasis": ev.bets_needed_basis,
                    "betsNeededEdge": ev.bets_needed_edge,
                    "progress": ev.progress,
                    "logLoss": log_loss(probs, outcomes) if preds else None,
                    "verdict": ev.verdict,
                }
            )
        )

    overall = _summary(evidence(list(evidence_bets.values())))

    buckets = calibration_buckets([p.probability for p in predictions], [p.outcome for p in predictions], 10)
    calibration = [
        CalibrationBucketResponse.model_validate(
            {
                "bucket": f"{b.bin * 10} to {(b.bin + 1) * 10}%",
                "predicted": b.mean_predicted
                if b.mean_predicted is not None
                else fmt4((dec(b.lower) + dec(b.upper)) / 2),
                "observed": b.observed_frequency,
                "count": b.count,
            }
        )
        for b in buckets
    ]
    return PerformanceResponse(
        strategies=strategies, overall=overall, not_taken=len(not_taken), calibration=calibration
    )
