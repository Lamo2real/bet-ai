"""Manage the local development PostgreSQL (embedded, no Docker, no admin rights).

python backend/scripts/dev_db.py start     start or reuse, create the database, run migrations
python backend/scripts/dev_db.py url       print the SQLAlchemy URL (starts the server if needed)
python backend/scripts/dev_db.py stop      stop the server
python backend/scripts/dev_db.py reset     stop, delete all local data, start fresh and migrate
"""

from __future__ import annotations

import argparse
import sys

from betai.db.local import (
    reset_local_postgres,
    resolve_data_dir,
    start_local_postgres,
    stop_local_postgres,
)
from betai.db.migrate import migrate
from betai.db.session import create_url_engine


def _migrate(url: str) -> None:
    engine = create_url_engine(url)
    try:
        migrate(engine)
    finally:
        engine.dispose()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("command", choices=["start", "stop", "reset", "url"])
    args = parser.parse_args(argv)

    if args.command == "start":
        url = start_local_postgres()
        _migrate(url)
        print(f"Local PostgreSQL is running (data: {resolve_data_dir()}).")
        print(f"DATABASE_URL={url}")
    elif args.command == "url":
        print(start_local_postgres())
    elif args.command == "stop":
        print("Stopped." if stop_local_postgres() else "Nothing to stop (no local data yet).")
    else:
        url = reset_local_postgres()
        _migrate(url)
        print("Local PostgreSQL was reset and migrated.")
        print(f"DATABASE_URL={url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
