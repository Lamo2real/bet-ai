# CLAUDE.md

Rules for Claude Code working in this repository. Read `README.md` first and `docs/STATUS.md` for what is real. `docs/INDEX.md` lists every document.

## What this is

bet-ai: a private AI football betting intelligence platform. The AI recommends, the human decides. Paper mode only. Python backend, Terraform infrastructure, React frontend (ADR 0013).

## Stack rules

- **Backend: Python 3.13** in `backend/` (FastAPI on Lambda through Mangum, pydantic v2, SQLAlchemy 2, Alembic, pytest, ruff, mypy). There is **no TypeScript backend**. Do not add Node server code, Fastify, Drizzle or zod.
- **Infrastructure: Terraform** in `terraform/`. There is **no CDK**. Do not add `aws-cdk-lib` or a CDK app.
- **Frontend: React 19 + Vite** in `apps/web`. It never imports backend domain code. Its API types are generated from `backend/openapi.json` (`npm run generate:api`).
- Serverless on AWS: Lambda, API Gateway HTTP API, Aurora Serverless v2, Cognito, S3 and CloudFront, SQS, EventBridge Scheduler.

## Layout

| Path | Role |
|---|---|
| `backend/src/betai/core` | Pure domain logic and the pydantic contract. No I/O. Takes `now` as a parameter. Strategy skills in `core/strategies` |
| `backend/src/betai/services` | Recommendation engine, bet execution service (ACCEPT BET, DON'T BET, reconciliation), settlement, settings |
| `backend/src/betai/api` | FastAPI app, routes under `/v1`, auth, Lambda handler |
| `backend/src/betai/db` | SQLAlchemy models, Alembic migrations, local PostgreSQL |
| `backend/src/betai/adapters` | Bookmaker adapters. Only the paper adapter exists |
| `backend/src/betai/{providers,ingestion,evaluation,seed}` | Data provider clients, ingestion cycle, backtest engine, DEMO seed |
| `backend/tests` | pytest. `tests/parity` runs against committed JSON fixtures |
| `apps/web` | React + Vite SPA, liquid-glass design system |
| `terraform` | `modules/`, `envs/{dev,test,prod}`, `bootstrap/`. Never apply |
| `docs` | Design, security, tests, runbooks, ADRs in `docs/DECISIONS` |

Project skills are in `.claude/skills/` (aws-deployment, bet-execution-safety-review, football-strategy-development, model-evaluation, odds-market-analysis, responsive-ui-audit). Use them when the task matches.

## Commands (run from the repo root)

```
npm ci                    install the web dependencies (use ci, not install)
npm run setup             create backend/.venv and install the backend (safe to repeat)
npm run dev               Python API on 4000 and web on 5173
npm run typecheck         web type check
npm test                  web unit tests (vitest)
npm run build             web type check and build
npm run test:e2e          Playwright suite in apps/web/e2e (npx playwright install chromium once)
npm run test:backend      pytest in backend (all tests take several minutes). Subset: npm run test:backend -- tests/core tests/parity -q
npm run lint:backend      ruff check
npm run generate:api      regenerate apps/web/src/api/generated/schema.d.ts from backend/openapi.json
npm run check:api         fail if the generated types are stale
npm run terraform:check   fmt, validate, terraform test (offline, no AWS)
```

Backend extras, from `backend/` with the venv Python: `python scripts/export_openapi.py` (rewrite `openapi.json`; CI fails on drift), `ruff format --check .`, `mypy --strict src/betai/core`, `python scripts/build_lambda.py`.

Before saying a task is done, run what it touches: web changes need `npm run typecheck`, `npm test`, `npm run build`; backend changes need `npm run lint:backend` and the relevant `npm run test:backend -- <paths>`; a route or schema change needs `export_openapi.py` and `npm run generate:api`; Terraform changes need `npm run terraform:check`. Report real results; if something fails or was not run, say so.

## Hard safety rules

1. **Only the bet execution service submits bets** (`backend/src/betai/services/execution.py`). Nothing else (routes, strategies, web code, scripts) may call a bookmaker adapter. A bet intent is created only after an authenticated ACCEPT BET click, stored before any adapter call, with an idempotency key. No blind retries. An unclear answer becomes SUBMISSION_UNKNOWN and blocks resubmission until reconciled.
2. **LIVE mode is disabled.** Only the paper adapter exists. Do not enable, simulate or hint at real-money submission. It needs provider eligibility, legal review and the owner's explicit decision.
3. **No secrets.** Never commit credentials, tokens, keys or `.env` files. `.env.example` holds names and placeholders only. `VITE_` variables are public. Do not read, print or invent secrets.
4. **Never deploy to AWS** or run `terraform apply` or `destroy`. AWS credentials on this machine are invalid anyway. Offline checks only, unless the owner asks in chat. `deploy.yml` stays gated by OIDC and required reviewers.
5. Changes touching ACCEPT BET, DON'T BET, bet intents, the state machine, risk limits, global stop or adapters need the `bet-execution-safety-review` skill.
6. Nothing in the app or docs is financial advice, and the UI must not claim guaranteed profit.

## Data and code rules

- **Decimal only for money.** Money, odds, probabilities and stakes are `decimal.Decimal` in Python, `numeric` in PostgreSQL and decimal strings on the wire. Never use `float` for them and never compare them as numbers in the web app. `tests/core/test_no_float.py` guards `betai.core`.
- **DEMO data.** Until licensed feeds exist, all data is fictional and carries `dataSource: "DEMO"`, with a visible DEMO badge in the UI. Never use real club, player or bookmaker names or real odds in seed or test data, and never invent provider APIs or responses.
- UTC in storage, local time in the UI (default Europe/Stockholm).
- Plain words first in the UI, jargon second.
- `betai.core` stays pure (take `now` as a parameter, no network, filesystem or database).
- Strategy skills abstain when data is stale or missing and separate FACT from INFERENCE.
- Changing a schema in `betai.core` means updating the API, `backend/openapi.json`, the generated web types and docs in the same branch.
- Keep `.gitignore` anchored for build folders (`/lib/`, `/dist/`) and run `git status` to make sure new source files are not ignored.

## Writing style

In code comments, docs, commit messages and chat: **no em dashes, no en dashes and no double hyphens used as punctuation.** Use commas, colons, parentheses or separate sentences. Write ranges with "to" (2024 to 2026). Hyphens inside compound words are fine. Command line flags such as `--reset` are fine inside code.

## Git workflow

- One feature branch per task: `git switch -c feature/<short-name>` from an up to date `main`.
- Commit with clear messages. Merge into `main`, then delete the branch locally and on the remote. Only `main` is kept.
- CI: `backend-ci.yml` (ruff, mypy on core, pytest, OpenAPI drift), `web-ci.yml` (generated types drift, typecheck, vitest, build, non-blocking Playwright), `terraform-ci.yml` (fmt, validate, `terraform test`), `deploy.yml` (plan on pull requests, apply only from main through OIDC and approvals, never run so far). See `docs/CICD.md`.
- Do not push, merge or delete branches unless the task says to.

## Docs to keep in sync

UI layout is designed and checked with the dimensional drawings in `docs/design/dimensional/` (skills `dimensional-drawing` and `dimensional-drawing-motion`). A change to spacing, sizes, radii, type or navigation re-runs `tools/measure.mjs` and `tools/build-sheets.mjs` (films with `tools/build-films.mjs --render`) in the same branch.

Every change a person can see or do (new, better, removed, fixed) gets a plain-words entry at the top of `apps/web/src/whatsnew/releases.json` in the same branch. It is what the "What's new" box shows after an update (see `apps/web/src/whatsnew/releases.ts`).

When behaviour changes, update the matching doc in the same branch: `docs/STATUS.md` (honest feature status), `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/SECURITY.md`, the README of the area, and for infrastructure `docs/AWS_ARCHITECTURE.md`, `docs/DEPLOYMENT.md` and `docs/COST_ESTIMATE.md`. Add new documents to `docs/INDEX.md`.
