"""Settles PAPER bets from the player's match statistics once the fixture is FINISHED.

Real bets will be settled from the bookmaker's own result (Stage 7). Nothing here calls an
adapter. The caller commits.

Each settled bet also gets its closing line value recorded (``services/closing.py``), and settled
bets from before that existed are backfilled. Neither step can fail a settlement.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from betai.core.decimals import dec, fmt_money
from betai.core.schemas import BetIntentState
from betai.db import models as m
from betai.services.basics import notify
from betai.services.bets import assemble_intents, recompute_wallet
from betai.services.closing import backfill_closing_lines, safe_record_closing_line
from betai.services.execution import persist_transition
from betai.services.lookups import MARKET_TYPES, SELECTIONS, as_literal
from betai.services.markets import StatLine, market_label, selection_result
from betai.services.settings import get_settings
from betai.util import new_id, norm_line


@dataclass
class SettleSummary:
    settled: int = 0
    won: int = 0
    lost: int = 0
    voided: int = 0
    closing_lines_backfilled: int = 0


def stat_line(stats: m.PlayerMatchStatistic | None) -> StatLine | None:
    """The numbers bets settle on and predictions are scored against (None without a stats row)."""
    if stats is None:
        return None
    return StatLine(
        stats.minutes,
        stats.shots,
        stats.shots_on_target,
        stats.goals,
        stats.assists,
        stats.passes,
        stats.tackles,
    )


def settle_paper_bets(session: Session, user_id: str, now: dt.datetime) -> SettleSummary:
    open_rows = session.execute(
        select(
            m.BetIntent,
            m.Bet,
            m.Fixture.status,
            m.Fixture.id,
            m.Recommendation.player_id,
            m.Market.market_type,
            m.Market.line,
            m.MarketSelection.selection,
        )
        .join(m.Bet, m.Bet.bet_intent_id == m.BetIntent.id)
        .join(m.Recommendation, m.Recommendation.id == m.BetIntent.recommendation_id)
        .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
        .join(m.MarketSelection, m.MarketSelection.id == m.Recommendation.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .where(
            m.BetIntent.user_id == user_id,
            m.BetIntent.mode == "PAPER",
            m.BetIntent.state == "BOOKMAKER_ACCEPTED",
        )
        .order_by(m.BetIntent.created_at, m.BetIntent.id)
    ).all()

    # lock_shared never commits, so the caller's per user bet lock stays held.
    tell = bool(open_rows) and get_settings(session, user_id, lock_shared=True).alerts.triggers.bet_result
    summary = SettleSummary()
    for intent_row, bet, fixture_status, fixture_id, player_id, market_type, line, selection in open_rows:
        if fixture_status != "FINISHED":
            continue
        stats = session.scalars(
            select(m.PlayerMatchStatistic).where(
                m.PlayerMatchStatistic.fixture_id == fixture_id, m.PlayerMatchStatistic.player_id == player_id
            )
        ).first()
        market = as_literal(MARKET_TYPES, market_type)
        side = as_literal(SELECTIONS, selection)
        result = selection_result(market, norm_line(line), side, stat_line(stats))
        stake = dec(bet.stake)
        if result == "WON":
            payout = stake * dec(bet.accepted_odds)
        elif result == "VOID":
            payout = stake
        else:
            payout = Decimal(0)
        profit = payout - stake
        to: BetIntentState = "VOIDED" if result == "VOID" else "SETTLED"
        reason = (
            f"Won. Paid {bet.currency} {fmt_money(payout)}."
            if result == "WON"
            else "Lost. The stake is gone."
            if result == "LOST"
            else "Void: the player did not play, so the stake came back."
        )
        before = assemble_intents(session, [intent_row])[0]
        persist_transition(
            session,
            before,
            to,
            reason,
            "paper-settlement",
            now,
            user_id=user_id,
            data={"result": result, "payout": fmt_money(payout), "profit": fmt_money(profit)},
        )
        session.execute(
            update(m.Bet).where(m.Bet.id == bet.id).values(status="VOIDED" if result == "VOID" else "SETTLED")
        )
        session.add(
            m.Settlement(
                id=new_id(),
                bet_id=bet.id,
                result=result,
                payout=Decimal(fmt_money(payout)),
                profit=Decimal(fmt_money(profit)),
                currency=bet.currency,
                source="DEMO player statistics",
                settled_at=now,
            )
        )
        session.flush()
        safe_record_closing_line(session, bet.id)
        label = market_label(market, norm_line(line), side)
        if tell:
            notify(
                session,
                user_id=user_id,
                kind="BET_ACCEPTED",
                title="Paper bet won"
                if result == "WON"
                else "Paper bet lost"
                if result == "LOST"
                else "Paper bet void",
                body=f"{label}: {reason} Practice only, no real money.",
                link="/bets",
                at=now,
            )
        recompute_wallet(session, bet.account_id, now, "BET_SETTLED")
        session.flush()
        summary.settled += 1
        if result == "WON":
            summary.won += 1
        elif result == "LOST":
            summary.lost += 1
        else:
            summary.voided += 1
    summary.closing_lines_backfilled = backfill_closing_lines(session, user_id)
    return summary
