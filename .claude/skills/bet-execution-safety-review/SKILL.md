---
name: bet-execution-safety-review
description: Review any change touching bet-ai ACCEPT BET, DON'T BET, bet intents, the state machine, risk limits, global stop, adapters or reconciliation for money-safety defects. Use before merging changes in apps/api/src/services, apps/api/src/adapters, packages/core risk or state machine code.
---

# Bet execution safety review (bet-ai)

## Scope

- `packages/core/src/stateMachine.ts`, `risk.ts`, `stake.ts` and `revalidate.ts` in `packages/core/src/`
- `apps/api/src/routes/` (accept, reject, stop), `apps/api/src/services/` (decision, execution), `apps/api/src/adapters/`
- DB schema and migrations in `apps/api/src/db/`
- References: `docs/ARCHITECTURE.md` sections 5 and 6, `docs/SECURITY.md` section 5, ADR 0007.

## Checklist (every item must hold; report each as pass or fail with file and line)

1. **Human approval only:** a bet intent is created only from an authenticated `POST /v1/recommendations/:id/accept`. No strategy, job, MCP tool or retry creates one.
2. **Exact terms:** approval is bound to `idempotencyKey` plus a hash of event, player, market, line, selection, bookmaker, settlement rules, odds floor, stake and currency. Execution recomputes and compares before submitting.
3. **Idempotency:** same key returns the same intent; DB unique constraints on `idempotency_key` and (LIVE) `recommendation_id`; concurrent double submit test exists.
4. **Revalidation:** expiry, market status, odds tolerance, limits (stake, exposure, daily loss, bets per day) and global stop checked server-side, limits inside the same transaction that moves to `SUBMISSION_PENDING`.
5. **Global stop:** checked at accept, immediately before adapter submit, and for queued or retried messages.
6. **No blind retry:** timeouts and unclear responses go to `SUBMISSION_UNKNOWN`; only status queries follow; resubmission blocked until reconciled.
7. **State machine:** all transitions go through the core transition table; illegal transitions throw; every transition writes `bet_status_events` and `audit_events`.
8. **Truthful UI:** only `BOOKMAKER_ACCEPTED` maps to BET ACCEPTED / PAPER BET PLACED.
9. **Paper isolation:** PAPER intents can never reach a real adapter; LIVE requires `money.mode = LIVE`, a provider with `BET_PLACEMENT = SUPPORTED` and Stage 7 enablement.
10. **Money math:** decimal strings and decimal.js only; currency always stored.
11. **Secrets:** bookmaker credentials read only in the execution path, never logged, never returned to the browser or an MCP tool.
12. **Rejection:** DON'T BET never creates an intent and never counts in P&L.
13. **Tests:** each item above has a test in `packages/core` or `apps/api`.

## Run

```
npm run test -w @bet-ai/core
npm run test -w @bet-ai/api
npm run typecheck
```

Output: a list of findings ranked by money risk, each with the failing scenario. Do not approve a change that fails items 1 to 6.
