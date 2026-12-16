"""Rate limits for the bet decision routes (ACCEPT BET and DON'T BET).

The routes call these checks as the first line of their body, so they run after sign-in (the
user id is known) and after the path and request body were validated, and before anything else.
A malformed request (400 VALIDATION_ERROR) is answered before the check and never uses up a
click. A refused request never reaches the bet execution service: no bet intent, no audit row,
no adapter call. A well-formed click on a tip the user cannot see (404) is still counted, so
probing ids is limited too.

The counts live in memory (``RateLimiter``). On AWS every Lambda instance keeps its own count,
so the real ceiling is the limit times the number of warm instances. This is a guard against a
runaway client or a stuck button, not a hard quota. API Gateway throttling is the hard limit
(docs/SECURITY.md).
"""

from __future__ import annotations

import math

from fastapi import Request

from betai.api.deps import AppContext
from betai.api.errors import ApiHttpError
from betai.services.basics import AppUser

RATE_LIMITED_MESSAGE = "Too many requests. Please wait a minute and try again."

#: OpenAPI description of the 429 answer of a limited route, including the Retry-After header.
RATE_LIMITED_RESPONSE: dict[str, object] = {
    "description": "Too many requests. Nothing was changed. Wait the number of seconds in Retry-After.",
    "headers": {
        "Retry-After": {
            "description": "Seconds to wait before trying again.",
            "schema": {"type": "integer", "minimum": 1},
        }
    },
}


def _client_host(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _enforce(ctx: AppContext, checks: list[tuple[str, int]]) -> None:
    wait = ctx.limiter.acquire(checks)
    if wait is not None:
        retry_after = max(1, math.ceil(wait))
        headers = {"Retry-After": str(retry_after)}
        raise ApiHttpError(429, "RATE_LIMITED", RATE_LIMITED_MESSAGE, headers=headers)


def accept_rate_limit(request: Request, user: AppUser, ctx: AppContext) -> None:
    """ACCEPT BET: a per-user limit (stricter) and the older per-address limit, counted together."""
    limits = ctx.rate_limits
    _enforce(
        ctx,
        [
            (f"accept-user:{user.id}", limits.accept_per_user_per_minute),
            (f"accept:{_client_host(request)}", limits.accept_per_minute),
        ],
    )


def reject_rate_limit(user: AppUser, ctx: AppContext) -> None:
    """DON'T BET: its own per-user bucket, so declining tips never uses up ACCEPT BET clicks."""
    _enforce(ctx, [(f"reject-user:{user.id}", ctx.rate_limits.reject_per_user_per_minute)])


def ai_rate_limit(user: AppUser, ctx: AppContext) -> None:
    """AI analyst requests: their own per-user bucket. The daily and monthly caps live in the database."""
    _enforce(ctx, [(f"ai-user:{user.id}", ctx.rate_limits.ai_per_user_per_minute)])
