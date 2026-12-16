"""AWS Lambda entry point: ``betai.services.reconcile_job.handler``. One reconciliation run.

EventBridge Scheduler invokes it directly (never through API Gateway) with ``{"job": "reconcile"}``.
It looks at every bet intent stuck in SUBMISSION_PENDING (older than ``PENDING_STALE_AFTER``) or
SUBMISSION_UNKNOWN and asks the bookmaker adapter for the bet's STATUS. It never submits a bet and
never retries a submit: the adapters it gets are wrapped in ``StatusOnlyRegistry``, and
``betai.services.reconciliation.reconcile_intent`` asks them for a status through
``betai.services.execution.query_status``, the only status call site.

* Idempotent: a resolved intent is skipped, and an unclear answer leaves the intent as it was
  (resubmission stays blocked).
* Safe under concurrent runs: every intent is handled under the same per-user advisory lock as
  ACCEPT BET and DON'T BET, and its state is read again under that lock.
* Logs and returns counts only. No user ids, idempotency keys, references or amounts. A warning for
  a read that failed carries the error type and its code frames (never the error text, which may
  hold values), so a person can see why.
* Only the paper adapter exists, so LIVE intents (there are none) would be left untouched.
* NOT_FOUND is trusted only from an adapter that declares ``not_found_is_definitive = True``. Any other
  NOT_FOUND counts as unclear. The paper adapter keeps its simulated bets in the memory of the process
  that placed them, so in this process it always answers NOT_FOUND, which proves nothing: a stuck
  paper intent stays SUBMISSION_UNKNOWN (still blocking) and is resolved by hand (docs/OPERATIONS.md).
* An intent that stays unclear is marked as checked (``updated_at``), so it moves to the back of the
  queue and a full batch of unclear intents can never starve newer ones.
* After every run (also a run with per intent errors, and a run that raised) it reads the unclear
  intents again in a fresh session and logs one ``stuck bet check`` line with two numbers as
  structured fields: ``unknownIntents`` (intents still SUBMISSION_UNKNOWN, all of them, not only this
  batch) and ``oldestUnknownMinutes`` (age of the oldest one, 0 when there is none). Lambda writes
  ``extra`` fields as top-level JSON keys (``log_format = "JSON"``), and a CloudWatch metric filter in
  the Terraform monitoring module turns them into metrics and alarms when a bet stays unclear too
  long. No AWS API call, no ids, users or amounts. See docs/OPERATIONS.md for what to do when it fires.
  If that read fails too (database unreachable), no line is written rather than a made up 0, and the
  alarm keeps its last state because Terraform treats missing data as ``missing``. A Lambda timeout
  also writes no line and is handled the same way.

Environment variables:

* ``RECONCILE_BATCH_LIMIT`` (default 200): at most this many intents per run, oldest first.
* Database: ``DATABASE_URL`` or ``DB_HOST DB_NAME DB_USER DB_REGION`` (see ``betai.db.session``).
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from typing import TYPE_CHECKING, Any

from sqlalchemy.orm import Session

from betai.services.execution import log_failure, reconcile_job_deps
from betai.services.reconciliation import (
    UnknownIntentsSnapshot,
    reconcile_unresolved,
    unknown_intents_snapshot,
)
from betai.util import system_clock

if TYPE_CHECKING:  # type only: the job never touches an adapter outside ``reconcile_job_deps``
    from betai.adapters import AdapterRegistry

log = logging.getLogger("betai.reconcile")

SessionScope = Callable[[], AbstractContextManager[Session]]

DEFAULT_BATCH_LIMIT = 200

#: Value of the ``betaiMetric`` field the CloudWatch metric filter matches on (Terraform monitoring).
STUCK_BETS_METRIC = "stuck_bets"


class ReconcileRunError(RuntimeError):
    """Some intents could not be checked. Raised after the run so the Lambda errors alarm fires."""

    def __init__(self, errors: int) -> None:
        super().__init__(f"{errors} bet intent(s) could not be reconciled in this run.")
        self.errors = errors


class StuckBetCheckError(RuntimeError):
    """The unclear bets could not be counted after the run, so no ``stuck bet check`` line was written."""

    def __init__(self) -> None:
        super().__init__("Unclear bets could not be counted after the reconciliation run.")


def batch_limit(env: Mapping[str, str]) -> int:
    raw = env.get("RECONCILE_BATCH_LIMIT", "")
    try:
        value = int(raw) if raw else DEFAULT_BATCH_LIMIT
    except ValueError:
        return DEFAULT_BATCH_LIMIT
    return value if value > 0 else DEFAULT_BATCH_LIMIT


def run_once(
    session: Session,
    *,
    now: Callable[[], dt.datetime] = system_clock,
    adapters: AdapterRegistry | None = None,
    limit: int = DEFAULT_BATCH_LIMIT,
) -> dict[str, int]:
    """One run on an open session. ``adapters`` is injectable for tests."""
    deps = reconcile_job_deps(session, now, adapters)
    return reconcile_unresolved(deps, limit=limit).as_dict()


def log_stuck_bets(snapshot: UnknownIntentsSnapshot) -> None:
    """One structured line per run: the metric filter reads ``unknownIntents`` and ``oldestUnknownMinutes``.

    Logged on every run that can count the intents, also when nothing is stuck, so the alarm goes
    back to OK by itself once the bet is resolved.
    Carries only the two counts: never an intent id, idempotency key, user id, reference or stake.
    """
    log.info(
        "stuck bet check: %d bet(s) still unclear, oldest %d minute(s)",
        snapshot.count,
        snapshot.oldest_minutes,
        extra={
            "betaiMetric": STUCK_BETS_METRIC,
            "unknownIntents": snapshot.count,
            "oldestUnknownMinutes": snapshot.oldest_minutes,
        },
    )


def _stuck_bets_after_run(
    session_scope: SessionScope, clock: Callable[[], dt.datetime]
) -> UnknownIntentsSnapshot | None:
    """A fresh read after the run, in its own session: what is still unclear now, across all intents.

    Its own session, so a run that failed half way (and left its session unusable) still gets a
    reading. When even this read fails there is no honest number to log: it returns None and logs
    a warning, no ``stuck bet check`` line is written, and the alarm keeps its last state (missing
    data is ``missing`` in Terraform, never OK). Writing 0 here would clear an alarm for a bet that
    is still unclear.
    """
    try:
        with session_scope() as session:
            return unknown_intents_snapshot(session, clock())
    except Exception as err:
        log_failure(
            log,
            "stuck bet check skipped: unclear bets could not be counted, the stuck bet alarm keeps its "
            "last state (see docs/OPERATIONS.md)",
            err,
        )
        return None


def handler(
    event: Mapping[str, Any] | None = None,
    context: object | None = None,
    *,
    session_scope: SessionScope | None = None,
    adapters: AdapterRegistry | None = None,
    now: Callable[[], dt.datetime] | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Lambda handler. ``session_scope``, ``adapters``, ``now`` and ``env`` are injectable for tests."""
    del event, context  # the input carries no options: every run does the same safe thing
    environ: Mapping[str, str] = os.environ if env is None else env
    if session_scope is None:
        from betai.db.session import get_session_factory

        factory = get_session_factory()

        def _scope() -> AbstractContextManager[Session]:
            return factory()

        session_scope = _scope
    clock = now or system_clock
    try:
        with session_scope() as session:
            summary = run_once(session, now=clock, adapters=adapters, limit=batch_limit(environ))
    finally:
        # Runs also when the run itself raised (database down, session setup failed, a bug): the
        # stuck bet line must not depend on the run getting through.
        stuck = _stuck_bets_after_run(session_scope, clock)
        if stuck is not None:
            log_stuck_bets(stuck)
    log.info("reconciliation run finished: %s", json.dumps(summary, sort_keys=True))
    if summary["stillUnknown"] or summary["errors"]:
        log.warning(
            "bets still need checking: %d unclear, %d errors (see docs/OPERATIONS.md)",
            summary["stillUnknown"],
            summary["errors"],
        )
    if stuck is None:
        # The run worked but the unclear bets could not be counted: the stuck bet alarm is blind for
        # this run, so fail the invocation and let the Lambda errors alarm say so.
        raise StuckBetCheckError()
    if summary["errors"]:
        # Fail the invocation so the Lambda errors alarm fires. Every intent that was resolved is
        # already committed; the ones that failed stay as they were (resubmission stays blocked).
        raise ReconcileRunError(summary["errors"])
    return {
        "ok": True,
        "job": "reconcile",
        **summary,
        "unknownIntents": stuck.count,
        "oldestUnknownMinutes": stuck.oldest_minutes,
    }
