# execution

The bet execution service. A SEPARATE Lambda with its own role. Nothing else may submit bets (see `CLAUDE.md`, hard safety rules).

| Piece | Property |
|---|---|
| Execution role | The ONLY role with `secretsmanager:GetSecretValue` on `bet-ai/<stage>/bookmaker/*` and `kms:Decrypt` on the bookmaker key. Also `rds-db:connect` for its own database user and consume rights on its own queue. |
| Bookmaker KMS key | Key policy has an explicit Deny of `kms:Decrypt` for every principal except the execution role (the role ARN is computed from its name to avoid a cycle). |
| Execution queue | KMS encrypted, TLS only, `maxReceiveCount = 1` to the DLQ (a bet message is tried once, never blindly retried), 6 times Lambda timeout visibility. A queue policy denies `sqs:SendMessage` to everyone except the API role. |
| DLQ | 14 days retention, KMS encrypted, redrive only from the execution queue. Monitoring alarms on depth greater than 0. |
| Lambda | Python 3.13, arm64, in the VPC, reserved concurrency 1, batch size 1 with partial batch failure reporting. |
| Placeholder | When the zip does not exist yet, a placeholder that fails every message (they land in the DLQ) is deployed. It never calls a bookmaker. |

Note on throttling: with reserved concurrency 1 and `maxReceiveCount = 1`, a message that is throttled counts as received and moves to the DLQ. That is the safe direction (a human reconciles), but see `docs/AWS_ARCHITECTURE.md` for the FIFO alternative.

Only the paper adapter exists. LIVE mode stays disabled; nothing here enables it.
