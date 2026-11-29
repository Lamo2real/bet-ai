# Cost estimate (AWS, eu-north-1 Stockholm)

> **This is an estimate, not a quote. Verify with the [AWS Pricing Calculator](https://calculator.aws/) before deploying.** Prices are approximate on-demand list prices in USD for eu-north-1, rounded, excluding tax, as understood in November 2026. AWS changes prices; the calculator is the source of truth. Free tier credits are ignored (so real bills for a new account may be lower).

Short version: **dev costs about USD 35 to 40 a month** while it exists, **prod about USD 100 to 115 a month**. Most of it is the always-on database and the private network endpoints. The API, Lambdas, queues and web hosting cost almost nothing for one person.

## Assumptions

- One user (the owner), a few hundred page views and API calls a day.
- Lambdas: well under 1 million requests and 400,000 GB-seconds a month.
- Database: always running (730 hours a month), 20 GiB gp3 storage, backups within the free allowance (backup storage up to the database size is free).
- Logs: under 2 GiB ingested a month.
- Data transfer: under 10 GiB out a month.
- Ingestion schedules are **disabled** in Stage 1 (no ingestion cost yet).
- Secrets: 1 database secret now; 1 to 2 bookmaker secrets from Stage 7.

## Monthly estimate per service

| Service | What we use | Dev (USD) | Prod (USD) | Notes |
|---|---|---:|---:|---|
| RDS PostgreSQL | dev `db.t4g.micro`, prod `db.t4g.small`, Single-AZ | 12.50 | 25.00 | About 0.017 and 0.034 per hour. Multi-AZ in prod would double it. |
| RDS storage | 20 GiB gp3 | 2.50 | 2.50 | About 0.125 per GiB-month. Auto-grows to 30 GiB (dev) or 100 GiB (prod). |
| VPC interface endpoints | Secrets Manager + SQS; dev 1 AZ, prod 2 AZs | 16.00 | 32.00 | About 0.011 per endpoint per AZ per hour, plus 0.01 per GiB processed. The biggest dev cost. |
| NAT gateway | dev 0, prod 1 | 0.00 | 34.00 | About 0.046 per hour plus 0.046 per GiB processed. |
| Public IPv4 address | NAT gateway Elastic IP | 0.00 | 3.65 | 0.005 per hour per public IPv4 address. |
| S3 gateway endpoint | | 0.00 | 0.00 | Free. |
| KMS | 3 customer keys (data, bookmaker, queues) | 3.00 | 3.00 | 1.00 per key per month, plus requests (cents). |
| Secrets Manager | 1 secret (dev), up to 3 (prod) | 0.40 | 1.20 | 0.40 per secret per month. |
| Lambda | API + execution, ARM64 | 0.10 | 0.50 | Mostly covered by the always-free tier. |
| API Gateway HTTP API | under 1 million requests | 0.10 | 0.50 | About 1.00 to 1.30 per million requests. |
| SQS | 4 queues, low volume | 0.00 | 0.10 | First million requests a month are free. |
| CloudFront | under 10 GiB out | 0.50 | 1.00 | Always-free tier covers 1 TB out a month. |
| S3 | web bucket + data bucket, a few GiB | 0.20 | 1.00 | Grows with stored raw data and model files. |
| Cognito | 1 active user | 0.00 | 0.02 | Essentials: first 10,000 users free. Plus (prod, threat protection): about 0.02 per active user. |
| CloudWatch Logs | under 2 GiB a month | 1.00 | 2.50 | About 0.50 to 0.70 per GiB ingested plus storage. Prod keeps 90 days. |
| CloudWatch alarms | 7 alarms | 0.70 | 0.70 | 0.10 per standard alarm per month. |
| VPC flow logs | prod only, rejected traffic | 0.00 | 1.00 | Charged as CloudWatch Logs. |
| SNS | email alerts | 0.00 | 0.00 | First 1,000 emails free. |
| AWS Budgets | 1 budget per stage | 0.00 | 0.00 | The first 2 budgets per account are free. |
| **Total (approximate)** | | **about 37** | **about 109** | |

The test stage costs about the same as dev, but only while it exists. Delete it when it is not needed (`docs/DEPLOYMENT.md`, Teardown).

## Budget alarms

- Dev and test: monthly budget **USD 50**, alerts at 50 %, 80 % and 100 % actual spend plus 100 % forecast.
- Prod: **USD 150**, same alerts.
- Change with `-c monthlyBudgetUsd=<amount>` or in `infra/lib/config.ts`.
- **Important:** a budget without a cost filter watches the **whole AWS account**. If dev and prod share one account, both budgets see the combined spend. Use separate accounts per stage, or activate the `stage` cost allocation tag in the Billing console and add a tag filter.

## Ways to spend less

| Idea | Saves (per month) | Downside |
|---|---:|---|
| Delete dev when you are not using it (`cdk destroy`) | all of it | Takes 15 to 25 minutes to recreate; data is lost |
| Stop the dev database when idle (`aws rds stop-db-instance`) | up to 12 | AWS starts it again after 7 days; storage still billed |
| Remove the SQS interface endpoint in dev and move the "accept bet" handoff into the database | about 8 | Changes the API design |
| Reserved instance for the prod database (1 year) | about 30 % of the database line | Upfront commitment |

## What will make it cost more later

| Stage | Change | Extra (per month, estimate) |
|---|---|---:|
| 2 (ingestion) | NAT gateway in dev or test so workers reach data providers | about 38 per stage |
| 2 (ingestion) | Licensed football data and odds feeds | **not AWS: provider subscription, often the biggest cost** |
| 2 to 6 | Raw data and model files in S3 | about 0.023 per GiB-month, less after lifecycle tiering |
| 7 (live) | AWS WAF on CloudFront and the API | about 10 to 20 |
| any | Prod database Multi-AZ | about 27 |
| any | RDS Proxy | about 15 or more |
