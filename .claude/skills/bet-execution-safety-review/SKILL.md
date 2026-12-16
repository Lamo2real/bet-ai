---
name: bet-execution-safety-review
description: Review any change touching bet-ai ACCEPT BET, DON'T BET, bet intents, the state machine, risk limits, global stop, adapters or reconciliation for money-safety defects. Use before merging changes in backend/src/betai/services, backend/src/betai/adapters, backend/src/betai/api/routes or betai.core risk, stake or state machine code.
---

# Bet execution safety review (bet-ai)

## Scope

- `backend/src/betai/core/state_machine.py`, `risk.py`, `stake.py` and `revalidate.py`
- `backend/src/betai/api/routes/` (accept, reject, stop in `recommendations.py` and `settings.py`), `backend/src/betai/services/execution.py` (the only place that may call an adapter), `backend/src/betai/adapters/` (paper only)
- DB schema and migrations: `backend/src/betai/db/models.py` and `backend/alembic/versions/`
- References: `docs/ARCHITECTURE.md` sections 5 and 6, `docs/SECURITY.md` section 5, ADR 0007.

## Checklist (every item must hold; report each as pass or fail with file and line)

1. **Human approval only:** a bet intent is created only from an authenticated `POST /v1/recommendations/{id}/accept`. No strategy, job, MCP tool or retry creates one.
2. **Exact terms:** approval is bound to `idempotencyKey` plus a hash of event, player, market, line, selection, bookmaker, settlement rules, odds floor, stake and currency. Execution recomputes and compares before submitting.
3. **Idempotency:** same key returns the same intent; DB unique constraints on `idempotency_key` and (LIVE) `recommendation_id`; concurrent double submit test exists.
4. **Revalidation:** expiry, market status, odds tolerance, limits (stake, exposure, daily loss, bets per day) and global stop checked server-side, limits inside the same transaction that moves to `SUBMISSION_PENDING`.
5. **Global stop:** checked at accept, immediately before adapter submit, and for queued or retried messages.
6. **No blind retry:** timeouts and unclear responses go to `SUBMISSION_UNKNOWN`; only status queries follow; resubmission blocked until reconciled.
7. **State machine:** all transitions go through the core transition table; illegal transitions raise `IllegalTransitionError`; every transition writes `bet_status_events` and `audit_events`.
8. **Truthful UI:** only `BOOKMAKER_ACCEPTED` maps to "Bet placed" / "Paper bet placed" (and `SETTLED` or `VOIDED` keep it).
9. **Paper isolation:** PAPER intents can never reach a real adapter; LIVE requires `money.mode = LIVE`, a provider with `BET_PLACEMENT = SUPPORTED` and Stage 7 enablement.
10. **Money math:** `Decimal` and decimal strings only, never `float`; currency always stored.
11. **Secrets:** bookmaker credentials read only in the execution path, never logged, never returned to the browser or an MCP tool.
12. **Rejection:** DON'T BET never creates an intent and never counts in P&L.
13. **Tests:** each item above has a test in `backend/tests/core` or `backend/tests/api` (see `test_execution_safety.py`).

## Run

```
npm run test:backend -- tests/core
npm run test:backend -- tests/api
npm run lint:backend
```

Output: a list of findings ranked by money risk, each with the failing scenario. Do not approve a change that fails items 1 to 6.
