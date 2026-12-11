# Cost estimate (AWS, eu-north-1 Stockholm)

> **This is an estimate, not a quote. Verify with the [AWS Pricing Calculator](https://calculator.aws/) before deploying.** Prices are approximate on-demand list prices in USD for eu-north-1, rounded, excluding tax, as understood in November 2026. AWS changes prices; the calculator is the source of truth. Free tier credits are ignored. Redone for Aurora Serverless v2 (ADR 0013); the earlier RDS figures no longer apply.

Short version: **dev costs about USD 25 a month** while it exists (the database mostly sleeps), **prod about USD 137 a month** (always-on database floor, NAT gateway and endpoints in two AZs). The API, Lambdas, queues and web hosting cost almost nothing for one person.

## Assumptions

- One user (the owner), a few hundred page views and API calls a day.
- Lambdas: well under 1 million requests and 400,000 GB-seconds a month.
- Aurora Serverless v2 at about 0.14 per ACU-hour (an ACU is roughly 2 GiB of memory with matching CPU). Storage about 0.11 per GiB-month, I/O charges a few cents at this volume.
- **Dev and test:** minimum 0 ACU with auto-pause after 5 idle minutes. Assumed about 40 active hours a month at an average of 0.5 ACU. Storage is billed while paused.
- **Prod:** minimum 0.5 ACU, never pauses (730 hours), average a little above the floor.
- Logs under 2 GiB ingested a month. Data transfer under 10 GiB out a month.
- Ingestion schedules are **disabled** (no ingestion cost yet).

## Monthly estimate per service

| Service | What we use | Dev (USD) | Prod (USD) | Notes |
|---|---|---:|---:|---|
| Aurora Serverless v2 compute | dev 0 to 2 ACU with pause, prod 0.5 to 4 ACU | 3.00 | 55.00 | Prod floor alone is 0.5 x 730 x 0.14, about 51. Pause is what makes dev cheap. |
| Aurora storage and backups | 1 to 5 GiB, backups within the free allowance | 0.50 | 1.00 | Backup storage above the database size is billed separately. |
| VPC interface endpoints | Secrets Manager and SQS; dev 1 AZ, prod 2 AZs | 16.00 | 32.00 | About 0.011 per endpoint per AZ per hour. The biggest dev cost. |
| NAT gateway | dev 0, prod 1 | 0.00 | 34.00 | About 0.046 per hour plus data processing. |
| Public IPv4 address | NAT Elastic IP | 0.00 | 3.65 | 0.005 per hour. |
| KMS | 3 customer keys (data, queues, bookmaker) | 3.00 | 3.00 | 1.00 per key per month. |
| Secrets Manager | RDS-managed admin secret (dev), plus bookmaker secrets later (prod) | 0.40 | 1.20 | 0.40 per secret per month. |
| Lambda | API, execution, reconciliation and worker, arm64 | 0.10 | 0.50 | Mostly inside the always-free tier. |
| API Gateway HTTP API | under 1 million requests | 0.10 | 0.50 | About 1.00 to 1.30 per million. |
| SQS, EventBridge Scheduler | 3 queues, disabled schedules (ingestion and reconciliation) | 0.00 | 0.10 | Free at this volume. Enabling the 5-minute reconciliation schedule is about 8,600 invocations a month (free tier), but in dev and test it keeps Aurora from pausing (see the table below). |
| CloudFront | under 10 GiB out | 0.50 | 1.00 | Always-free tier covers 1 TB out. |
| S3 | site, data buckets | 0.20 | 1.00 | Grows with raw data. |
| Cognito | 1 active user | 0.00 | 0.02 | Essentials is free to 10,000 users. Prod Plus tier about 0.02 per active user. |
| CloudWatch Logs | under 2 GiB a month | 1.00 | 2.50 | Prod keeps 90 days. |
| CloudWatch alarms | 10 alarms (including the stuck bet alarm) | 1.00 | 1.00 | 0.10 per standard alarm. |
| CloudWatch custom metrics | `UnknownIntents`, `OldestUnknownIntentMinutes` from log metric filters | 0.00 | 0.60 | 0.30 per metric per month while data arrives (only when the reconciliation schedule is enabled). Metric filters are free. |
| VPC flow logs | prod only | 0.00 | 1.00 | Charged as CloudWatch Logs. |
| SNS, AWS Budgets | email alerts, 1 budget | 0.00 | 0.00 | First two budgets per account are free. |
| **Total (approximate)** | | **about 25** | **about 137** | |

Test costs about the same as dev, only while it exists.

## Aurora Serverless v2 versus the earlier RDS draft

| | RDS t4g (first draft) | Aurora Serverless v2 |
|---|---:|---:|
| Dev | about 15 (always on) | about 3.50 (mostly paused) |
| Prod | about 27.50 | about 56 (0.5 ACU floor) |
| Cost when idle | full price | storage only (dev and test) |
| Cost of waking up | none | a few seconds on the first request |

Dev gets cheaper, prod gets dearer. The trade is explained in `docs/AWS_ARCHITECTURE.md` (Aurora Serverless v2 versus DynamoDB).

## Budget alarms

- Dev and test: monthly budget **USD 50**, alerts at 50 %, 80 % and 100 % actual spend plus 100 % forecast. Prod: **USD 150**, same alerts.
- Change with `monthly_budget_usd` in a stage's `terraform.tfvars`.
- **Important:** a budget without a cost filter watches the **whole AWS account**. Use separate accounts per stage, or activate the `stage` cost allocation tag and filter on it.

## Ways to spend less

| Idea | Saves (per month) | Downside |
|---|---:|---|
| Destroy dev when not in use (`terraform destroy`) | all of it | 15 to 25 minutes to recreate, data lost |
| Drop the SQS interface endpoint in dev | about 8 | Changes the accept-bet handoff design |
| Prod min capacity 0 with auto-pause | about 50 | Seconds of wake-up delay for the owner |
| Prod without NAT until Stage 2 | about 38 | Lambdas cannot reach the internet |

## What will make it cost more later

| Stage | Change | Extra (estimate) |
|---|---|---:|
| 2 | NAT gateway in dev or test so workers reach data providers | about 38 per stage |
| 2 | Licensed football data and odds feeds | **not AWS: provider subscription, often the biggest cost** |
| 2 to 6 | Ingestion keeps Aurora awake (it will no longer pause) | up to about 50 |
| any | Reconciliation schedule enabled in dev or test (`reconcile_schedule_enabled`): a run every 5 minutes keeps Aurora awake | up to about 50 (same cause as ingestion, not on top of it) |
| 2 to 6 | Raw data in S3 | about 0.023 per GiB-month before tiering |
| 7 | AWS WAF | about 10 to 20 |
| any | Second Aurora instance in prod for failover | about 50 |
| any | RDS Proxy | about 15 or more |
