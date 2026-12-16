"""AWS Lambda entry point: ``betai.ingestion.handler.handler``. Runs one ingestion cycle.

Configuration comes from environment variables, tokens from a :class:`SecretProvider` (environment by
default, or one Secrets Manager secret when ``SECRETS_ARN`` is set). Tokens are never logged and never
appear in the returned summary.

Environment variables:

* ``SPORTMONKS_API_TOKEN``, ``ODDS_API_KEY``: secrets (via the secret provider). A missing one skips
  that provider and says so in the summary.
* ``ODDS_API_SPORT_KEYS``: comma separated sport keys (required for odds; see ``GET /v4/sports``).
* ``ODDS_API_REGIONS`` (default ``us``), ``ODDS_API_MARKETS`` (default: the four mapped markets),
  ``ODDS_API_CREDIT_RESERVE`` (default 50).
* ``INGEST_LOOKAHEAD_DAYS`` (default 3), ``INGEST_ODDS_WINDOW_HOURS`` (default 24).
* ``RAW_ARCHIVE_BUCKET`` (S3, optional prefix ``RAW_ARCHIVE_PREFIX``) or ``RAW_ARCHIVE_DIR`` (local).
* Database: ``DATABASE_URL`` or ``DB_HOST DB_NAME DB_USER DB_REGION`` (see ``betai.db.session``).
* ``LOG_LEVEL`` (default ``info``): critical, error, warning, info, debug or off.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy.orm import Session

from betai.ingestion.archive import InMemoryRawArchive, LocalFileRawArchive, RawArchive, S3RawArchive
from betai.ingestion.secret_providers import (
    AwsSecretsManagerProvider,
    EnvSecretProvider,
    SecretProvider,
)
from betai.ingestion.service import IngestionConfig, IngestionService
from betai.logs import add_secret, configure_logging, parse_log_level
from betai.providers.base import FootballDataProvider, OddsProvider
from betai.providers.sportmonks import SportmonksClient
from betai.providers.the_odds_api import DEFAULT_MARKETS, OddsApiClient
from betai.util import system_clock

log = logging.getLogger("betai.ingestion")

SessionScope = Callable[[], AbstractContextManager[Session]]


def archive_from_env(env: Mapping[str, str]) -> RawArchive:
    if env.get("RAW_ARCHIVE_BUCKET"):
        return S3RawArchive(env["RAW_ARCHIVE_BUCKET"], env.get("RAW_ARCHIVE_PREFIX", "raw"))
    if env.get("RAW_ARCHIVE_DIR"):
        return LocalFileRawArchive(Path(env["RAW_ARCHIVE_DIR"]))
    return InMemoryRawArchive()  # dead letters are still recorded, the raw body is only kept for this run


def config_from_env(env: Mapping[str, str]) -> IngestionConfig:
    keys = tuple(k.strip() for k in env.get("ODDS_API_SPORT_KEYS", "").split(",") if k.strip())
    markets = tuple(k.strip() for k in env.get("ODDS_API_MARKETS", "").split(",") if k.strip())
    return IngestionConfig(
        fixture_lookahead_days=int(env.get("INGEST_LOOKAHEAD_DAYS", "3")),
        odds_window=dt.timedelta(hours=int(env.get("INGEST_ODDS_WINDOW_HOURS", "24"))),
        odds_sport_keys=keys,
        odds_markets=markets or DEFAULT_MARKETS,
    )


def build_providers(
    env: Mapping[str, str],
    secrets: SecretProvider,
    transport: httpx.BaseTransport | None = None,
    now: Callable[[], dt.datetime] = system_clock,
) -> tuple[FootballDataProvider | None, OddsProvider | None, list[str]]:
    """Build the clients whose secrets exist. The list says which providers were skipped.

    Every token is registered with the log redaction filter (``betai.logs``) before a client uses it.
    """
    skipped: list[str] = []
    football: FootballDataProvider | None = None
    odds: OddsProvider | None = None
    token = secrets.get("SPORTMONKS_API_TOKEN")
    if token:
        add_secret(token)
        football = SportmonksClient(token, transport=transport, now=now)
    else:
        skipped.append("sportmonks (no SPORTMONKS_API_TOKEN)")
    key = secrets.get("ODDS_API_KEY")
    if key:
        add_secret(key)
        regions = tuple(r.strip() for r in env.get("ODDS_API_REGIONS", "us").split(",") if r.strip())
        odds = OddsApiClient(
            key,
            regions=regions,
            transport=transport,
            min_credits_reserve=int(env.get("ODDS_API_CREDIT_RESERVE", "50")),
            now=now,
        )
    else:
        skipped.append("the-odds-api (no ODDS_API_KEY)")
    return football, odds, skipped


def run_once(
    session: Session,
    env: Mapping[str, str],
    secrets: SecretProvider,
    *,
    archive: RawArchive | None = None,
    transport: httpx.BaseTransport | None = None,
    now: Callable[[], dt.datetime] = system_clock,
) -> dict[str, Any]:
    football, odds, skipped = build_providers(env, secrets, transport, now)
    service = IngestionService(
        session,
        archive or archive_from_env(env),
        football=football,
        odds=odds,
        config=config_from_env(env),
        now=now,
    )
    report = service.run_cycle().as_dict()
    report["providers_skipped"] = skipped
    return report


def handler(
    event: Mapping[str, Any] | None = None,
    context: object | None = None,
    *,
    secrets: SecretProvider | None = None,
    session_scope: SessionScope | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Lambda handler. ``secrets``, ``session_scope`` and ``env`` are injectable for tests."""
    environ: Mapping[str, str] = os.environ if env is None else env
    # An unknown LOG_LEVEL falls back to info: a typo must not stop the redaction filter going on.
    configure_logging(parse_log_level(environ.get("LOG_LEVEL")) or logging.INFO)
    if secrets is None:
        arn = environ.get("SECRETS_ARN")
        secrets = AwsSecretsManagerProvider(arn) if arn else EnvSecretProvider(environ)
    if session_scope is None:
        from betai.db.session import get_engine, get_session_factory
        from betai.ingestion.tables import ensure_schema

        engine = get_engine()
        ensure_schema(engine)
        factory = get_session_factory(engine)

        def _scope() -> AbstractContextManager[Session]:
            return factory()

        session_scope = _scope
    with session_scope() as session:
        summary = run_once(session, environ, secrets)
    log.info("ingestion cycle finished: %s", {k: v for k, v in summary.items() if k != "errors"})
    return {"statusCode": 200, "body": summary}
