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
from betai.api.middleware import RequestLimiter
from betai.services.oddssource import OddsSource

if TYPE_CHECKING:
    from betai.api.auth import UserResolver
    from betai.services.execution import IntentHandoff


@dataclass
class RateLimits:
    """Request limits per minute, kept in memory (see ``RequestLimiter``: one count per Lambda instance).

    ``global_per_minute`` and ``accept_per_minute`` count per client address. The per-user limits
    count per signed-in user id, so one account cannot click through many tips from many
    addresses, and one busy address (a shared network) does not use up another user's clicks.
    ACCEPT BET and DON'T BET have separate buckets, so declining tips never blocks accepting one.
    """

    global_per_minute: int = 300
    accept_per_minute: int = 10
    accept_per_user_per_minute: int = 5
    reject_per_user_per_minute: int = 30


@dataclass
class AppContext:
    config: AppConfig
    session_factory: Callable[[], sessionmaker[Session]]
    now: Callable[[], dt.datetime]
    odds_source: OddsSource
    adapters: AdapterRegistry
    users: UserResolver
    limiter: RequestLimiter = field(default_factory=RequestLimiter)
    rate_limits: RateLimits = field(default_factory=RateLimits)
    #: ``None``: paper bets are placed in this process. Otherwise the queue sender (AWS).
    handoff: IntentHandoff | None = None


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
