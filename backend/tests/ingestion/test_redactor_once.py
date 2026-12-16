"""BE-3: a warm container runs many ingestion cycles. The redacting filter is installed once and
each cycle adds its secrets to it, so the filter lists never grow."""

from __future__ import annotations

import io
import logging

from betai.ingestion.handler import REDACTOR, build_providers
from betai.ingestion.secret_providers import DictSecretProvider

FIRST = "demo-token-first-0001"
SECOND = "demo-token-second-0002"


def _count(filters: list[object]) -> int:
    return sum(1 for f in filters if f is REDACTOR)


def test_build_providers_twice_installs_one_filter_and_redacts_both_secrets() -> None:
    root = logging.getLogger()
    stream = io.StringIO()
    extra = logging.StreamHandler(stream)
    root.addHandler(extra)
    betai_logger = logging.getLogger("betai")
    try:
        build_providers({}, DictSecretProvider({"SPORTMONKS_API_TOKEN": FIRST}))
        build_providers({}, DictSecretProvider({"ODDS_API_KEY": SECOND}))

        assert _count(betai_logger.filters) == 1
        assert all(_count(h.filters) == 1 for h in root.handlers)
        assert len([f for f in betai_logger.filters if type(f).__name__ == "RedactingFilter"]) == 1

        # A record from any betai logger reaches the root handlers, whose filter scrubs it.
        record = logging.LogRecord(
            "betai.ingestion", logging.INFO, __file__, 1, "tokens %s and %s", (FIRST, SECOND), None
        )
        extra.handle(record)
        out = stream.getvalue()
        assert "tokens" in out
        assert FIRST not in out and SECOND not in out
    finally:
        root.removeHandler(extra)
