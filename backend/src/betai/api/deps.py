"""Everything a route needs, built once by ``create_app`` (tests inject their own)."""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Annotated

from fastapi import Depends, Path, Request
from sqlalchemy.orm import Session, sessionmaker

from betai.adapters import AdapterRegistry
from betai.api.config import AppConfig
from betai.api.middleware import RequestLimiter
from betai.services.oddssource import OddsSource

if TYPE_CHECKING:
    from betai.ai.keys import MemoryKeys
    from betai.ai.runner import AnalystRunner
    from betai.api.auth import UserResolver
    from betai.services.execution import ExecutionDeps, IntentHandoff

#: The ``{id}`` path parameter of every route: a non-empty id of at most 128 characters.
IdPath = Annotated[str, Path(min_length=1, max_length=128)]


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
    #: AI analyst requests per signed-in user per minute (the daily and monthly caps are in the database).
    ai_per_user_per_minute: int = 6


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
    #: ``None``: the AI analyst is off. Otherwise how jobs are run (queue on AWS, in process locally).
    ai_runner: AnalystRunner | None = None
    #: Local only: what the "AI keys" stand-in was given (never used on AWS).
    ai_local_keys: MemoryKeys | None = None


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


def execution_deps(ctx: AppContext, session: Session) -> ExecutionDeps:
    """What ACCEPT BET and DON'T BET hand to the execution service for one request."""
    # Imported here so modules that only need the request context (the AI keys function reuses the
    # claims check in betai.api.auth) never load the execution service.
    from betai.services.execution import ExecutionDeps

    return ExecutionDeps(
        session=session, odds_source=ctx.odds_source, adapters=ctx.adapters, now=ctx.now, handoff=ctx.handoff
    )
