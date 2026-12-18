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
| Secrets Manager (AI keys) | 2 AI provider key secrets (ADR 0020) | 0.80 | 0.80 | 0.40 per secret per month, created even before a key is added. |
| Lambda | API, execution, reconciliation, worker, AI analyst and AI keys, arm64 | 0.10 | 0.50 | Mostly inside the always-free tier. |
| API Gateway HTTP API | under 1 million requests | 0.10 | 0.50 | About 1.00 to 1.30 per million. |
| SQS, EventBridge Scheduler | 5 queues (including the AI queue and its DLQ), disabled schedules (ingestion and reconciliation) | 0.00 | 0.10 | Free at this volume. Enabling the 5-minute reconciliation schedule is about 8,600 invocations a month (free tier), but in dev and test it keeps Aurora from pausing (see the table below). |
| CloudFront | under 10 GiB out | 0.50 | 1.00 | Always-free tier covers 1 TB out. |
| S3 | site, data buckets | 0.20 | 1.00 | Grows with raw data. |
| Cognito | 1 active user | 0.00 | 0.02 | Essentials is free to 10,000 users. Prod Plus tier about 0.02 per active user. Welcome and code emails: free through Cognito's own sender (50 a day per AWS account); with an SES sender about 0.10 per 1,000 emails, so a few people cost cents. |
| CloudWatch Logs | under 2 GiB a month | 1.00 | 2.50 | Prod keeps 90 days. |
| CloudWatch alarms | 10 alarms (including the stuck bet alarm) | 1.00 | 1.00 | 0.10 per standard alarm. |
| CloudWatch custom metrics | `UnknownIntents`, `OldestUnknownIntentMinutes` from log metric filters | 0.00 | 0.60 | 0.30 per metric per month while data arrives (only when the reconciliation schedule is enabled). Metric filters are free. |
| VPC flow logs | prod only | 0.00 | 1.00 | Charged as CloudWatch Logs. |
| SNS, AWS Budgets | email alerts, 1 budget | 0.00 | 0.00 | First two budgets per account are free. |
| **Total (approximate)** | | **about 25** | **about 137** | |

Test costs about the same as dev, only while it exists.

**AI provider bills (not AWS).** Each ask is one model call with at most 6000 output tokens (thinking included on Claude) and a fact sheet of about 1500 to 3000 input tokens. The dearest models (Claude Fable 5.2 at about USD 8 in and 40 out per million tokens, GPT-6.3 Astra in the same range) cost at most about USD 0.27 per ask; Claude Haiku 5.5 well under a cent. With the default monthly cap of 300 asks the worst case is about USD 80 a month (most asks use far fewer output tokens); a provider timeout is counted against the cap, and a job that waited past its deadline is skipped, not run; reused reads (6 hours) cost nothing. The alternative of a NAT gateway so the API Lambda could call the provider itself (about USD 34 a month plus data) was rejected in favour of the analyst Lambda outside the VPC (ADR 0020). The results bucket and AI queue cost cents.

The desktop apps (ADR 0021) add nothing to AWS: they are built by GitHub Actions and hosted on a GitHub Release, both free for a public repository (a private repository would use about 60 to 120 of its included Actions minutes per desktop build, macOS minutes counting ten times). The Get the app page calls the public GitHub API from the visitor's browser, not from AWS. Signing would cost money outside AWS: an Apple Developer Program membership (99 USD a year) and a Windows code signing certificate (from about 200 to 400 USD a year, depending on the issuer).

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

## AWS WAF (optional, off by default)

`waf_enabled = true` creates one web ACL per stage (`terraform/modules/waf`). It is **not in the totals above** because it is off in every stage. Prices from the [AWS WAF pricing page](https://aws.amazon.com/waf/pricing/) and the [CloudWatch pricing page](https://aws.amazon.com/cloudwatch/pricing/), read on 2026-12-14 (WAF is billed the same in every region; the ACL for CloudFront lives in us-east-1):

| Item | Price (current, through 2027-01-31) | bet-ai | Per month (USD) |
|---|---|---|---:|
| Web ACL | 5.00 per web ACL per month, prorated hourly | 1 | 5.00 |
| Rules and rule groups | 1.00 per rule or managed rule group per month, prorated hourly | 3 AWS managed groups, 2 rate rules, 1 body size rule | 6.00 |
| Requests | 0.60 per million requests | well under 1 million | under 0.60 |
| Capacity | 1,500 WCU included; above that 0.20 per million requests per extra 500 WCU | about 930 WCU | 0.00 |
| Body inspection | 0.30 per million requests per extra 16 KB beyond the default limit | default 16 KB limit kept | 0.00 |
| Logs | 500 bytes of log delivery per WAF request at no extra charge, then vended logs at 0.50 per GB (first tier, us-east-1) | only blocked and counted requests are logged, 7 to 14 days | about 0.00 |
| **Total** | | | **about 11** |

The baseline AWS managed rule groups used here (Common, KnownBadInputs, Amazon IP reputation) have no subscription fee beyond the 1.00 rule group charge; the pricing page states the charge for managed rule groups in general and does not list these three by name, so that reading is not fully verified. Paid groups (Bot Control, Account Takeover Prevention, Fraud Control) are not used.

**Announced change.** The same pricing page lists new pricing from 2027-02-01: 0.01 per protected resource per hour (about 7.30 a month for the one CloudFront distribution), 0.60 per million requests, no web ACL or rule charges, non-premium AWS managed rules included, up to 2,500 WCU included, body inspection included, and 500 MB of logging per million requests included. Under that model the bet-ai ACL would cost about 7.30 a month. Check the page again before enabling.

With WAF on in prod the estimate rises from about 137 to about 148 a month, very close to the USD 150 budget. Raise `monthly_budget_usd` for prod when enabling it.

## Ways to spend less

| Idea | Saves (per month) | Downside |
|---|---:|---|
| Destroy dev when not in use (`terraform destroy`) | all of it | 15 to 25 minutes to recreate, data lost |
| Drop the SQS interface endpoint in dev | about 8 | Changes the accept-bet handoff design |
| Prod min capacity 0 with auto-pause | about 50 | A cold start after every idle spell (on dev: the first call after a pause waited 29 s and failed before the waking fix, see `docs/DEPLOYMENT.md` section 6a) |
| Prod without NAT until Stage 2 | about 38 | Lambdas cannot reach the internet |

## What will make it cost more later

| Stage | Change | Extra (estimate) |
|---|---|---:|
| 2 | NAT gateway in dev or test so workers reach data providers | about 38 per stage |
| 2 | Licensed football data and odds feeds | **not AWS: provider subscription, often the biggest cost** |
| 2 to 6 | Ingestion keeps Aurora awake (it will no longer pause) | up to about 50 |
| any | Reconciliation schedule enabled in dev or test (`reconcile_schedule_enabled`): a run every 5 minutes keeps Aurora awake | up to about 50 (same cause as ingestion, not on top of it) |
| 2 to 6 | Raw data in S3 | about 0.023 per GiB-month before tiering |
| 7, or any stage that sets `waf_enabled` | AWS WAF on CloudFront (section below) | about 11 plus 0.60 per million requests, per stage |
| any | Second Aurora instance in prod for failover | about 50 |
| any | RDS Proxy | about 15 or more |
| any | Dev (or test) without auto-pause: `min_capacity = 0.5` in `terraform/envs/dev/main.tf` | about 51 per stage (0.5 x 730 x 0.14), over the USD 50 dev budget |

## Auto-pause in dev: the trade-off

Dev and test keep `min_capacity = 0` with a pause after 5 idle minutes. That is the main reason dev costs about 3.50 a month instead of about 55. The cost is a cold start: the first request after a pause waits while Aurora resumes (about 15 seconds) and, on a fresh Lambda instance, while the API starts. Measured on dev on 2026-12-16: 29.9 s and a 500 for the first call before the fix, then 13 s, then 0.4 s. The app now answers 503 `DATABASE_WAKING` instead and the web app waits and tries again for up to 45 s (`docs/DEPLOYMENT.md` section 6a). Auto-pause stays on. To switch it off, set `min_capacity = 0.5` for the stage (one line, about 51 a month more). It is not switched off.
