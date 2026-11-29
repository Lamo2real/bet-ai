# ADR 0007: Paper-first execution with an explicit bet intent state machine

- Status: Accepted
- Date: 2026-11-29

## Context

Real-money betting is irreversible. No bookmaker integration has been verified yet (see `docs/PROVIDER_CAPABILITY_MATRIX.md`). The brief requires manual approval, an explicit state machine, no blind retries and reconciliation of unknown submissions.

## Decision

1. Every account starts in **PAPER** mode. Bets go through the full ACCEPT BET pipeline but are submitted to a **paper adapter** that never contacts a bookmaker. LIVE mode stays locked until Stage 7 and explicit user enablement.
2. Bet intents follow the state machine in `docs/ARCHITECTURE.md` section 6 (CREATED, AWAITING_USER, ACCEPTED_BY_USER, REVALIDATING, SUBMISSION_PENDING, BOOKMAKER_ACCEPTED, BOOKMAKER_REJECTED, SUBMISSION_UNKNOWN, FAILED, SETTLED, VOIDED). The transition table is implemented once in `packages/core/src/stateMachine.ts`; illegal transitions throw.
3. Paper and live use the **same** code path except the adapter, so paper testing exercises real safeguards.
4. Timeouts go to `SUBMISSION_UNKNOWN`, which blocks resubmission until reconciliation resolves it.
5. Only `BOOKMAKER_ACCEPTED` is shown as BET ACCEPTED (PAPER BET PLACED in paper mode).

## Alternatives

- **Build live execution first:** unacceptable risk without verified provider behaviour.
- **Separate simulator outside the pipeline:** would not test idempotency, limits, global stop or reconciliation.
- **Implicit status flags instead of a state machine:** hard to audit and easy to get into impossible states.

## Consequences

- The full workflow can be demonstrated and tested end to end without money or credentials.
- The paper adapter can simulate accepted, rejected and unknown responses for tests.
- Paper results must be clearly separated from real balances and P&L in every view.
- Stage 7 only adds a provider adapter and enablement, not a new pipeline.
