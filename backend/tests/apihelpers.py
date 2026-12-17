"""Helpers for API tests: a test clock, a test client around a cloned database, small request helpers."""

from __future__ import annotations

import dataclasses
import datetime as dt
import json
import threading
import uuid
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel
from sqlalchemy import Engine, create_engine, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from betai.adapters import AdapterRegistry
from betai.api.app import create_app
from betai.api.auth import TokenVerifier
from betai.api.config import AppConfig, make_test_config
from betai.api.deps import RateLimits
from betai.core.schemas import AcceptRecommendationRequest, Money, Recommendation
from betai.db import models as m
from betai.services.oddssource import OddsSource

#: "Now" of the seeded template, taken once from the wall clock at import (rounded to the minute).
#: Tests run their clocks relative to it with ``at``. It has to be close to real time because some
#: rows get ``created_at`` from the database default ``now()``, not from the test clock.
SEED_NOW = dt.datetime.now(dt.UTC).replace(second=0, microsecond=0)

#: Rate limits that never get in the way of a test.
UNLIMITED = RateLimits(
    global_per_minute=100_000,
    accept_per_minute=100_000,
    accept_per_user_per_minute=100_000,
    reject_per_user_per_minute=100_000,
    ai_per_user_per_minute=100_000,
)


def limits(**over: int) -> RateLimits:
    """``UNLIMITED`` with some limits lowered, for example ``limits(accept_per_user_per_minute=2)``."""
    return dataclasses.replace(UNLIMITED, **over)


def at(minutes_after_seed: float) -> dt.datetime:
    return SEED_NOW + dt.timedelta(minutes=minutes_after_seed)


@dataclass
class ApiEnv:
    client: TestClient
    engine: Engine
    factory: sessionmaker[Session]
    url: str

    @contextmanager
    def session(self) -> Iterator[Session]:
        with self.factory() as s:
            yield s

    def close(self) -> None:
        self.client.close()
        self.engine.dispose()

    def json(self, method: str, path: str, **kw: Any) -> Any:
        return self.client.request(method, path, **kw).json()


#: Signature of the ``env_factory`` fixture.
Make = Callable[..., ApiEnv]


def make_env(
    url: str,
    *,
    config: AppConfig | None = None,
    now: Callable[[], dt.datetime] | None = None,
    odds_source: OddsSource | None = None,
    adapters: AdapterRegistry | None = None,
    verifier: TokenVerifier | None = None,
    rate_limits: RateLimits | None = None,
    handoff: Any = None,
    ai_runner: Any = None,
    ai_local_keys: Any = None,
) -> ApiEnv:
    engine = create_engine(url)
    factory = sessionmaker(engine, expire_on_commit=False)
    app = create_app(
        config or make_test_config(),
        session_factory=lambda: factory,
        now=now or (lambda: at(1)),
        odds_source=odds_source,
        adapters=adapters,
        token_verifier=verifier,
        rate_limits=rate_limits or UNLIMITED,
        handoff=handoff,
        ai_runner=ai_runner,
        ai_local_keys=ai_local_keys,
    )
    return ApiEnv(TestClient(app), engine, factory, url)


def parse[T: BaseModel](model: type[T], data: Any) -> T:
    """Validate wire JSON the way a client would (JSON numbers become Decimal, never float)."""
    return model.model_validate(json.loads(json.dumps(data), parse_float=Decimal))


def awaiting_tips(env: ApiEnv) -> list[Recommendation]:
    res = env.client.get("/v1/recommendations", params={"status": "AWAITING_USER"})
    assert res.status_code == 200, res.text
    return [parse(Recommendation, r) for r in res.json()["recommendations"]]


def accept_body(
    rec: Recommendation, key: str | None = None, odds: str | None = None, stake: str | None = None
) -> dict[str, Any]:
    """The ACCEPT BET request body for a pick, with what the user saw (a new key unless given)."""
    return {
        "idempotencyKey": key or str(uuid.uuid4()),
        "seenOdds": odds or rec.quote.odds,
        "seenStake": {"amount": stake or rec.proposed_stake.amount, "currency": rec.proposed_stake.currency},
    }


def accept_request(rec: Recommendation, key: str | None = None) -> AcceptRecommendationRequest:
    """The same request as a model, for calling the execution service directly."""
    return AcceptRecommendationRequest(
        idempotency_key=key or str(uuid.uuid4()),
        seen_odds=rec.quote.odds,
        seen_stake=Money(amount=rec.proposed_stake.amount, currency=rec.proposed_stake.currency),
    )


def accept(
    env: ApiEnv,
    rec: Recommendation,
    *,
    key: str | None = None,
    odds: str | None = None,
    stake: str | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    res = env.client.post(
        f"/v1/recommendations/{rec.id}/accept", json=accept_body(rec, key, odds, stake), headers=headers
    )
    return res.status_code, res.json()


def intents_for(env: ApiEnv, rec_id: str) -> list[m.BetIntent]:
    """Every bet intent stored for one pick."""
    with env.session() as s:
        return list(s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec_id)))


def bet_count(env: ApiEnv, intent_id: str | None = None) -> int:
    """Number of bet rows, for one intent or (without an id) in the whole database."""
    stmt = select(func.count()).select_from(m.Bet)
    if intent_id is not None:
        stmt = stmt.where(m.Bet.bet_intent_id == intent_id)
    with env.session() as s:
        return int(s.scalars(stmt).one())


def session_scope(env: ApiEnv) -> Callable[[], AbstractContextManager[Session]]:
    """A ``session_scope`` for the Lambda handlers: every call opens a new session on the test database."""
    return env.session


def skip_near_local_midnight(time_zone: str = "Europe/Stockholm", minutes: int = 10) -> None:
    """Skip a test that counts "today" when the test clock ``at(1)`` is close to local midnight.

    The seeded history sits around ``SEED_NOW``, so near midnight some of it falls on the other day.
    """
    local = at(1).astimezone(ZoneInfo(time_zone))
    since = local - local.replace(hour=0, minute=0, second=0, microsecond=0)
    if since < dt.timedelta(minutes=minutes) or since > dt.timedelta(days=1, minutes=-minutes):
        pytest.skip("the test clock is too close to local midnight for a test about today")


def waiting_on_a_lock(env: ApiEnv) -> bool:
    """True while some session on the test database is queued on a lock (row or advisory)."""
    with env.engine.connect() as c:
        return bool(
            c.execute(
                text(
                    "select count(*) from pg_stat_activity "
                    "where datname = current_database() and wait_event_type = 'Lock'"
                )
            ).scalar_one()
        )


def wait_until(condition: Callable[[], bool], timeout: float = 30) -> bool:
    """Poll ``condition`` until it is true or ``timeout`` seconds pass. Returns the last answer."""
    deadline = dt.datetime.now(dt.UTC) + dt.timedelta(seconds=timeout)
    pause = threading.Event()
    while not condition():
        if dt.datetime.now(dt.UTC) >= deadline:
            return False
        pause.wait(0.01)
    return True
