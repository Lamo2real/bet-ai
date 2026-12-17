"""CLI: ``python -m betai.ingestion run --once``.

Reads ``SPORTMONKS_API_TOKEN`` and ``ODDS_API_KEY`` from the environment, uses ``DATABASE_URL`` (or
``STAGE=local`` for the embedded PostgreSQL), and prints a JSON summary. Tokens are never printed. The
database must be migrated first (the local API does it on start).
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from betai.ingestion.handler import run_once
from betai.ingestion.secret_providers import EnvSecretProvider
from betai.logs import configure_logging, parse_log_level


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m betai.ingestion")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="run ingestion")
    run.add_argument("--once", action="store_true", help="run exactly one cycle (required)")
    run.add_argument("--archive-dir", type=Path, help="keep raw dead-letter payloads in this folder")
    args = parser.parse_args(argv)
    if not args.once:
        parser.error("only --once is supported: schedule it (EventBridge) instead of looping here")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    # Without this the tokens build_providers registers with add_secret would reach the log
    # unscrubbed: the redaction filter only works on handlers configure_logging attached it to.
    configure_logging(parse_log_level(os.environ.get("LOG_LEVEL")) or logging.INFO, root_handlers=True)

    from betai.db.session import get_engine, get_session_factory
    from betai.ingestion.archive import LocalFileRawArchive

    engine = get_engine()
    env = dict(os.environ)
    archive = LocalFileRawArchive(args.archive_dir) if args.archive_dir else None
    with get_session_factory(engine)() as session:
        summary = run_once(session, env, EnvSecretProvider(env), archive=archive)
    json.dump(summary, sys.stdout, indent=2, default=str)
    sys.stdout.write("\n")
    return 1 if summary.get("errors") else 0


if __name__ == "__main__":
    raise SystemExit(main())
