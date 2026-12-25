# Architecture

Status: the Python backend and the web app are **implemented and run locally on DEMO data**. The AWS infrastructure is **written in Terraform and checked offline**; the `dev` stage is **deployed from it by `deploy.yml`** (eu-north-1, since 2026-12-15). `test` and `prod` are not deployed, and the Cognito sign-in and the bet paths (ACCEPT BET through the queue, reconcile) are not yet verified on AWS. See `docs/STATUS.md` for the per-feature status words. Decision record: `docs/DECISIONS/0013-python-terraform-react-serverless.md`.

This document is the single source of truth for how bet-ai is put together. Architecture decision records (ADRs) are in `docs/DECISIONS/`. AWS details (IAM, network, environments, cost trade-offs) are in `docs/AWS_ARCHITECTURE.md`.

## 1. Guiding rules

1. **The AI recommends, the human decides.** Strategy skills and models can only create recommendations. Only an authenticated user click on ACCEPT BET can create a bet intent, and only the bet execution service (`backend/src/betai/services/execution.py`) can call a bookmaker adapter.
2. **Paper first.** Every account starts in PAPER mode. LIVE mode is disabled: only the paper adapter exists and the service refuses LIVE.
3. **No invented data.** Until licensed feeds are connected, the app runs on clearly labelled DEMO data (`dataSource: "DEMO"`). The UI shows a DEMO badge.
4. **Decimal-safe money.** Money, odds and probabilities are decimal strings on the wire, `numeric` in PostgreSQL and `decimal.Decimal` in Python. Floats are rejected in `betai.core` (`tests/core/test_no_float.py`).
5. **UTC everywhere, local in the UI.** Store UTC; render in the user's time zone (default `Europe/Stockholm`).
6. **Idiot-proof UX.** Plain words first, jargon second. Dangerous actions need a confirmation that says exactly what will happen.

## 2. Repository layout

```
bet-ai/
├─ backend/                Python 3.13 (uv or pip, src layout)
│  ├─ src/betai/
│  │  ├─ core/             pure domain logic and the pydantic contract (no I/O)
│  │  ├─ db/               SQLAlchemy models, Alembic, session factory (URL locally, IAM auth on AWS)
│  │  ├─ adapters/         bookmaker adapters: the paper adapter only
│  │  ├─ services/         engine, recommendations, execution, settlement, settings, accounts, ...
│  │  ├─ api/              FastAPI app, auth, hardening middleware, Lambda handler (Mangum)
│  │  ├─ providers/        Sportmonks and The Odds API clients
│  │  ├─ ingestion/        one ingestion cycle, Lambda entry point
│  │  ├─ evaluation/       point-in-time backtests, benchmarks and reports
│  │  ├─ execution/        execution queue message, SQS sender, paper execution worker Lambda
│  │  └─ seed/             DEMO world, built through the real engine and execution flow
│  ├─ tests/               pytest (core, parity, db, api, providers, ingestion, evaluation)
│  ├─ scripts/             export_openapi.py, build_lambda.py, dev_db.py
│  └─ openapi.json         generated API contract, committed, drift-checked in CI
├─ apps/web/               React 19 + Vite SPA, liquid-glass design system
├─ terraform/              modules/, envs/{dev,test,prod}/, bootstrap/
├─ docs/                   product, architecture, ADRs, security, tests, runbooks
└─ scripts/                setup.mjs, dev-api.mjs, py.mjs, terraform-check.mjs
```

The root `package.json` has one npm workspace (`apps/web`). Python is managed separately in `backend/`.

## 3. Runtime architecture in AWS

This is what `terraform/` builds. The `dev` stage runs it on AWS (applied by `deploy.yml` on every push to `main`); `test` and `prod` are not deployed.

```mermaid
flowchart LR
  user([Owner's browser]) -->|HTTPS| cf[CloudFront<br/>security headers]
  cf -->|Origin Access Control| s3web[(S3 site bucket<br/>private)]
  user -->|sign in, SRP| cog[Cognito user pool<br/>admin-created users, MFA]
  user -->|Bearer JWT| apigw[API Gateway HTTP API]
  apigw -->|JWT authorizer on /v1/*<br/>GET /v1/health is public| apifn[API Lambda<br/>python3.13 arm64<br/>FastAPI via Mangum]
  subgraph vpc [VPC, 2 AZs, private subnets]
    apifn -->|IAM auth token, TLS| aurora[(Aurora Serverless v2<br/>PostgreSQL 16)]
    exec[Execution Lambda<br/>own role, paper adapter only] -->|IAM auth| aurora
    worker[Ingestion worker Lambda<br/>placeholder] -.-> aurora
  end
  apifn -->|only the API role may send| q[[Execution SQS queue<br/>maxReceiveCount 1]]
  q --> exec
  q -->|failed once| dlq[[Execution DLQ]]
  exec -->|only this role| sm[Secrets Manager<br/>bet-ai/stage/bookmaker/*]
  sched[EventBridge Scheduler<br/>3 schedules, DISABLED] --> worker
  worker -.->|failed invocations| idlq[[Ingestion DLQ]]
  dlq --> alarms[CloudWatch alarms]
  idlq --> alarms
  apigw --> alarms
  alarms --> sns[SNS topic] --> mail([Owner email])
  budget[AWS Budgets] --> sns
```

What is real and what is a placeholder today:

- **API Lambda:** the real FastAPI app, built into `backend/dist/api.zip` by `backend/scripts/build_lambda.py`. Without that zip Terraform deploys a placeholder that answers 503 `NOT_DEPLOYED`.
- **Paper bets on AWS go through the queue (ADR 0018).** Terraform sets `EXECUTION_HANDOFF=queue` and `EXECUTION_QUEUE_URL` on the API Lambda: ACCEPT BET stores the intent, sends `{"intentId": "<id>"}` and answers with the intent still `SUBMISSION_PENDING`. The execution Lambda (`betai.execution.lambda_handler.handler`, same zip, placeholder that fails every message until the zip exists) places it with the paper adapter only. Locally and in the tests (`EXECUTION_HANDOFF=in-process`, the default) the API calls the paper adapter itself. Tested with a fake SQS client only, never deployed. There is no live adapter.
- **Ingestion:** `betai.ingestion.handler.handler` is implemented and tested against recorded provider responses, but the Terraform worker is still a placeholder, the schedules are DISABLED and nothing was run against a real provider.
- **Secrets:** bookmaker secrets would live in Secrets Manager, readable only by the execution role. None exist.

### Terraform modules

| Module | Builds |
|---|---|
| `network` | VPC over 2 AZs, isolated subnets, S3 gateway endpoint, SQS and Secrets Manager interface endpoints, security groups, optional NAT |
| `database` | Aurora Serverless v2 PostgreSQL 16 with IAM database authentication, customer KMS key, TLS forced, S3 data bucket |
| `auth` | Cognito user pool (no self sign-up, a custom welcome email and code email (HTML templates in `modules/auth/templates`), an optional SES sender, 14 character passwords, TOTP MFA) and a public client (SRP and refresh tokens for the in-app sign-in, PKCE code flow kept for the old hosted callback) |
| `web` | Private S3 site bucket, CloudFront with Origin Access Control, SPA fallback, CSP and HSTS |
| `execution` | Execution Lambda and role, execution queue and DLQ, queue and bookmaker KMS keys |
| `api` | API Lambda and role, HTTP API with JWT authorizer, CORS, throttling, access logs, SPA `config.json` |
| `ingestion` | EventBridge Scheduler (disabled), worker Lambda placeholder, ingestion DLQ |
| `monitoring` | CloudWatch alarms, SNS topic, AWS Budgets |

Stage roots are `terraform/envs/{dev,test,prod}`. `terraform/bootstrap` creates the remote state bucket. Details and trade-offs (Aurora versus DynamoDB, RDS Proxy, Lambda in a VPC) are in `docs/AWS_ARCHITECTURE.md`.

## 4. Local development (no AWS, no Docker)

```mermaid
flowchart LR
  browser([Browser<br/>localhost:5173]) --> vite[Vite dev server<br/>proxies /v1]
  vite --> api[Uvicorn: betai.api.app<br/>localhost:4000, STAGE=local]
  api --> pg[(Embedded PostgreSQL 16<br/>backend/.data/postgres)]
  api --> demo[DEMO seed<br/>fictional data]
```

- `npm run dev` runs `scripts/dev-api.mjs` (Python API, `STAGE=local`, `SEED_DEMO=true`) next to Vite.
- With `STAGE=local` and no `DATABASE_URL`, `betai.db.local` starts a PostgreSQL 16 from the `pixeltable-pgserver` package in `backend/.data/postgres` (ADR 0014). Alembic migrations run at start, then the DEMO world is built (tips expire after about 30 minutes, so a stale world is rebuilt at the next start).
- `AUTH_MODE=dev` signs in one local user with no password. The config refuses it unless `STAGE=local`.

## 5. Backend layers

```mermaid
flowchart TB
  routes[api/routes<br/>parse, authenticate, call a service] --> services[services<br/>own the transactions]
  services --> core[core<br/>pure rules, Decimal]
  services --> db[db<br/>SQLAlchemy, Alembic]
  services --> adapters[adapters<br/>paper only]
  ingestion[ingestion] --> providers[providers<br/>HTTP clients]
  ingestion --> db
  evaluation[evaluation] --> core
  seed[seed] --> services
```

- **Routes** only parse input, authenticate and call a service. **Services** take a SQLAlchemy `Session` and commit once per write path; the execution service uses two transactions with the adapter call between them. Pure rules (odds math, confidence, stake, risk, revalidation, state machine, strategies) live in `betai.core` and services never re-implement them.
- **Contract.** Response models are the pydantic models of `betai.core.schemas` (camelCase on the wire). `backend/openapi.json` is exported by `scripts/export_openapi.py`, committed, and CI fails on drift. The web app generates `apps/web/src/api/generated/schema.d.ts` from it. Validation errors are `400 VALIDATION_ERROR` in the `{"error": {"code", "message", "details"?}}` envelope, never FastAPI's default 422.
- **Hardening** (`api/middleware.py`): security headers, 64 KB body limit, in-memory rate limit per Lambda instance (per address globally; per signed-in user on ACCEPT BET and DON'T BET in `api/limits.py`), CORS limited to `WEB_ORIGIN`, token and secret redaction in logs.
- **Auth** (`api/auth.py`): on AWS (`AUTH_MODE=cognito-gateway`, ADR 0016) the API Gateway JWT authorizer verifies the token and the Lambda trusts the claims in the gateway event, re-checking issuer, `token_use=access`, client id and expiry. It never fetches the JWKS (no internet route from the isolated subnets). The `cognito` mode verifies a Bearer token against the JWKS and is for non-gateway use. Not run against a real user pool.
- **Database access on AWS:** psycopg 3 with `NullPool` and an IAM token signed locally for every connection, no password. Aurora in dev and test pauses when idle, so opening a connection has a 5 s timeout per attempt and bounded retry within the Lambda deadline (`betai.db.waking`); when the database is still waking the API answers 503 `DATABASE_WAKING` with `Retry-After`, and the web app tries GET requests again for up to 45 s (never POST or PATCH). See `docs/DEPLOYMENT.md` section 6a.
- **Environment variables** (shared by backend, Terraform and docs): `STAGE`, `AUTH_MODE`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `DATABASE_URL` (local), `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_REGION`, `WEB_ORIGIN`, `SEED_DEMO`, `LOG_LEVEL`, plus `EXECUTION_HANDOFF` and `EXECUTION_QUEUE_URL` for the API. Full table in `backend/README.md`.

## 6. API routes (v1)

Taken from `backend/openapi.json`. All paths are under `/v1`. Everything needs sign-in except `GET /v1/health`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/health` | Liveness and database status (public) |
| GET | `/v1/me` | The signed-in user |
| GET | `/v1/meta` | App constants: safe defaults, strategies, markets, positions, risky-setting rules |
| GET | `/v1/overview` | Bankroll, exposure, P&L, ROI, feed health |
| GET | `/v1/recommendations` | Inbox list, filterable |
| GET | `/v1/recommendations/{id}` | One recommendation with its full evidence |
| POST | `/v1/recommendations/{id}/accept` | ACCEPT BET (paper mode) |
| POST | `/v1/recommendations/{id}/reject` | DON'T BET |
| GET | `/v1/bets` | Bet intents, paper and live, with the closing line value of settled bets (`BetIntentView`) |
| GET | `/v1/bets/{id}` | One bet intent with its state history and closing line value |
| GET | `/v1/fixtures` | Monitored matches with lineups and role changes |
| GET | `/v1/accounts` | Bookmaker accounts and what each can do |
| GET | `/v1/performance` | Per-strategy results with evidence (ranges, bets needed, CLV verdict), the overall "Is there an edge?" summary and calibration buckets |
| GET | `/v1/notifications` | In-app notifications |
| POST | `/v1/notifications/{id}/read` | Mark a notification as read |
| GET | `/v1/settings` | Current settings |
| PATCH | `/v1/settings` | Deep-merge patch, validated as a whole |
| POST | `/v1/settings/reset` | Restore safe defaults for one section |
| POST | `/v1/stop` | Global STOP BETTING switch |
| POST | `/v1/demo/refresh` | Bring the made-up DEMO matches up to date for the caller: finish ended matches, settle their PAPER bets, add the next matches and tips. Never places a bet, never erases anything, OFF in prod |
| GET | `/v1/system/health` | The System Health page |

## 7. ACCEPT BET flow (paper mode)

As implemented in `accept_recommendation` (`backend/src/betai/services/execution.py`). The intent is stored and committed before the adapter is called.

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant A as API route
  participant X as Execution service
  participant C as core (revalidate, risk, stake)
  participant D as PostgreSQL
  participant B as Paper adapter
  U->>W: Click ACCEPT BET
  W->>A: POST /v1/recommendations/{id}/accept {idempotencyKey, seenOdds, seenStake}
  A->>X: authenticated user + request
  X->>D: Same idempotencyKey already stored?
  alt key seen before
    X-->>W: SUBMITTED with the existing intent (never a second bet)
  else new key
    X->>X: LIVE? decided? expired? earlier intent blocking? STOP BETTING?
    X->>C: revalidate against the current price and market terms
    alt blocked (LIVE_DISABLED, EXPIRED, GLOBAL_STOP, ...)
      X-->>W: BLOCKED with a plain reason (nothing stored as a bet)
    else odds or terms moved beyond tolerance
      X-->>W: NEEDS_REAPPROVAL with new odds and stake (nothing placed)
    else ok
      Note over X,D: Transaction 1, per-user advisory lock
      X->>C: stake (sized from the wallet, capped at the biggest-bet limit and the bankroll share), limits and STOP BETTING checked again
      X->>D: intent CREATED, AWAITING_USER, ACCEPTED_BY_USER, REVALIDATING, SUBMISSION_PENDING, commit
      X->>B: submit(intent)
      B-->>X: accepted, rejected or unknown
      Note over X,D: Transaction 2
      X->>D: BOOKMAKER_ACCEPTED, BOOKMAKER_REJECTED or SUBMISSION_UNKNOWN, commit
      X-->>W: SUBMITTED + intent
    end
  end
```

### 7a. The queue path on AWS (`EXECUTION_HANDOFF=queue`, ADR 0018)

Everything up to and including transaction 1 is the same, except that transaction 1 leaves the submit claim (`bet_intents.submit_claimed_at`) empty. In process the claim is set in transaction 1.

```mermaid
sequenceDiagram
  participant A as API (execution service)
  participant D as PostgreSQL
  participant Q as Execution SQS queue
  participant E as Execution Lambda
  participant B as Paper adapter
  A->>D: Transaction 1: intent SUBMISSION_PENDING, no claim, commit
  A->>Q: SendMessage {"intentId"} (nothing else)
  alt send failed
    A->>D: take the claim under the lock, FAILED "could not pass this paper bet on", commit
  end
  A-->>A: SUBMITTED + intent (still SUBMISSION_PENDING)
  Q->>E: one message (batch size 1, maxReceiveCount 1)
  E->>D: per-user lock, read the intent again
  alt not SUBMISSION_PENDING, or already claimed
    E->>D: audit BET_QUEUE_MESSAGE_IGNORED, nothing else
  else
    E->>D: take the claim; PAPER? STOP BETTING? younger than 2 min? tip open? terms hash equal?
    alt a check fails
      E->>D: FAILED (never sent), commit
    else all pass
      E->>D: commit the claim (before any adapter call)
      E->>B: submit(stored intent), once
      E->>D: Transaction 2: BOOKMAKER_ACCEPTED, BOOKMAKER_REJECTED or SUBMISSION_UNKNOWN
    end
  end
```

The worker reads only `intentId` from the message; stake, odds, market and user come from the database. A malformed body or an unknown id is reported as a batch item failure and lands in the DLQ. A database error leaves the intent as it was and the message goes to the DLQ; reconciliation then decides (a stale intent without a claim becomes FAILED, never sent; one with a claim becomes SUBMISSION_UNKNOWN). The web app reads `GET /v1/bets/{id}` every 2 seconds while the bet is SUBMISSION_PENDING (for at most 3 minutes after its last change) and shows "Sending your paper bet" meanwhile.

Every state change goes through the core transition table and writes a status event and an audit event. An exception or a nonsensical adapter answer becomes `SUBMISSION_UNKNOWN`. There are no blind retries: the only call after an unclear answer is a status query (`reconcile_intent` in `backend/src/betai/services/reconciliation.py`, which asks through `query_status` in `execution.py`, still the only module that calls an adapter). `reconcile_unresolved` is called by the scheduled job `betai.services.reconcile_job.handler` (EventBridge Scheduler, created DISABLED). The job gets every adapter wrapped status-only (`StatusOnlyRegistry`, `submit` raises), takes the per-user advisory lock for each intent and reads its state again under the lock, so two runs, or a run and a late submit answer, never both act on one intent. The job trusts a NOT_FOUND only from an adapter that declares `not_found_is_definitive = True`; any other NOT_FOUND (the paper adapter's included, since its memory is per process) counts as unclear and the intent keeps blocking. An intent that stays unclear is marked as checked (`updated_at`), so a batch never starves newer intents. A submit answer that arrives after reconciliation already decided is kept as a `BET_LATE_ANSWER` audit event and never overrides the decision. If that late answer says the bookmaker TOOK a bet that reconciliation closed as FAILED or BOOKMAKER_REJECTED, it is escalated instead: a `BET_LATE_ACCEPT_CONFLICT` audit event, an error log line, a notification to the user, and the tip stays blocked for any new ACCEPT BET. Only `BOOKMAKER_ACCEPTED` (and later `SETTLED` or `VOIDED`) is shown as a placed bet (in paper mode the sheet says **Paper bet placed**). Safety rules in `docs/SECURITY.md` section 5a.

### 7b. AI analyst (ADR 0020)

Words only, never a bet. `POST /v1/recommendations/{id}/analysis` checks the person's model (`picks.aiModel`), reserves one ask under a row lock on `ai_limits` (per person per day and in total per month), stores an `ai_analyses` row (PENDING) and hands a job to the runner. The job holds the pick's fact sheet (`betai.ai.facts`), never money or account data.

- Local (`AI_MODE=inline`): the call runs in process with the official SDK.
- AWS (`AI_MODE=queue`): the API sends the job to the AI queue. The analyst Lambda (outside the VPC) reads the key from Secrets Manager, calls the model, checks the JSON (`betai.ai.output`) and writes `results/<jobId>.json` to a private bucket. The web app reads `GET .../analysis/{analysisId}` every 2 s; the API picks the result up from S3, stores it and deletes the object. A job with no answer after 3 minutes is closed as failed, and the job carries a deadline 20 s before that so the analyst never runs it late. The web app keeps reading for the same 3 minutes. Two reads of the same answer apply it once (row lock). Whether each provider has a key comes from a small `status/<provider>.json` that the AI keys function writes (`GET /v1/ai/usage` `keys`).

An ask where no model was called is given back (a provider timeout is counted, it probably ran). A read of the same pick by the same model in the last 6 hours is reused, unless the odds, lineup or stats were checked again after it; the reuse check and the count run under the same lock. A fact on the page is the fact sheet's own value for the cited key, with the model's words only as a note. `betai.ai` and `services/ai_analyst.py` import nothing from execution or adapters.

## 8. Bet intent state machine

The table is `BET_INTENT_TRANSITIONS` in `backend/src/betai/core/state_machine.py`, enforced by code and tests. Illegal transitions raise `IllegalTransitionError`.

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> AWAITING_USER
  AWAITING_USER --> ACCEPTED_BY_USER: user clicks ACCEPT BET
  ACCEPTED_BY_USER --> REVALIDATING
  REVALIDATING --> SUBMISSION_PENDING
  REVALIDATING --> AWAITING_USER: allowed by the table
  REVALIDATING --> FAILED: allowed by the table
  SUBMISSION_PENDING --> BOOKMAKER_ACCEPTED
  SUBMISSION_PENDING --> BOOKMAKER_REJECTED
  SUBMISSION_PENDING --> SUBMISSION_UNKNOWN: unclear answer, error, stale pending with a claim
  SUBMISSION_PENDING --> FAILED: never sent (refused before any adapter call, holder of a fresh claim)
  SUBMISSION_UNKNOWN --> BOOKMAKER_ACCEPTED: reconciled
  SUBMISSION_UNKNOWN --> BOOKMAKER_REJECTED: reconciled
  SUBMISSION_UNKNOWN --> FAILED: reconciled, never placed
  BOOKMAKER_ACCEPTED --> SETTLED
  BOOKMAKER_ACCEPTED --> VOIDED
  SETTLED --> [*]
  VOIDED --> [*]
  BOOKMAKER_REJECTED --> [*]
  FAILED --> [*]
```

The current accept flow walks `CREATED` to `SUBMISSION_PENDING` in one transaction and answers NEEDS_REAPPROVAL or BLOCKED before any intent exists, so the two edges marked "allowed by the table" are legal but unused today. `SUBMISSION_PENDING` to `FAILED` is used only by whoever has just taken the submit claim in the same transaction, which proves no adapter was called: the queue worker refusing a message (STOP BETTING, LIVE, too late, changed terms, closed tip), a failed send to the queue, or reconciliation closing a stale intent that was never claimed. `SUBMISSION_PENDING`, `SUBMISSION_UNKNOWN`, `BOOKMAKER_ACCEPTED` and `SETTLED` block a new submission for the same recommendation. A database partial unique index allows at most one active intent per recommendation.

## 9. Probability, value and confidence

- Raw implied probability `= 1 / O`.
- Expected value per unit `= p * O - 1`.
- Margin-adjusted ("fair") probability only when every selection of the comparable market is priced, with the user's method (`picks.devigMethod`): PROPORTIONAL `(1/O_i) / sum(1/O_j)`, or SHIN (default), POWER or ODDS_RATIO, which put more of the margin on longshots (`betai.core.odds.fair_probabilities`, see "Margin removal" in `docs/STRATEGY_SKILLS.md`). The method is stored on the recommendation.
- Value gates (`betai.core.value_gates`), used by `evaluate_opportunity` and again by `check_risk` at ACCEPT BET: required EV `= max(picks.minExpectedValue, skill floor) * odds band multiplier` (skill floor 0.05 for model-derived skills, 0 for market-derived ones; bands up to 3.00, 3.00 to 6.00 and above 6.00 with multipliers 1, 1.5 and 2 by default), an optional odds cap `picks.maxOdds`, and our probability at least `picks.minEdgeOverFair` (default 0.02) above the fair probability when one exists. Details under "Decision rules" in `docs/STRATEGY_SKILLS.md`.
- Blend of model and market (`betai.core.blend`, research report "The Benter method"): for model-derived skills with a fair market probability the probability used for expected value, the value gates and the stake is `sigmoid(a * logit(model) + b * logit(market))` with illustrative weights `a = 0.3`, `b = 0.7` (`benter-blend-0.1.0`, not fitted on real data). Market-derived skills are not blended again. The recommendation stores model, market and blended probability; `estimated_probability` is the decision probability and ACCEPT BET re-checks with it. The backtest applies the same blend to its decisions and stakes. Weights are fitted only offline (`evaluation/blend_fit.py`), never applied live.
- Confidence (1 to 100) is a weighted sum of documented factors. It is **not** a probability. If critical inputs are missing, the engine returns `INSUFFICIENT_DATA` and no recommendation is created. Details in `docs/STRATEGY_SKILLS.md`.

## 10. Strategy skills

Each skill is a pure module in `backend/src/betai/core/strategies/` (types, positions, poisson, minutes (the expected minutes mixture the role skills average over), one module per implemented skill such as `defender_to_attacker` and `formation_change`, `registry`). A skill receives a strategy input and returns either an abstain with reasons or a signal with evidence and probability adjustments. It performs no I/O and never places bets. The recommendation engine (`services/engine.py`) runs the enabled implemented skills, scores confidence, lets `evaluate_opportunity` decide RECOMMEND, NO_BET or INSUFFICIENT_DATA, and stores every evaluation including abstains. The engine builds each skill input from the database through `services/strategy_inputs.py` (lineups, formations, availability and instruction observations, set-piece and shot events with pitch zones, minutes history, price snapshots), point in time: only rows observed at or before the decision time. Expected minutes come from the lineup provider; without one the engine uses the average of the player's recent starts (never an invented default), and player history carries xG and npxG totals when the statistics have them. Across skills it keeps one estimate per bet (the most specific skill's, by `SPECIFICITY_ORDER` in the registry), lists every skill that estimated the bet on the tip with evidence labelled per skill and version, merges features once by key, and applies one per-player cap (see "Combining skills" in `docs/STRATEGY_SKILLS.md`). Implemented skills: defender-to-attacker, advanced-full-back, penalty-responsibility, formation-change and the others marked implemented in `docs/STRATEGY_SKILLS.md`. The rest are registered as designed (see `docs/STRATEGY_SKILLS.md`).

## 11. Frontend architecture and design system

- React 19, Vite, React Router, TanStack Query. A typed `openapi-fetch` client uses the types generated from `backend/openapi.json`. The web app does not import backend domain code. App constants come from `GET /v1/meta`.
- **Liquid glass**: real refraction, not flat blur. A `LiquidGlass` component generates an edge-lens displacement map per element size and applies it with an SVG `feDisplacementMap` through `backdrop-filter` (Chromium). Other browsers fall back to `blur() saturate()`. Settings switch glass between Full, Lite and Off, and `prefers-reduced-transparency` forces Lite.
- **Backgrounds**: five generated backdrops or the user's own image, stored on the device (IndexedDB).
- **Navigation**: phones (under 768 px) get a glass bottom bar, tablets a compact rail, desktops a sidebar.
- **Settings tree** (the "orchard" model, ADR 0009): orchard (category), tree (topic), branch (group), leaf (one setting), with a plain-language "fruit" result, search, reset per branch and undo.
- **Get the app** (`/get-app`, ADR 0021): picks the download for the visitor's system and reads which files are published from the GitHub releases API (`api.github.com`, the only third-party origin in the CSP `connect-src`).
- Full detail in `docs/DESIGN_SYSTEM.md`.

### Desktop apps (`apps/desktop`, ADR 0021)

A Tauri v2 window (Rust) around the deployed web app, not a second app. It starts on a tiny bundled page that checks the connection, then loads the app origin from `desktop.config.json` (compiled in by `build.rs`). Navigation is limited to the app origin and the Cognito sign-in origins; every other link goes to the system browser. No Tauri capability is granted, so pages cannot call into the shell. The window-state plugin keeps the size and position. `.github/workflows/desktop.yml` builds for macOS, Windows and Linux and publishes to the GitHub Release `desktop-latest`:

```mermaid
flowchart LR
  M[push to main<br/>apps/desktop or brand] --> B1[macOS build<br/>universal DMG]
  M --> B2[Windows build<br/>exe and MSI]
  M --> B3[Linux build<br/>AppImage and deb]
  B1 & B2 & B3 --> P[publish job<br/>contents: write]
  P --> R[(GitHub Release desktop-latest<br/>files, SHA256SUMS, latest.json)]
  W[Get the app page] -- reads file list --> API[api.github.com]
  W -- download link --> R
  D[Desktop window] -- loads --> APP[CloudFront web app]
```

## 12. Security summary

Full threat model in `docs/SECURITY.md`. Key controls: Cognito auth with JWT verification, least-privilege IAM per Lambda, bookmaker secrets only in Secrets Manager and only readable by the execution role, no secrets in the browser, redacted logs, idempotency keys plus a unique database constraint, a partial unique index against duplicate bets, global stop checked inside the execution path, append-only audit events (database triggers).
