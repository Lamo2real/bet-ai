# Deployment

Status: the CDK app synthesizes and its tests pass. **Nothing has been deployed yet.** Deploying, bootstrapping and destroying cost money or delete data, so each one needs the owner's explicit go-ahead.

Architecture: `docs/AWS_ARCHITECTURE.md`. Costs: `docs/COST_ESTIMATE.md`. Day-to-day runbooks: `docs/OPERATIONS.md`.

## 1. What you need first

| Thing | Why | Check |
|---|---|---|
| Node.js 22 | Builds the app and runs CDK | `node --version` shows v22 |
| Dependencies installed | Once, at the repo root | `npm ci` |
| AWS account | Where everything runs. Ideally one account per stage (dev, test, prod) | You can sign in to the AWS console |
| AWS CLI v2 | Signs in and talks to AWS | `aws --version` |
| A region | This guide uses **eu-north-1 (Stockholm)** | |
| An email for alarms (optional) | Alarm and budget messages | |

You do **not** need Docker. The Lambda is bundled with esbuild by the API build.

## 2. Credentials (sign in to AWS from this computer)

Prefer short-lived credentials through IAM Identity Center (AWS SSO). Never paste access keys into files in this repo.

```bash
# One time: create a named profile
aws configure sso
#   SSO session name: bet-ai
#   SSO start URL:    https://<your-org>.awsapps.com/start
#   SSO region:       eu-north-1
#   Pick the account and a role (for the first deploy: an admin role)
#   CLI default region: eu-north-1
#   Profile name: bet-ai-dev

# Every working day
aws sso login --profile bet-ai-dev
export AWS_PROFILE=bet-ai-dev          # PowerShell: $env:AWS_PROFILE = "bet-ai-dev"
aws sts get-caller-identity            # must show the right account
```

No SSO? Use a named profile (`aws configure --profile bet-ai-dev`) with an IAM user that has MFA, and rotate its keys. The current credentials on the development machine are known to be invalid, so this step must be redone before any deploy.

## 3. Bootstrap (once per account and region)

CDK needs a small helper stack (an S3 bucket and roles for uploading assets).

```bash
cd infra
npx cdk bootstrap aws://<ACCOUNT_ID>/eu-north-1
```

Bootstrapping creates resources and needs approval like a deploy.

## 4. Build order

The CDK app picks up the built files if they exist. Without them it still deploys, but the API answers 503 and the web bucket stays empty.

```bash
# from the repo root
npm run build -w @bet-ai/core     # 1. shared contract and domain logic
npm run build -w @bet-ai/api      # 2. API, writes apps/api/dist/lambda/index.js and execution.js
npm run build -w @bet-ai/web      # 3. web app, writes apps/web/dist/
# or all three at once:
npm run build
```

## 5. Check, then deploy

```bash
cd infra
npm run typecheck                  # TypeScript
npm test                           # CDK assertion tests (security rules)
npx cdk synth --quiet -c stage=dev # builds the CloudFormation templates, no AWS access needed
npx cdk diff -c stage=dev          # shows exactly what will change (needs credentials)
```

Read the `cdk diff`. Look for anything marked **replace** or **destroy** on the database or buckets.

```bash
# Deploy every stack of the dev stage (asks before IAM or security group changes)
npx cdk deploy --all -c stage=dev -c alarmEmail=you@example.com

# Cognito domain prefixes must be unique in the region. If "bet-ai-dev" is taken:
npx cdk deploy --all -c stage=dev -c cognitoDomainPrefix=bet-ai-dev-<something-unique>
```

Optional context values:

| Context | Example | Effect |
|---|---|---|
| `stage` | `dev`, `test`, `prod` | Which environment (default `dev`) |
| `alarmEmail` | `you@example.com` | Subscribes this email to alarms and budget alerts (confirm the email AWS sends) |
| `cognitoDomainPrefix` | `bet-ai-dev-x7` | Hosted sign-in page prefix |
| `monthlyBudgetUsd` | `30` | Overrides the budget amount |
| `natGateways` | `1` | Gives Lambdas internet access through a NAT gateway (costs about USD 35 a month) |
| `webDomainName` + `webCertificateArn` | `app.example.com` + ACM ARN in us-east-1 | Custom domain, enforces TLS 1.2+ |

Set `CDK_DEPLOY_ACCOUNT` and `CDK_DEPLOY_REGION` to pin stacks to one account and region; otherwise they deploy to the account and region of your profile.

A deploy of an empty dev stage takes about 15 to 25 minutes (RDS and CloudFront are the slow parts).

## 6. After the first deploy

1. **Confirm the alarm email** (if you passed `alarmEmail`): click the link in the "AWS Notification - Subscription Confirmation" email.
2. **Create your user** (there is no sign-up page on purpose):
   ```bash
   aws cognito-idp admin-create-user \
     --user-pool-id <UserPoolId from the Auth stack> \
     --username you@example.com \
     --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true \
     --desired-delivery-mediums EMAIL
   ```
   Cognito emails a temporary password. At first sign-in you choose a new password (14+ characters) and, in prod, set up an authenticator app.
3. **Run database migrations.** The API runs migrations at start in AWS mode only if the API area enables it; otherwise run them from a machine that can reach the database (see `docs/OPERATIONS.md`). The database is not reachable from the internet, by design.
4. **Bookmaker secrets (Stage 7 only, not before).** Create them from a secure shell, encrypted with the bookmaker key, named by the convention:
   ```bash
   aws secretsmanager create-secret \
     --name bet-ai/dev/bookmaker/<provider> \
     --kms-key-id alias/bet-ai-dev-bookmaker \
     --secret-string file://provider.json
   # delete provider.json right away
   ```
   Only the execution Lambda can read these.
5. **Open the app**: the CloudFront URL is in the Web stack output (`DistributionDomainName`) or the CloudFront console. `https://<id>.cloudfront.net/config.json` should show the API URL and Cognito ids.
6. **Check health**: `curl https://<api-id>.execute-api.eu-north-1.amazonaws.com/v1/health`.

## 7. Teardown of a disposable stage (dev or test)

Dev and test are built to be deleted completely: the database, its backups, buckets (emptied automatically), queues, logs and user pool go away. KMS keys are scheduled for deletion after 7 days.

```bash
cd infra
npx cdk destroy --all -c stage=dev
```

Then check in the console that nothing is left: RDS (no instance, no manual snapshots you want to delete), S3 (no `betai-dev` buckets), CloudWatch log groups, and Secrets Manager (secrets you created by hand, like bookmaker secrets, are **not** deleted by CDK; delete them with `aws secretsmanager delete-secret`).

**Prod is protected:** deletion protection on the database and user pool, and `RETAIN` on the database, buckets, keys and logs. Destroying the prod stacks leaves those resources in place on purpose. Removing them for real is a manual, deliberate job.

## 8. CI/CD

### What exists today

Two GitHub Actions workflows live in `.github/workflows/`. Neither uses secrets or AWS access.

| Workflow | When | What it does |
|---|---|---|
| `ci.yml` | Every pull request and every push to `main` | Node 22 from `.nvmrc`, `npm ci` (npm cache on), `npm run typecheck`, `npm test`, `npm run build`, then `npx cdk synth --quiet -c stage=dev` in `infra` |
| `e2e.yml` | Same triggers, plus manual run | Installs Chromium and runs the Playwright suite in `apps/web/e2e` (skipped if that folder does not exist). A separate job that does not block merges for now (`continue-on-error`) |

### Why there is no deploy workflow

A deploy creates AWS resources that cost money and a prod deploy touches real data, so each one needs the owner's explicit go-ahead (see the status line at the top). A workflow that deploys on merge would make that decision for the owner. There is also no AWS identity for CI to use yet: AWS credentials are not set up, and storing long-lived keys in GitHub would be a security risk. So deployment stays a manual step from this guide until the owner approves automation.

### Plan for later (not built)

```mermaid
flowchart LR
  PR[Pull request] --> CI[CI: typecheck, unit tests,<br/>cdk synth, npm audit]
  CI --> MERGE[Merge to main]
  MERGE --> DEV[Deploy dev<br/>automatic]
  DEV --> SMOKE[Smoke tests:<br/>/v1/health, Playwright]
  SMOKE --> TEST[Deploy test<br/>automatic]
  TEST --> APPROVE{Manual approval<br/>GitHub environment 'prod'}
  APPROVE --> PROD[Deploy prod]
```

- **Pull requests:** add `npm audit --audit-level=high` and secret scanning to `ci.yml`, and `cdk synth -c stage=prod`.
- **AWS access without stored keys:** GitHub OIDC. One IAM role per account, trusted only for this repository and branch `main` (prod: only the `prod` environment). The role may assume the CDK bootstrap roles and nothing else.
- **Prod approval:** a GitHub environment named `prod` with required reviewers (the owner). The job runs `cdk diff` first and shows it in the run summary before the approval.
- **Order inside a deploy job:** build core, api, web, then `npx cdk deploy --all -c stage=<stage> --require-approval never` (approval already happened in GitHub for prod).
- **Rollback:** redeploy the previous commit. Database changes must be backward compatible for one release (expand, then contract).
