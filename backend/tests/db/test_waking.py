"""Connecting while Aurora Serverless v2 resumes from auto-pause (betai.db.waking).

The fake engines here fail like a resuming cluster: the driver raises ``psycopg.OperationalError``
("connection timeout expired") for the first attempts. Nothing talks to AWS.
"""

from __future__ import annotations

import logging
import time
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from betai.api.app import create_app
from betai.api.config import make_test_config
from betai.db.session import install_connect_retry
from betai.db.waking import (
    ConnectRetryPolicy,
    DatabaseWakingError,
    connect_with_retry,
    is_connect_retryable,
    request_deadline,
    set_request_deadline,
)

RESUMING = "connection timeout expired"
FAST = ConnectRetryPolicy(budget_seconds=2.5, first_delay_seconds=0.05, max_delay_seconds=0.1)


class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.t += seconds


def _resuming(clock: FakeClock, failures: int, attempt_seconds: float = 5.0) -> Any:
    """An attempt function that times out ``failures`` times (each costing its timeout), then connects."""
    calls: list[int] = []

    def attempt(timeout: int) -> str:
        calls.append(timeout)
        if len(calls) <= failures:
            clock.t += min(timeout, attempt_seconds)
            raise psycopg.OperationalError(RESUMING)
        return "connection"

    attempt.calls = calls  # type: ignore[attr-defined]
    return attempt


# ---------------------------------------------------------------------------
# connect_with_retry
# ---------------------------------------------------------------------------


def test_connects_after_the_cluster_resumes() -> None:
    clock = FakeClock()
    attempt = _resuming(clock, failures=2)
    assert connect_with_retry(attempt, clock=clock, sleep=clock.sleep) == "connection"
    assert attempt.calls == [5, 5, 5]
    assert clock.sleeps == [0.5, 1.0]  # backoff


def test_gives_up_before_the_lambda_deadline_with_time_to_answer() -> None:
    clock = FakeClock()
    attempt = _resuming(clock, failures=100)
    deadline = clock.t + 18.0  # what is left of 29 s after a slow Lambda start
    with pytest.raises(DatabaseWakingError) as info:
        connect_with_retry(attempt, deadline=deadline, clock=clock, sleep=clock.sleep)
    # The default margin is 4 s: the answer goes out well before the Lambda is cut off.
    assert clock.t <= deadline - 4.0
    assert info.value.attempts >= 2
    assert isinstance(info.value.__cause__, psycopg.OperationalError)
    # Near the limit the attempt timeout shrinks, never below libpq's 2 s minimum.
    assert attempt.calls[0] == 5 and min(attempt.calls) >= 2


def test_without_deadline_stays_inside_the_budget() -> None:
    clock = FakeClock()
    start = clock.t
    with pytest.raises(DatabaseWakingError):
        connect_with_retry(_resuming(clock, failures=100), clock=clock, sleep=clock.sleep)
    assert clock.t - start <= 20.0


def test_wrong_password_is_not_retried() -> None:
    clock = FakeClock()
    calls: list[int] = []

    def attempt(timeout: int) -> str:
        calls.append(timeout)
        raise psycopg.OperationalError('FATAL:  PAM authentication failed for user "betai_app"')

    with pytest.raises(psycopg.OperationalError, match="PAM"):
        connect_with_retry(attempt, clock=clock, sleep=clock.sleep)
    assert len(calls) == 1 and clock.sleeps == []


def test_other_errors_are_not_retried() -> None:
    clock = FakeClock()

    def attempt(timeout: int) -> str:
        raise ValueError("not a connection problem")

    with pytest.raises(ValueError):
        connect_with_retry(attempt, clock=clock, sleep=clock.sleep)
    assert clock.sleeps == []


def test_retryable_classification() -> None:
    assert is_connect_retryable(psycopg.OperationalError(RESUMING))
    assert is_connect_retryable(psycopg.OperationalError("FATAL:  the database system is starting up"))
    assert is_connect_retryable(psycopg.OperationalError("connection failed: Connection refused"))
    assert not is_connect_retryable(psycopg.OperationalError('database "x" does not exist'))
    assert not is_connect_retryable(psycopg.OperationalError("password authentication failed"))
    assert not is_connect_retryable(psycopg.ProgrammingError("syntax error"))
    assert not is_connect_retryable(RuntimeError("x"))


# ---------------------------------------------------------------------------
# Fake engines that fail like a resuming cluster
# ---------------------------------------------------------------------------


def _fail_first(engine: Engine, failures: int, monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Make the driver connect of ``engine`` time out ``failures`` times, then really connect."""
    real = engine.dialect.connect
    seen: list[dict[str, Any]] = []

    def connect(*cargs: Any, **cparams: Any) -> Any:
        seen.append(dict(cparams))
        if len(seen) <= failures:
            raise psycopg.OperationalError(RESUMING)
        return real(*cargs, **cparams)

    monkeypatch.setattr(engine.dialect, "connect", connect)
    return seen


def _never_ready_engine(monkeypatch: pytest.MonkeyPatch) -> tuple[Engine, list[dict[str, Any]]]:
    engine = create_engine("postgresql+psycopg://betai_app@db.example.internal/betai", poolclass=NullPool)
    install_connect_retry(engine, prepare=lambda p, t: p.update(connect_timeout=t), policy=FAST)
    return engine, _fail_first(engine, 10_000, monkeypatch)


@pytest.mark.slow
def test_engine_connects_after_two_resume_timeouts(server_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    engine = create_engine(server_url, poolclass=NullPool)
    install_connect_retry(
        engine,
        prepare=lambda p, t: p.update(connect_timeout=t),
        policy=ConnectRetryPolicy(first_delay_seconds=0.01),
    )
    seen = _fail_first(engine, 2, monkeypatch)
    with engine.connect() as conn:
        assert conn.execute(text("select 1")).scalar_one() == 1
    assert len(seen) == 3
    assert all(p["connect_timeout"] == 5 for p in seen)
    engine.dispose()


def test_engine_that_never_wakes_raises_database_waking(monkeypatch: pytest.MonkeyPatch) -> None:
    engine, seen = _never_ready_engine(monkeypatch)
    started = time.monotonic()
    # Not wrapped by SQLAlchemy: the API maps this exact type to 503 DATABASE_WAKING.
    with pytest.raises(DatabaseWakingError), sessionmaker(engine)() as session:
        session.execute(text("select 1"))
    assert time.monotonic() - started < 2.5
    assert len(seen) >= 2


def test_request_deadline_is_used_at_connect_time(monkeypatch: pytest.MonkeyPatch) -> None:
    engine, seen = _never_ready_engine(monkeypatch)
    set_request_deadline(time.monotonic() + 4.5)  # 4 s margin: only one attempt fits
    try:
        with pytest.raises(DatabaseWakingError), engine.connect():
            pass
    finally:
        set_request_deadline(None)
    assert len(seen) == 1
    assert request_deadline() is None


# ---------------------------------------------------------------------------
# What the API answers while the database is waking
# ---------------------------------------------------------------------------


@pytest.fixture
def waking_client(monkeypatch: pytest.MonkeyPatch) -> Any:
    engine, seen = _never_ready_engine(monkeypatch)
    factory = sessionmaker(engine, expire_on_commit=False)
    cfg = make_test_config()
    client = TestClient(create_app(cfg, session_factory=lambda: factory), raise_server_exceptions=False)
    client.headers.update({"origin": cfg.web_origin})
    yield client, seen
    client.close()


def test_health_reports_waking_honestly(
    waking_client: Any, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = waking_client
    # Tests run with logging turned off. One route to caplog, whether or not "betai" propagates.
    logger = logging.getLogger("betai.api")
    monkeypatch.setattr(logger, "propagate", False)
    monkeypatch.setattr(logger, "handlers", [caplog.handler])
    with caplog.at_level(logging.INFO, logger="betai.api"):
        res = client.get("/v1/health")
    assert res.status_code == 503
    body = res.json()
    assert body["status"] == "DOWN" and body["database"] == "WAKING"
    assert res.headers["retry-after"] == "5"
    # The API 5xx alarm counts this line to leave the planned 503 out (terraform/modules/monitoring).
    lines = [r.getMessage() for r in caplog.records if r.name == "betai.api"]
    assert sum(line.startswith("database waking: ") for line in lines) == 1


@pytest.mark.parametrize("path", ["/v1/overview", "/v1/bets", "/v1/settings", "/v1/system/health"])
def test_pages_answer_503_database_waking_not_500(waking_client: Any, path: str) -> None:
    client, _ = waking_client
    res = client.get(path)
    assert res.status_code == 503, res.text
    assert res.json()["error"]["code"] == "DATABASE_WAKING"
    assert "waking up" in res.json()["error"]["message"]
    assert res.headers["retry-after"] == "5"
    assert res.headers["access-control-allow-origin"]  # the browser can read the answer


def test_accept_bet_while_waking_answers_503_and_never_reaches_the_database(waking_client: Any) -> None:
    client, seen = waking_client
    res = client.post(
        "/v1/recommendations/rec-demo-1/accept",
        json={
            "idempotencyKey": "11111111-1111-4111-8111-111111111111",
            "seenOdds": "2.10",
            "seenStake": {"amount": "10.00", "currency": "EUR"},
        },
    )
    assert res.status_code == 503, res.text
    assert res.json()["error"]["code"] == "DATABASE_WAKING"
    # Only connection attempts happened (no connection was ever made, so no statement ran), and
    # the server answered once: it does not retry the request itself.
    assert len(seen) >= 1
