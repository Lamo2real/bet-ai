# ingestion

Placeholder for Stage 2 data ingestion.

- EventBridge Scheduler group with three schedules (`fixtures` every 6 hours, `lineups` every 15 minutes, `odds` every 5 minutes). They are created **DISABLED** and only become ENABLED when `schedules_enabled = true` (Stage 2).
- Target: a worker Lambda (Python 3.13, arm64, in the VPC) that is a do-nothing placeholder until Stage 2 provides a real zip through `zip_path`.
- The worker role has no database, bookmaker or secrets access. Stage 2 adds only what it needs. It is also explicitly not the execution role, so it can never read bookmaker secrets.
- Failed invocations go to a KMS-encrypted DLQ (alarm in `monitoring`). Retries are allowed (2) because reading data is safe to repeat.
- The scheduler role can only invoke this worker and write to this DLQ.
