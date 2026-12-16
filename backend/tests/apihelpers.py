"""Helpers for API tests: a fixed clock, a test client around a cloned database, small request helpers."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from fastapi.testclient import TestClient
from pydantic import BaseModel
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from betai.adapters import AdapterRegistry
from betai.api.app import create_app
from betai.api.auth import TokenVerifier
from betai.api.config import AppConfig, make_test_config
from betai.api.deps import RateLimits
from betai.core.schemas import Recommendation
from betai.db.models import Base  # noqa: F401  (ensures models are imported)
from betai.services.oddssource import OddsSource

#: Fixed "now" for the seeded template. Tests run their clocks relative to it.
SEED_NOW = dt.datetime.now(dt.UTC).replace(second=0, microsecond=0)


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
        rate_limits=rate_limits
        or RateLimits(
            global_per_minute=100_000,
            accept_per_minute=100_000,
            accept_per_user_per_minute=100_000,
            reject_per_user_per_minute=100_000,
            ai_per_user_per_minute=100_000,
        ),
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


def accept(
    env: ApiEnv,
    rec: Recommendation,
    *,
    key: str | None = None,
    odds: str | None = None,
    stake: str | None = None,
) -> tuple[int, dict[str, Any]]:
    res = env.client.post(
        f"/v1/recommendations/{rec.id}/accept",
        json={
            "idempotencyKey": key or str(uuid.uuid4()),
            "seenOdds": odds or rec.quote.odds,
            "seenStake": {
                "amount": stake or rec.proposed_stake.amount,
                "currency": rec.proposed_stake.currency,
            },
        },
    )
    return res.status_code, res.json()
