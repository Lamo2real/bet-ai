"""Read side of bet intents, plus the paper wallet balance."""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from betai.api.errors import not_found
from betai.core.decimals import dec, fmt4, fmt_money
from betai.core.schemas import BetIntentState, BetIntentView, ExecutionMode
from betai.db import models as m
from betai.util import decimal_odds, iso, new_id

#: Money riding on these states counts as open exposure.
OPEN_STATES: tuple[str, ...] = ("SUBMISSION_PENDING", "SUBMISSION_UNKNOWN", "BOOKMAKER_ACCEPTED")
#: States that count as "a bet made today" for the daily bet limit.
PLACED_STATES: tuple[str, ...] = (
    "SUBMISSION_PENDING",
    "SUBMISSION_UNKNOWN",
    "BOOKMAKER_ACCEPTED",
    "SETTLED",
    "VOIDED",
)


def _odds_or_none(value: Decimal | None) -> str | None:
    return None if value is None else decimal_odds(value)


def _ratio_or_none(value: Decimal | None) -> str | None:
    return None if value is None else fmt4(value)


def assemble_intents(session: Session, rows: Sequence[m.BetIntent]) -> list[BetIntentView]:
    if not rows:
        return []
    ids = [r.id for r in rows]
    events = session.scalars(
        select(m.BetStatusEvent)
        .where(m.BetStatusEvent.bet_intent_id.in_(ids))
        .order_by(m.BetStatusEvent.bet_intent_id, m.BetStatusEvent.seq)
    ).all()
    books = session.execute(
        select(m.DataProvider.id, m.DataProvider.name).where(
            m.DataProvider.id.in_({r.bookmaker_provider_id for r in rows})
        )
    ).all()
    bet_rows = session.execute(
        select(m.Bet.bet_intent_id, m.Settlement, m.BetClosingLine)
        .outerjoin(m.Settlement, m.Settlement.bet_id == m.Bet.id)
        .outerjoin(m.BetClosingLine, m.BetClosingLine.bet_id == m.Bet.id)
        .where(m.Bet.bet_intent_id.in_(ids))
    ).all()
    book_name = {b[0]: b[1] for b in books}
    history: dict[str, list[dict[str, object]]] = {}
    for e in events:
        history.setdefault(e.bet_intent_id, []).append(
            {"from": e.from_state, "to": e.to_state, "atUtc": iso(e.at), "reason": e.reason}
        )
    settlement_by_intent: dict[str, m.Settlement | None] = {b[0]: b[1] for b in bet_rows}
    closing_by_intent: dict[str, m.BetClosingLine | None] = {b[0]: b[2] for b in bet_rows}

    out: list[BetIntentView] = []
    for r in rows:
        s = settlement_by_intent.get(r.id)
        c = closing_by_intent.get(r.id)
        out.append(
            BetIntentView.model_validate(
                {
                    "id": r.id,
                    "recommendationId": r.recommendation_id,
                    "idempotencyKey": r.idempotency_key,
                    "mode": r.mode,
                    "state": r.state,
                    "bookmaker": book_name.get(r.bookmaker_provider_id, "Unknown bookmaker"),
                    "requestedOdds": decimal_odds(r.requested_odds),
                    "acceptedOdds": None if r.accepted_odds is None else decimal_odds(r.accepted_odds),
                    "stake": {"amount": fmt_money(r.stake), "currency": r.currency},
                    "potentialReturn": {"amount": fmt_money(r.potential_return), "currency": r.currency},
                    "platformReference": r.platform_reference,
                    "result": None if s is None else s.result,
                    "payout": None if s is None else {"amount": fmt_money(s.payout), "currency": s.currency},
                    "stateReason": r.state_reason,
                    "createdAtUtc": iso(r.created_at),
                    "updatedAtUtc": iso(r.updated_at),
                    "history": history.get(r.id, []),
                    "openingOdds": _odds_or_none(c.opening_odds if c else None),
                    "closingOdds": _odds_or_none(c.closing_odds if c else None),
                    "clv": _ratio_or_none(c.clv if c else None),
                    "fairClv": _ratio_or_none(c.fair_clv if c else None),
                    "marginAtClose": _ratio_or_none(c.margin_at_close if c else None),
                    "closingLineStatus": "PENDING" if c is None else "FAILED" if c.failed else "RECORDED",
                }
            )
        )
    return out


def list_bets(
    session: Session,
    user_id: str,
    *,
    mode: ExecutionMode | None = None,
    state: BetIntentState | None = None,
) -> list[BetIntentView]:
    stmt = select(m.BetIntent).where(m.BetIntent.user_id == user_id)
    if mode:
        stmt = stmt.where(m.BetIntent.mode == mode)
    if state:
        stmt = stmt.where(m.BetIntent.state == state)
    rows = session.scalars(stmt.order_by(m.BetIntent.created_at.desc(), m.BetIntent.id).limit(500)).all()
    return assemble_intents(session, rows)


def get_bet(session: Session, user_id: str, bet_id: str) -> BetIntentView:
    rows = session.scalars(
        select(m.BetIntent).where(m.BetIntent.id == bet_id, m.BetIntent.user_id == user_id)
    ).all()
    intents = assemble_intents(session, rows)
    if not intents:
        raise not_found("bet")
    return intents[0]


# ---------------------------------------------------------------------------
# Paper wallet
# ---------------------------------------------------------------------------


def paper_wallet(session: Session, user_id: str) -> m.BookmakerAccount | None:
    return session.scalars(
        select(m.BookmakerAccount)
        .join(m.DataProvider, m.DataProvider.id == m.BookmakerAccount.provider_id)
        .where(
            m.BookmakerAccount.user_id == user_id,
            m.DataProvider.kind == "PAPER",
            m.BookmakerAccount.mode == "PAPER",
        )
        .limit(1)
    ).first()


@dataclass(frozen=True)
class WalletState:
    balance: str
    available: str
    open_exposure: str
    currency: str
    at: dt.datetime | None


def latest_wallet_state(session: Session, account_id: str) -> WalletState | None:
    s = session.scalars(
        select(m.AccountBalanceSnapshot)
        .where(m.AccountBalanceSnapshot.account_id == account_id)
        .order_by(m.AccountBalanceSnapshot.captured_at.desc(), m.AccountBalanceSnapshot.id.desc())
        .limit(1)
    ).first()
    if s is None:
        return None
    return WalletState(
        balance=fmt_money(s.balance),
        available=fmt_money(s.available),
        open_exposure=fmt_money(s.open_exposure),
        currency=s.currency,
        at=s.captured_at,
    )


def recompute_wallet(session: Session, account_id: str, now: dt.datetime, reason: str) -> WalletState:
    """Recompute the paper wallet from its opening balance, settled profit and open stakes.

    Stores a new balance snapshot (the caller commits).
    """
    opening = session.scalars(
        select(m.AccountBalanceSnapshot)
        .where(
            m.AccountBalanceSnapshot.account_id == account_id,
            m.AccountBalanceSnapshot.reason == "OPENING_BALANCE",
        )
        .order_by(m.AccountBalanceSnapshot.captured_at)
        .limit(1)
    ).first()
    if opening is None:
        raise RuntimeError("The paper wallet has no opening balance.")
    session.flush()
    # Snapshots are ordered by capture time. Keep the order strict even when two changes happen
    # at the same clock reading (tests, fast replays), so "latest" is always well defined.
    last = session.scalars(
        select(func.max(m.AccountBalanceSnapshot.captured_at)).where(
            m.AccountBalanceSnapshot.account_id == account_id
        )
    ).one()
    if last is not None and now <= last:
        now = last + dt.timedelta(milliseconds=1)
    intents = session.execute(
        select(m.BetIntent.state, m.BetIntent.stake).where(m.BetIntent.account_id == account_id)
    ).all()
    profits = session.scalars(
        select(m.Settlement.profit)
        .join(m.Bet, m.Bet.id == m.Settlement.bet_id)
        .where(m.Bet.account_id == account_id)
    ).all()
    balance = dec(opening.balance)
    for p in profits:
        balance += dec(p)
    exposure = Decimal(0)
    for state, stake in intents:
        if state in OPEN_STATES:
            exposure += dec(stake)
    state_ = WalletState(
        balance=fmt_money(balance),
        available=fmt_money(balance - exposure),
        open_exposure=fmt_money(exposure),
        currency=opening.currency,
        at=now,
    )
    session.add(
        m.AccountBalanceSnapshot(
            id=new_id(),
            account_id=account_id,
            balance=Decimal(state_.balance),
            available=Decimal(state_.available),
            open_exposure=Decimal(state_.open_exposure),
            currency=state_.currency,
            captured_at=now,
            reason=reason,
            data_source=opening.data_source,
        )
    )
    return state_
