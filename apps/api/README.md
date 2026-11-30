# @bet-ai/api

The Dashboard API: Fastify, TypeScript, Drizzle ORM. It runs as a normal Node server locally and as an AWS Lambda behind API Gateway. All routes live under `/v1`.

## Run it

From the repo root, `npm run dev` starts API and web together. To run only the API: `npm run dev -w @bet-ai/api` (http://localhost:4000, health check at http://localhost:4000/v1/health). Build `@bet-ai/core` first (`npm run build -w @bet-ai/core`) because the API imports its compiled output.

Locally it uses **PGlite** (PostgreSQL in WebAssembly) stored in `apps/api/.data/pglite`. No Docker and no setup. Delete `apps/api/.data` to reset it.

## Environment variables

Copy `.env.example` to `.env` to change anything. Names only here; the defaults work without a file.

| Name | Purpose | Default |
|---|---|---|
| `PORT` | HTTP port | `4000` |
| `HOST` | Bind address | `127.0.0.1` |
| `NODE_ENV` | `development`, `test` or `production` | `development` |
| `LOG_LEVEL` | Log verbosity | `info` |
| `AUTH_MODE` | `dev` (single local user, refused in production) or `cognito` | `dev` |
| `COGNITO_USER_POOL_ID` | Needed when `AUTH_MODE=cognito` | empty |
| `COGNITO_CLIENT_ID` | Needed when `AUTH_MODE=cognito` | empty |
| `DATABASE_URL` | Real PostgreSQL URL. Empty means PGlite | empty |
| `PGLITE_DIR` | Where PGlite stores data | `.data/pglite` |
| `WEB_ORIGIN` | Origin allowed by CORS | `http://localhost:5173` |
| `SEED_DEMO` | Fill an empty database with DEMO data on start | on in development |
| `RUN_MIGRATIONS_ON_START` | Lambda only: run migrations at cold start | unset |
| `DB_SECRET_ARN` | Lambda only: set by the CDK stack | unset |

## Commands

| Command | What it does |
|---|---|
| `npm run dev -w @bet-ai/api` | Server with restart on change |
| `npm run build -w @bet-ai/api` | Compiles to `dist/` and bundles the Lambda to `dist/lambda/index.js` and `execution.js` |
| `npm run start -w @bet-ai/api` | Runs the compiled server |
| `npm run typecheck -w @bet-ai/api` | Type checks source and tests |
| `npm run test -w @bet-ai/api` | Vitest suite (in-memory PGlite, 45 tests) |
| `npm run db:migrate -w @bet-ai/api` | Applies migrations |
| `npm run db:seed -w @bet-ai/api` | DEMO seed. Add `-- --reset` to rebuild |
| `npm run db:generate -w @bet-ai/api` | Creates a new migration from `src/db/schema.ts` (drizzle-kit) |

## Structure

```
src/
├─ app.ts, server.ts, lambda.ts, execution.ts   App factory, local server, Lambda handlers
├─ config.ts                                    Environment, checked with zod
├─ plugins/                                     Auth (dev or Cognito JWT) and error handling
├─ routes/                                      /v1 routes: read, recommendations, settings
├─ services/                                    Business logic (accept and reject, execution, settlement, audit, health)
├─ adapters/                                    Bookmaker adapters. Only the paper adapter exists
├─ db/                                          Drizzle schema, SQL migrations, client
├─ seed/                                        Deterministic DEMO world
├─ lib/                                         Small helpers (errors, ids, time)
└─ test/helpers.ts                              Test app and database helpers
```

Main routes: `GET /v1/health` (public), `/v1/me`, `/v1/overview`, `/v1/recommendations` (with accept and reject), `/v1/bets`, `/v1/fixtures`, `/v1/accounts`, `/v1/performance`, `/v1/notifications`, `/v1/settings` (with reset), `POST /v1/stop`, `/v1/system/health`.

## Safety rules

- Only `src/services/execution.ts` creates bet intents, and only after an authenticated accept request. It stores the intent before calling an adapter and never retries blindly.
- LIVE mode is blocked: only the paper adapter exists.
- Money, odds and probabilities are decimal strings end to end.
- Seeded data is labelled `dataSource: "DEMO"`.

## Testing

`npm run test -w @bet-ai/api`. The integration tests (`src/api.test.ts`, `src/db/db.test.ts`, `src/services/execution.test.ts`) use an in-memory PGlite database, so no services are needed.
