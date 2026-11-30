# Architecture

Status: **designed** (Stage 0), foundation **implemented** in Stage 1. See `docs/STATUS.md` for the live per-feature status.

This document is the single source of truth for how bet-ai is put together. Architecture decision records (ADRs) live in `docs/DECISIONS/`. Diagrams live in `docs/diagrams/` and are embedded below as Mermaid.

## 1. Guiding rules

1. **The AI recommends, the human decides.** Strategy skills and models can only create recommendations. Only an authenticated user click on ACCEPT BET can create a bet intent, and only the bet execution service can talk to a bookmaker's money-moving API.
2. **Paper first.** Every account starts in PAPER mode. LIVE mode stays locked until Stage 7, when a verified provider adapter exists and the user enables it explicitly.
3. **No invented data.** Until licensed feeds are connected, the app runs on clearly labelled DEMO data (`dataSource: "DEMO"`). The UI shows a DEMO badge on every screen and every DEMO record.
4. **Decimal-safe money.** Money, odds and probabilities are decimal strings in the API and `numeric` in PostgreSQL. Arithmetic uses decimal.js.
5. **UTC everywhere, local in the UI.** Store UTC; render in the user's time zone (default `Europe/Stockholm`).
6. **Idiot-proof UX.** Plain words first, jargon second. Every number has a "what does this mean?" explanation. Dangerous actions need a confirmation that says exactly what will happen.

## 2. Repository layout

```
bet-ai/
├─ packages/core/        Domain logic, no I/O: zod schemas (API contract), odds and value math,
│                        confidence score, risk checks, bet state machine, strategy skills
├─ apps/api/             Fastify API (TypeScript). Runs as a local server and as an AWS Lambda.
│  ├─ src/db/            Drizzle schema, migrations, PGlite (local) or PostgreSQL (AWS)
│  ├─ src/routes/        Versioned REST routes under /v1
│  ├─ src/services/      recommendation, decision, execution (paper adapter), settings, accounts
│  ├─ src/adapters/      bookmaker adapters (paper adapter now, real providers in Stage 7)
│  └─ src/seed/          DEMO data seed, clearly labelled
├─ apps/web/             React + Vite single-page app, liquid-glass design system
│  └─ e2e/               Playwright responsive tests
├─ infra/                AWS CDK app (TypeScript)
├─ docs/                 PRD, architecture, ADRs, diagrams, security, test plan, reports
└─ .claude/skills/       Project skills for Claude Code
```

npm workspaces tie it together (`npm install` once at the root).

## 3. Runtime architecture

```mermaid
flowchart LR
  subgraph Browser
    SPA[React SPA<br/>liquid-glass UI]
  end
  subgraph AWS
    CF[CloudFront + S3<br/>static hosting]
    COG[Cognito<br/>user pool]
    APIGW[API Gateway HTTP API<br/>JWT authorizer]
    API[Lambda: Dashboard API<br/>Fastify]
    EXEC[Lambda: Bet execution<br/>isolated role]
    ING[Lambda workers:<br/>fixtures, lineups, odds]
    SQS[(SQS queues<br/>+ DLQ)]
    EB[EventBridge<br/>schedules]
    DB[(RDS PostgreSQL<br/>private subnets)]
    SM[Secrets Manager<br/>+ KMS]
    S3D[(S3: raw data,<br/>model artifacts)]
    CW[CloudWatch<br/>logs, alarms]
  end
  EXT1[Licensed football<br/>data provider]
  EXT2[Licensed odds feed]
  BK[Bookmaker official API]

  SPA --> CF
  SPA -- sign in --> COG
  SPA -- HTTPS + JWT --> APIGW --> API
  API --> DB
  API -- accept bet --> SQS --> EXEC
  EXEC --> SM
  EXEC --> BK
  EXEC --> DB
  EB --> ING --> EXT1
  ING --> EXT2
  ING --> DB
  ING --> S3D
  API --> CW
  EXEC --> CW
```

### Local development (no AWS, no Docker needed)

- `npm run dev` starts the API on `http://localhost:4000` and the web app on `http://localhost:5173`.
- The API uses **PGlite** (PostgreSQL compiled to WebAssembly) stored in `apps/api/.data/` when `DATABASE_URL` is not set. Set `DATABASE_URL` to use a real PostgreSQL (for example the optional `docker compose up db`).
- Authentication uses **dev auth** (`AUTH_MODE=dev`): a single local user, no password. The API refuses to start with `AUTH_MODE=dev` when `NODE_ENV=production`.
- Migrations run automatically at API start in dev. Demo data is seeded on first start (`SEED_DEMO=true`).

### AWS (Stage 1 infrastructure, deploy pending credentials and approval)

See `docs/AWS_ARCHITECTURE.md`. Summary: CloudFront + S3 for the SPA, Cognito for auth, API Gateway HTTP API with a Cognito JWT authorizer in front of a Lambda running the same Fastify app (via `@fastify/aws-lambda`), RDS PostgreSQL in private subnets, Secrets Manager + KMS, CloudWatch alarms, AWS Budgets. The bet execution Lambda has its own IAM role and is the only component allowed to read bookmaker secrets.

### Python backend (ADR 0013, work package P3b)

The API is ported to Python in `backend/`. The TypeScript `apps/api` stays as the executable specification until the legacy cleanup. Same routes, same JSON, same status codes.

```
backend/src/betai/
  core/        pure domain logic and pydantic contract (no I/O)
  db/          SQLAlchemy models, Alembic, session factory (URL locally, IAM auth on AWS)
  adapters/    bookmaker adapters: the paper adapter only. LIVE has none
  services/    engine, recommendations, execution (ACCEPT BET, DON'T BET, reconciliation),
               settlement, settings, accounts, notifications, performance, health, fixtures
  api/         FastAPI app (betai.api.app:app), auth, hardening, Lambda handler (Mangum)
  seed/        DEMO seed built through the real engine and execution flow
  execution/   execution worker Lambda placeholder (refuses every message until Stage 7)
```

- **Layers.** Routes only parse, authenticate and call a service. Services take a SQLAlchemy `Session` and own their transactions: each write path commits once, and the execution service uses two transactions with the adapter call between them. Pure rules come from `betai.core`, and services never re-implement them.
- **Contract.** Response models are the pydantic models of `betai.core.schemas` (camelCase on the wire, decimal strings for money, odds and probabilities). `backend/openapi.json` is exported by `backend/scripts/export_openapi.py`, committed, and CI fails on drift. Validation errors are answered as `400 VALIDATION_ERROR` in the `ApiError` envelope, never as FastAPI's default 422.
- **Local run.** `STAGE=local` plus `betai-api` (or `uvicorn betai.api.app:app`). The first start runs the migrations on the embedded PostgreSQL and seeds the DEMO world (`SEED_DEMO`, default on locally). `DATABASE_URL` selects any other PostgreSQL.
- **AWS run.** Lambda (arm64, Python 3.13) with handler `betai.api.lambda_handler.handler` behind API Gateway. Environment: `AUTH_MODE COGNITO_USER_POOL_ID COGNITO_CLIENT_ID DB_HOST DB_NAME DB_USER DB_REGION WEB_ORIGIN SEED_DEMO LOG_LEVEL STAGE`. Database access uses IAM tokens, no password. Migrations are an explicit step: a direct invoke with `{"betaiAction": "migrate"}`. The package is built by `backend/scripts/build_lambda.py`.
- **Execution.** The bet execution service (`services/execution.py`) is the only code that creates bet intents and calls an adapter. The rules it enforces are in `docs/SECURITY.md` section 5a.

## 4. API contract (v1)

All request and response bodies are defined in `packages/core/src/schemas.ts`. Errors always use the `ApiError` shape with a `message` written for a non-expert.

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/health` | Liveness, DB status, versions (no auth) |
| GET | `/v1/me` | Current user |
| GET | `/v1/overview` | Bankroll, exposure, P&L, ROI, feed health |
| GET | `/v1/recommendations` | Inbox list, query = `RecommendationFilter` |
| GET | `/v1/recommendations/:id` | One recommendation with full evidence |
| POST | `/v1/recommendations/:id/accept` | ACCEPT BET, body `AcceptRecommendationRequest`, returns `AcceptOutcome` |
| POST | `/v1/recommendations/:id/reject` | DON'T BET, body `RejectRecommendationRequest` |
| GET | `/v1/bets` | Bet intents (paper and live, filterable by `mode`, `state`) |
| GET | `/v1/bets/:id` | One bet intent with state history |
| GET | `/v1/fixtures` | Monitored matches with lineups and role changes |
| GET | `/v1/accounts` | Connected bookmaker accounts and capability status |
| GET | `/v1/performance` | `StrategyPerformance[]` plus calibration buckets |
| GET | `/v1/notifications` | In-app notifications |
| POST | `/v1/notifications/:id/read` | Mark as read |
| GET | `/v1/settings` | Current `Settings` |
| PATCH | `/v1/settings` | Deep-merge patch, validated as a whole |
| POST | `/v1/settings/reset` | Body `{ "section": "money" \| "picks" \| "alerts" \| "appearance" }`, restores safe defaults |
| POST | `/v1/stop` | Body `{ "stopped": boolean }`, global STOP BETTING switch |
| GET | `/v1/system/health` | `HealthReport` for the System Health page |

## 5. ACCEPT BET flow (paper mode now, live mode in Stage 7)

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant A as Dashboard API
  participant R as Risk + revalidation (core)
  participant X as Execution service
  participant B as Bookmaker adapter (paper now)
  U->>W: Click ACCEPT BET
  W->>A: POST /accept {idempotencyKey, seenOdds, seenStake}
  A->>A: Auth, load recommendation, check not expired
  A->>A: Same idempotencyKey seen? return existing intent
  A->>R: Re-fetch odds, verify market terms, check odds tolerance, limits, global stop
  alt Terms moved beyond tolerance
    R-->>A: NEEDS_REAPPROVAL
    A-->>W: NEEDS_REAPPROVAL (nothing submitted)
  else Blocked by limit or global stop
    A-->>W: BLOCKED with plain reason
  else OK
    A->>X: Create bet intent ACCEPTED_BY_USER, then SUBMISSION_PENDING
    X->>B: submit(intent)
    B-->>X: accepted / rejected / unknown
    X->>A: state BOOKMAKER_ACCEPTED / BOOKMAKER_REJECTED / SUBMISSION_UNKNOWN
    A-->>W: SUBMITTED + intent
  end
```

Only `BOOKMAKER_ACCEPTED` is shown as **BET ACCEPTED** (in paper mode: **PAPER BET PLACED**). `SUBMISSION_UNKNOWN` blocks any further submission for that recommendation until reconciliation resolves it. Timeouts never trigger blind retries.

## 6. Bet intent state machine

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> AWAITING_USER
  AWAITING_USER --> ACCEPTED_BY_USER: user clicks ACCEPT BET
  ACCEPTED_BY_USER --> REVALIDATING
  REVALIDATING --> AWAITING_USER: terms changed, re-approval needed
  REVALIDATING --> FAILED: blocked (limit, stop, expired)
  REVALIDATING --> SUBMISSION_PENDING
  SUBMISSION_PENDING --> BOOKMAKER_ACCEPTED
  SUBMISSION_PENDING --> BOOKMAKER_REJECTED
  SUBMISSION_PENDING --> SUBMISSION_UNKNOWN: timeout / unclear response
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

The transition table is implemented once in `packages/core/src/stateMachine.ts` and enforced by both code and tests. Illegal transitions throw.

## 7. Probability, value and confidence

- Raw implied probability `= 1 / O`.
- Expected value per unit `= p * O - 1`.
- Margin-adjusted probability only when every selection of the comparable market is priced: `(1/O_i) / Σ(1/O_j)`.
- Confidence (1 to 100) is a weighted sum of ten documented factors (`ConfidenceFactorKey`). It is **not** a probability. If critical inputs are missing, the engine returns `INSUFFICIENT_DATA` and no recommendation is created. Details in `docs/STRATEGY_SKILLS.md`.

## 8. Strategy skills

Each skill is a pure module in `packages/core/src/strategies/` implementing:

```ts
interface StrategySkill {
  key: string; version: string; name: string; description: string;
  relevantMarkets: MarketType[];
  evaluate(input: StrategyInput): StrategyResult; // never performs I/O, never places bets
}
```

`StrategyResult` is either `{ kind: 'ABSTAIN', reasons }` or `{ kind: 'SIGNAL', signals, evidence, probabilityAdjustments }`. The recommendation service combines signals and de-duplicates correlated features (each feature key counted once). First skill: **defender-to-attacker** (Stage 3).

## 9. Frontend architecture and design system

- React 19 + Vite + React Router + TanStack Query. Typed API client generated from the core schemas (shared types, runtime validation of responses).
- **Liquid glass**: real refraction, not flat blur. A `LiquidGlass` component generates an edge-lens displacement map per element size and applies it with an SVG `feDisplacementMap` through `backdrop-filter` (Chromium), with chromatic edge split and a 1 px lit rim. Safari and Firefox fall back to `blur() saturate()`. A Settings leaf switches glass between Full, Lite and Off; `prefers-reduced-transparency` forces Lite.
- **Backgrounds**: five built-in generated backdrops (stripes, city at night, silk, ember, code) or the user's own image, chosen in Settings and stored on the device (IndexedDB). A dim slider keeps text readable.
- **Visual language**: near-black navy base, a single orange accent, white text, monospaced caps eyebrow labels, heavy tight grotesk headings (Geist, self-hosted). Status is never colour alone: every status chip has an icon and a word.
- **Navigation**: phones (< 768 px) get a glass bottom navbar with 4 primary tabs plus "More"; tablets get a compact glass rail; desktops get a glass sidebar. No sidebar on phones.
- **Settings tree** (the "orchard" model):
  - **Orchard** (category): 1 Money & Safety, 2 Picks & Strategy, 3 Accounts & Alerts, 4 Look & Feel.
  - **Tree** (topic inside a category), **Branch** (group of related controls), **Leaf** (one setting).
  - **Fruit**: the plain-language result shown under each leaf ("With this, the biggest single bet is EUR 10").
  - Breadcrumb always visible, search across all leaves, "Reset this branch to safe values", undo after every change, confirmation for dangerous changes.

## 10. Security summary

Full threat model in `docs/SECURITY.md`. Key controls: Cognito auth with JWT verification, least-privilege IAM per Lambda, bookmaker secrets only in Secrets Manager and only readable by the execution role, no secrets in the browser, logs redact tokens, idempotency keys plus a unique DB constraint on `(recommendation_id)` for live bet intents, global stop checked inside the execution path, append-only audit events.
