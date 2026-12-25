"""The FastAPI app factory: ``betai.api.app:create_app``.

Nothing builds an app at import time: the Lambda handler, the local server (``uvicorn --factory``)
and the OpenAPI export each call ``create_app`` once, and a configuration error surfaces there.
Nothing touches the database or the network until a request or the local lifespan does. Tests
inject a session factory, a clock, an odds source, adapters and a token verifier.
"""

from __future__ import annotations

import datetime as dt
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute
from sqlalchemy.orm import Session, sessionmaker

from betai.adapters import AdapterRegistry, default_adapters
from betai.ai.keys import MemoryKeys
from betai.ai.runner import AnalystRunner
from betai.api.auth import CognitoVerifier, TokenVerifier, UserResolver
from betai.api.config import AppConfig, load_config
from betai.api.deps import AppContext, RateLimits
from betai.api.errors import ERROR_RESPONSES, PUBLIC_ERROR_RESPONSES, register_error_handlers
from betai.api.middleware import (
    BodyLimitMiddleware,
    RateLimitMiddleware,
    RequestLimiter,
    SecurityHeadersMiddleware,
)
from betai.api.routes import admin as admin_routes
from betai.api.routes import ai as ai_routes
from betai.api.routes import demo as demo_routes
from betai.api.routes import local_ai_keys as local_ai_keys_routes
from betai.api.routes import local_identity as local_identity_routes
from betai.api.routes import meta as meta_routes
from betai.api.routes import read as read_routes
from betai.api.routes import recommendations as recommendation_routes
from betai.api.routes import settings as settings_routes
from betai.logs import configure_logging
from betai.services.execution import IntentHandoff
from betai.services.oddssource import DemoOddsSource, OddsSource
from betai.util import system_clock
from betai.version import API_VERSION

log = logging.getLogger("betai.api")

DESCRIPTION = (
    "bet-ai Dashboard API. The AI recommends, the human decides. Paper mode only: no real money is "
    "ever sent anywhere. All money, odds and probabilities are decimal strings. Nothing here is "
    "financial advice and nothing is guaranteed profit."
)


def _default_handoff(cfg: AppConfig) -> IntentHandoff | None:
    """The queue sender when ``EXECUTION_HANDOFF=queue`` (AWS), otherwise None (in process)."""
    if cfg.execution_handoff != "queue" or cfg.execution_queue_url is None:
        return None
    from betai.execution.queue import SqsIntentHandoff

    return SqsIntentHandoff(cfg.execution_queue_url)


def _default_ai(cfg: AppConfig) -> tuple[AnalystRunner | None, MemoryKeys | None]:
    """The AI analyst runner for ``AI_MODE`` (None when off) and, locally, the stand-in key store."""
    if cfg.ai_mode == "queue" and cfg.ai_queue_url and cfg.ai_results_bucket:
        from betai.ai.runner import QueueRunner

        return QueueRunner(cfg.ai_queue_url, cfg.ai_results_bucket), None
    if cfg.ai_mode == "inline":
        from betai.ai.keys import ChainKeys, EnvKeys, MemoryKeys
        from betai.ai.runner import InlineRunner

        local = MemoryKeys()
        return InlineRunner(ChainKeys(local, EnvKeys())), local
    return None, None


def _default_session_factory() -> sessionmaker[Session]:
    from betai.db.session import get_session_factory

    return get_session_factory()


def _unique_id(route: APIRoute) -> str:
    return route.name


def create_app(
    config: AppConfig | None = None,
    *,
    session_factory: Callable[[], sessionmaker[Session]] | None = None,
    now: Callable[[], dt.datetime] | None = None,
    odds_source: OddsSource | None = None,
    adapters: AdapterRegistry | None = None,
    token_verifier: TokenVerifier | None = None,
    rate_limits: RateLimits | None = None,
    handoff: IntentHandoff | None = None,
    ai_runner: AnalystRunner | None = None,
    ai_local_keys: MemoryKeys | None = None,
) -> FastAPI:
    cfg = config or load_config()
    configure_logging(cfg.log_level_number)
    own_database = session_factory is None
    verifier = token_verifier
    if verifier is None and cfg.auth_mode == "cognito" and cfg.cognito is not None:
        verifier = CognitoVerifier(cfg.cognito)

    default_runner, default_local_keys = (None, None) if ai_runner is not None else _default_ai(cfg)
    ctx = AppContext(
        config=cfg,
        session_factory=session_factory or _default_session_factory,
        now=now or system_clock,
        odds_source=odds_source or DemoOddsSource(),
        adapters=adapters or default_adapters(),
        users=UserResolver(cfg, verifier),
        limiter=RequestLimiter(),
        rate_limits=rate_limits or RateLimits(),
        handoff=handoff if handoff is not None else _default_handoff(cfg),
        ai_runner=ai_runner if ai_runner is not None else default_runner,
        ai_local_keys=ai_local_keys if ai_local_keys is not None else default_local_keys,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Local start-up: migrate and (optionally) seed. Never on AWS (migrations are a separate
        # step, see docs/DEPLOYMENT.md) and never with an injected database (tests).
        if own_database and cfg.is_local:
            from betai.db.migrate import migrate
            from betai.db.session import get_engine

            migrate(get_engine())
        if own_database and cfg.seed_demo:
            from betai.seed.demo import SeedRefused, ensure_demo_data

            try:
                with ctx.session_factory()() as session:
                    ensure_demo_data(
                        session, ctx.now(), refresh_if_stale=cfg.is_local, log=log.info, stage=cfg.stage
                    )
            except SeedRefused as refused:
                log.warning("%s", refused)
        yield

    docs = cfg.is_local
    app = FastAPI(
        title="bet-ai API",
        version=API_VERSION,
        description=DESCRIPTION,
        lifespan=lifespan,
        docs_url="/docs" if docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs else None,
        generate_unique_id_function=_unique_id,
        separate_input_output_schemas=False,
    )
    app.state.ctx = ctx
    register_error_handlers(app)

    for router in (read_routes.public, meta_routes.router):
        app.include_router(router, responses=PUBLIC_ERROR_RESPONSES)
    for router in (
        read_routes.router,
        recommendation_routes.router,
        settings_routes.router,
        demo_routes.router,
        admin_routes.router,
        ai_routes.router,
        ai_routes.admin_router,
    ):
        app.include_router(router, responses=ERROR_RESPONSES)
    if cfg.is_local:
        app.include_router(local_identity_routes.router)
        app.include_router(local_ai_keys_routes.router)

    # Outermost first: security headers, CORS (so even 413 and 429 carry CORS headers), rate
    # limit, body size limit. Starlette wraps in reverse order of registration.
    app.add_middleware(BodyLimitMiddleware)
    app.add_middleware(
        RateLimitMiddleware, limiter_getter=lambda: (ctx.limiter, ctx.rate_limits.global_per_minute)
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[cfg.web_origin],
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
        expose_headers=["x-settings-warnings", "Retry-After"],
        allow_credentials=False,
        max_age=600,
    )
    app.add_middleware(SecurityHeadersMiddleware, skip_docs=docs)

    _tidy_openapi(app)
    return app


def _tidy_openapi(app: FastAPI) -> None:
    """Our validation errors are answered as 400 ApiError, so drop FastAPI's default 422 entries."""
    original = app.openapi

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = original()
        for path_item in schema.get("paths", {}).values():
            for op in path_item.values():
                if isinstance(op, dict):
                    op.get("responses", {}).pop("422", None)
        components = schema.get("components", {}).get("schemas", {})
        components.pop("HTTPValidationError", None)
        components.pop("ValidationError", None)
        return schema

    app.openapi = openapi  # type: ignore[method-assign]
