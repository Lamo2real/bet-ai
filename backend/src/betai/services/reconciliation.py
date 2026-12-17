"""Reconciliation: settle bet intents whose submit answer was unclear or never recorded.

Only a STATUS QUERY is ever sent, never a second submit (no blind retries). The query itself and
the bet row for an accepted bet go through ``betai.services.execution`` (``query_status`` and
``record_accepted_bet``), which stays the only module that calls a bookmaker adapter or creates a
bet. This module decides which intents to look at and what each answer means for the intent.

Used by the scheduled job (``betai.services.reconcile_job``) with a status-only registry
(``execution.reconcile_job_deps``), so it cannot submit even by mistake.
"""

from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from betai.api.errors import not_found
from betai.core.schemas import BetIntent, Money
from betai.db import models as m
from betai.services.bets import assemble_intents, recompute_wallet
from betai.services.execution import (
    NEVER_SENT_MESSAGE,
    PENDING_STALE_AFTER,
    ExecutionDeps,
    fail_unsent,
    lock_user,
    persist_transition,
    query_status,
    record_accepted_bet,
    take_claim,
)
from betai.util import iso, utc

log = logging.getLogger("betai.execution")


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
    lock_user(s, user_id)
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
        if take_claim(s, intent_id, now):
            # No claim: no adapter was ever asked to place it (a queue message that never arrived or
            # never ran). Taking the claim now means none ever will, so "nothing placed" is a fact.
            failed = fail_unsent(
                s,
                user_id=user_id,
                intent=intent,
                account_id=row.account_id,
                code="NEVER_SENT",
                reason=NEVER_SENT_MESSAGE,
                actor="reconciliation",
                now=now,
            )
            s.commit()
            return failed
        intent = persist_transition(
            s,
            intent,
            "SUBMISSION_UNKNOWN",
            "No answer from the bookmaker was recorded. We will check whether the bet exists.",
            "reconciliation",
            now,
            user_id=user_id,
        )
    answer = query_status(deps, intent)
    if answer is None:
        intent = _mark_checked(s, intent, now)
        s.commit()
        return intent
    status, adapter_key = answer.status, answer.adapter_key
    if status.status == "ACCEPTED" and status.accepted_odds and status.platform_reference:
        stake = Money(amount=status.accepted_stake or intent.stake.amount, currency=intent.stake.currency)
        intent = intent.model_copy(
            update={"accepted_odds": status.accepted_odds, "platform_reference": status.platform_reference}
        )
        intent = persist_transition(
            s,
            intent,
            "BOOKMAKER_ACCEPTED",
            f"The bookmaker confirmed the bet. Reference {status.platform_reference}.",
            adapter_key,
            now,
            user_id=user_id,
            data={"reconciled": True},
        )
        record_accepted_bet(
            s,
            intent,
            account_id=row.account_id,
            platform_reference=status.platform_reference,
            accepted_odds=status.accepted_odds,
            stake=stake,
            placed_at=now,
            raw={"reconciled": True},
        )
    elif status.status == "REJECTED":
        intent = persist_transition(
            s,
            intent,
            "BOOKMAKER_REJECTED",
            f"The bookmaker confirmed it did not take the bet. {status.reason or ''}".strip(),
            adapter_key,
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
            adapter_key,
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
