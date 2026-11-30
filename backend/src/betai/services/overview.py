"""GET /v1/overview: bankroll, exposure, P&L, ROI, feed health."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.decimals import dec, fmt_money
from betai.core.metrics import roi
from betai.core.schemas import Overview
from betai.db import models as m
from betai.services.bets import OPEN_STATES, latest_wallet_state, paper_wallet
from betai.services.feeds import feed_statuses
from betai.services.recommendations import effective_status
from betai.services.settings import get_settings


def get_overview(session: Session, user_id: str, now: dt.datetime) -> Overview:
    settings = get_settings(session, user_id)
    mode = settings.money.mode
    cur = settings.money.currency

    wallet = paper_wallet(session, user_id) if mode == "PAPER" else None
    wallet_state = latest_wallet_state(session, wallet.id) if wallet else None

    intents = session.execute(
        select(m.BetIntent.state, m.BetIntent.stake).where(
            m.BetIntent.user_id == user_id, m.BetIntent.mode == mode
        )
    ).all()
    open_ = [i for i in intents if i.state in OPEN_STATES]
    open_exposure = sum((dec(i.stake) for i in open_), Decimal(0))
    settled_bets = sum(1 for i in intents if i.state in ("SETTLED", "VOIDED"))

    # P&L only counts bets that were really placed and settled. Rejected tips never count.
    settled = session.execute(
        select(m.Settlement.profit, m.Bet.stake, m.Settlement.result)
        .join(m.Bet, m.Bet.id == m.Settlement.bet_id)
        .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
        .where(m.BetIntent.user_id == user_id, m.Bet.mode == mode)
    ).all()
    profit = sum((dec(s.profit) for s in settled), Decimal(0))
    staked = sum((dec(s.stake) for s in settled if s.result != "VOID"), Decimal(0))

    rec_rows = session.execute(
        select(m.Recommendation.status, m.Recommendation.expires_at, m.Recommendation.data_source).where(
            m.Recommendation.user_id == user_id
        )
    ).all()
    awaiting = sum(1 for r in rec_rows if effective_status(r.status, r.expires_at, now) == "AWAITING_USER")
    live_only = (
        wallet is not None and wallet.data_source == "LIVE" and all(r.data_source == "LIVE" for r in rec_rows)
    )
    currency = wallet_state.currency if wallet_state else cur

    return Overview.model_validate(
        {
            "mode": mode,
            "dataSource": "LIVE" if live_only else "DEMO",
            "bankroll": {"amount": wallet_state.balance if wallet_state else "0.00", "currency": currency},
            "openExposure": {"amount": fmt_money(open_exposure), "currency": currency},
            "openBets": len(open_),
            "settledBets": settled_bets,
            "profitLoss": {"amount": fmt_money(profit), "currency": currency},
            "roi": roi(profit, staked),
            "awaitingRecommendations": awaiting,
            "globalStop": settings.money.global_stop,
            "feeds": [f.model_dump(by_alias=True, mode="json") for f in feed_statuses(session)],
        }
    )
