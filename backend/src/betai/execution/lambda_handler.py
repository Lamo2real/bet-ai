"""Bet execution worker: AWS Lambda behind the execution SQS queue (PAPER mode only).

Handler path (Terraform ``handler``): ``betai.execution.lambda_handler.handler``. The event source
mapping uses batch size 1 and ``ReportBatchItemFailures``; the queue has ``maxReceiveCount = 1``, so
a message that is reported as failed goes straight to the DLQ and is never retried blindly.

For every record:

* The body must be ``{"intentId": "<id>"}`` (extra fields are ignored). A malformed body is reported
  as failed, so it lands in the DLQ for a person (it may be forged).
* ``betai.services.execution.execute_queued_intent`` does the work, in its own database session, with
  the paper adapter only (``queue_worker_deps``). It loads the stored intent and trusts nothing else
  from the message, takes the submit claim, checks again and submits at most once.
* An unknown intent id is reported as failed (DLQ). A duplicate or late message (the intent already
  moved on, or its claim is taken) does nothing and is reported as done. An error is reported as
  failed; the intent stays as it was and reconciliation decides (a claimed intent becomes
  SUBMISSION_UNKNOWN, an unclaimed one FAILED, after two minutes).

Logs carry counts and codes only: no intent ids, keys, users, stakes or odds. A message that raised
is also logged with its error type and code frames (never the error text, which may hold values),
so a person can see why it went to the DLQ.
The ``betai`` loggers are set up at import (level from ``LOG_LEVEL``, secret redaction on the Lambda
handlers), the same way the API does it.
Real-money execution (bookmaker secrets, a live adapter) does not exist and is not reachable here.

Database: ``DATABASE_URL`` or ``DB_HOST DB_NAME DB_USER DB_REGION`` (see ``betai.db.session``).
"""

from __future__ import annotations

import datetime as dt
import logging
import os
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from typing import TYPE_CHECKING, Any

from sqlalchemy.orm import Session

from betai.api.logs import configure_logging
from betai.execution.queue import parse_message
from betai.services.execution import execute_queued_intent, log_failure, queue_worker_deps
from betai.util import system_clock

if TYPE_CHECKING:  # type only: the worker gets its adapters through ``queue_worker_deps``
    from betai.adapters import AdapterRegistry

log = logging.getLogger("betai.execution.worker")


def _log_level(raw: str | None) -> int:
    """``LOG_LEVEL`` as the API reads it (``betai.api.config``): ``trace`` is debug, ``silent`` logs
    nothing. The API refuses an unknown name at start; the worker cannot, so it uses info."""
    name = (raw or "info").strip().upper()
    if name == "TRACE":
        return logging.DEBUG
    if name == "SILENT":
        return logging.CRITICAL + 10
    return logging.getLevelNamesMapping().get(name, logging.INFO)


configure_logging(_log_level(os.environ.get("LOG_LEVEL")))

SessionScope = Callable[[], AbstractContextManager[Session]]


class NotAnSqsEvent(ValueError):
    """The worker was invoked with something that is not an SQS event. Nothing was done."""


def _default_scope() -> SessionScope:
    from betai.db.session import get_session_factory

    factory = get_session_factory()

    def _scope() -> AbstractContextManager[Session]:
        return factory()

    return _scope


def handler(
    event: Mapping[str, Any] | None = None,
    context: object | None = None,
    *,
    session_scope: SessionScope | None = None,
    adapters: AdapterRegistry | None = None,
    now: Callable[[], dt.datetime] | None = None,
) -> dict[str, Any]:
    """Lambda handler. ``session_scope``, ``adapters`` and ``now`` are injectable for tests."""
    del context
    records = event.get("Records") if isinstance(event, Mapping) else None
    if not isinstance(records, list):
        raise NotAnSqsEvent("The bet execution worker only accepts SQS events. Nothing was done.")
    scope = session_scope or _default_scope()
    clock = now or system_clock
    failures: list[dict[str, str]] = []
    codes: dict[str, int] = {}
    for record in records:
        message_id = record.get("messageId") if isinstance(record, Mapping) else None
        if not isinstance(message_id, str):
            raise NotAnSqsEvent("An SQS record has no message id. Nothing was done.")
        intent_id = parse_message(record.get("body"))
        if intent_id is None:
            code = "MALFORMED"
            failures.append({"itemIdentifier": message_id})
        else:
            try:
                with scope() as session:
                    result = execute_queued_intent(queue_worker_deps(session, clock, adapters), intent_id)
                code = result.code
                if result.needs_review:
                    failures.append({"itemIdentifier": message_id})
            except Exception as err:  # the intent stays as it was; reconciliation decides
                code = f"ERROR_{type(err).__name__}"
                log_failure(log, "bet execution failed", err, level=logging.ERROR, extra={"code": code})
                failures.append({"itemIdentifier": message_id})
        codes[code] = codes.get(code, 0) + 1
    if failures:
        log.warning(
            "bet execution: %d message(s) sent to the dead-letter queue for review (see docs/OPERATIONS.md)",
            len(failures),
            extra={"codes": codes},
        )
    log.info("bet execution run finished", extra={"codes": codes, "messages": len(records)})
    return {"batchItemFailures": failures}
