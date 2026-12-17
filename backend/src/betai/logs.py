"""Logging that never writes tokens, cookies or secrets. The only redaction module.

``scrub_text`` scrubs free text, ``redact`` scrubs structured data by key name, and
``RedactingFilter`` applies both to every record that reaches a ``betai`` handler.
``configure_logging`` installs one shared filter, and ``add_secret`` teaches it a value to hide
(a provider token read at run time). Request logging never prints headers or bodies in the first
place; this is the second line of defence.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
from collections.abc import Iterable
from typing import Any

REDACTED = "[REDACTED]"

#: ``LOG_LEVEL`` values (any case). ``off`` silences the ``betai`` loggers (tests, the OpenAPI export).
LOG_LEVELS: dict[str, int] = {
    "critical": logging.CRITICAL,
    "error": logging.ERROR,
    "warning": logging.WARNING,
    "info": logging.INFO,
    "debug": logging.DEBUG,
    "off": logging.CRITICAL + 10,
}

_SECRET_KEYS = re.compile(
    r"(password|secret|token|apikey|api_key|x-api-key|authorization|cookie|set-cookie|credential)",
    re.IGNORECASE,
)
_BEARER = re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_KEYVALUE = re.compile(
    r"((?:password|secret|token|apikey|api_key|api_token|access_token|authorization|cookie)\s*[=:]\s*)"
    r"[^\s,;&\"']+",
    re.IGNORECASE,
)
_JWT = re.compile(r"eyJ[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]*")

#: Standard LogRecord attributes: everything else on a record came from ``extra=``.
_STANDARD = set(logging.LogRecord("x", 0, "x", 0, "", None, None).__dict__) | {"message", "asctime"}


def scrub_text(text: str, secrets: Iterable[str] = ()) -> str:
    """``text`` without known secret values, bearer tokens, JWTs and ``key=value`` secrets."""
    out = text
    for secret in secrets:
        if secret:
            out = out.replace(secret, REDACTED)
    out = _BEARER.sub(rf"\1{REDACTED}", out)
    out = _KEYVALUE.sub(rf"\1{REDACTED}", out)
    return _JWT.sub(REDACTED, out)


def redact(value: Any, secrets: Iterable[str] = ()) -> Any:
    """Copy of ``value`` with every secret-looking key replaced and every string scrubbed."""
    known = tuple(secrets)
    if isinstance(value, dict):
        return {
            k: (REDACTED if isinstance(k, str) and _SECRET_KEYS.search(k) else redact(v, known))
            for k, v in value.items()
        }
    if isinstance(value, list | tuple):
        return [redact(v, known) for v in value]
    if isinstance(value, str):
        return scrub_text(value, known)
    return value


class RedactingFilter(logging.Filter):
    """Scrubs the message and every ``extra=`` field. Attach it to handlers: logger filters do not
    apply to records of child loggers."""

    def __init__(self, secrets: Iterable[str] = ()) -> None:
        super().__init__()
        self._secrets: set[str] = {s for s in secrets if s}

    def add_secret(self, secret: str) -> None:
        if secret:
            self._secrets.add(secret)

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = scrub_text(record.getMessage(), self._secrets)
        record.args = None
        for key in set(record.__dict__) - _STANDARD:
            record.__dict__[key] = redact(record.__dict__[key], self._secrets)
        return True


class JsonFormatter(logging.Formatter):
    """One JSON object per line (local and container runs; Lambda has its own JSON logging)."""

    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, Any] = {
            "time": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key in set(record.__dict__) - _STANDARD:
            data[key] = record.__dict__[key]
        if record.exc_info:
            data["error"] = scrub_text(self.formatException(record.exc_info))
        return json.dumps(data, default=str)


#: The one filter ``configure_logging`` installs. A set of secrets, so a warm Lambda that registers
#: the same token on every run does not grow it.
_FILTER = RedactingFilter()


def add_secret(secret: str) -> None:
    """Hide ``secret`` in every later log line that passes a configured handler."""
    _FILTER.add_secret(secret)


def parse_log_level(raw: str | None) -> int | None:
    """The level for a ``LOG_LEVEL`` value (default info), or None when the name is unknown."""
    return LOG_LEVELS.get((raw or "info").strip().lower())


def configure_logging(level: int, *, root_handlers: bool = False) -> None:
    """Set the level of the ``betai`` loggers and attach the redaction filter to the handlers.

    On Lambda the runtime owns the handlers (and formats JSON itself); elsewhere we write JSON
    lines to stderr. ``root_handlers`` also filters the root handlers a CLI set up with
    ``basicConfig``, so library loggers (httpx logs every request URL) are scrubbed too. Safe to
    call more than once: the filter is attached only once per handler.
    """
    logger = logging.getLogger("betai")
    logger.setLevel(level)
    if os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        handlers = logging.getLogger().handlers
    else:
        if not logger.handlers:
            handler = logging.StreamHandler(sys.stderr)
            handler.setFormatter(JsonFormatter())
            logger.addHandler(handler)
            logger.propagate = False
        handlers = list(logger.handlers)
        if root_handlers:
            handlers += logging.getLogger().handlers
    for h in handlers:
        if _FILTER not in h.filters:
            h.addFilter(_FILTER)
