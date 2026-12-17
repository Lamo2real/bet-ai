"""Engine and session factory.

Two connection modes:

1. URL mode (local development and tests): ``DATABASE_URL``, or, when ``STAGE=local`` and
   ``DATABASE_URL`` is unset, the embedded local PostgreSQL from :mod:`betai.db.local`.
2. Aurora IAM mode (AWS): ``DB_HOST DB_NAME DB_USER DB_REGION`` (and optional ``DB_PORT``,
   default 5432). A fresh IAM auth token is generated for every new connection, SSL is
   required and ``NullPool`` is used so no connection (and token) outlives a Lambda call.
   boto3 is imported lazily and only in this mode. Tokens are never logged. Connecting tolerates
   a resuming Aurora (auto-pause): short per-attempt timeouts and bounded retry of the connection
   only, see :mod:`betai.db.waking`.
"""

from __future__ import annotations

import importlib
import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import URL
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from betai.db.waking import DEFAULT_POLICY, ConnectRetryPolicy, connect_with_retry, request_deadline

_engine: Engine | None = None
_session_factory: sessionmaker[Session] | None = None


@dataclass(frozen=True)
class IamSettings:
    host: str
    name: str
    user: str
    region: str
    port: int = 5432


def iam_settings_from_env(env: Mapping[str, str]) -> IamSettings | None:
    """Return IAM settings when ``DB_HOST`` is set, raising if the others are missing."""
    host = env.get("DB_HOST")
    if not host:
        return None
    missing = [k for k in ("DB_NAME", "DB_USER", "DB_REGION") if not env.get(k)]
    if missing:
        raise RuntimeError(f"IAM database mode needs these environment variables: {', '.join(missing)}")
    return IamSettings(
        host=host,
        name=env["DB_NAME"],
        user=env["DB_USER"],
        region=env["DB_REGION"],
        port=int(env.get("DB_PORT", "5432")),
    )


def generate_iam_token(settings: IamSettings) -> str:
    """Ask boto3 for an RDS IAM auth token. boto3 is imported here, nowhere else."""
    boto3 = importlib.import_module("boto3")
    client: Any = boto3.client("rds", region_name=settings.region)
    token = client.generate_db_auth_token(
        DBHostname=settings.host, Port=settings.port, DBUsername=settings.user, Region=settings.region
    )
    return str(token)


ParamsHook = Callable[[dict[str, Any], int], None]


def install_connect_retry(
    engine: Engine,
    *,
    prepare: ParamsHook | None = None,
    policy: ConnectRetryPolicy = DEFAULT_POLICY,
) -> None:
    """Make every new connection of ``engine`` retry while the database is waking up.

    ``prepare(params, connect_timeout)`` fills the connection parameters of one attempt (the IAM
    token, the timeout). The request deadline is read at connect time, so a connection opened late
    in a request gets less time. Only opening the connection is retried, never a statement.
    """

    def _connect(dialect: Any, conn_rec: Any, cargs: Any, cparams: dict[str, Any]) -> Any:
        def attempt(timeout: int) -> Any:
            params = dict(cparams)
            if prepare is not None:
                prepare(params, timeout)
            return dialect.connect(*cargs, **params)

        return connect_with_retry(attempt, policy=policy, deadline=request_deadline())

    event.listen(engine, "do_connect", _connect)


def iam_connect_params(settings: IamSettings) -> ParamsHook:
    """Per attempt: a fresh IAM token and the libpq ``connect_timeout``."""

    def _prepare(params: dict[str, Any], timeout: int) -> None:
        params["password"] = generate_iam_token(settings)
        params["connect_timeout"] = timeout

    return _prepare


def create_iam_engine(settings: IamSettings, *, policy: ConnectRetryPolicy = DEFAULT_POLICY) -> Engine:
    """Engine for Aurora with IAM auth: SSL required, NullPool, token per connection attempt."""
    url = URL.create(
        "postgresql+psycopg",
        username=settings.user,
        host=settings.host,
        port=settings.port,
        database=settings.name,
        query={"sslmode": "require"},
    )
    engine = create_engine(url, poolclass=NullPool)
    install_connect_retry(engine, prepare=iam_connect_params(settings), policy=policy)
    return engine


def create_url_engine(url: str) -> Engine:
    return create_engine(url, pool_pre_ping=True)


def get_engine(url: str | None = None, *, env: Mapping[str, str] | None = None) -> Engine:
    """Return the process wide engine, creating it on first use.

    Resolution order: explicit ``url``, ``DATABASE_URL``, IAM mode (``DB_HOST``),
    then the embedded local database when ``STAGE=local``.
    """
    global _engine
    if url is not None:
        return create_url_engine(url)
    if _engine is not None:
        return _engine
    environ = os.environ if env is None else env
    if environ.get("DATABASE_URL"):
        _engine = create_url_engine(environ["DATABASE_URL"])
        return _engine
    iam = iam_settings_from_env(environ)
    if iam is not None:
        _engine = create_iam_engine(iam)
        return _engine
    if environ.get("STAGE") == "local":
        from betai.db.local import start_local_postgres

        _engine = create_url_engine(start_local_postgres())
        return _engine
    raise RuntimeError(
        "No database configured: set DATABASE_URL, or DB_HOST DB_NAME DB_USER DB_REGION, or STAGE=local."
    )


def get_session_factory(engine: Engine | None = None) -> sessionmaker[Session]:
    """Session factory bound to ``engine`` (or the process wide engine)."""
    global _session_factory
    if engine is not None:
        return sessionmaker(engine, expire_on_commit=False)
    if _session_factory is None:
        _session_factory = sessionmaker(get_engine(), expire_on_commit=False)
    return _session_factory


def reset_engine_cache() -> None:
    """Dispose and forget the cached engine (tests, and after a local database reset)."""
    global _engine, _session_factory
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _session_factory = None
