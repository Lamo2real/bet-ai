"""AWS Lambda entry point: ``betai.services.reconcile_job.handler``. One reconciliation run.

EventBridge Scheduler invokes it directly (never through API Gateway) with ``{"job": "reconcile"}``.
It looks at every bet intent stuck in SUBMISSION_PENDING (older than ``PENDING_STALE_AFTER``) or
SUBMISSION_UNKNOWN and asks the bookmaker adapter for the bet's STATUS. It never submits a bet and
never retries a submit: the adapters it gets are wrapped in ``StatusOnlyRegistry`` and only
``reconcile_intent`` in ``betai.services.execution`` talks to them.

* Idempotent: a resolved intent is skipped, and an unclear answer leaves the intent as it was
  (resubmission stays blocked).
* Safe under concurrent runs: every intent is handled under the same per-user advisory lock as
  ACCEPT BET and DON'T BET, and its state is read again under that lock.
* Logs and returns counts only. No user ids, idempotency keys, references, amounts or error text.
* Only the paper adapter exists, so LIVE intents (there are none) would be left untouched.
* NOT_FOUND is trusted only from an adapter that declares ``not_found_is_definitive = True``. Any other
  NOT_FOUND counts as unclear. The paper adapter keeps its simulated bets in the memory of the process
  that placed them, so in this process it always answers NOT_FOUND, which proves nothing: a stuck
  paper intent stays SUBMISSION_UNKNOWN (still blocking) and is resolved by hand (docs/OPERATIONS.md).
* An intent that stays unclear is marked as checked (``updated_at``), so it moves to the back of the
  queue and a full batch of unclear intents can never starve newer ones.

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
from typing import Any

from sqlalchemy.orm import Session

from betai.services.execution import reconcile_job_deps, reconcile_unresolved
from betai.util import system_clock

log = logging.getLogger("betai.reconcile")

SessionScope = Callable[[], AbstractContextManager[Session]]

DEFAULT_BATCH_LIMIT = 200


class ReconcileRunError(RuntimeError):
    """Some intents could not be checked. Raised after the run so the Lambda errors alarm fires."""

    def __init__(self, errors: int) -> None:
        super().__init__(f"{errors} bet intent(s) could not be reconciled in this run.")
        self.errors = errors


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
    adapters: Any = None,
    limit: int = DEFAULT_BATCH_LIMIT,
) -> dict[str, int]:
    """One run on an open session. ``adapters`` (an ``AdapterRegistry``) is injectable for tests."""
    deps = reconcile_job_deps(session, now, adapters)
    return reconcile_unresolved(deps, limit=limit).as_dict()


def handler(
    event: Mapping[str, Any] | None = None,
    context: object | None = None,
    *,
    session_scope: SessionScope | None = None,
    adapters: Any = None,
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
    with session_scope() as session:
        summary = run_once(session, now=now or system_clock, adapters=adapters, limit=batch_limit(environ))
    log.info("reconciliation run finished: %s", json.dumps(summary, sort_keys=True))
    if summary["stillUnknown"] or summary["errors"]:
        log.warning(
            "bets still need checking: %d unclear, %d errors (see docs/OPERATIONS.md)",
            summary["stillUnknown"],
            summary["errors"],
        )
    if summary["errors"]:
        # Fail the invocation so the Lambda errors alarm fires. Every intent that was resolved is
        # already committed; the ones that failed stay as they were (resubmission stays blocked).
        raise ReconcileRunError(summary["errors"])
    return {"ok": True, "job": "reconcile", **summary}
