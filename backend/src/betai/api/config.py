"""API configuration, read from environment variables.

Names are shared with Terraform and the docs (docs/MIGRATION_PYTHON_TERRAFORM.md section 4):
``AUTH_MODE COGNITO_USER_POOL_ID COGNITO_CLIENT_ID DATABASE_URL DB_HOST DB_NAME DB_USER
DB_REGION WEB_ORIGIN SEED_DEMO LOG_LEVEL STAGE`` (plus ``HOST`` and ``PORT`` for the local server).

``EXECUTION_HANDOFF`` picks how an accepted paper bet is sent: ``in-process`` (the default, used
locally and in tests: the API calls the paper adapter itself) or ``queue`` (what Terraform sets on
AWS: the API sends only the intent id to ``EXECUTION_QUEUE_URL`` and the execution Lambda places it).

``AI_MODE`` picks how the optional AI analyst runs (ADR 0020): ``off``, ``inline`` (the default when
``STAGE=local``: the API runs the job itself, keys from ``ANTHROPIC_API_KEY`` and ``OPENAI_API_KEY``)
or ``queue`` (what Terraform sets on AWS: the job goes to ``AI_QUEUE_URL``, the analyst Lambda writes
the result to the bucket ``AI_RESULTS_BUCKET``). Everywhere else the default is ``off``.

``AUTH_MODE=cognito-gateway`` is what Terraform sets on AWS: API Gateway verifies the token and the
API trusts the claims in the gateway event (docs/DECISIONS/0016-gateway-verified-claims.md).

Every problem is reported in plain words and the app refuses an unsafe combination:
``AUTH_MODE=dev`` lets anyone in without a password, so it is only allowed when ``STAGE=local``.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Any, Literal

AuthMode = Literal["dev", "cognito", "cognito-gateway"]
ExecutionHandoff = Literal["in-process", "queue"]
AiMode = Literal["off", "inline", "queue"]

_TRUE = {"true", "1", "yes"}
_FALSE = {"false", "0", "no"}
_LOG_LEVELS = {
    "fatal": logging.CRITICAL,
    "critical": logging.CRITICAL,
    "error": logging.ERROR,
    "warn": logging.WARNING,
    "warning": logging.WARNING,
    "info": logging.INFO,
    "debug": logging.DEBUG,
    "trace": logging.DEBUG,
    "silent": logging.CRITICAL + 10,
}
_ORIGIN_RE = re.compile(r"^https?://[^\s/]+$")
_QUEUE_URL_RE = re.compile(r"^https://[^\s/]+/\d+/[A-Za-z0-9_-]+$")
_BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")


class ConfigError(Exception):
    """The settings are not valid. The message is written for a non-expert."""


@dataclass(frozen=True)
class CognitoConfig:
    user_pool_id: str
    client_id: str

    @property
    def region(self) -> str:
        return self.user_pool_id.split("_", 1)[0]

    @property
    def issuer(self) -> str:
        return f"https://cognito-idp.{self.region}.amazonaws.com/{self.user_pool_id}"

    @property
    def jwks_url(self) -> str:
        return f"{self.issuer}/.well-known/jwks.json"


@dataclass(frozen=True)
class AppConfig:
    stage: str
    auth_mode: AuthMode
    cognito: CognitoConfig | None
    web_origin: str
    seed_demo: bool
    log_level: str
    host: str
    port: int
    execution_handoff: ExecutionHandoff = "in-process"
    execution_queue_url: str | None = None
    ai_mode: AiMode = "off"
    ai_queue_url: str | None = None
    ai_results_bucket: str | None = None

    @property
    def is_local(self) -> bool:
        return self.stage == "local"

    @property
    def log_level_number(self) -> int:
        return _LOG_LEVELS[self.log_level]


def _get(env: Mapping[str, str], key: str) -> str | None:
    value = env.get(key)
    if value is None or value.strip() == "":
        return None
    return value.strip()


def load_config(env: Mapping[str, str] | None = None) -> AppConfig:
    """Parse and check the configuration. Raises :class:`ConfigError` with a plain message."""
    e = os.environ if env is None else env
    problems: list[str] = []

    stage = (_get(e, "STAGE") or "unknown").lower()

    auth_raw = (_get(e, "AUTH_MODE") or "dev").lower()
    if auth_raw not in ("dev", "cognito", "cognito-gateway"):
        problems.append("- AUTH_MODE: use dev, cognito or cognito-gateway.")
        auth_raw = "dev"

    port = 4000
    port_raw = _get(e, "PORT")
    if port_raw is not None:
        if port_raw.isdigit() and 1 <= int(port_raw) <= 65535:
            port = int(port_raw)
        else:
            problems.append("- PORT: must be a whole number from 1 to 65535.")

    web_origin = _get(e, "WEB_ORIGIN") or "http://localhost:5173"
    if not _ORIGIN_RE.match(web_origin):
        problems.append("- WEB_ORIGIN: must look like https://example.com (no path, no trailing slash).")

    seed_raw = _get(e, "SEED_DEMO")
    seed_demo = stage == "local"
    if seed_raw is not None:
        if seed_raw.lower() in _TRUE:
            seed_demo = True
        elif seed_raw.lower() in _FALSE:
            seed_demo = False
        else:
            problems.append("- SEED_DEMO: use true or false.")

    log_level = (_get(e, "LOG_LEVEL") or "info").lower()
    if log_level not in _LOG_LEVELS:
        problems.append("- LOG_LEVEL: use fatal, error, warn, info, debug, trace or silent.")
        log_level = "info"

    handoff_raw = (_get(e, "EXECUTION_HANDOFF") or "in-process").lower()
    queue_url = _get(e, "EXECUTION_QUEUE_URL")
    handoff: ExecutionHandoff = "in-process"
    if handoff_raw == "queue":
        handoff = "queue"
        if queue_url is None or not _QUEUE_URL_RE.match(queue_url):
            problems.append(
                "- EXECUTION_QUEUE_URL: EXECUTION_HANDOFF=queue needs the execution queue URL, "
                "like https://sqs.eu-north-1.amazonaws.com/123456789012/bet-ai-dev-execution."
            )
    elif handoff_raw != "in-process":
        problems.append("- EXECUTION_HANDOFF: use in-process or queue.")

    ai_raw = (_get(e, "AI_MODE") or ("inline" if stage == "local" else "off")).lower()
    ai_queue_url = _get(e, "AI_QUEUE_URL")
    ai_bucket = _get(e, "AI_RESULTS_BUCKET")
    ai_mode: AiMode = "off"
    if ai_raw == "queue":
        ai_mode = "queue"
        if ai_queue_url is None or not _QUEUE_URL_RE.match(ai_queue_url):
            problems.append("- AI_QUEUE_URL: AI_MODE=queue needs the AI queue URL.")
        if ai_bucket is None or not _BUCKET_RE.match(ai_bucket):
            problems.append("- AI_RESULTS_BUCKET: AI_MODE=queue needs the AI results bucket name.")
    elif ai_raw == "inline":
        ai_mode = "inline"
    elif ai_raw != "off":
        problems.append("- AI_MODE: use off, inline or queue.")

    if problems:
        raise ConfigError("The API settings are not valid:\n" + "\n".join(problems))

    auth_mode: AuthMode = "dev"
    if auth_raw == "cognito":
        auth_mode = "cognito"
    elif auth_raw == "cognito-gateway":
        auth_mode = "cognito-gateway"
    if auth_mode == "dev" and stage != "local":
        raise ConfigError(
            "Refusing to start: AUTH_MODE=dev lets anyone in without a password, so it is only "
            "allowed when STAGE=local. Set STAGE=local for development, or AUTH_MODE=cognito-gateway with "
            "COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID."
        )
    cognito: CognitoConfig | None = None
    if auth_mode in ("cognito", "cognito-gateway"):
        pool, client = _get(e, "COGNITO_USER_POOL_ID"), _get(e, "COGNITO_CLIENT_ID")
        if not pool or not client:
            raise ConfigError(f"AUTH_MODE={auth_mode} needs both COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID.")
        region = pool.split("_", 1)[0]
        if "_" not in pool or not region:
            raise ConfigError(
                "COGNITO_USER_POOL_ID must look like eu-north-1_AbCdEfGhI (it holds the region)."
            )
        cognito = CognitoConfig(user_pool_id=pool, client_id=client)

    return AppConfig(
        stage=stage,
        auth_mode=auth_mode,
        cognito=cognito,
        web_origin=web_origin,
        seed_demo=seed_demo,
        log_level=log_level,
        host=_get(e, "HOST") or "127.0.0.1",
        port=port,
        execution_handoff=handoff,
        execution_queue_url=queue_url if handoff == "queue" else None,
        ai_mode=ai_mode,
        ai_queue_url=ai_queue_url if ai_mode == "queue" else None,
        ai_results_bucket=ai_bucket if ai_mode == "queue" else None,
    )


def make_test_config(**over: Any) -> AppConfig:
    """Config for tests: local stage, dev auth, no seed unless asked."""
    base = AppConfig(
        stage="local",
        auth_mode="dev",
        cognito=None,
        web_origin="http://localhost:5173",
        seed_demo=False,
        log_level="silent",
        host="127.0.0.1",
        port=0,
    )
    return replace(base, **over)
