# bet-ai backend

Python 3.13 backend. This package (P1) contains only `betai.core`, the pure domain logic (no I/O), ported from the TypeScript draft in `packages/core`. FastAPI, the database and adapters arrive in later packages. See `docs/MIGRATION_PYTHON_TERRAFORM.md`.

Runtime dependency of core: `pydantic>=2.9`. Dev tools: `pytest`, `pytest-cov`, `ruff`, `mypy`.

## Setup

With uv:

```powershell
cd backend
uv sync --extra dev
```

Without uv (plain venv):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
```

## Commands (run from `backend/`)

```powershell
pytest                              # unit tests (tests/core) and parity tests (tests/parity)
pytest tests/parity                 # only the TypeScript parity tests
ruff check .                        # lint (E, F, I, B, UP; line length 100)
ruff format .                       # formatter
mypy --strict src/betai/core        # strict type check, must report zero errors
```

## Layout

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

## Parity fixtures

`tests/parity/fixtures/*.json` are generated from the TypeScript implementation and committed, so the TypeScript draft can be deleted later. To regenerate (needs `npm ci` at the repo root):

```powershell
cd packages/core
npx tsx scripts/export-parity-fixtures.ts
```

Then run `pytest tests/parity` from `backend/`. Each case is `{name, fn, input, expected}` or `{name, fn, input, error}`.

## Known differences from the TypeScript draft

- `dec()` accepts decimal strings and ints only. decimal.js also accepts hex strings such as `"0x10"` and JavaScript numbers; Python rejects both on purpose.
- Plain numbers in confidence and strategy inputs are `Decimal` (floats rejected), so `toFixed(1)` style notes use exact decimal half-up rounding. JavaScript rounds the binary float, so a tie such as 1.15 could print differently there.
- `email` fields use a simple pattern instead of zod's full email check.
