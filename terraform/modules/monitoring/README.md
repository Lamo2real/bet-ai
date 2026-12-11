# monitoring

CloudWatch alarms, an SNS topic and an AWS Budgets monthly budget.

| Alarm | Fires when |
|---|---|
| API 5xx | One or more 5xx in 5 minutes |
| Lambda errors | One or more errors in 5 minutes, per Lambda (api, execution, reconcile, worker) |
| DLQ depth | Any message visible in the execution or ingestion dead-letter queue (for bets: reconcile before anything else) |
| Aurora capacity | ACU utilization above 90 percent for 15 minutes |
| Aurora CPU | CPU above 80 percent for 15 minutes |
| Stuck bet | The oldest bet intent still SUBMISSION_UNKNOWN is older than `stuck_bet_alarm_minutes` (default 30). Metric `OldestUnknownIntentMinutes` |

The stuck bet metrics come from the reconciliation job's `stuck bet check` log lines (JSON fields `unknownIntents` and `oldestUnknownMinutes`, selected by `betaiMetric = "stuck_bets"`) in `reconcile_log_group_name`, through two log metric filters into namespace `bet-ai/<stage>/reconcile` (`UnknownIntents`, `OldestUnknownIntentMinutes`). The alarm looks at the last `stuck_bet_evaluation_periods` (default 3) periods of 5 minutes and fires on one breaching run among them. Missing data is `missing`: a period without a line (a failed, late, timed out or skipped run) keeps the last state and can never clear a firing alarm, so OK is only reached from a real line at or below the threshold. With the schedule off there is never data and the alarm stays INSUFFICIENT_DATA. Keep `stuck_bet_evaluation_periods` x 5 minutes at or above the reconcile schedule interval. See `docs/OPERATIONS.md` section 2.3.

All alarms notify the SNS topic on ALARM and OK. The topic policy only lets CloudWatch and Budgets of this account publish, and denies non-TLS publishing. An email subscription is created when `alarm_email` is set (the recipient must confirm it).

The budget notifies at 50, 80 and 100 percent of actual spend and 100 percent of forecast spend. A budget without cost filters covers the whole AWS account, see `docs/COST_ESTIMATE.md`.
