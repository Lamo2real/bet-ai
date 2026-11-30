"""Everything a route needs, built once by ``create_app`` (tests inject their own)."""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from fastapi import Depends, Request
from sqlalchemy.orm import Session, sessionmaker

from betai.adapters import AdapterRegistry
from betai.api.config import AppConfig
from betai.api.errors import ApiHttpError
from betai.api.middleware import RateLimiter
from betai.services.oddssource import OddsSource

if TYPE_CHECKING:
    from betai.api.auth import UserResolver


@dataclass
class RateLimits:
    global_per_minute: int = 300
    accept_per_minute: int = 10


@dataclass
class AppContext:
    config: AppConfig
    session_factory: Callable[[], sessionmaker[Session]]
    now: Callable[[], dt.datetime]
    odds_source: OddsSource
    adapters: AdapterRegistry
    users: UserResolver
    limiter: RateLimiter = field(default_factory=RateLimiter)
    rate_limits: RateLimits = field(default_factory=RateLimits)


def get_ctx(request: Request) -> AppContext:
    ctx: AppContext = request.app.state.ctx
    return ctx


def get_session(ctx: AppContext = Depends(get_ctx)) -> Iterator[Session]:
    """One database session per request. Anything not committed is rolled back on close."""
    session = ctx.session_factory()()
    try:
        yield session
    finally:
        session.close()


def accept_rate_limit(request: Request, ctx: AppContext = Depends(get_ctx)) -> None:
    """Extra limit for ACCEPT BET clicks (per client address)."""
    host = request.client.host if request.client else "unknown"
    if not ctx.limiter.allow(f"accept:{host}", ctx.rate_limits.accept_per_minute):
        raise ApiHttpError(429, "RATE_LIMITED", "Too many requests. Please wait a minute and try again.")
