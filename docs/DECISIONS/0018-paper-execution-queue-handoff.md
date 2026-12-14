# ADR 0018: Paper bets on AWS go through the execution queue, guarded by a submit claim

- Status: Accepted
- Date: 2026-12-14

## Context

The design (`docs/ARCHITECTURE.md` section 3, `docs/SECURITY.md` sections 3 and 5, `docs/AWS_ARCHITECTURE.md` section 4) puts the bookmaker call in a separate execution Lambda with its own IAM role, fed by an SQS queue that only the API role may send to, with `maxReceiveCount = 1` and a DLQ. The queue message carries the intent id only and the execution service reloads the intent and its approval from the database. STOP BETTING must be checked for every queued message, and a queued message processed while stopped ends in `FAILED` ("Stopped by STOP BETTING").

Until now the backend placed paper bets inside the API request and the execution Lambda refused every message. The design is silent on three things a working handoff needs:

1. How a duplicate or redelivered message is kept from submitting twice when the first attempt died between the adapter call and the answer being stored (the state is still `SUBMISSION_PENDING` in both cases).
2. Which state a queued intent ends in when the worker refuses it before any adapter call, since the transition table had no edge from `SUBMISSION_PENDING` to `FAILED`.
3. What happens when the send to the queue fails, or a message never arrives.

## Decision

1. **Configuration.** `EXECUTION_HANDOFF=in-process` (default, `STAGE=local` and the tests) keeps the existing path. `EXECUTION_HANDOFF=queue` (set by Terraform on the API Lambda) needs `EXECUTION_QUEUE_URL`; the config refuses queue mode without a valid URL.
2. **Message.** `{"intentId": "<id>"}` and nothing else. The worker reads only `intentId` and ignores every other field. A malformed body or an unknown id is reported as a batch item failure, so it lands in the DLQ for a person.
3. **Submit claim.** New nullable column `bet_intents.submit_claimed_at` (migration 0009). It is set under the per-user advisory lock with `UPDATE ... WHERE state = 'SUBMISSION_PENDING' AND submit_claimed_at IS NULL`, and the transaction that sets it commits BEFORE any adapter call. Only the request or worker that took the claim may submit. In process the claim is taken in transaction 1 together with `SUBMISSION_PENDING`; with the queue the worker takes it. Existing rows are backfilled as claimed (the safe direction: an old intent is never treated as never sent).
4. **New transition `SUBMISSION_PENDING` to `FAILED`.** Used only by the holder of a claim it has just taken in the same transaction, which proves no adapter call happened and none can happen later. Uses: the worker refuses (STOP BETTING, LIVE, a message older than two minutes, a closed or expired tip, a terms hash that no longer matches), the send to the queue failed, or reconciliation finds a stale pending intent that was never claimed.
5. **Worker checks, in the claim transaction:** the intent is `SUBMISSION_PENDING` and unclaimed (otherwise the message is ignored and an audit event `BET_QUEUE_MESSAGE_IGNORED` is written), intent mode and settings mode are `PAPER`, STOP BETTING is off, the intent is less than `PENDING_STALE_AFTER` (2 minutes) old, the registry returns a PAPER adapter (`PaperOnlyRegistry`), the tip is not rejected, invalidated or expired, and the SHA-256 terms hash recomputed from the stored intent (odds and stake from the database) and the current market terms equals the hash stored at approval. The hash now writes odds and stake in their stored form so it can be recomputed.
6. **Same execution path after the checks.** The worker calls the same `_submit` (one call, an exception or unclear answer becomes `SUBMISSION_UNKNOWN`) and the same transaction 2 as the in-process path. No retries anywhere: the queue tries once, and a worker error leaves the intent for reconciliation.
7. **Failed send.** If `SendMessage` raises, the API takes the claim itself under the lock and closes the intent as `FAILED` ("We could not pass this paper bet on to be placed. Nothing was placed."). If the worker already holds the claim the message did arrive and the intent is left alone.
8. **Reconciliation.** A stale `SUBMISSION_PENDING` intent without a claim becomes `FAILED` (never sent). A stale claimed one becomes `SUBMISSION_UNKNOWN` as before, because the bet may exist.
9. **Web.** The ACCEPT BET answer can carry an intent that is still `SUBMISSION_PENDING`. The sheet says "Sending your paper bet", reads `GET /v1/bets/{id}` every 2 seconds while the bet is pending and changed in the last 3 minutes, and then shows the real answer. Only `BOOKMAKER_ACCEPTED` is shown as PAPER BET PLACED.

## Alternatives

- **A new state such as `SUBMITTING`:** clearer in the history, but every consumer of the state list (API schema, web labels, filters, parity fixtures, tests) would change. The claim column keeps the public state machine and contract as they were, apart from one edge.
- **Rely on reserved concurrency 1 alone:** serialises workers but does not help when a worker died after the adapter call: the redelivered message (DLQ redrive) would still see `SUBMISSION_PENDING`.
- **Leave refused intents `SUBMISSION_PENDING` for reconciliation:** the paper adapter's NOT_FOUND is not proof, so they would stay blocked until a person resolved them, although we know nothing was sent.
- **FIFO queue with deduplication id:** deduplicates sends within five minutes only and not redrives. Still possible later (see `docs/AWS_ARCHITECTURE.md`), the claim is needed either way.

## Consequences

- PAPER bets on AWS are placed by the execution Lambda, as designed. The API role still never calls an adapter after transaction 1 in queue mode.
- A redelivered, duplicated or forged message can never submit a bet twice and can never change the stake or odds.
- On AWS the paper adapter runs in the execution Lambda, so its simulated bets live in that Lambda's memory. Reconciliation still does not trust its NOT_FOUND (a claimed intent that never got an answer stays `SUBMISSION_UNKNOWN` and is resolved by hand, `docs/OPERATIONS.md`).
- LIVE mode is unchanged: there is no live adapter, and the worker refuses anything that is not PAPER.
- Not deployed and not tested against real SQS. Tests use a fake SQS client and SQS-shaped events.
