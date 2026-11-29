# @bet-ai/core

The shared domain package. Pure TypeScript with **no I/O** (no network, no database, no clock except what you pass in). Both the API and the web app import it, so the API contract (zod schemas) lives here once.

## What is inside

| Area | Files | Purpose |
|---|---|---|
| Contract | `src/schemas.ts` | zod schemas and types for recommendations, bets, settings, health and more |
| Decimal math | `src/decimal.ts` | decimal.js helpers. Money, odds and probabilities are **decimal strings**, never floats |
| Odds and value | `src/odds.ts`, `src/opportunity.ts` | Implied probability, margin removal, expected value, RECOMMEND or NO_BET or INSUFFICIENT_DATA |
| Confidence | `src/confidence.ts` | Weighted confidence score from data quality factors |
| Risk and stake | `src/risk.ts`, `src/stake.ts` | Limit checks (stake, exposure, daily loss, bets per day, global stop) and stake sizing |
| Revalidation | `src/revalidate.ts` | Re-checks odds and market terms at click time (OK, NEEDS_REAPPROVAL, BLOCKED) |
| State machine | `src/stateMachine.ts` | Legal bet intent transitions, including SUBMISSION_UNKNOWN |
| Settings | `src/settings.ts` | Safe defaults (PAPER mode), merge and reset |
| Metrics | `src/metrics.ts` | Brier score, log loss, calibration, ROI, closing line value, Wilson interval |
| Strategies | `src/strategies/` | Strategy skill registry and the defender-to-attacker skill |

## Environment variables

None. This package reads no environment.

## Commands

Run from the repo root.

| Command | What it does |
|---|---|
| `npm run build -w @bet-ai/core` | Compiles to `packages/core/dist`. Other workspaces import `dist`, so build this first |
| `npm run typecheck -w @bet-ai/core` | Type checks source and tests |
| `npm run test -w @bet-ai/core` | Runs the vitest suite |

`npm run dev`, `npm test`, `npm run typecheck` and `npm run build` at the root build core first for you.

## Testing

Tests sit next to the code as `src/**/*.test.ts` (vitest, 128 tests). Shared fixtures are in `src/testing/fixtures.ts`. Money, odds and probability assertions use decimal strings; keep it that way when you add tests.

## Rules for changes

- Keep it pure: no `fetch`, no `fs`, no `Date.now()` (take `now` as a parameter).
- Never use floating point for money, odds or probabilities. Use the decimal helpers in `src/decimal.ts`.
- A strategy skill must abstain when data is stale or missing, and must separate FACT from INFERENCE in its evidence.
- Changing a schema changes the API contract: update the API, the web app and the docs in the same branch.
