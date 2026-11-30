"""GET /v1/performance: per-strategy results and calibration buckets.

* recommendations / accepted / settled / wins / ROI come from real (paper) bets. Rejected tips
  never count in ROI.
* Brier score and calibration use every stored model prediction whose match has finished (not
  only the ones that became bets), compared with what happened. VOID outcomes are left out.
* Closing line value compares the odds we took with the last stored price before kick-off for
  the same selection.

All math uses the core metric functions.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.api.contracts import CalibrationBucketResponse, PerformanceResponse
from betai.core.decimals import dec, fmt4
from betai.core.metrics import brier_score, calibration_buckets, closing_line_value, roi
from betai.core.schemas import StrategyPerformance
from betai.core.strategies import STRATEGY_REGISTRY
from betai.db import models as m
from betai.services.markets import StatLine, selection_result
from betai.util import norm_line

#: Below this many settled bets the UI says "too early to tell".
MIN_SETTLED_SAMPLE = 30

_PLACED = ("BOOKMAKER_ACCEPTED", "SETTLED", "VOIDED", "SUBMISSION_UNKNOWN", "SUBMISSION_PENDING")


@dataclass(frozen=True)
class _Scored:
    strategy_key: str
    probability: str
    outcome: int


def _stat_line(s: m.PlayerMatchStatistic | None) -> StatLine | None:
    if s is None:
        return None
    return StatLine(s.minutes, s.shots, s.shots_on_target, s.goals, s.assists, s.passes, s.tackles)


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
    out: list[_Scored] = []
    for key, pred, stats in rows:
        result = selection_result(
            cast(Any, pred.market_type), norm_line(pred.line), cast(Any, pred.selection), _stat_line(stats)
        )
        if result == "VOID":
            continue
        out.append(_Scored(key, fmt4(pred.probability), 1 if result == "WON" else 0))
    return out


def get_performance(session: Session, user_id: str) -> PerformanceResponse:
    rec_rows = session.execute(
        select(
            m.Recommendation.id,
            m.Recommendation.strategies,
            m.Recommendation.market_selection_id,
            m.Fixture.kickoff_at,
        )
        .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
        .where(m.Recommendation.user_id == user_id)
    ).all()
    rec_ids = [r.id for r in rec_rows]
    intents = (
        session.execute(
            select(
                m.BetIntent.recommendation_id,
                m.BetIntent.state,
                m.Bet.accepted_odds,
                m.Bet.stake,
                m.Settlement.result,
                m.Settlement.profit,
            )
            .outerjoin(m.Bet, m.Bet.bet_intent_id == m.BetIntent.id)
            .outerjoin(m.Settlement, m.Settlement.bet_id == m.Bet.id)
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

    strategies: list[StrategyPerformance] = []
    for key in keys:
        meta = next((s for s in STRATEGY_REGISTRY if s.key == key), None)
        recs = [r for r in rec_rows if any(s["key"] == key for s in r.strategies)]
        rec_by_id = {r.id: r for r in recs}
        mine = [i for i in intents if i.recommendation_id in rec_by_id]
        accepted = len({i.recommendation_id for i in mine if i.state in _PLACED})
        settled = [i for i in mine if i.result is not None and i.result != "VOID"]
        wins = sum(1 for i in settled if i.result in ("WON", "HALF_WON"))
        profit = sum((dec(i.profit) for i in settled if i.profit is not None), Decimal(0))
        staked = sum((dec(i.stake) for i in settled if i.stake is not None), Decimal(0))

        preds = [p for p in predictions if p.strategy_key == key]
        brier = brier_score([p.probability for p in preds], [p.outcome for p in preds]) if preds else None

        clvs: list[str] = []
        for i in settled:
            rec = rec_by_id.get(i.recommendation_id)
            if rec is None or i.accepted_odds is None:
                continue
            closing = session.scalars(
                select(m.OddsSnapshot.odds)
                .where(
                    m.OddsSnapshot.market_selection_id == rec.market_selection_id,
                    m.OddsSnapshot.captured_at <= rec.kickoff_at,
                )
                .order_by(m.OddsSnapshot.captured_at.desc())
                .limit(1)
            ).first()
            if closing is not None:
                clvs.append(closing_line_value(i.accepted_odds, closing))
        avg_clv = fmt4(sum((dec(c) for c in clvs), Decimal(0)) / len(clvs)) if clvs else None

        strategies.append(
            StrategyPerformance.model_validate(
                {
                    "strategyKey": key,
                    "strategyName": meta.name if meta else key,
                    "recommendations": len(recs),
                    "accepted": accepted,
                    "settled": len(settled),
                    "wins": wins,
                    "roi": roi(profit, staked),
                    "brierScore": brier,
                    "avgClosingLineValue": avg_clv,
                    "sampleSizeWarning": len(settled) < MIN_SETTLED_SAMPLE,
                }
            )
        )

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
    return PerformanceResponse(strategies=strategies, calibration=calibration)
