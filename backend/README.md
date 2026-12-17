# bet-ai backend

Python 3.13 backend for bet-ai (see `docs/DECISIONS/0013-python-terraform-react-serverless.md` and `docs/MIGRATION_PYTHON_TERRAFORM.md`).

| Package | What it is |
|---|---|
| `betai.core` | pure domain logic (no I/O), ported from the original TypeScript draft (removed, ADR 0013). Runtime dependency: `pydantic>=2.9`. |
| `betai.db` | SQLAlchemy 2.0 models, Alembic migrations, local PostgreSQL. Extra: `db`. |
| `betai.adapters` | bookmaker adapters. Only the paper adapter exists, LIVE has none. |
| `betai.services` | recommendation engine, ACCEPT BET and DON'T BET (the bet execution service), reconciliation, settlement, settings, accounts, notifications, performance, health. |
| `betai.api` | FastAPI app factory `betai.api.app:create_app` (all routes under `/v1`), auth, hardening, Lambda handler `betai.api.lambda_handler.handler`. |
| `betai.seed` | DEMO seed (fictional clubs, players, bookmakers), built through the real engine and execution flow, with one fictional scenario per pre-match strategy skill. |
| `betai.execution` | the execution queue handoff (ADR 0018): the message format (`{"intentId"}` only), the SQS sender the API uses with `EXECUTION_HANDOFF=queue`, and the execution worker Lambda `betai.execution.lambda_handler.handler`, which hands each message to `execute_queued_intent` in the execution service with the paper adapter only. |

## Setup

From the repository root, `npm run setup` does all of this for you (virtual environment plus `pip install -e ".[db,dev]"`). By hand:

With uv (`pip install uv`), which is what CI does:

```powershell
cd backend
uv sync --group dev
```

With a plain virtual environment (works everywhere):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -e . --group dev
```

(`pip install --group` needs pip 25.1 or newer. Otherwise use `pip install -e ".[db,dev]"`.) The runtime dependencies (FastAPI, Mangum, SQLAlchemy, psycopg, boto3, PyJWT) are in `[project].dependencies`; the `dev` group adds pytest, ruff, mypy, httpx and the embedded PostgreSQL used by the tests and local development.

## Commands (run from `backend/`)

```powershell
uv run pytest                        # all tests (starts a real PostgreSQL, about 6 to 9 minutes)
uv run pytest tests/core tests/parity   # fast: pure logic and the parity fixtures
uv run pytest -m "not slow"          # everything that needs no database and builds no package
uv run pytest tests/api              # API, execution safety, seed, hardening tests
uv run pytest --cov=betai --cov-report=term-missing   # with coverage
```

Tests that use a database fixture are marked `slow` automatically (`tests/conftest.py`). From the repo root the same filter is `npm run test:backend -- -m "not slow"`. Shared test helpers live in `tests/support/` (database templates, recorded HTTP, provider fixtures, Cloudbet and evaluation builders).

```
uv run ruff check .                  # lint (line length 110)
uv run ruff format --check .
uv run mypy --strict src/betai/core  # what CI runs (the whole of src/betai also passes --strict)
uv run python scripts/export_openapi.py   # write openapi.json (CI fails if it changed)
uv run python scripts/build_lambda.py     # build dist/api.zip
```

## Run the API locally

```powershell
cd backend
$env:STAGE = "local"
uv run betai-api                     # or: uv run uvicorn betai.api.app:create_app --factory --port 4000
```

- Listens on `http://127.0.0.1:4000` (`HOST`, `PORT`). Interactive docs at `/docs` (local stage only).
- With `STAGE=local` and no `DATABASE_URL` it starts the embedded PostgreSQL, runs the migrations, and seeds the DEMO world (`SEED_DEMO`, on by default locally). Tips expire after 30 minutes, so a stale DEMO world is rebuilt at the next start (`uv run python -m betai.seed.cli --reset` rebuilds it now).
- `AUTH_MODE=dev` (the default) signs in one local user with no password and is refused unless `STAGE=local`.
- Quick check: `curl http://127.0.0.1:4000/v1/health`, then `curl http://127.0.0.1:4000/v1/recommendations?status=AWAITING_USER`.

### Environment variables

Names are shared with Terraform and `docs/MIGRATION_PYTHON_TERRAFORM.md` section 4.

| Variable | Meaning |
|---|---|
| `STAGE` | `local`, `dev`, `test` or `prod`. Dev sign-in and the embedded database are only allowed on `local`. |
| `AUTH_MODE` | `dev` (local only) or `cognito`. |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` | needed for `AUTH_MODE=cognito`. Access tokens are verified against the pool's JWKS (RS256, issuer, expiry, `token_use=access`, `client_id`), keys cached. |
| `DATABASE_URL` | local PostgreSQL URL (`postgresql+psycopg://...`). |
| `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_REGION` | Aurora with IAM authentication (token per connection, SSL required, no password). |
| `WEB_ORIGIN` | the only origin CORS allows (default `http://localhost:5173`). |
| `SEED_DEMO` | `true` or `false`. Default `true` on the local stage only. Never seeds when `STAGE=prod`. |
| `BETAI_LOCAL_PG_DIR` | local stage only: directory for the embedded PostgreSQL data. Default `backend/.data/postgres`. The Playwright suite points it at a throwaway folder. |
| `LOG_LEVEL` | `critical error warning info debug off` (any case, default `info`). |
| `HOST`, `PORT` | local server only. |
| `EXECUTION_HANDOFF` | `in-process` (default: the API places the paper bet itself, used locally and in tests) or `queue` (Terraform on AWS: the API stores the intent, sends only its id to the execution queue and answers SUBMISSION_PENDING; the execution Lambda places it). |
| `EXECUTION_QUEUE_URL` | needed for `EXECUTION_HANDOFF=queue`: the execution SQS queue URL. The API refuses to start in queue mode without a valid one. |

### Lambda

`python scripts/build_lambda.py` writes `dist/api.zip` (git ignored): runtime dependencies as Linux wheels (default arm64, because the Terraform function is arm64; `--arch x86_64` for the other), `betai/` and the migrations (as `migrations/`). Handler: `betai.api.lambda_handler.handler` (Mangum). The same zip serves the execution Lambda (`betai.execution.lambda_handler.handler`) and the reconciliation Lambda (`betai.services.reconcile_job.handler`). The script needs only the standard library and `pip` or `uv`. `--skip-install` packages just our code, for quick checks.

Direct invocations (not reachable over HTTP): `{"betaiAction": "migrate"}` runs the Alembic migrations, `{"betaiAction": "seed"}` builds the DEMO data (refused when `STAGE=prod`).

### OpenAPI

`backend/openapi.json` is the contract for the web app. Regenerate it after any route or schema change: `uv run python scripts/export_openapi.py` (`--check` verifies without writing). The output is sorted and uses LF line endings so it is identical on every platform.

## API and services (`betai.api`, `betai.services`)

```
src/betai/api/        app.py (create_app, app), config.py, auth.py, deps.py, errors.py, contracts.py,
                      middleware.py (security headers, 64 KB body limit, rate limit), logs.py (redaction),
                      limits.py (per-user ACCEPT BET and DON'T BET rate limits, in memory per instance),
                      lambda_handler.py, server.py, routes/{read,recommendations,settings}.py
src/betai/services/   engine, execution, settlement, recommendations, bets (wallet), settings, ...
src/betai/seed/       world.py (fictional data), demo.py (seed built through the engine), cli.py
tests/api/            API, execution, execution safety, execution queue, hardening, seed and packaging tests
```

Routes (all under `/v1`, the full list with purposes is in `docs/ARCHITECTURE.md` section 6): `GET health`, `me`, `overview`, `recommendations`, `recommendations/{id}`, `bets`, `bets/{id}`, `fixtures`, `accounts`, `performance`, `notifications`, `settings`, `system/health`; `POST recommendations/{id}/accept`, `recommendations/{id}/reject`, `notifications/{id}/read`, `settings/reset`, `stop`; `PATCH settings`. Every error is `{"error": {"code", "message", "details"?}}` with a message for a non-expert.

Test design: API tests clone a migrated (and seeded) template database for every test, so every commit is real and tests never share rows. The seeded template is built once per run through the real engine. Concurrency tests use threads with separate sessions. Source scans keep adapters out of everything except the execution service.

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
  strategies/       types, positions, poisson, defender_to_attacker, position_mismatch, formation_change, set_piece_responsibility, goalkeeper_change, registry (12 skills)
tests/core/         unit tests of the pure core (plus the no-float guard)
tests/parity/       fixtures/*.json (frozen expected outputs) and test_parity.py
```

Conventions:

- snake_case in Python, camelCase on the wire. Models use aliases with `populate_by_name=True`. Dump with `model_dump(by_alias=True, mode="json")`.
- Money, odds and probabilities are decimal strings on the wire. Models keep the canonical wire string (so `"5.00"` stays `"5.00"`); calculations use `Decimal` at precision 40, banker's rounding (stakes round down). Floats are rejected (`TypeError` from functions, `ValidationError` from models). `tests/core/test_no_float.py` scans `betai.core` for floats.
- Errors: `RangeError` (a `ValueError`) and `IllegalTransitionError` carry fixed, plain-language messages. Invalid settings raise pydantic `ValidationError`.
- Pure: functions take `now` as a parameter and never read the clock.

### Parity fixtures

`tests/parity/fixtures/*.json` were generated once from the original TypeScript implementation and are committed. They are frozen expected outputs: the Python core must keep returning exactly these results, so a behaviour change in `betai.core` shows up as a parity failure. The TypeScript code and its export script were deleted under ADR 0013, so the fixtures are edited by hand only when a behaviour change is intended (explain it in the commit). Each case is `{name, fn, input, expected}` or `{name, fn, input, error}`. Run them with `pytest tests/parity` from `backend/`.

### Known differences from the original TypeScript draft (historical)

- `dec()` accepts decimal strings and ints only. decimal.js also accepts hex strings such as `"0x10"` and JavaScript numbers; Python rejects both on purpose.
- Plain numbers in confidence and strategy inputs are `Decimal` (floats rejected), so `toFixed(1)` style notes use exact decimal half-up rounding. JavaScript rounds the binary float, so a tie such as 1.15 could print differently there.
- `email` fields use a simple pattern instead of zod's full email check.
- Deliberate difference (hardening, not historical): settings models reject unknown keys (`extra="forbid"`) and negative or huge limits and stakes. The TypeScript draft silently dropped unknown keys. The parity case `mergeSettings unknown key stripped` stays in the frozen fixture file; `tests/parity/test_parity.py` lists it in `KNOWN_DIFFERENCES` and expects a validation error instead. Regression tests: `tests/api/test_currency_and_settings_validation.py`.
- Deliberate difference: `check_risk` has an optional `openStakesToday` input and the daily loss limit counts it (settled loss plus open stakes placed today plus this stake). Without that input (every frozen parity case) the result is identical to the draft. Tests: `tests/core/test_risk.py`, `tests/api/test_daily_loss_limit.py`.
- Deliberate difference (staking update, research report "Kelly, then cut it"): settings gained `money.stake.roundTo` (default null) and `money.limits.maxStakePercentOfBankroll` (default "1.00"), the default stake method is quarter Kelly, `SAFE_LIMIT_WARNINGS` has a bankroll cap rule after the biggest-bet rule, `compute_stake` returns a short `summary` and `check_risk` needs a `bankroll`. `tests/parity/test_parity.py` switches the new parts off for the frozen stake and risk cases (cap at 100% of the bankroll, a bankroll no stake reaches, `summary` dropped) and adds the new defaults to the expected settings (`with_staking_update`), so everything the frozen cases cover still matches exactly. Tests for the new behaviour: `tests/core/test_stake.py`, `tests/core/test_risk.py`, `tests/core/test_settings.py`.
- Deliberate difference: value gates (`betai.core.value_gates`). `evaluate_opportunity` raises the EV bar by an odds band multiplier and a skill floor, and returns NO_BET when our probability does not lead the fair market probability by `picks.minEdgeOverFair` (this replaced a risk note). The frozen `evaluateOpportunity` cases that use odds above 3.00 now pin flat odds bands (multipliers 1.00) in their input so their frozen output still holds; the frozen case "recommend margin higher than ours" (fair probability above ours) is renamed "fair price above ours" and expects NO_BET. `check_risk` has optional `odds`, `estimatedProbability`, `fairProbability` and `strategyKey` inputs; without them (every frozen case) the result is identical to the draft. Settings fixtures carry the new picks fields with their defaults, and registry cases get each skill's `minExpectedValueFloor`. New cases for the gates were written from the Python code, checked by hand and frozen. Tests: `tests/core/test_value_gates.py`, `tests/api/test_value_gates_execution.py`.
- Deliberate difference: skills implemented after the fixtures were frozen (for example `set-piece-responsibility` and `expected-minutes-mismatch`) change the strategy registry and the default strategy toggles. `tests/parity/test_parity.py` patches the expected value of those cases only (`REGISTRY_CASES`): the new skill's toggle takes its current default (on, except in-play skills) and its registry entry is IMPLEMENTED with its current version. Everything else must still match the frozen fixture.
- Deliberate difference: `defender-to-attacker` 1.1.0 (minutes mixture and npxG goal model, docs/STRATEGY_SKILLS.md "Minutes mixture and expected goals"). Its expected outputs in `tests/parity/fixtures/strategies.json` were regenerated once and checked to differ from the frozen draft only in the skill version in evidence sources, the new features (`model.goal_model`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`) and the new abstain reason when there is no minutes history and no lineup. Every probability of the original cases is unchanged. Four new cases cover the mixture, the npxG path and that abstain. The registry case takes the current version of every implemented skill.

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
| Aurora IAM | `DB_HOST DB_NAME DB_USER DB_REGION` set (optional `DB_PORT`) | token from boto3 `generate_db_auth_token` for every new connection, SSL required, `NullPool`, 5 s `connect_timeout` per attempt and bounded retry of connection errors while Aurora resumes from auto-pause (`betai.db.waking`; 503 `DATABASE_WAKING` when time runs out). boto3 is imported only in this mode. The token is never logged and never stored in the URL. |

`get_session_factory()` returns a SQLAlchemy `sessionmaker`. Odds, probabilities and money are `decimal.Decimal`, never float.

### Migrations

```powershell
$env:STAGE = "local"
.venv\Scripts\python -m alembic -c alembic.ini upgrade head
.venv\Scripts\python -m alembic -c alembic.ini revision --autogenerate -m "what changed"
```

The app (at local start) and the migrate Lambda call `betai.db.migrate.migrate(engine)`, which runs Alembic programmatically and is safe to repeat. `0001_initial_schema` creates all 35 tables and the immutability triggers (raw SQL). Review every autogenerated revision and add triggers by hand.

The database tests run against a real PostgreSQL started in a temporary directory (never SQLite).
