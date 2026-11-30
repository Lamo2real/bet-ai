"""Logging that never writes tokens, cookies or secrets.

``redact`` scrubs structured data by key name, ``scrub_text`` scrubs free text, and
``RedactingFilter`` applies both to every record of the ``betai`` loggers. Request logging never
prints headers or bodies in the first place; this is the second line of defence.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
from typing import Any

REDACTED = "[REDACTED]"

_SECRET_KEYS = re.compile(
    r"(password|secret|token|apikey|api_key|x-api-key|authorization|cookie|set-cookie|credential)",
    re.IGNORECASE,
)
_BEARER = re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_KEYVALUE = re.compile(
    r"((?:password|secret|token|apikey|api_key|authorization|cookie)\s*[=:]\s*)[^\s,;&]+", re.IGNORECASE
)

#: Standard LogRecord attributes: everything else on a record came from ``extra=``.
_STANDARD = set(logging.LogRecord("x", 0, "x", 0, "", None, None).__dict__) | {"message", "asctime"}


def scrub_text(text: str) -> str:
    return _KEYVALUE.sub(rf"\1{REDACTED}", _BEARER.sub(rf"\1{REDACTED}", text))


def redact(value: Any) -> Any:
    """Copy of ``value`` with every secret-looking key replaced and every string scrubbed."""
    if isinstance(value, dict):
        return {
            k: (REDACTED if isinstance(k, str) and _SECRET_KEYS.search(k) else redact(v))
            for k, v in value.items()
        }
    if isinstance(value, list | tuple):
        return [redact(v) for v in value]
    if isinstance(value, str):
        return scrub_text(value)
    return value


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = scrub_text(record.getMessage())
        record.args = None
        for key in set(record.__dict__) - _STANDARD:
            record.__dict__[key] = redact(record.__dict__[key])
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


def configure_logging(level: int) -> None:
    """Set the level of the ``betai`` loggers and attach the redaction filter to the handlers.

    Logger filters do not apply to records of child loggers, so the filter sits on the handlers.
    On Lambda the runtime owns the handlers (and formats JSON itself); elsewhere we write JSON
    lines to stderr.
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
        handlers = logger.handlers
    for h in handlers:
        if not any(isinstance(f, RedactingFilter) for f in h.filters):
            h.addFilter(RedactingFilter())
