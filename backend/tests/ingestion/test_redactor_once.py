"""BE-3: a warm container runs many ingestion cycles. The one redacting filter (``betai.logs``) is
attached once per handler and each cycle adds its secrets to it, so the filter lists never grow."""

from __future__ import annotations

import io
import logging

import pytest

from betai.ingestion.handler import build_providers
from betai.ingestion.secret_providers import EnvSecretProvider
from betai.logs import RedactingFilter, configure_logging

FIRST = "demo-token-first-0001"
SECOND = "demo-token-second-0002"


def _count(filters: list[object]) -> int:
    return sum(1 for f in filters if isinstance(f, RedactingFilter))


def test_two_cycles_attach_one_filter_and_redact_both_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "betai-test-ingestion")  # Lambda owns the handlers
    root = logging.getLogger()
    stream = io.StringIO()
    extra = logging.StreamHandler(stream)
    root.addHandler(extra)
    betai_logger = logging.getLogger("betai")
    level = betai_logger.level
    try:
        for secrets in ({"SPORTMONKS_API_TOKEN": FIRST}, {"ODDS_API_KEY": SECOND}):
            configure_logging(logging.INFO)
            build_providers({}, EnvSecretProvider(secrets))

        assert _count(extra.filters) == 1

        record = logging.LogRecord(
            "betai.ingestion", logging.INFO, __file__, 1, "tokens %s and %s", (FIRST, SECOND), None
        )
        extra.handle(record)
        out = stream.getvalue()
        assert "tokens" in out
        assert FIRST not in out and SECOND not in out
    finally:
        root.removeHandler(extra)
        betai_logger.setLevel(level)
