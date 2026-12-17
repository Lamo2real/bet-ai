"""Connecting to a database that may be waking up (Aurora Serverless v2 auto-pause).

On AWS dev the cluster pauses after 5 idle minutes (``min_capacity = 0``). The first connection
after a pause starts the resume, and the connection attempt simply waits until the cluster is back,
which took longer than the 29 s the API Lambda has. The Lambda was then killed, API Gateway
answered a bare 500, and the next request paid a fresh Lambda start again.

This module bounds that wait:

- every attempt has a short ``connect_timeout`` (libpq counts it per attempt, minimum 2 s);
- a failed attempt is retried with backoff, but only for connection errors (``OperationalError``
  while connecting), never for a wrong password, a missing database or anything after the
  connection was made;
- the whole wait stays inside a budget and, on Lambda, ends a safety margin before the
  invocation's own deadline (:func:`set_request_deadline`), so there is always time to answer;
- when time runs out, :class:`DatabaseWakingError` is raised. The API turns it into
  503 ``DATABASE_WAKING`` with ``Retry-After``.

Only the connection is retried. No statement has been sent at that point, so a retry can never
repeat a write. Statements, commits and ACCEPT BET are never retried here.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass

log = logging.getLogger("betai.db")

#: Seconds the web app is told to wait before it tries again (the ``Retry-After`` header).
RETRY_AFTER_SECONDS = 5

#: libpq ignores a ``connect_timeout`` below 2 seconds (it uses 2 instead).
MIN_ATTEMPT_TIMEOUT_SECONDS = 2

# Connection errors that are a configuration problem, not a resuming cluster. Retrying them would
# only hide the real problem for 20 seconds.
_PERMANENT_MARKERS = (
    "password authentication failed",
    "pam authentication failed",
    "no pg_hba.conf entry",
    "does not exist",
    "permission denied",
)


class DatabaseWakingError(RuntimeError):
    """The database did not accept a connection in the time this request has.

    Nothing was sent to the database: this is raised before any statement.
    """

    def __init__(self, attempts: int, waited_seconds: float) -> None:
        super().__init__(
            f"The database did not accept a connection after {attempts} attempts in {waited_seconds:.1f} s."
        )
        self.attempts = attempts
        self.waited_seconds = waited_seconds


@dataclass(frozen=True)
class ConnectRetryPolicy:
    """How long to keep trying to connect. The defaults fit the 29 s API Lambda."""

    #: Total time for all attempts when there is no request deadline (local runs, other Lambdas).
    budget_seconds: float = 20.0
    #: ``connect_timeout`` of one attempt.
    attempt_timeout_seconds: int = 5
    first_delay_seconds: float = 0.5
    max_delay_seconds: float = 4.0
    #: Time kept free before a request deadline, to answer 503 instead of being cut off.
    margin_seconds: float = 4.0


DEFAULT_POLICY = ConnectRetryPolicy()

_request_deadline: float | None = None


def set_request_deadline(deadline: float | None) -> None:
    """Set (or clear) the ``time.monotonic()`` moment by which the current request must answer.

    The API Lambda handler sets it from ``context.get_remaining_time_in_millis()`` for each
    invocation and clears it afterwards. A Lambda instance handles one invocation at a time.
    """
    global _request_deadline
    _request_deadline = deadline


def request_deadline() -> float | None:
    return _request_deadline


def is_connect_retryable(exc: BaseException) -> bool:
    """True for an error that a resuming or briefly unreachable database gives while connecting."""
    try:
        import psycopg
    except ImportError:  # pragma: no cover - psycopg is a runtime dependency
        return False
    if not isinstance(exc, psycopg.OperationalError):
        return False
    text = str(exc).lower()
    return not any(marker in text for marker in _PERMANENT_MARKERS)


def connect_with_retry[T](
    attempt: Callable[[int], T],
    *,
    policy: ConnectRetryPolicy = DEFAULT_POLICY,
    deadline: float | None = None,
    retryable: Callable[[BaseException], bool] = is_connect_retryable,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    """Run ``attempt(connect_timeout_seconds)`` until it returns, with bounded retry.

    Raises the attempt's own error when it is not retryable, and :class:`DatabaseWakingError` when
    the time is up. ``deadline`` is a ``clock()`` moment (the request deadline on Lambda).
    """
    start = clock()
    limit = start + policy.budget_seconds
    if deadline is not None:
        limit = min(limit, deadline - policy.margin_seconds)
    delay = policy.first_delay_seconds
    attempts = 0
    while True:
        attempts += 1
        left = limit - clock()
        timeout = max(MIN_ATTEMPT_TIMEOUT_SECONDS, min(policy.attempt_timeout_seconds, int(left)))
        try:
            return attempt(timeout)
        except Exception as exc:
            if not retryable(exc):
                raise
            last: Exception = exc
        left = limit - clock()
        # Another attempt needs the pause plus at least the shortest connect timeout.
        if left < delay + MIN_ATTEMPT_TIMEOUT_SECONDS:
            waited = clock() - start
            log.warning(
                "database not ready after %d attempts in %.1f s, answering DATABASE_WAKING",
                attempts,
                waited,
            )
            raise DatabaseWakingError(attempts, waited) from last
        log.info(
            "database not ready (attempt %d: %s), trying again in %.1f s",
            attempts,
            type(last).__name__,
            delay,
        )
        sleep(delay)
        delay = min(delay * 2, policy.max_delay_seconds)
