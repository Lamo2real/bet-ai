# AWS architecture

Decision record: `docs/DECISIONS/0013-python-terraform-react-serverless.md`. The infrastructure is Terraform in `terraform/` (child modules plus one root module per stage). It replaced the first AWS CDK draft, which was deleted. The `dev` stage is deployed from this Terraform by `deploy.yml` (eu-north-1, since 2026-12-15); `test` and `prod` are not. The offline checks still need no AWS credentials (`terraform/scripts/check.sh`).

Everything here is serverless: Lambda, API Gateway HTTP API, Aurora Serverless v2, SQS, EventBridge Scheduler, Cognito, S3, CloudFront. Paper mode only. LIVE mode is disabled and nothing in this document enables it.

## 1. Diagram

```mermaid
flowchart LR
  user([Owner's browser]) -->|HTTPS| cf[CloudFront + security headers]
  waf[AWS WAF web ACL<br/>optional, us-east-1] -.->|inspects| cf
  cf -->|Origin Access Control| s3web[(S3 site bucket, private)]
  user -->|sign in, SRP| cog[Cognito user pool]
  user -->|Bearer JWT| apigw[API Gateway HTTP API]
  apigw -->|JWT authorizer, all /v1 except GET /v1/health| apifn[API Lambda<br/>python3.13 arm64]
  subgraph vpc [VPC, 2 AZs, private isolated subnets]
    apifn -->|IAM auth token, TLS| aurora[(Aurora Serverless v2 PostgreSQL<br/>min 0 ACU in dev)]
    exec[Execution Lambda<br/>own role, reserved concurrency 2] -->|IAM auth, TLS| aurora
    worker[Ingestion worker Lambda<br/>placeholder until Stage 2] -.-> aurora
  end
  apifn -->|only the API role may send| q[[Execution SQS queue<br/>maxReceiveCount 1]]
  q --> exec
  q -->|failed once| dlq[[Execution DLQ]]
  exec -->|only this role| sm[Secrets Manager<br/>bet-ai/stage/bookmaker/*]
  sched[EventBridge Scheduler<br/>3 schedules, DISABLED] --> worker
  worker -.->|failed invocations| idlq[[Ingestion DLQ]]
  dlq --> alarms
  idlq --> alarms
  apigw --> alarms[CloudWatch alarms] --> sns[SNS topic] --> mail([Owner email])
  budget[AWS Budgets 50/80/100%] --> sns
  kms1[KMS data key] -.-> aurora
  kms2[KMS bookmaker key] -.-> sm
  kms3[KMS queue key] -.-> q
```

The Lambdas reach SQS and Secrets Manager through VPC interface endpoints and S3 through a free gateway endpoint. With zero NAT gateways (dev and test) they have no internet access, which is intended for Stage 1.

## 2. Modules

| Module | What it builds | Why |
|---|---|---|
| `network` | VPC over 2 AZs, isolated subnets, S3 gateway endpoint, interface endpoints for SQS and Secrets Manager only, Lambda and endpoint security groups, optional NAT and flow logs. | The database and Lambdas never sit in a public subnet. Aurora IAM tokens are signed locally, so no RDS or STS endpoint is needed. |
| `database` | Aurora Serverless v2 PostgreSQL 16, IAM database auth, customer KMS key, TLS forced, backups, security group open only to the Lambda groups, plus the S3 data bucket. | Relational constraints matter for bets (see trade-offs). |
| `auth` | Cognito user pool (admin-created users only, a custom welcome email and code email, optional own sender through SES, 14 character passwords, TOTP MFA) and a public app client with no secret (SRP and refresh tokens for the in-app sign-in, the PKCE code flow kept for the old hosted callback). The browser calls `cognito-idp.<region>.amazonaws.com` directly, which the CloudFront CSP allows in `connect-src`. No infrastructure change was needed for the in-app sign-in. | One private owner. |
| `web` | Private S3 site bucket, CloudFront with Origin Access Control, SPA fallback, strict security headers and CSP. | Static hosting with no public bucket. |
| `execution` | The bet execution Lambda with its own role, the execution queue and DLQ, the queue KMS key and the bookmaker KMS key. | Only this service may submit bets or read bookmaker secrets. |
| `api` | API Lambda and role, HTTP API with JWT authorizer, CORS, throttling, access logs, and the SPA `config.json`. | The dashboard backend. |
| `ingestion` | EventBridge Scheduler (3 schedules, created DISABLED), placeholder worker Lambda, ingestion DLQ. | Stage 2 enables it. |
| `waf` | Optional AWS WAF web ACL (scope CLOUDFRONT, us-east-1) for the web distribution: AWS managed rule groups Common, KnownBadInputs and AmazonIpReputationList, two per IP rate rules, a body size rule, metrics and sampled requests, and a short-retention log with `authorization` and `cookie` redacted. Off by default in every stage (`waf_enabled`). | Edge filtering before LIVE mode (Stage 7). It cannot protect the HTTP API (section 10). |
| `monitoring` | CloudWatch alarms (including the stuck bet alarm from the reconcile log metric filters, and an API 5xx alarm that leaves out the planned 503 `DATABASE_WAKING` through a log metric filter on the API log group), SNS topic, AWS Budgets. | Failures, stuck bets and cost are visible. |

Stage roots live in `terraform/envs/{dev,test,prod}` and wire the modules together with per-stage settings (the `locals.config` block of each `main.tf`). `terraform/bootstrap` creates the remote state bucket.

Dependency order (Terraform derives it): network, database, waf (when enabled), web, auth, execution, api, ingestion, monitoring. The web module comes before auth and api because its CloudFront domain is the CORS origin and the Cognito callback URL.

### Placeholder Lambdas before the backend exists

Variable `api_zip_path` (default `../../../backend/dist/api.zip`, relative to an env folder) points at the zip from `backend/scripts/build_lambda.py`. When the file does not exist, the API deploys a placeholder that answers 503 `NOT_DEPLOYED`, and the execution Lambda deploys a placeholder that fails every message so it lands in the DLQ and the alarm fires. The placeholders never call a bookmaker. This is also what keeps `terraform validate` and `terraform test` working before the zip is built.

### Runtime config for the web app

The `api` module writes `config.json` (stage, API URL, Cognito ids and hosted domain, all public values) to the site bucket with `Cache-Control: no-cache`. The SPA files themselves are uploaded by the build pipeline (`aws s3 sync`), not by Terraform.

### Lambda environment

`AUTH_MODE=cognito`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_REGION`, `WEB_ORIGIN`, `SEED_DEMO=false`, `LOG_LEVEL`, `STAGE`, as listed in `docs/MIGRATION_PYTHON_TERRAFORM.md`, plus `EXECUTION_HANDOFF=queue` and `EXECUTION_QUEUE_URL` for the API (accepted paper bets go to the execution queue, ADR 0018; the API refuses to start in queue mode without a valid queue URL) and `BOOKMAKER_SECRET_PREFIX` for the execution Lambda (unused: the paper worker reads no secret). `DATABASE_URL` is for local development only. No password or secret is ever an environment variable.

## 3. Network

| Item | dev and test | prod |
|---|---|---|
| CIDR | 10.40.0.0/16 and 10.41.0.0/16 | 10.42.0.0/16 |
| Subnets | 2 isolated, no route to the internet | 2 isolated (database), 2 private with egress (Lambdas), 2 public (NAT only) |
| NAT gateways | 0 | 1 |
| Interface endpoint AZs | 1 | 2 |
| Flow logs (REJECT) | off | on |

Security groups: the database group accepts 5432 only from the API, execution and worker Lambda groups (no CIDR rules, no egress). The endpoint group accepts 443 from the VPC. Lambda groups allow outbound traffic, which only reaches endpoints and the database unless a NAT exists.

## 4. IAM boundaries

| Principal | Can | Cannot |
|---|---|---|
| API Lambda role | `rds-db:connect` as its own database user, `sqs:SendMessage` to the execution queue, VPC and logs | Read any Secrets Manager secret (explicit Deny on the bookmaker prefix and key), consume the queue, call a bookmaker |
| Execution Lambda role | The ONLY role that can read `bet-ai/<stage>/bookmaker/*` and decrypt the bookmaker key, `rds-db:connect` as its own user, consume the execution queue | Send to its own queue (the queue policy denies everyone but the API role) |
| Worker Lambda role | VPC and logs only (Stage 2 adds what it needs) | Anything about secrets or bets |
| Reconciliation Lambda role | `rds-db:connect` as the execution database user, VPC and logs | Read any secret, decrypt any key, use any queue, invoke anything. It only asks the paper adapter for a status |
| Scheduler role | Invoke the worker, write to the ingestion DLQ | Everything else |
| Reconciliation scheduler role | Invoke the reconciliation Lambda only (assumable by EventBridge Scheduler in this account only) | Everything else |
| Cognito users | Reach `/v1/*` with a valid JWT | Sign themselves up |
| Administrators | Manage infrastructure | Decrypt the bookmaker key: its key policy denies `kms:Decrypt` to every principal except the execution role |

Database users `betai_app` and `betai_execution` are PostgreSQL roles granted `rds_iam`. Terraform cannot create them, so an operator does it once (`docs/DEPLOYMENT.md`). The admin password is generated by RDS into Secrets Manager and is only used for migrations.

### Scheduled reconciliation

The execution module also creates `bet-ai-<stage>-reconcile`: a Python 3.13 arm64 Lambda in the VPC (execution security group), reserved concurrency 1, timeout 120 s, handler `betai.services.reconcile_job.handler` from the same zip (a do-nothing placeholder until the zip exists). An EventBridge Scheduler schedule `bet-ai-<stage>-reconcile` invokes it with `{"job":"reconcile"}` every 5 minutes (`reconcile_schedule_expression`), with no scheduler retries and no Lambda asynchronous retries (`aws_lambda_function_event_invoke_config` with `maximum_retry_attempts = 0`; Lambda would otherwise retry a failed asynchronous run twice), because the next run is the retry. The schedule is created **DISABLED** (`reconcile_schedule_enabled = false` in every stage) because while it runs Aurora in dev and test cannot pause. The job only sends status queries; a failed run fails the invocation, so the monitoring module's Lambda errors alarm (key `reconcile`) fires. Every run also logs a `stuck bet check` line with `unknownIntents` and `oldestUnknownMinutes` as JSON fields (counts only, no AWS API call). The monitoring module reads them from the reconcile log group with two CloudWatch Logs metric filters (`UnknownIntents`, `OldestUnknownIntentMinutes` in namespace `bet-ai/<stage>/reconcile`) and the alarm `bet-ai-<stage>-stuck-bet` notifies the alarm SNS topic when the oldest unclear bet is older than `stuck_bet_alarm_minutes` (default 30). The alarm fires on one breaching run in the last 15 minutes (3 periods of 5 minutes, `stuck_bet_evaluation_periods`). Missing data keeps the last state (`treat_missing_data = "missing"`): a failed, timed out or late run never clears it, and with the schedule disabled it stays INSUFFICIENT_DATA. It stays below the API Lambda timeout rule: the job only touches a SUBMISSION_PENDING intent after 2 minutes, and the API Lambda times out at 29 seconds, so a submit can never still be running.

### Why the queue tries a bet only once

The execution queue has `maxReceiveCount = 1`. If processing fails, times out or is throttled, the message goes to the DLQ and the DLQ alarm fires. A person reconciles before anything else happens. The worker (`betai.execution.lambda_handler.handler`, ADR 0018) reports a message as failed only when it is malformed, names no known intent, or processing raised; a duplicate or late message is reported as done and does nothing, because the submit claim (`bet_intents.submit_claimed_at`, committed before the adapter call) and the state are checked under the per-user lock. A message is placed only while its intent is younger than 2 minutes, so a redrive from the DLQ never places an old bet. A blind retry could place a bet twice, which is worse than a bet that waits for a human (hard safety rule 1, state `SUBMISSION_UNKNOWN`). The function has reserved concurrency 2 (`reserved_concurrency`, at least 2) and the event source mapping has the same `maximum_concurrency`, so the SQS pollers never start more invocations than the function may run: a burst of accepted bets waits in the queue instead of being throttled. A concurrency above 1 is safe because the submit claim and the per-user advisory lock, not the concurrency limit, stop a bet from being placed twice; two bets of the same user are still checked against the limits one after the other. A throttled message would still count as a receive and go to the DLQ. Nothing is placed, but the user sees that bet stay "sending" (`SUBMISSION_PENDING`, its stake held in exposure and the tip blocked) until reconciliation closes it as FAILED, which needs a person while the reconcile schedule is disabled (`docs/OPERATIONS.md` 2.3a).

### AI analyst (module `ai`, ADR 0020)

The API Lambda has no internet route, so model calls run elsewhere: API, then the SQS queue `bet-ai-<stage>-ai` (shared queue KMS key, DLQ, `maxReceiveCount` 1, only the API role may send), then the analyst Lambda (python3.13 arm64, **no VPC**, the API zip with handler `betai.ai.handler.handler`, 120 s, batch 1, at most 2 at once), then the provider over HTTPS, then `results/<jobId>.json` in the bucket `bet-ai-<stage>-ai-results-<account>` (public access blocked, AES256, TLS only, results expire after 1 day), read and deleted by the API through the S3 gateway endpoint. Queue messages live at most 5 minutes (each job also carries its own deadline, just before the API's 3 minute timeout, and the analyst skips a late one); the DLQ keeps a failed job for 1 day. The bucket policy lets only the analyst role write `results/` and only the AI keys role write `status/`, and refuses any other object. The analyst role may read only the two AI key secrets, its queue and its bucket, with an explicit Deny on bookmaker secrets and database logins. The AI keys function (module `api`, routes `GET /v1/admin/ai-keys` and `POST|DELETE /v1/admin/ai-keys/{provider}`, JWT authorizer, outside the VPC) may only write, describe, tag and move version labels on the two secrets, and write `status/<provider>.json` (key set or not) which the API reads for Settings. The API role has an explicit Deny on the two AI key secrets. All of it is asserted in `terraform/modules/ai/tests` and `terraform/modules/api/tests`.

## 5. Encryption and TLS

- Customer KMS keys with rotation: `data` (Aurora, its admin secret, data bucket), `queues` (both dead-letter queues and the execution queue), `bookmaker` (bookmaker secrets).
- Every S3 bucket (site, data, state) blocks all public access, enforces TLS through a bucket policy and uses encryption. Queues and the SNS topic deny non-TLS access.
- PostgreSQL has `rds.force_ssl = 1`.
- CloudFront redirects to HTTPS, HSTS two years with preload. With the default `*.cloudfront.net` certificate AWS always accepts older TLS versions. Setting `web_domain_name` and `web_certificate_arn` (ACM certificate in us-east-1) enforces `TLSv1.2_2021`.

## 6. Content Security Policy

`default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'` (React inline styles and the liquid-glass SVG filters), `img-src 'self' data: blob:`, `connect-src` only self, the API origin, the Cognito hosted domain plus `cognito-idp`, and `https://api.github.com` (the Get the app page reads which desktop downloads are published, ADR 0021), `frame-ancestors 'none'`, `object-src 'none'`. CloudFront must exist before the API, so the API origin defaults to the regional `https://*.execute-api.<region>.amazonaws.com` wildcard. After the first apply set `api_connect_origin` to the exact URL and apply again to tighten it.

## 7. Environments

| Setting | dev | test | prod |
|---|---|---|---|
| Aurora capacity | 0 to 2 ACU, auto-pause after 300 s | same as dev | 0.5 to 4 ACU, always on |
| Backups | 1 day | 1 day | 7 days |
| Deletion protection and final snapshot | no | no | yes |
| Cognito MFA | optional | optional | required (TOTP), Plus tier, deletion protection |
| API throttle (rate, burst) | 20, 40 | 20, 40 | 50, 100 |
| API Lambda memory | 512 MB | 512 MB | 1024 MB |
| Log retention | 7 days | 14 days | 90 days |
| Monthly budget | USD 50 | USD 50 | USD 150 |
| Data retained on destroy | no | no | yes (versioned buckets, snapshot) |

Each stage has its own state file (`bet-ai/<stage>/terraform.tfstate`), data, keys and secrets. Stages should live in separate AWS accounts, or at least be separated by the `stage` tag (a budget without a cost filter covers the whole account).

## 8. Trade-offs considered

**Aurora Serverless v2 versus DynamoDB.** DynamoDB is the most serverless store and costs nothing idle. The model, however, relies on relational guarantees: idempotency uniqueness, a partial unique index against duplicate bets, immutability triggers and ledger queries. Reproducing them in DynamoDB means application code and transactions where PostgreSQL gives constraints. Aurora Serverless v2 with minimum 0 ACU pauses when idle, so dev costs little. The price is a resume of a few seconds after a pause (the UI shows an honest "waking up" state) and an always-on floor in prod. Reconsider DynamoDB only if cost or cold starts prove a problem.

**RDS Proxy versus IAM auth with NullPool.** Lambda opens many short connections, which is what RDS Proxy pools. Proxy costs about USD 15 or more a month and adds another hop. For one user at low concurrency (and reserved concurrency 2 for execution) a connection per invocation with SQLAlchemy `NullPool` is enough, and IAM authentication means the Lambda signs a token locally with no Secrets Manager call and no stored password. Revisit the proxy if concurrency grows.

**Lambda in a VPC.** Required to reach a private database. It costs interface endpoints (the biggest dev cost) but keeps the database off the internet.

**Separate execution Lambda.** More resources, but a hard IAM boundary: nothing else can read bookmaker credentials, and nothing else can submit a bet.

**Terraform tests.** There are no CDK-style assertions, so `terraform test` applies each module against a mocked AWS provider and asserts on the resulting configuration (no credentials). It checks the configuration, not the behaviour of real AWS.

## 9. Known limits and follow-ups

- Database users must be created once by an operator.
- A budget without cost filters covers the whole account.
- The CSP API origin is a wildcard until `api_connect_origin` is set. Dev sets it to its exact API origin since 2026-12-16; test and prod still need it after their first apply.
- **Aurora engine version.** `engine_version` (default `16.11`) is the version a new cluster is created with. `auto_minor_version_upgrade` stays on, so AWS raises the minor version in a maintenance window; `aws_rds_cluster.this` and `aws_rds_cluster_instance.this` therefore have `lifecycle { ignore_changes = [engine_version] }` (chosen 2026-12-16). Without it the next plan would try to set the old minor version back, which is a downgrade, and every automatic dev deploy would fail. The cost: Terraform no longer moves the version, so a major upgrade (for example to 17) is a deliberate change that also raises `parameter_group_family`, and needs the ignore taken out for that one apply or an upgrade outside Terraform.
- **Database deletes keep a snapshot.** Every stage, dev included, takes a final snapshot `bet-ai-<stage>-final` and keeps its automated backups when the cluster is deleted or replaced (`final_snapshot`, `keep_automated_backups`, default true; `protect_data` forces both on). `deploy.yml` also refuses a plan that deletes or replaces the cluster, its instance, a KMS key, the user pool, a bucket, a queue or a secret unless a manual run sets `allow_destroy`.
- NAT is 0 in dev and test. Stage 2 ingestion and any bookmaker call need `nat_gateway_count = 1`.
- WAF exists in Terraform but is off by default in every stage, and it covers CloudFront only, not the HTTP API (section 10).
- The RDS-managed admin secret is named by RDS (`rds!cluster-...`), unlike the old `bet-ai/<stage>/db`.
- Lock files in `terraform/envs/*` pin provider hashes for the platform that created them. Run `terraform providers lock` for more platforms in CI.

## 10. AWS WAF

Module `terraform/modules/waf`, created when a stage sets `waf_enabled = true`. It is **off by default in dev, test and prod**: the design plans WAF before LIVE mode (Stage 7), LIVE mode is disabled, and in prod it would add about USD 11 a month on top of an estimate that is already close to the USD 150 budget (`docs/COST_ESTIMATE.md`). WAF is not deployed (`waf_enabled = false`), although the dev stage is.

| Item | Setting |
|---|---|
| Scope and region | `CLOUDFRONT`, created in `us-east-1` (required for CloudFront). The pinned provider (aws 6.x) has a per-resource `region` argument, so the module sets `region = "us-east-1"` on its resources instead of using an aliased provider |
| Attachment | The stage root passes the ACL ARN to the `web` module, which sets `web_acl_id` on the distribution. The `web` module rejects a regional ACL ARN |
| Default action | Allow |
| Rules | `AWSManagedRulesCommonRuleSet` (10), `AWSManagedRulesKnownBadInputsRuleSet` (20), `AWSManagedRulesAmazonIpReputationList` (30), all with override `none`; `rate-limit-api-per-ip` (40, block, 300 requests per IP in 5 minutes on paths starting with `/v1/`); `rate-limit-per-ip` (50, block, 1000 requests per IP in 5 minutes on everything); `max-body-size` (60, block bodies over 16 KB, oversize counts as a match) |
| Capacity | About 930 WCU (Common 700, KnownBadInputs 200, IP reputation 25, the rest a few units each), inside the 1,500 WCU included per web ACL |
| Metrics | CloudWatch metrics and sampled requests on the ACL and on every rule |
| Logs | `aws-waf-logs-bet-ai-<stage>-web` in us-east-1, 7 days (dev, test) or 14 days (prod). `authorization` and `cookie` headers redacted. Only BLOCK and COUNT decisions are kept unless `log_all_requests` is set in the module |

**What it does not cover.** AWS WAF can be associated with CloudFront, API Gateway REST APIs and load balancers, but not with API Gateway HTTP APIs. The SPA calls the HTTP API on its `execute-api` address (section 6), so API traffic does not pass through CloudFront and the web ACL never sees it. The `/v1/` rate rule only counts requests that reach CloudFront and is there for the day the API is served through it. The API stays protected by stage throttling, the JWT authorizer and the backend limits (`docs/SECURITY.md`). Routing the API through CloudFront would need a `/v1/*` behavior with the API as origin, which conflicts with the current order (CloudFront first, for the CORS origin and the Cognito callback), and the `execute-api` address would stay reachable unless CloudFront adds an origin check. That is an open design item.
