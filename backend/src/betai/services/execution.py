"""ACCEPT BET, DON'T BET and reconciliation (docs/ARCHITECTURE.md section 5).

This module is the ONLY place that creates bet intents and the ONLY place that calls a
bookmaker adapter (``adapter.submit`` and ``adapter.get_status``). A test scans the source tree
to keep it that way.

Safety rules:

* A bet intent is created only after an authenticated ACCEPT BET click (the route needs a user).
* The same idempotency key always returns the same intent (UNIQUE in the database).
  At most one active intent per recommendation (partial UNIQUE index).
* Odds, market terms, limits and STOP BETTING are re-checked at click time with the core
  functions ``revalidate``, ``check_risk`` and ``compute_stake``.
* The limits, the stake and STOP BETTING are checked AGAIN inside the transaction that moves the
  intent to SUBMISSION_PENDING. That transaction holds a per-user advisory lock (so two clicks
  cannot both pass the exposure limit) and a shared row lock on the user's settings (so a STOP
  BETTING change waits until the intent is stored: every bet is clearly before or after a stop).
* The intent is stored as SUBMISSION_PENDING (transaction 1) BEFORE the adapter is called, so a
  crash can never hide a bet. The adapter answer is stored in transaction 2.
* An unclear answer, an exception or an answer that does not make sense becomes
  SUBMISSION_UNKNOWN, which blocks any new submission until reconciled. No blind retries: the
  only call after an unclear answer is a status query (``reconcile_intent``).
* Every state change goes through the core transition table and writes a bet_status_events row
  and an audit event.
* LIVE mode is blocked: only the paper adapter exists.
* An extra, fail-closed layer for real bookmakers (``betai.core.provider_guard``): a per-provider
  kill switch (killed unless set to ``off``) plus a stake cap and a daily loss cap (zero when
  unset). It runs for every non-paper adapter before the intent is stored, in addition to the
  LIVE_DISABLED check, never instead of it. The paper adapter path is not touched.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from betai.adapters import AdapterRegistry
from betai.adapters.types import (
    BookmakerAdapter,
    StatusResult,
    SubmitAccepted,
    SubmitRejected,
    SubmitResult,
    SubmitUnknown,
)
from betai.api.errors import ApiHttpError, conflict, not_found
from betai.core.decimals import RangeError, dec, fmt_money
from betai.core.odds import expected_value, potential_return
from betai.core.provider_guard import (
    ProviderGuardFail,
    ProviderGuardResult,
    check_provider_guard,
    needs_provider_guard,
    parse_provider_guard,
)
from betai.core.revalidate import (
    RevalidateInput,
    RevalidationBlocked,
    RevalidationNeedsReapproval,
    RevalidationOk,
    revalidate,
)
from betai.core.risk import RiskInput, check_risk
from betai.core.schemas import (
    AcceptOutcome,
    AcceptRecommendationRequest,
    BetIntent,
    BetIntentState,
    BlockedOutcome,
    Capability,
    ExecutionMode,
    Money,
    NeedsReapprovalOutcome,
    Recommendation,
    RejectRecommendationRequest,
    Settings,
    SubmittedOutcome,
)
from betai.core.stake import StakeResult, compute_stake
from betai.core.state_machine import blocks_resubmission, initial_history_entry, transition
from betai.db import models as m
from betai.services.basics import audit, notify
from betai.services.bets import (
    OPEN_STATES,
    PLACED_STATES,
    assemble_intents,
    latest_wallet_state,
    paper_wallet,
    recompute_wallet,
)
from betai.services.lookups import selection_infos
from betai.services.oddssource import OddsSource
from betai.services.recommendations import effective_status, get_recommendation, get_recommendation_row
from betai.services.settings import get_settings
from betai.util import iso, new_id, start_of_local_day, utc

log = logging.getLogger("betai.execution")

LIVE_DISABLED_MESSAGE = "Real-money betting is switched off until a real bookmaker is connected and tested."
STOP_MESSAGE = "Betting is paused because the STOP BETTING switch is on."
ALREADY_DECIDED_MESSAGE = "You already chose DON'T BET for this tip."
INVALIDATED_MESSAGE = "This tip is no longer valid because the facts behind it changed."
EXPIRED_MESSAGE = "This tip has expired. Things may have changed, so we do not bet on it."
KEY_REUSED_MESSAGE = (
    "This request key was already used for a different bet. Please reload the page and try again."
)

#: Risk codes that also create a RISK_LIMIT notification.
LIMIT_CODES = frozenset(
    {
        "GLOBAL_STOP",
        "MAX_STAKE",
        "MAX_EXPOSURE",
        "DAILY_LOSS",
        "MAX_BETS_PER_DAY",
        "PROVIDER_KILLED",
        "PROVIDER_CAP_CURRENCY",
        "PROVIDER_STAKE_CAP",
        "PROVIDER_DAILY_LOSS_CAP",
    }
)

#: A PENDING intent older than this has no recorded answer: treat it as unclear.
PENDING_STALE_AFTER = dt.timedelta(minutes=2)


@dataclass
class ExecutionDeps:
    session: Session
    odds_source: OddsSource
    adapters: AdapterRegistry
    now: Callable[[], dt.datetime]


class _Stop(Exception):
    """Internal: a check inside the locked transaction said "do not place this bet"."""

    def __init__(self, outcome: BlockedOutcome | NeedsReapprovalOutcome, audit_data: dict[str, Any]) -> None:
        super().__init__(outcome.reason)
        self.outcome = outcome
        self.audit_data = audit_data


def _blocked(code: str, reason: str) -> BlockedOutcome:
    return BlockedOutcome(outcome="BLOCKED", code=code, reason=reason)


def _intent_by_key(session: Session, key: str) -> m.BetIntent | None:
    return session.scalars(select(m.BetIntent).where(m.BetIntent.idempotency_key == key)).first()


def _submitted(session: Session, row: m.BetIntent) -> SubmittedOutcome:
    intent = assemble_intents(session, [row])[0]
    return SubmittedOutcome(outcome="SUBMITTED", bet_intent=intent)


def _terms_hash(rec: Recommendation, odds: str, stake: Money) -> str:
    """Fingerprint of the exact terms a bet is placed on (kept in the audit trail)."""
    terms = {
        "fixture": rec.fixture.id,
        "player": rec.player.id,
        "market": rec.market.type,
        "line": rec.market.line,
        "selection": rec.market.selection,
        "bookmaker": rec.quote.bookmaker,
        "settlementRules": rec.market.settlement_rules.strip(),
        "odds": odds,
        "stake": stake.amount,
        "currency": stake.currency,
    }
    return hashlib.sha256(json.dumps(terms, sort_keys=True).encode()).hexdigest()


def persist_transition(
    session: Session,
    before: BetIntent,
    to: BetIntentState,
    reason: str | None,
    actor: str,
    now: dt.datetime,
    *,
    user_id: str,
    data: dict[str, Any] | None = None,
) -> BetIntent:
    """Persist one state change: update the row, append bet_status_events and an audit event.

    The move is checked against the core transition table first; an illegal move raises
    ``IllegalTransitionError`` and nothing is written. The caller commits.
    """
    nxt = transition(before, to, reason, iso(now))
    session.execute(
        update(m.BetIntent)
        .where(m.BetIntent.id == nxt.id)
        .values(
            state=nxt.state,
            state_reason=nxt.state_reason,
            updated_at=now,
            accepted_odds=None if nxt.accepted_odds is None else Decimal(nxt.accepted_odds),
            platform_reference=nxt.platform_reference,
        )
    )
    session.add(
        m.BetStatusEvent(
            id=new_id(),
            bet_intent_id=nxt.id,
            seq=len(nxt.history) - 1,
            from_state=before.state,
            to_state=to,
            reason=reason,
            actor=actor,
            at=now,
        )
    )
    audit(
        session,
        user_id=user_id,
        actor=actor,
        action=f"BET_{to}",
        entity_type="bet_intent",
        entity_id=nxt.id,
        detail=reason or to,
        data={"from": before.state, "to": to, **(data or {})},
        at=now,
    )
    return nxt


# ---------------------------------------------------------------------------
# Risk context
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class RiskContext:
    open_exposure: str
    todays_loss: str
    #: Stakes of open bets created since the start of the user's local day (same mode).
    open_stakes_today: str
    bets_today: int


def _risk_context(session: Session, user_id: str, settings: Settings, now: dt.datetime) -> RiskContext:
    mode = settings.money.mode
    day_start = start_of_local_day(now, settings.appearance.time_zone)
    intents = session.execute(
        select(m.BetIntent.state, m.BetIntent.stake, m.BetIntent.created_at).where(
            m.BetIntent.user_id == user_id, m.BetIntent.mode == mode
        )
    ).all()
    exposure = sum((dec(i.stake) for i in intents if i.state in OPEN_STATES), Decimal(0))
    bets_today = sum(1 for i in intents if i.state in PLACED_STATES and utc(i.created_at) >= day_start)
    open_today = sum(
        (dec(i.stake) for i in intents if i.state in OPEN_STATES and utc(i.created_at) >= day_start),
        Decimal(0),
    )
    net = sum(
        (
            dec(p)
            for p in session.scalars(
                select(m.Settlement.profit)
                .join(m.Bet, m.Bet.id == m.Settlement.bet_id)
                .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
                .where(
                    m.BetIntent.user_id == user_id,
                    m.Bet.mode == mode,
                    m.Settlement.settled_at >= day_start,
                )
            )
        ),
        Decimal(0),
    )
    return RiskContext(
        fmt_money(exposure), fmt_money(-net if net < 0 else Decimal(0)), fmt_money(open_today), bets_today
    )


def provider_guard_check(
    session: Session,
    *,
    user_id: str,
    provider_key: str,
    provider_id: str,
    stake: Money,
    time_zone: str,
    now: dt.datetime,
    env: Mapping[str, str] | None = None,
) -> ProviderGuardResult:
    """Kill switch and trial caps for one real provider, read from the environment at call time.

    Today's possible loss counts every bet of this user with this bookmaker in the stake currency,
    whatever the mode: realised net loss since the start of the local day plus the stakes of ALL
    open bets, whenever they were created. An open bet from an earlier day can still settle as a
    loss today, so leaving it out would let the cap be exceeded. Counting more than needed only
    makes the cap stricter.
    """
    config = parse_provider_guard(provider_key, os.environ if env is None else env)
    day_start = start_of_local_day(now, time_zone)
    currency = stake.currency
    open_stakes = sum(
        (
            dec(row.stake)
            for row in session.execute(
                select(m.BetIntent.stake, m.BetIntent.state).where(
                    m.BetIntent.user_id == user_id,
                    m.BetIntent.bookmaker_provider_id == provider_id,
                    m.BetIntent.currency == currency,
                )
            )
            if row.state in OPEN_STATES
        ),
        Decimal(0),
    )
    net = sum(
        (
            dec(p)
            for p in session.scalars(
                select(m.Settlement.profit)
                .join(m.Bet, m.Bet.id == m.Settlement.bet_id)
                .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
                .where(
                    m.BetIntent.user_id == user_id,
                    m.BetIntent.bookmaker_provider_id == provider_id,
                    m.Settlement.currency == currency,
                    m.Settlement.settled_at >= day_start,
                )
            )
        ),
        Decimal(0),
    )
    return check_provider_guard(
        config,
        stake=dec(stake.amount),
        stake_currency=currency,
        todays_loss=-net if net < 0 else Decimal(0),
        open_stakes=open_stakes,
    )


def _stake_for(
    settings: Settings,
    wallet_balance: str,
    wallet_available: str,
    currency: str,
    rec: Recommendation,
    odds: str,
) -> StakeResult:
    from betai.core.stake import StakeInput

    return compute_stake(
        StakeInput(
            settings=settings,
            bankroll=Money(amount=wallet_balance, currency=currency),
            available=Money(amount=wallet_available, currency=currency),
            # The stored decision probability: the blend of model and market when the tip had one
            # (a database check keeps estimated_probability equal to it), so the stake is worked out
            # from the same number as when the tip was made.
            probability=rec.estimated_probability,
            odds=odds,
        )
    )


def _currency_message(wallet_currency: str, settings_currency: str) -> str:
    return (
        f"Your practice wallet is in {wallet_currency}, but your settings use {settings_currency}. "
        "Nothing was placed. Set the currency back to "
        f"{wallet_currency} in Settings."
    )


def _lock_user(session: Session, user_id: str) -> None:
    """Serialise bet creation for one user until the transaction ends."""
    session.execute(
        text("select pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": f"bet-exec:{user_id}"}
    )


# ---------------------------------------------------------------------------
# ACCEPT BET
# ---------------------------------------------------------------------------


def _blocked_outcome(
    deps: ExecutionDeps,
    user_id: str,
    recommendation_id: str,
    body: AcceptRecommendationRequest,
    now: dt.datetime,
    code: str,
    reason: str,
    data: dict[str, Any] | None = None,
) -> BlockedOutcome:
    """Record why a bet was stopped (audit, and a notification for limit codes) and answer BLOCKED."""
    s = deps.session
    audit(
        s,
        user_id=user_id,
        actor=user_id,
        action="ACCEPT_BLOCKED",
        entity_type="recommendation",
        entity_id=recommendation_id,
        detail=reason,
        data={
            "code": code,
            "seenOdds": body.seen_odds,
            "seenStake": body.seen_stake.model_dump(by_alias=True),
            "idempotencyKey": body.idempotency_key,
            **(data or {}),
        },
        at=now,
    )
    if code in LIMIT_CODES:
        notify(
            s,
            user_id=user_id,
            kind="RISK_LIMIT",
            title="A bet was stopped by your safety limits",
            body=reason,
            link=f"/inbox/{recommendation_id}",
            at=now,
        )
    s.commit()
    return _blocked(code, reason)


def accept_recommendation(
    deps: ExecutionDeps, user_id: str, recommendation_id: str, body: AcceptRecommendationRequest
) -> AcceptOutcome:
    """Handle one authenticated ACCEPT BET click. See the module docstring for the rules."""
    session = deps.session
    now = deps.now()

    row = get_recommendation_row(session, user_id, recommendation_id)
    if row is None:
        raise not_found("tip")
    market_selection_id = row.market_selection_id
    row_status, row_mode, row_expires = row.status, row.mode, row.expires_at

    # 1. Same idempotency key seen before? Return that intent, never a second bet.
    existing = _intent_by_key(session, body.idempotency_key)
    if existing is not None:
        if existing.user_id != user_id or existing.recommendation_id != recommendation_id:
            raise conflict("IDEMPOTENCY_KEY_REUSED", KEY_REUSED_MESSAGE)
        return _submitted(session, existing)

    def stop(code: str, reason: str, data: dict[str, Any] | None = None) -> BlockedOutcome:
        return _blocked_outcome(deps, user_id, recommendation_id, body, now, code, reason, data)

    settings = get_settings(session, user_id)

    # 2. Real money is locked.
    if settings.money.mode == "LIVE" or row_mode == "LIVE":
        return stop("LIVE_DISABLED", LIVE_DISABLED_MESSAGE)

    # 3. Is the tip still open for a decision?
    if row_status == "REJECTED":
        return stop("ALREADY_DECIDED", ALREADY_DECIDED_MESSAGE)
    if row_status == "INVALIDATED":
        return stop("INVALIDATED", INVALIDATED_MESSAGE)
    blocking = _blocking_intent(session, recommendation_id)
    if blocking is not None:
        return _blocked_by_earlier(stop, blocking)
    if effective_status(row_status, row_expires, now) == "EXPIRED":
        return stop("EXPIRED", EXPIRED_MESSAGE)

    # 4. STOP BETTING beats everything else.
    if settings.money.global_stop:
        return stop("GLOBAL_STOP", STOP_MESSAGE)

    # 5. Re-fetch the price and market terms, compare with what the user saw.
    rec = get_recommendation(session, user_id, recommendation_id, now)
    current = deps.odds_source.current_quote(session, market_selection_id, now)
    rv = revalidate(
        RevalidateInput(
            recommendation=rec,
            current_quote=current.quote,
            current_market=current.market,
            current_player_id=current.player_id,
            settings=settings,
            now=iso(now),
            seen_odds=body.seen_odds,
        )
    )
    if isinstance(rv, RevalidationBlocked):
        return stop(rv.code, rv.reason, {"currentOdds": current.quote.odds if current.quote else None})
    if isinstance(rv, RevalidationNeedsReapproval):
        new_stake: Money | None = None
        wallet = paper_wallet(session, user_id)
        ws = latest_wallet_state(session, wallet.id) if wallet else None
        if rv.new_odds and ws is not None:
            try:
                new_stake = _stake_for(
                    settings, ws.balance, ws.available, ws.currency, rec, rv.new_odds
                ).stake
            except RangeError:
                return stop("CURRENCY_MISMATCH", _currency_message(ws.currency, settings.money.currency))
        audit(
            session,
            user_id=user_id,
            actor=user_id,
            action="ACCEPT_NEEDS_REAPPROVAL",
            entity_type="recommendation",
            entity_id=recommendation_id,
            detail=rv.reason,
            data={
                "code": rv.code,
                "seenOdds": body.seen_odds,
                "newOdds": rv.new_odds,
                "idempotencyKey": body.idempotency_key,
            },
            at=now,
        )
        notify(
            session,
            user_id=user_id,
            kind="ODDS_MOVED",
            title="Please check this tip again",
            body=f"{rv.reason} Nothing was placed.",
            link=f"/inbox/{recommendation_id}",
            at=now,
        )
        session.commit()
        return NeedsReapprovalOutcome(
            outcome="NEEDS_REAPPROVAL",
            reason=f"{rv.reason} Nothing was placed.",
            new_odds=rv.new_odds,
            new_stake=new_stake,
        )
    assert isinstance(rv, RevalidationOk)
    accepted_odds = rv.accepted_odds

    wallet = paper_wallet(session, user_id)
    if wallet is None:
        return stop("NO_ACCOUNT", "There is no practice wallet to place this paper bet from.")
    wallet_id = wallet.id

    provider_id = session.scalars(
        select(m.Market.bookmaker_provider_id)
        .join(m.MarketSelection, m.MarketSelection.market_id == m.Market.id)
        .where(m.MarketSelection.id == market_selection_id)
    ).first()
    if provider_id is None:
        return stop("MARKET_GONE", "This bet is no longer offered by the bookmaker.")

    # 6. Transaction 1: under the user lock, check stake, limits and STOP BETTING again, then
    #    store the intent and walk it to SUBMISSION_PENDING. Nothing has gone to the adapter yet.
    try:
        intent, adapter = _transaction_one(
            deps,
            user_id=user_id,
            body=body,
            rec=rec,
            rv=rv,
            wallet_id=wallet_id,
            provider_id=provider_id,
            market_selection_id=market_selection_id,
            accepted_odds=accepted_odds,
            now=now,
        )
    except _Stop as stopped:
        session.rollback()
        if isinstance(stopped.outcome, NeedsReapprovalOutcome):
            audit(
                session,
                user_id=user_id,
                actor=user_id,
                action="ACCEPT_NEEDS_REAPPROVAL",
                entity_type="recommendation",
                entity_id=recommendation_id,
                detail=stopped.outcome.reason,
                data={**stopped.audit_data, "idempotencyKey": body.idempotency_key},
                at=now,
            )
            session.commit()
            return stopped.outcome
        return stop(stopped.outcome.code, stopped.outcome.reason, stopped.audit_data)
    except _ReturnExisting as dup:
        session.rollback()
        return _submitted(
            session, session.scalars(select(m.BetIntent).where(m.BetIntent.id == dup.intent_id)).one()
        )
    except IntegrityError as err:
        session.rollback()
        again = _intent_by_key(session, body.idempotency_key)
        if again is not None and again.recommendation_id == recommendation_id and again.user_id == user_id:
            return _submitted(session, again)
        if "idempotency" in _constraint_name(err):
            raise conflict("IDEMPOTENCY_KEY_REUSED", KEY_REUSED_MESSAGE) from err
        return stop(
            "ALREADY_BET",
            "Another bet on this tip is already being placed. We never place the same bet twice.",
        )

    # 7. Submit through the adapter (paper now). Errors are treated as UNKNOWN: never retry blindly.
    result = _submit(adapter, intent)

    # 8. Transaction 2: record the answer.
    return _transaction_two(deps, user_id=user_id, rec=rec, intent=intent, adapter=adapter, result=result)


def _blocking_intent(session: Session, recommendation_id: str) -> m.BetIntent | None:
    """The intent that forbids a new ACCEPT BET on this tip, if any.

    Either its state blocks resubmission, or it is a closed intent with an unresolved late-accept
    conflict (``LATE_ACCEPT_CONFLICT``): the bookmaker may hold that bet, so never place another.
    """
    rows = session.scalars(
        select(m.BetIntent).where(m.BetIntent.recommendation_id == recommendation_id)
    ).all()
    blocking = next((i for i in rows if blocks_resubmission(cast(BetIntentState, i.state))), None)
    if blocking is not None or not rows:
        return blocking
    conflicted = set(
        session.scalars(
            select(m.AuditEvent.entity_id).where(
                m.AuditEvent.action == LATE_ACCEPT_CONFLICT,
                m.AuditEvent.entity_type == "bet_intent",
                m.AuditEvent.entity_id.in_([i.id for i in rows]),
            )
        )
    )
    return next((i for i in rows if i.id in conflicted), None)


def _still_checking(blocking: m.BetIntent) -> bool:
    """True when the blocking intent is not a known bet: unclear, pending, or a late-accept conflict."""
    return blocking.state in ("SUBMISSION_UNKNOWN", "SUBMISSION_PENDING") or not blocks_resubmission(
        cast(BetIntentState, blocking.state)
    )


def _blocked_by_earlier(stop: Callable[[str, str], BlockedOutcome], blocking: m.BetIntent) -> BlockedOutcome:
    if _still_checking(blocking):
        return stop(
            "CHECKING_EARLIER_BET",
            "We are still checking whether your earlier bet on this tip went through. "
            "No new bet is placed until we know.",
        )
    return stop("ALREADY_BET", "You already have a bet on this tip. We never place the same bet twice.")


def _constraint_name(err: IntegrityError) -> str:
    diag = getattr(err.orig, "diag", None)
    return str(getattr(diag, "constraint_name", "") or "")


def _transaction_one(
    deps: ExecutionDeps,
    *,
    user_id: str,
    body: AcceptRecommendationRequest,
    rec: Recommendation,
    rv: RevalidationOk,
    wallet_id: str,
    provider_id: str,
    market_selection_id: str,
    accepted_odds: str,
    now: dt.datetime,
) -> tuple[BetIntent, BookmakerAdapter]:
    s = deps.session
    recommendation_id = rec.id
    _lock_user(s, user_id)

    # Fresh settings under a shared row lock: STOP BETTING and LIVE are decided here, for good.
    fresh = get_settings(s, user_id, lock_shared=True)
    if fresh.money.mode == "LIVE":
        raise _Stop(_blocked("LIVE_DISABLED", LIVE_DISABLED_MESSAGE), {})
    if fresh.money.global_stop:
        raise _Stop(_blocked("GLOBAL_STOP", STOP_MESSAGE), {})

    # Another click (same key, or another key on the same tip) may have won the lock first.
    s.expire_all()
    same_key = _intent_by_key(s, body.idempotency_key)
    if same_key is not None:
        if same_key.user_id != user_id or same_key.recommendation_id != recommendation_id:
            raise ApiHttpError(409, "IDEMPOTENCY_KEY_REUSED", KEY_REUSED_MESSAGE)
        raise _ReturnExisting(same_key.id)
    earlier = _blocking_intent(s, recommendation_id)
    if earlier is not None:
        if _still_checking(earlier):
            raise _Stop(
                _blocked(
                    "CHECKING_EARLIER_BET",
                    "We are still checking whether your earlier bet on this tip went through. "
                    "No new bet is placed until we know.",
                ),
                {},
            )
        raise _Stop(
            _blocked("ALREADY_BET", "You already have a bet on this tip. We never place the same bet twice."),
            {},
        )

    # The tip itself is read again under the lock: DON'T BET (which takes the same lock), a change
    # of the facts or the clock may have decided it since the first check. One decision only.
    fresh_rec = get_recommendation_row(s, user_id, recommendation_id)
    if fresh_rec is None:
        raise _Stop(_blocked("MARKET_GONE", "This tip is no longer available."), {})
    if fresh_rec.status == "REJECTED":
        raise _Stop(_blocked("ALREADY_DECIDED", ALREADY_DECIDED_MESSAGE), {})
    if fresh_rec.status == "INVALIDATED":
        raise _Stop(_blocked("INVALIDATED", INVALIDATED_MESSAGE), {})
    if effective_status(fresh_rec.status, fresh_rec.expires_at, deps.now()) == "EXPIRED":
        raise _Stop(_blocked("EXPIRED", EXPIRED_MESSAGE), {})

    # Exact terms: the market terms are read once more under the lock and must equal the terms
    # the user approved (the same fields the terms hash covers). Anything else needs a new click.
    info = selection_infos(s, [market_selection_id]).get(market_selection_id)
    if info is None:
        raise _Stop(_blocked("MARKET_GONE", "This bet is no longer offered by the bookmaker."), {})
    approved = rec.market
    if (
        info.bookmaker != rec.quote.bookmaker
        or info.player_id != rec.player.id
        or info.market.type != approved.type
        or info.market.line != approved.line
        or info.market.selection != approved.selection
        or info.market.settlement_rules.strip() != approved.settlement_rules.strip()
    ):
        raise _Stop(
            NeedsReapprovalOutcome(
                outcome="NEEDS_REAPPROVAL",
                reason="The rules or details of this bet changed while you were deciding. "
                "Please check again. Nothing was placed.",
                new_odds=accepted_odds,
                new_stake=None,
            ),
            {"code": "TERMS_CHANGED"},
        )

    ws = latest_wallet_state(s, wallet_id) or recompute_wallet(s, wallet_id, now, "RECALCULATED")
    try:
        stake = _stake_for(fresh, ws.balance, ws.available, ws.currency, rec, accepted_odds)
    except RangeError:
        raise _Stop(
            _blocked("CURRENCY_MISMATCH", _currency_message(ws.currency, fresh.money.currency)), {}
        ) from None
    if stake.stake.currency != body.seen_stake.currency:
        raise _Stop(
            NeedsReapprovalOutcome(
                outcome="NEEDS_REAPPROVAL",
                reason=(
                    f"The stake is now in {stake.stake.currency}, not {body.seen_stake.currency}. "
                    "Please check again. Nothing was placed."
                ),
                new_odds=accepted_odds,
                new_stake=stake.stake,
            ),
            {"code": "STAKE_CURRENCY_CHANGED"},
        )
    if dec(stake.stake.amount) > dec(body.seen_stake.amount):
        raise _Stop(
            NeedsReapprovalOutcome(
                outcome="NEEDS_REAPPROVAL",
                reason=(
                    f"The stake would be {stake.stake.currency} {stake.stake.amount}, more than the "
                    f"{body.seen_stake.currency} {body.seen_stake.amount} you saw. "
                    "Please check again. Nothing was placed."
                ),
                new_odds=accepted_odds,
                new_stake=stake.stake,
            ),
            {"code": "STAKE_INCREASED", "newStake": stake.stake.model_dump(by_alias=True)},
        )

    # Limits, with the exposure and counts read under the lock.
    ctx = _risk_context(s, user_id, fresh, now)
    cur = fresh.money.currency
    risk = check_risk(
        RiskInput(
            settings=fresh,
            stake=stake.stake,
            # The same wallet balance the stake was sized from: the per-bet share cap is checked
            # again here, under the lock, whatever the stake method said.
            bankroll=Money(amount=ws.balance, currency=ws.currency),
            open_exposure=Money(amount=ctx.open_exposure, currency=cur),
            todays_loss=Money(amount=ctx.todays_loss, currency=cur),
            open_stakes_today=Money(amount=ctx.open_stakes_today, currency=cur),
            bets_today=ctx.bets_today,
            confidence=rec.confidence,
            # Same stored decision probability as the tip (blended when it was blended).
            expected_value=expected_value(rec.estimated_probability, accepted_odds),
            recommendation_created_at=rec.created_at_utc,
            now=iso(now),
            bookmaker=rec.quote.bookmaker,
            competition=rec.fixture.competition,
            market=rec.market.type,
            # Value gates, the same as when the tip was made: odds cap on the price the bet would
            # be placed at, odds band on the lower of the tip's price and that price (a better
            # price never moves the bet into a stricter band), edge over the fair price stored with
            # the tip, and the floor of the skill whose estimate the tip uses (the first strategy).
            odds=accepted_odds,
            band_odds=(rec.quote.odds if dec(rec.quote.odds) < dec(accepted_odds) else accepted_odds),
            estimated_probability=rec.estimated_probability,
            fair_probability=rec.margin_adjusted_probability,
            strategy_key=rec.strategies[0].key if rec.strategies else None,
        )
    )
    if not risk.ok:
        raise _Stop(
            _blocked(risk.code, risk.message),
            {
                "stake": stake.stake.model_dump(by_alias=True),
                "openExposure": ctx.open_exposure,
                "todaysLoss": ctx.todays_loss,
                "openStakesToday": ctx.open_stakes_today,
                "betsToday": ctx.bets_today,
                "bankroll": ws.balance,
            },
        )

    adapter = deps.adapters.for_mode(fresh.money.mode, rec.quote.bookmaker)
    if adapter is None or adapter.mode != fresh.money.mode or fresh.money.mode != "PAPER":
        raise _Stop(_blocked("LIVE_DISABLED", LIVE_DISABLED_MESSAGE), {})

    # Extra layer for a real bookmaker (never for the paper adapter): kill switch and trial caps.
    # It can only refuse. LIVE_DISABLED above stays in force whatever this says.
    if needs_provider_guard(adapter.key, adapter.mode):
        guard = provider_guard_check(
            s,
            user_id=user_id,
            provider_key=adapter.key,
            provider_id=provider_id,
            stake=stake.stake,
            time_zone=fresh.appearance.time_zone,
            now=now,
        )
        if isinstance(guard, ProviderGuardFail):
            raise _Stop(
                _blocked(guard.code, guard.message),
                {"provider": adapter.key, "stake": stake.stake.model_dump(by_alias=True)},
            )

    ret = potential_return(stake.stake, accepted_odds)
    intent_id = new_id()
    now_iso = iso(now)
    s.add(
        m.BetIntent(
            id=intent_id,
            user_id=user_id,
            recommendation_id=recommendation_id,
            idempotency_key=body.idempotency_key,
            mode=fresh.money.mode,
            state="CREATED",
            bookmaker_provider_id=provider_id,
            account_id=wallet_id,
            requested_odds=Decimal(accepted_odds),
            accepted_odds=None,
            stake=Decimal(stake.stake.amount),
            potential_return=Decimal(ret.amount),
            currency=stake.stake.currency,
            platform_reference=None,
            state_reason=None,
            created_at=now,
            updated_at=now,
        )
    )
    s.add(
        m.BetStatusEvent(
            id=new_id(),
            bet_intent_id=intent_id,
            seq=0,
            from_state=None,
            to_state="CREATED",
            reason=None,
            actor="system",
            at=now,
        )
    )
    s.flush()
    bi = BetIntent.model_validate(
        {
            "id": intent_id,
            "recommendationId": recommendation_id,
            "idempotencyKey": body.idempotency_key,
            "mode": fresh.money.mode,
            "state": "CREATED",
            "bookmaker": rec.quote.bookmaker,
            "requestedOdds": accepted_odds,
            "acceptedOdds": None,
            "stake": stake.stake.model_dump(by_alias=True),
            "potentialReturn": ret.model_dump(by_alias=True),
            "platformReference": None,
            "result": None,
            "payout": None,
            "stateReason": None,
            "createdAtUtc": now_iso,
            "updatedAtUtc": now_iso,
            "history": [initial_history_entry(now_iso).model_dump(by_alias=True)],
        }
    )
    bi = persist_transition(
        s, bi, "AWAITING_USER", "Waiting for your decision.", "system", now, user_id=user_id
    )
    bi = persist_transition(
        s,
        bi,
        "ACCEPTED_BY_USER",
        f"You clicked ACCEPT BET at odds {body.seen_odds}.",
        user_id,
        now,
        user_id=user_id,
    )
    bi = persist_transition(
        s,
        bi,
        "REVALIDATING",
        "Checking the price, the bet rules and your limits again.",
        "system",
        now,
        user_id=user_id,
    )
    notes = " ".join([*rv.notes, stake.explanation])
    bi = persist_transition(
        s,
        bi,
        "SUBMISSION_PENDING",
        f"All checks passed. {notes}",
        "system",
        now,
        user_id=user_id,
        data={"termsHash": _terms_hash(rec, accepted_odds, stake.stake)},
    )

    decision_values = {
        "id": new_id(),
        "recommendation_id": recommendation_id,
        "user_id": user_id,
        "decision": "ACCEPT",
        "reason": None,
        "note": None,
        "seen_odds": Decimal(body.seen_odds),
        "decided_at": now,
    }
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    stmt = pg_insert(m.RecommendationDecision).values(**decision_values)
    s.execute(
        stmt.on_conflict_do_update(
            constraint="recommendation_decisions_recommendation_uq",
            set_={"decision": "ACCEPT", "seen_odds": Decimal(body.seen_odds), "decided_at": now},
        )
    )
    audit(
        s,
        user_id=user_id,
        actor=user_id,
        action="BET_INTENT_CREATED",
        entity_type="bet_intent",
        entity_id=intent_id,
        detail=(
            f'ACCEPT BET on "{rec.market.label}" for {rec.player.name}: '
            f"{stake.stake.currency} {stake.stake.amount} at {accepted_odds} ({bi.mode})."
        ),
        data={
            "recommendationId": recommendation_id,
            "idempotencyKey": body.idempotency_key,
            "seenOdds": body.seen_odds,
            "seenStake": body.seen_stake.model_dump(by_alias=True),
            "acceptedOdds": accepted_odds,
            "oddsChange": rv.odds_change,
            "stake": stake.stake.model_dump(by_alias=True),
            "stakeMethod": stake.method,
            "cappedBy": stake.capped_by,
            "bookmaker": rec.quote.bookmaker,
            "termsHash": _terms_hash(rec, accepted_odds, stake.stake),
        },
        at=now,
    )
    recompute_wallet(s, wallet_id, now, "BET_PENDING")
    s.commit()  # releases the locks: the intent is now durable, before any adapter call
    return bi, adapter


class _ReturnExisting(Exception):
    """Internal: the same idempotency key was stored by a concurrent request."""

    def __init__(self, intent_id: str) -> None:
        super().__init__(intent_id)
        self.intent_id = intent_id


def _submit(adapter: BookmakerAdapter, intent: BetIntent) -> SubmitResult:
    """Call the adapter once. Any problem is an UNKNOWN answer, never a retry."""
    try:
        result = adapter.submit(intent)
    except Exception as err:
        return SubmitUnknown(
            reason="The bookmaker did not answer clearly.", raw={"error": type(err).__name__}
        )
    return _sane(result, intent)


def _sane(result: object, intent: BetIntent) -> SubmitResult:
    """An answer that cannot be trusted is treated as unclear (the bet MAY exist)."""
    unclear = SubmitUnknown(
        reason="The bookmaker's answer did not make sense.", raw={"answer": "not understood"}
    )
    if isinstance(result, SubmitRejected | SubmitUnknown):
        return result
    if not isinstance(result, SubmitAccepted):
        return unclear
    try:
        odds, stake = dec(result.accepted_odds), dec(result.accepted_stake)
    except (ValueError, TypeError):
        return unclear
    if odds <= 1 or stake <= 0 or stake > dec(intent.stake.amount) or not result.platform_reference:
        return unclear
    return result


#: Final states that say "no bet". A late SubmitAccepted against one of them is a conflict.
LATE_ACCEPT_CONFLICT_STATES: frozenset[str] = frozenset({"FAILED", "BOOKMAKER_REJECTED"})

#: Audit action for that conflict. Its presence blocks a new ACCEPT BET on the same tip.
LATE_ACCEPT_CONFLICT = "BET_LATE_ACCEPT_CONFLICT"


def _record_late_accept_conflict(
    s: Session,
    user_id: str,
    rec: Recommendation,
    bi: BetIntent,
    state: str,
    actor: str,
    at: dt.datetime,
) -> None:
    """The bookmaker said it TOOK the bet after reconciliation had closed the intent as "no bet".

    The final state cannot change (the core transition table has no way out of FAILED or
    BOOKMAKER_REJECTED), so this is escalated instead of being dropped quietly: an audit event a person
    must review, an error log line for the alarm (no ids, keys or amounts), a notification to the user,
    and the tip stays blocked for a new ACCEPT BET (see ``_blocking_intent``), so the bookmaker can never
    end up holding two bets for it. A person reconciles the bet with the bookmaker by hand
    (docs/OPERATIONS.md section 2.3).
    """
    audit(
        s,
        user_id=user_id,
        actor=actor,
        action=LATE_ACCEPT_CONFLICT,
        entity_type="bet_intent",
        entity_id=bi.id,
        detail=(
            "The bookmaker accepted the bet after reconciliation had recorded that no bet was placed. "
            "The recorded state stays. A person must check this bet with the bookmaker."
        ),
        data={"state": state, "answer": "SubmitAccepted"},
        at=at,
    )
    log.error("a bookmaker accepted a bet after reconciliation closed it as no bet: manual review needed")
    notify(
        s,
        user_id=user_id,
        kind="BET_FAILED",
        title="Please check this bet",
        body=(
            f"{rec.player.name}: {rec.market.label}. The bookmaker answered late that it took this bet, "
            "after we had recorded it as not placed. We are checking it by hand. "
            "No new bet can be placed on this tip."
        ),
        link=f"/bets/{bi.id}",
        at=at,
    )


def _transaction_two(
    deps: ExecutionDeps,
    *,
    user_id: str,
    rec: Recommendation,
    intent: BetIntent,
    adapter: BookmakerAdapter,
    result: SubmitResult,
) -> AcceptOutcome:
    s = deps.session
    after = deps.now()
    # Serialise with scheduled reconciliation (same per-user lock) and read the state again. The job
    # only touches an intent after PENDING_STALE_AFTER, far longer than any submit can take (the API
    # Lambda times out at 29 seconds), so this guard is a second line of defence, not the main one.
    _lock_user(s, user_id)
    s.expire_all()
    current = s.scalars(select(m.BetIntent).where(m.BetIntent.id == intent.id)).one()
    bi = intent
    if current.state != "SUBMISSION_PENDING":
        bi = assemble_intents(s, [current])[0]
        if current.state != "SUBMISSION_UNKNOWN" or not isinstance(result, (SubmitAccepted, SubmitRejected)):
            # Reconciliation already decided. Keep its decision and record the late answer for review.
            if isinstance(result, SubmitAccepted) and current.state in LATE_ACCEPT_CONFLICT_STATES:
                _record_late_accept_conflict(s, user_id, rec, bi, current.state, adapter.key, after)
            else:
                audit(
                    s,
                    user_id=user_id,
                    actor=adapter.key,
                    action="BET_LATE_ANSWER",
                    entity_type="bet_intent",
                    entity_id=bi.id,
                    detail=(
                        "The bookmaker answered after reconciliation had started. The recorded state stays."
                    ),
                    data={"state": current.state, "answer": type(result).__name__},
                    at=after,
                )
            s.commit()
            return _submitted(s, current)
    if isinstance(result, SubmitAccepted):
        accepted_stake = Money(amount=fmt_money(dec(result.accepted_stake)), currency=bi.stake.currency)
        accepted_return = potential_return(accepted_stake, result.accepted_odds)
        bi = bi.model_copy(
            update={"accepted_odds": result.accepted_odds, "platform_reference": result.platform_reference}
        )
        reason = (
            f"Paper bet placed at odds {result.accepted_odds}. Reference {result.platform_reference}. "
            "No real money was used."
            if bi.mode == "PAPER"
            else f"Bet accepted by {bi.bookmaker} at odds {result.accepted_odds}. "
            f"Reference {result.platform_reference}."
        )
        bi = persist_transition(
            s,
            bi,
            "BOOKMAKER_ACCEPTED",
            reason,
            adapter.key,
            after,
            user_id=user_id,
            data={"response": result.raw, "status": "ACCEPTED"},
        )
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.id == bi.id)
            .values(stake=Decimal(accepted_stake.amount), potential_return=Decimal(accepted_return.amount))
        )
        s.add(
            m.Bet(
                id=new_id(),
                bet_intent_id=bi.id,
                account_id=_account_of(s, bi.id),
                mode=bi.mode,
                platform_reference=result.platform_reference,
                accepted_odds=Decimal(result.accepted_odds),
                stake=Decimal(accepted_stake.amount),
                potential_return=Decimal(accepted_return.amount),
                currency=accepted_stake.currency,
                status="OPEN",
                placed_at=after,
                raw_response=result.raw,
            )
        )
        s.execute(
            update(m.Recommendation)
            .where(m.Recommendation.id == rec.id)
            .values(status="ACCEPTED", updated_at=after)
        )
        notify(
            s,
            user_id=user_id,
            kind="BET_ACCEPTED",
            title="Paper bet placed" if bi.mode == "PAPER" else "Bet accepted",
            body=(
                f"{rec.player.name}: {rec.market.label}. Stake {accepted_stake.currency} "
                f"{accepted_stake.amount} at odds {result.accepted_odds}."
                + (" Practice only, no real money." if bi.mode == "PAPER" else "")
            ),
            link=f"/bets/{bi.id}",
            at=after,
        )
    elif isinstance(result, SubmitRejected):
        bi = persist_transition(
            s,
            bi,
            "BOOKMAKER_REJECTED",
            f"The bookmaker said no: {result.reason}",
            adapter.key,
            after,
            user_id=user_id,
            data={"response": result.raw, "status": "REJECTED"},
        )
        notify(
            s,
            user_id=user_id,
            kind="BET_REJECTED",
            title="The bet was not accepted",
            body=f"{rec.player.name}: {rec.market.label}. {result.reason}",
            link=f"/bets/{bi.id}",
            at=after,
        )
    else:
        bi = persist_transition(
            s,
            bi,
            "SUBMISSION_UNKNOWN",
            f"{result.reason} We will check whether the bet exists before allowing another one.",
            adapter.key,
            after,
            user_id=user_id,
            data={"response": result.raw, "status": "UNKNOWN"},
        )
        notify(
            s,
            user_id=user_id,
            kind="BET_FAILED",
            title="We are not sure the bet went through",
            body=(
                f"{rec.player.name}: {rec.market.label}. We are checking with the bookmaker. "
                "No new bet will be placed on this tip until we know."
            ),
            link=f"/bets/{bi.id}",
            at=after,
        )
    recompute_wallet(s, _account_of(s, bi.id), after, f"BET_{bi.state}")
    s.commit()
    row = s.scalars(select(m.BetIntent).where(m.BetIntent.id == bi.id)).one()
    return _submitted(s, row)


def _account_of(session: Session, intent_id: str) -> str:
    return str(session.scalars(select(m.BetIntent.account_id).where(m.BetIntent.id == intent_id)).one())


# ---------------------------------------------------------------------------
# DON'T BET
# ---------------------------------------------------------------------------


def reject_recommendation(
    deps: ExecutionDeps, user_id: str, recommendation_id: str, body: RejectRecommendationRequest
) -> Recommendation:
    """DON'T BET: records the decision. Never creates a bet intent and never counts in P&L."""
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    s = deps.session
    now = deps.now()
    row = get_recommendation_row(s, user_id, recommendation_id)
    if row is None:
        raise not_found("tip")
    if row.status == "REJECTED":
        return get_recommendation(s, user_id, recommendation_id, now)
    # Same per-user lock as ACCEPT BET: either the bet is created first (and we see it below) or
    # this decision is stored first (and ACCEPT BET sees it under its lock).
    _lock_user(s, user_id)
    s.expire_all()
    row = get_recommendation_row(s, user_id, recommendation_id)
    if row is None:
        s.rollback()
        raise not_found("tip")
    if row.status == "REJECTED":
        s.rollback()
        return get_recommendation(s, user_id, recommendation_id, now)
    status_before = effective_status(row.status, row.expires_at, now)
    if row.status == "ACCEPTED" or _blocking_intent(s, recommendation_id) is not None:
        s.rollback()  # release the lock
        raise conflict(
            "ALREADY_BET",
            "You already accepted this tip and a bet exists, so it cannot be changed to DON'T BET.",
        )
    stmt = pg_insert(m.RecommendationDecision).values(
        id=new_id(),
        recommendation_id=recommendation_id,
        user_id=user_id,
        decision="REJECT",
        reason=body.reason,
        note=body.note,
        seen_odds=None,
        decided_at=now,
    )
    s.execute(
        stmt.on_conflict_do_update(
            constraint="recommendation_decisions_recommendation_uq",
            set_={"decision": "REJECT", "reason": body.reason, "note": body.note, "decided_at": now},
        )
    )
    s.execute(
        update(m.Recommendation)
        .where(m.Recommendation.id == recommendation_id)
        .values(status="REJECTED", updated_at=now)
    )
    audit(
        s,
        user_id=user_id,
        actor=user_id,
        action="RECOMMENDATION_REJECTED",
        entity_type="recommendation",
        entity_id=recommendation_id,
        detail=f"You chose DON'T BET{f' ({body.reason})' if body.reason else ''}. No bet was placed.",
        data={"reason": body.reason, "note": body.note, "statusBefore": status_before},
        at=now,
    )
    s.commit()
    return get_recommendation(s, user_id, recommendation_id, now)


# ---------------------------------------------------------------------------
# Reconciliation: the only thing allowed after an unclear answer
# ---------------------------------------------------------------------------


def reconcile_intent(deps: ExecutionDeps, intent_id: str) -> BetIntent:
    """Resolve an intent stuck in SUBMISSION_PENDING (stale) or SUBMISSION_UNKNOWN.

    Only a STATUS QUERY is sent, never a second submit. The bookmaker's answer decides:
    ACCEPTED becomes BOOKMAKER_ACCEPTED (and the bet row is created), REJECTED becomes
    BOOKMAKER_REJECTED, NOT_FOUND becomes FAILED (the bookmaker confirms there is no such bet).
    An unclear answer leaves the intent as it is, and resubmission stays blocked.
    """
    s = deps.session
    now = deps.now()
    found = s.scalars(select(m.BetIntent).where(m.BetIntent.id == intent_id)).first()
    if found is None:
        raise not_found("bet")
    user_id = found.user_id
    # The same per-user lock as ACCEPT BET and DON'T BET: two reconciliation runs (or a run and a
    # late submit answer) can never both act on one intent. Read the state again under the lock.
    _lock_user(s, user_id)
    s.expire_all()
    row = s.scalars(select(m.BetIntent).where(m.BetIntent.id == intent_id)).one()
    intent = assemble_intents(s, [row])[0]
    if intent.state not in ("SUBMISSION_PENDING", "SUBMISSION_UNKNOWN"):
        s.commit()  # nothing written: ends the transaction and releases the lock
        return intent
    was_pending = row.state == "SUBMISSION_PENDING"
    if was_pending:
        if utc(now) - utc(row.updated_at) < PENDING_STALE_AFTER:
            s.commit()  # nothing written: an answer may still be on its way
            return intent
        intent = persist_transition(
            s,
            intent,
            "SUBMISSION_UNKNOWN",
            "No answer from the bookmaker was recorded. We will check whether the bet exists.",
            "reconciliation",
            now,
            user_id=user_id,
        )
    adapter = deps.adapters.for_mode(intent.mode, intent.bookmaker)
    if adapter is None or adapter.capabilities.get("STATUS_RECONCILIATION") != "SUPPORTED":
        intent = _mark_checked(s, intent, now)
        s.commit()
        return intent
    try:
        status: StatusResult = adapter.get_status(intent.idempotency_key)
    except Exception:
        status = StatusResult(status="UNKNOWN")
    if status.status == "ACCEPTED" and status.accepted_odds and status.platform_reference:
        stake = Money(amount=status.accepted_stake or intent.stake.amount, currency=intent.stake.currency)
        ret = potential_return(stake, status.accepted_odds)
        intent = intent.model_copy(
            update={"accepted_odds": status.accepted_odds, "platform_reference": status.platform_reference}
        )
        intent = persist_transition(
            s,
            intent,
            "BOOKMAKER_ACCEPTED",
            f"The bookmaker confirmed the bet. Reference {status.platform_reference}.",
            adapter.key,
            now,
            user_id=user_id,
            data={"reconciled": True},
        )
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.id == intent.id)
            .values(stake=Decimal(stake.amount), potential_return=Decimal(ret.amount))
        )
        s.add(
            m.Bet(
                id=new_id(),
                bet_intent_id=intent.id,
                account_id=row.account_id,
                mode=intent.mode,
                platform_reference=status.platform_reference,
                accepted_odds=Decimal(status.accepted_odds),
                stake=Decimal(stake.amount),
                potential_return=Decimal(ret.amount),
                currency=stake.currency,
                status="OPEN",
                placed_at=now,
                raw_response={"reconciled": True},
            )
        )
        s.execute(
            update(m.Recommendation)
            .where(m.Recommendation.id == intent.recommendation_id)
            .values(status="ACCEPTED", updated_at=now)
        )
    elif status.status == "REJECTED":
        intent = persist_transition(
            s,
            intent,
            "BOOKMAKER_REJECTED",
            f"The bookmaker confirmed it did not take the bet. {status.reason or ''}".strip(),
            adapter.key,
            now,
            user_id=user_id,
            data={"reconciled": True},
        )
    elif status.status == "NOT_FOUND":
        intent = persist_transition(
            s,
            intent,
            "FAILED",
            "The bookmaker confirmed there is no such bet. Nothing was placed.",
            adapter.key,
            now,
            user_id=user_id,
            data={"reconciled": True},
        )
    else:
        # Still unclear: nothing changes and resubmission stays blocked.
        intent = _mark_checked(s, intent, now)
        if was_pending:
            recompute_wallet(s, row.account_id, now, f"RECONCILED_{intent.state}")
        s.commit()
        return intent
    recompute_wallet(s, row.account_id, now, f"RECONCILED_{intent.state}")
    s.commit()
    return intent


def _mark_checked(s: Session, intent: BetIntent, now: dt.datetime) -> BetIntent:
    """Record that an intent which stays SUBMISSION_UNKNOWN was just checked (``updated_at``).

    ``reconcile_unresolved`` takes the least recently touched intents first, so this moves an intent
    that cannot be resolved yet to the back of the queue. Without it, a batch full of permanently
    unclear intents would be checked on every run and newer intents would never be looked at.
    """
    s.execute(update(m.BetIntent).where(m.BetIntent.id == intent.id).values(updated_at=now))
    return intent.model_copy(update={"updated_at_utc": iso(now)})


class SubmitForbiddenError(RuntimeError):
    """Raised if anything tries to submit through a status-only adapter (the scheduled job)."""


#: Why the job does not trust a NOT_FOUND from an adapter that has not declared it definitive.
NOT_FOUND_NOT_PROOF = "The bookmaker found no bet, but this answer is not proof that none was placed."


class _StatusOnlyAdapter:
    """Wraps an adapter so only status queries pass. ``submit`` raises and never reaches the inner adapter.

    A NOT_FOUND answer is passed on only when the inner adapter declares ``not_found_is_definitive = True``
    (its "no such bet" is proof). Otherwise it becomes UNKNOWN: the intent stays SUBMISSION_UNKNOWN and
    keeps blocking resubmission. The paper adapter does not declare it, because it keeps its simulated
    bets in the memory of one process and the job runs in another, so it cannot know.
    """

    def __init__(self, inner: BookmakerAdapter) -> None:
        self._inner = inner
        self.key = inner.key
        self.mode = inner.mode
        self.capabilities = dict(inner.capabilities)
        self._trust_not_found = getattr(inner, "not_found_is_definitive", False) is True

    def submit(self, intent: BetIntent) -> SubmitResult:
        raise SubmitForbiddenError("Reconciliation may only ask for a status. It never submits a bet.")

    def get_status(self, client_reference: str) -> StatusResult:
        status = self._inner.get_status(client_reference)
        if status.status == "NOT_FOUND" and not self._trust_not_found:
            return StatusResult(status="UNKNOWN", reason=NOT_FOUND_NOT_PROOF)
        return status


class StatusOnlyRegistry(AdapterRegistry):
    """The registry the scheduled job uses: same lookups as ``inner``, but every adapter is status only."""

    def __init__(self, inner: AdapterRegistry) -> None:
        super().__init__()
        self._inner = inner

    def for_mode(self, mode: ExecutionMode, bookmaker: str) -> BookmakerAdapter | None:
        adapter = self._inner.for_mode(mode, bookmaker)
        return None if adapter is None else _StatusOnlyAdapter(adapter)

    def for_read(self, bookmaker: str, capability: Capability) -> None:
        return None  # the job never needs read-only bookmaker access


def reconcile_job_deps(
    session: Session,
    now: Callable[[], dt.datetime],
    adapters: AdapterRegistry | None = None,
) -> ExecutionDeps:
    """Dependencies for the scheduled reconciliation job.

    The default registry holds only the paper adapter (no read-only bookmaker access, so no secrets are
    needed) and is wrapped in :class:`StatusOnlyRegistry`, so the job cannot submit even by mistake.
    The odds source is never used by reconciliation; the DEMO one is passed to fill the slot.
    """
    from betai.adapters.paper import PaperAdapter
    from betai.services.oddssource import DemoOddsSource

    inner = adapters if adapters is not None else AdapterRegistry(PaperAdapter())
    return ExecutionDeps(
        session=session, odds_source=DemoOddsSource(), adapters=StatusOnlyRegistry(inner), now=now
    )


#: Final states a reconciliation run can reach.
RESOLVED_STATES: frozenset[str] = frozenset({"BOOKMAKER_ACCEPTED", "BOOKMAKER_REJECTED", "FAILED"})


@dataclass
class ReconcileSummary:
    """Counts from one reconciliation run. Only numbers: no ids, keys, references or amounts."""

    looked_at: int = 0
    accepted: int = 0
    rejected: int = 0
    failed: int = 0
    still_unknown: int = 0
    waiting: int = 0
    already_resolved: int = 0
    errors: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "lookedAt": self.looked_at,
            "accepted": self.accepted,
            "rejected": self.rejected,
            "failed": self.failed,
            "stillUnknown": self.still_unknown,
            "waiting": self.waiting,
            "alreadyResolved": self.already_resolved,
            "errors": self.errors,
        }


def reconcile_unresolved(deps: ExecutionDeps, *, limit: int | None = None) -> ReconcileSummary:
    """Reconcile every unresolved intent (the scheduled job). Only status queries, never a submit.

    Oldest first, at most ``limit`` intents. One intent that fails does not stop the others: its
    transaction is rolled back, it stays as it was (resubmission stays blocked) and it is counted
    in ``errors``. Safe to run twice at the same time: ``reconcile_intent`` takes the per-user lock
    and reads the state again, so the second run sees the first run's answer.
    """
    stmt = (
        select(m.BetIntent.id)
        .where(m.BetIntent.state.in_(["SUBMISSION_PENDING", "SUBMISSION_UNKNOWN"]))
        .order_by(m.BetIntent.updated_at, m.BetIntent.id)
    )
    if limit is not None:
        stmt = stmt.limit(limit)
    ids = list(deps.session.scalars(stmt))
    deps.session.commit()  # end the read before taking any per-user lock
    summary = ReconcileSummary(looked_at=len(ids))
    for i in ids:
        try:
            state = reconcile_intent(deps, i).state
        except Exception as err:  # one bad intent must not block the rest
            deps.session.rollback()
            summary.errors += 1
            log.warning("reconciliation failed for one intent: %s", type(err).__name__)
            continue
        if state == "BOOKMAKER_ACCEPTED":
            summary.accepted += 1
        elif state == "BOOKMAKER_REJECTED":
            summary.rejected += 1
        elif state == "FAILED":
            summary.failed += 1
        elif state == "SUBMISSION_UNKNOWN":
            summary.still_unknown += 1
        elif state == "SUBMISSION_PENDING":
            summary.waiting += 1
        else:
            summary.already_resolved += 1  # moved on since the read (for example settled)
    return summary


@dataclass(frozen=True)
class UnknownIntentsSnapshot:
    """Bet intents still SUBMISSION_UNKNOWN: how many, and how old the oldest is (whole minutes).

    Only numbers: no ids, keys, users, references or amounts. Feeds the stuck bet alarm.
    """

    count: int
    oldest_minutes: int


def unknown_intents_snapshot(session: Session, now: dt.datetime) -> UnknownIntentsSnapshot:
    """Count every SUBMISSION_UNKNOWN intent (all of them, not only one batch) and the oldest age.

    Read only: it never changes an intent and never talks to an adapter. The age runs from
    ``created_at`` (when the bet was asked for), because ``updated_at`` moves each time the
    reconciliation job checks the intent again. Rounded down to whole minutes, never negative.
    """
    count, oldest = session.execute(
        select(func.count(), func.min(m.BetIntent.created_at)).where(
            m.BetIntent.state == "SUBMISSION_UNKNOWN"
        )
    ).one()
    if not count or oldest is None:
        return UnknownIntentsSnapshot(count=0, oldest_minutes=0)
    seconds = (now - oldest).total_seconds()
    return UnknownIntentsSnapshot(count=int(count), oldest_minutes=max(0, int(seconds // 60)))


def count_intents(session: Session, recommendation_id: str) -> int:
    """Number of bet intents stored for a recommendation (used by tests and reports)."""
    return int(
        session.scalars(
            select(func.count())
            .select_from(m.BetIntent)
            .where(m.BetIntent.recommendation_id == recommendation_id)
        ).one()
    )
