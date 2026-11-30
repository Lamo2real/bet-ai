# bet-ai backend

Python 3.13 backend for bet-ai (see `docs/DECISIONS/0013-python-terraform-react-serverless.md` and `docs/MIGRATION_PYTHON_TERRAFORM.md`).

| Package | What it is |
|---|---|
| `betai.core` | pure domain logic (no I/O), ported from the TypeScript draft in `packages/core`. Runtime dependency: `pydantic>=2.9`. |
| `betai.db` | SQLAlchemy 2.0 models, Alembic migrations, local PostgreSQL. Extra: `db`. |
| API, services, adapters | arrive in later work packages |

## Setup

With a plain virtual environment (works everywhere):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[db,dev]"
```

With uv (`pip install uv`): `uv sync --extra db --extra dev`.

## Commands (run from `backend/`)

```powershell
pytest                              # core unit tests, parity tests and database tests
pytest tests/parity                 # only the TypeScript parity tests
pytest tests/db                     # database tests (start a real PostgreSQL)
ruff check .                        # lint (line length 110)
mypy --strict src/betai/core src/betai/db
```

## Domain core (`betai.core`)

```
src/betai/core/
  decimals.py       Decimal helpers, rounding policy, RangeError, float rejection
  schemas.py        pydantic models = the API contract (camelCase on the wire)
  numbers.py        Num: a Decimal field type that refuses floats
  timeutil.py       ISO timestamp parsing (integer milliseconds, no clock)
  odds.py confidence.py stake.py risk.py revalidate.py
  settings.py       DEFAULT_SETTINGS, merge, reset, SAFE_LIMIT_WARNINGS
  state_machine.py  transition table, IllegalTransitionError
  opportunity.py metrics.py
  strategies/       types, positions, poisson, defender_to_attacker, registry (11 skills)
tests/core/         ports of the 128 TypeScript tests (plus the no-float guard)
tests/parity/       fixtures/*.json from the TypeScript code, and test_parity.py
```

Conventions:

- snake_case in Python, camelCase on the wire. Models use aliases with `populate_by_name=True`. Dump with `model_dump(by_alias=True, mode="json")`.
- Money, odds and probabilities are decimal strings on the wire. Models keep the canonical wire string (so `"5.00"` stays `"5.00"`); calculations use `Decimal` at precision 40, banker's rounding (stakes round down). Floats are rejected (`TypeError` from functions, `ValidationError` from models). `tests/core/test_no_float.py` scans `betai.core` for floats.
- Errors: `RangeError` (a `ValueError`) and `IllegalTransitionError` carry the same messages as the TypeScript code. Invalid settings raise pydantic `ValidationError`.
- Pure: functions take `now` as a parameter and never read the clock.

### Parity fixtures

`tests/parity/fixtures/*.json` are generated from the TypeScript implementation and committed, so the TypeScript draft can be deleted later. To regenerate (needs `npm ci` at the repo root):

```powershell
cd packages/core
npx tsx scripts/export-parity-fixtures.ts
```

Then run `pytest tests/parity` from `backend/`. Each case is `{name, fn, input, expected}` or `{name, fn, input, error}`.

### Known differences from the TypeScript draft

- `dec()` accepts decimal strings and ints only. decimal.js also accepts hex strings such as `"0x10"` and JavaScript numbers; Python rejects both on purpose.
- Plain numbers in confidence and strategy inputs are `Decimal` (floats rejected), so `toFixed(1)` style notes use exact decimal half-up rounding. JavaScript rounds the binary float, so a tie such as 1.15 could print differently there.
- `email` fields use a simple pattern instead of zod's full email check.

## Database (`betai.db`)

SQLAlchemy 2.0 models, Alembic migrations and a local PostgreSQL that needs no Docker and no admin rights. Design: [docs/DATA_MODEL.md](../docs/DATA_MODEL.md). Why this local database: [ADR 0014](../docs/DECISIONS/0014-local-postgres.md).

### Local database commands

```powershell
.venv\Scripts\python scripts\dev_db.py start
.venv\Scripts\python scripts\dev_db.py url
.venv\Scripts\python scripts\dev_db.py stop
.venv\Scripts\python scripts\dev_db.py reset
```

- `start` starts or reuses PostgreSQL 16 (data in `backend/.data/postgres`, git ignored), creates the database `betai`, runs the migrations and prints `DATABASE_URL`.
- `url` prints the SQLAlchemy URL. `stop` stops the server. `reset` deletes all local data and starts clean.
- With `STAGE=local` and no `DATABASE_URL`, `betai.db.session.get_engine()` starts the local server by itself. Set `DATABASE_URL` to use any other PostgreSQL 15 or newer.

### Connection modes (`betai.db.session`)

| Mode | When | How |
|---|---|---|
| URL | `DATABASE_URL` set, or `STAGE=local` | normal pooled engine |
| Aurora IAM | `DB_HOST DB_NAME DB_USER DB_REGION` set (optional `DB_PORT`) | token from boto3 `generate_db_auth_token` for every new connection, SSL required, `NullPool`. boto3 is imported only in this mode. The token is never logged and never stored in the URL. |

`get_session_factory()` returns a SQLAlchemy `sessionmaker`. Odds, probabilities and money are `decimal.Decimal`, never float.

### Migrations

```powershell
$env:STAGE = "local"
.venv\Scripts\python -m alembic -c alembic.ini upgrade head
.venv\Scripts\python -m alembic -c alembic.ini revision --autogenerate -m "what changed"
```

The app (at local start) and the migrate Lambda call `betai.db.migrate.migrate(engine)`, which runs Alembic programmatically and is safe to repeat. `0001_initial_schema` creates all 35 tables and the immutability triggers (raw SQL). Review every autogenerated revision and add triggers by hand.

The database tests run against a real PostgreSQL started in a temporary directory (never SQLite).
