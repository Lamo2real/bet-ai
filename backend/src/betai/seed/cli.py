"""DEMO seed command.

    python -m betai.seed.cli            create the DEMO world if it does not exist yet
    python -m betai.seed.cli --reset    remove the DEMO world and build a fresh one

Needs a database: ``DATABASE_URL``, or ``STAGE=local`` for the embedded local PostgreSQL.
Refuses to run when ``STAGE=prod``.
"""

from __future__ import annotations

import argparse
import sys

from betai.db.migrate import migrate
from betai.db.session import get_engine, get_session_factory
from betai.seed.demo import (
    SeedRefused,
    demo_users,
    ensure_demo_data,
    is_demo_seeded,
    refuse_in_prod,
    reset_demo_data,
    seed_demo,
)
from betai.services.basics import LOCAL_USER
from betai.util import system_clock


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--reset", action="store_true", help="remove the DEMO world and rebuild it")
    args = parser.parse_args(argv)

    try:
        return _run(reset=args.reset)
    except SeedRefused as refused:
        print(refused, file=sys.stderr)
        return 1


def _run(*, reset: bool) -> int:
    refuse_in_prod(None)  # before the migration, so a prod database is never touched
    engine = get_engine()
    migrate(engine)
    now = system_clock()
    with get_session_factory()() as session:
        if reset:
            # A rebuild keeps every user who had DEMO data (user rows are never deleted).
            keep = [LOCAL_USER.id, *(u for u in demo_users(session) if u != LOCAL_USER.id)]
            if is_demo_seeded(session):
                reset_demo_data(session, now)
                print("Old DEMO data removed.")
            summary = seed_demo(session, now, user_ids=keep, log=print)
        else:
            summary = ensure_demo_data(session, now, log=print)
        if summary.skipped:
            print('DEMO data already exists. Use "--reset" to rebuild it.')
    return 0


if __name__ == "__main__":
    sys.exit(main())
