# @bet-ai/infra

The AWS infrastructure for bet-ai, written with AWS CDK v2 in TypeScript. It is **tested and synthesizes, but has never been deployed**. Deploying costs money and needs the owner's go-ahead. Read `docs/DEPLOYMENT.md` before you deploy anything.

Related docs: `docs/AWS_ARCHITECTURE.md` (what is built and why), `docs/DEPLOYMENT.md` (how to deploy and tear down), `docs/COST_ESTIMATE.md` (what it costs).

## Environment variables and context

The CDK app reads no secrets. Optional values:

| Name | Purpose |
|---|---|
| `CDK_DEPLOY_ACCOUNT` | Pin the stacks to one AWS account (default: the account of your profile) |
| `CDK_DEPLOY_REGION` | Pin the stacks to one region (guide uses `eu-north-1`) |
| `AWS_PROFILE` | Which AWS profile the CLI uses (deploy only, never needed for synth or tests) |

Context values passed with `-c name=value`:

| Context | Purpose |
|---|---|
| `stage` | `dev` (default), `test` or `prod` |
| `alarmEmail` | Email for alarms and budget alerts |
| `cognitoDomainPrefix` | Hosted sign-in domain prefix (must be unique per region) |
| `monthlyBudgetUsd` | Overrides the budget amount |
| `natGateways` | 0 to 2 NAT gateways |
| `webDomainName`, `webCertificateArn` | Custom domain for the web app |

## Commands

Run from `infra/` (or use `npm run synth` at the repo root).

| Command | What it does |
|---|---|
| `npm test` | Vitest assertion tests (29 tests, no AWS access needed) |
| `npm run typecheck` | Type checks the CDK code |
| `npx cdk synth --quiet -c stage=dev` | Builds the CloudFormation templates into `cdk.out` (git-ignored) |
| `npx cdk diff -c stage=dev` | Shows pending changes (needs AWS credentials) |
| `npm run deploy:dev` | Deploys the dev stage. **Costs money. Needs approval.** |
| `npm run destroy:dev` | Deletes the dev stage |

Synth prints warnings when `apps/api/dist/lambda` or `apps/web/dist` are missing; that is fine. Build first (`npm run build` at the repo root) to synth with the real bundles.

## Structure

```
infra/
├─ bin/app.ts             Entry: reads the stage and adds the stacks
├─ cdk.json               CDK app command and feature flags
├─ lib/
│  ├─ config.ts           Per-stage settings (dev, test, prod) and context checks
│  ├─ bet-ai-app.ts       Wires the six stacks together
│  ├─ network-stack.ts    VPC, subnets, endpoints, Lambda security groups
│  ├─ data-stack.ts       KMS key, RDS PostgreSQL 16, DB secret, data bucket
│  ├─ auth-stack.ts       Cognito user pool and SPA client
│  ├─ api-stack.ts        HTTP API with JWT authorizer, API Lambda, isolated execution Lambda, SQS and DLQs, schedules
│  ├─ web-stack.ts        Private S3 bucket and CloudFront with security headers
│  ├─ monitoring-stack.ts Alarms, SNS topic, monthly budget
│  └─ paths.ts            Locations of the built API and web files
└─ test/                  security.test.ts (guarantees below), build-artifacts.test.ts, helpers
```

## What the tests guarantee

- The database is private, encrypted with a customer KMS key, and reachable only from the Lambda security groups.
- Every S3 bucket blocks public access and refuses non-TLS requests.
- Cognito has self sign-up off; TOTP MFA is required in prod.
- The HTTP API uses a Cognito JWT authorizer on `/v1/{proxy+}`; only `GET /v1/health` is public.
- **Execution isolation:** only the execution Lambda role can read `bet-ai/<stage>/bookmaker/*` secrets or use the bookmaker KMS key, and only the API role can send to the execution queue.
- The execution queue has `maxReceiveCount: 1` (no blind retry of a bet) and a dead-letter queue that raises an alarm.
- A monthly budget with 50, 80 and 100 percent alerts, and alarms for API 5xx, Lambda errors, DLQ depth, RDS CPU and RDS storage.
- Ingestion schedules exist but are disabled.
- Prod has deletion protection, retained data and a NAT gateway; dev has none of those.

## Safety

- Never deploy without the owner's approval. AWS credentials on the development machine are invalid.
- No secrets in code or context. Bookmaker secrets are created by hand, outside CDK (see `docs/DEPLOYMENT.md`).
- Keep stacks environment-agnostic (no `Vpc.fromLookup`) so synth works without AWS access.
- Update `docs/AWS_ARCHITECTURE.md`, `docs/DEPLOYMENT.md` and `docs/COST_ESTIMATE.md` in the same branch as any infra change.
