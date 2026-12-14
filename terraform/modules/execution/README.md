# execution

The bet execution service. A SEPARATE Lambda with its own role. Nothing else may submit bets (see `CLAUDE.md`, hard safety rules).

| Piece | Property |
|---|---|
| Execution role | The ONLY role with `secretsmanager:GetSecretValue` on `bet-ai/<stage>/bookmaker/*` and `kms:Decrypt` on the bookmaker key. Also `rds-db:connect` for its own database user and consume rights on its own queue. |
| Bookmaker KMS key | Key policy has an explicit Deny of `kms:Decrypt` for every principal except the execution role (the role ARN is computed from its name to avoid a cycle). |
| Execution queue | KMS encrypted, TLS only, `maxReceiveCount = 1` to the DLQ (a bet message is tried once, never blindly retried), 6 times Lambda timeout visibility. A queue policy denies `sqs:SendMessage` to everyone except the API role. |
| DLQ | 14 days retention, KMS encrypted, redrive only from the execution queue. Monitoring alarms on depth greater than 0. |
| Lambda | Python 3.13, arm64, in the VPC, reserved concurrency 2 with the same `maximum_concurrency` on the queue mapping, batch size 1 with partial batch failure reporting. Handler `betai.execution.lambda_handler.handler`: places queued PAPER bets with the paper adapter only (ADR 0018). It reads only the intent id from a message, takes the submit claim before the adapter call, and reports malformed messages, unknown ids and errors as failed (DLQ); duplicates do nothing. |
| Reconciliation Lambda | `bet-ai-<stage>-reconcile`, handler `betai.services.reconcile_job.handler`. Own role with `rds-db:connect` as the execution user only (no secrets, no queues, no KMS). Reserved concurrency 1, in the VPC. Only sends status queries; it never submits. |
| Reconciliation schedule | EventBridge Scheduler, `rate(5 minutes)` by default, created **DISABLED** (`reconcile_schedule_enabled = false`). Its role may only invoke the reconciliation Lambda. No scheduler retries, and no Lambda asynchronous retries (`aws_lambda_function_event_invoke_config`, `maximum_retry_attempts = 0`). |
| Placeholder | When the zip does not exist yet, a placeholder that fails every message (they land in the DLQ) is deployed. It never calls a bookmaker. |

Note on throttling: `maxReceiveCount = 1`, so a throttled message counts as received and moves to the DLQ. Nothing is placed twice, but the user sees the bet stay "sending" (`SUBMISSION_PENDING`, stake held, tip blocked) until reconciliation closes it as FAILED, by hand while the schedule is disabled. To avoid throttles, `maximum_concurrency` of the event source mapping equals `reserved_concurrency` (default 2, at least 2). Duplicate safety comes from the submit claim and the per-user lock, not from the concurrency limit.

Only the paper adapter exists. LIVE mode stays disabled; nothing here enables it.
