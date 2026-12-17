"""Builders for hand-made evaluation records (all fictional DEMO data)."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

from betai.evaluation.dataset import (
    DecisionRecord,
    EvaluationDataset,
    OutcomeKind,
    SettledDecision,
    UserAction,
)
from betai.evaluation.settlement import Result

T0 = dt.datetime(2026, 3, 1, 12, 0, tzinfo=dt.UTC)


def decision(
    n: int,
    *,
    p: str | None = "0.5",
    outcome: int | None = 1,
    result: Result | None = None,
    odds: str | None = "2.00",
    stake: str = "10",
    action: UserAction = "ACCEPT",
    kind: OutcomeKind = "RECOMMEND",
    split: str = "TEST",
    market: str = "PLAYER_SHOTS",
    bookmaker: str | None = "Demo Book Alpha",
    market_p: str | None = None,
    closing: str | None = None,
    confidence: int | None = 70,
    decided_at: dt.datetime | None = None,
) -> SettledDecision:
    when = decided_at or T0 + dt.timedelta(days=n)
    res: Result | None = result
    if res is None and outcome is not None:
        res = "WON" if outcome == 1 else "LOST"
    stake_d = Decimal(stake) if action == "ACCEPT" else Decimal(0)
    odds_d = Decimal(odds) if odds is not None else None
    payout = Decimal(0)
    profit = Decimal(0)
    if action == "ACCEPT" and odds_d is not None and res is not None:
        from betai.evaluation.settlement import payout_for

        payout = payout_for(stake_d, odds_d, res)
        profit = payout - stake_d
    rec = DecisionRecord(
        record_id=f"rec-{n}",
        fixture_id=f"fx-{n}",
        player_id=f"pl-{n}",
        competition="Demo League",
        split=split,
        strategy_key="demo-strategy",
        strategy_version="1.0.0",
        model_version="demo-model",
        feature_version="f-test",
        inputs_hash="0" * 64,
        decided_at=when,
        kickoff_at=when + dt.timedelta(minutes=30),
        market=market,
        line=Decimal("0.5"),
        selection="OVER",
        probability=Decimal(p) if p is not None else None,
        outcome_kind=kind,
        bookmaker=bookmaker,
        odds=odds_d,
        quote_captured_at=when - dt.timedelta(minutes=2) if odds_d is not None else None,
        market_probability=Decimal(market_p) if market_p is not None else None,
        market_probability_kind="MARGIN_ADJUSTED" if market_p is not None else "NONE",
        base_rate_probability=None,
        confidence=confidence,
        expected_value=Decimal("0.1"),
        input_timestamps=(
            ("lineup", when - dt.timedelta(minutes=60)),
            ("stats", when - dt.timedelta(days=3)),
        ),
        feature_keys=("role.certainty",),
        reasons=(),
        user_action=action,
        reject_reason="TEST" if action == "REJECT" else None,
        stake=stake_d,
        currency="EUR",
        data_source="DEMO",
    )
    return SettledDecision(
        record=rec,
        result=res,
        outcome=outcome,
        payout=payout,
        profit=profit,
        closing_odds=Decimal(closing) if closing else None,
        closing_captured_at=when + dt.timedelta(minutes=25) if closing else None,
        settle_note="test",
    )


def dataset(
    decisions: list[SettledDecision], *, source: str = "DEMO", mode: str = "BACKTEST"
) -> EvaluationDataset:
    return EvaluationDataset(
        decisions=tuple(decisions),
        data_source=source,  # type: ignore[arg-type]
        mode=mode,  # type: ignore[arg-type]
        currency="EUR",
        n_fixtures=len(decisions),
        meta={"bankroll": "1000.00", "leakage_findings": "0"},
    )
