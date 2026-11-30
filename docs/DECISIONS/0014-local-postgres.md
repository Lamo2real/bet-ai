# ADR 0014: Local PostgreSQL through an embedded pip package

- Status: Accepted
- Date: 2026-11-30

## Context

ADR 0013 moves persistence to SQLAlchemy and Alembic on PostgreSQL (Aurora in AWS). Tests and local development need a real PostgreSQL (SQLite and mocks do not run our partial unique index, `NULLS NOT DISTINCT` constraint, jsonb or triggers). The development machine is Windows 11 where Docker Desktop is installed but its daemon is not running, and anyone who clones the repo must be able to start the database without admin rights.

## Options tried (on the Windows 11 development machine, Python 3.13)

| Order | Option | Result |
|---|---|---|
| a | `pgserver` (PyPI) | **Not installable.** `pip install pgserver` finds no distribution for Windows (`from versions: none`), because the project publishes no Windows wheels. |
| a2 | `pixeltable-pgserver` (maintained fork of pgserver, import name `pixeltable_pgserver`) | **Works.** Wheel installs from PyPI, ships PostgreSQL 16.15 binaries for Windows (also macOS and Linux), starts on `127.0.0.1` with a random free port, no admin rights, no service, no Docker. Proven by starting it, creating the schema through Alembic (35 tables, triggers) and running queries and the whole test suite. |
| b | `postgresql-wheel` | Not installable (`no matching distribution`). Not pursued further. |
| b2 | `testing.postgresql` | Installs, but needs PostgreSQL binaries already on the machine. Not self contained. |
| c | docker compose | Not tried as primary: the daemon is not running and starting Docker Desktop may need admin rights. Kept as a documented alternative (see below). |

The first option that actually works is the fork in (a2), so the search stopped there.

## Decision

Use **`pixeltable-pgserver`** (in the optional dependency group `db`) through `betai.db.local`:

- `start_local_postgres()` starts or reuses a server whose data is in `backend/.data/postgres`, creates the database `betai` and returns a SQLAlchemy URL (`postgresql+psycopg://...`). The server keeps running after the process exits (`cleanup_mode=None`), so the next command reuses it.
- `backend/scripts/dev_db.py start|stop|reset|url` wraps it. `reset` deletes the data directory and starts clean.
- `STAGE=local` uses it automatically unless `DATABASE_URL` is set. `DATABASE_URL` can point at any PostgreSQL 15 or newer (for example the docker compose alternative).
- Tests start their own server in a temporary directory once per session, so they never touch the dev data.

Docker alternative: any `postgres:16` container with `DATABASE_URL=postgresql+psycopg://user:pass@localhost:5432/betai` works because the code only needs a URL. A compose file is not shipped because it is untested on this machine.

## Consequences

- No Docker, no admin rights, one `pip install -e "backend[db,dev]"`. Same PostgreSQL major version (16) on every developer machine. Aurora is also 16 or newer, and the schema needs 15 or newer (`NULLS NOT DISTINCT`).
- The package is a fork maintained by a third party (Pixeltable). If it stops being published, switch to the docker alternative: only `betai.db.local` changes.
- The wheel adds roughly 100 MB to the dev environment. It is a dev dependency only and is never part of the Lambda bundle (`boto3` and the embedded Postgres are imported lazily).
- Starting a server the first time takes a few seconds (initdb).
- `pixeltable_pgserver` keeps a process level handle table. After a stop, `reset` clears that handle by touching a private attribute, so a library upgrade may need a small fix in `local.py`. The test suite covers start and stop (session fixture); `reset` was verified by hand.
