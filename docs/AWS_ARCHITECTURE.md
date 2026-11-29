# AWS architecture

Status: **implemented as code** (Stage 1, `infra/`), **not deployed yet**. Deploying needs valid AWS credentials and the owner's explicit approval (see `docs/DEPLOYMENT.md`). Costs: `docs/COST_ESTIMATE.md`.

In one sentence: the web app is a set of files on CloudFront, you sign in with Cognito, the app talks to one small API that runs only when called (Lambda), and your data sits in a private PostgreSQL database that the internet cannot reach.

## 1. All resources at a glance

```mermaid
flowchart TB
  user([You, in a browser])

  subgraph Edge["Edge (global)"]
    CF[CloudFront<br/>HTTPS, security headers, SPA fallback]
  end

  subgraph WebStack["Web stack"]
    S3W[(S3 site bucket<br/>private, Origin Access Control)]
  end

  subgraph AuthStack["Auth stack"]
    COG[Cognito user pool<br/>no self sign-up, TOTP MFA]
    HD[Cognito hosted sign-in page]
  end

  subgraph ApiStack["Api stack"]
    APIGW[API Gateway HTTP API<br/>JWT authorizer, throttling, access logs]
    APIFN[Lambda: Dashboard API<br/>Node.js 22, ARM64]
    EXQ[(SQS execution queue<br/>KMS, maxReceiveCount 1)]
    EXDLQ[(SQS execution DLQ)]
    EXFN[Lambda: Bet execution<br/>own IAM role]
    INQ[(SQS ingestion queue + DLQ)]
    EB[EventBridge schedules<br/>DISABLED until Stage 2]
    BKEY[KMS key: bookmaker secrets]
    QKEY[KMS key: queues]
    CFG[config.json writer<br/>BucketDeployment]
  end

  subgraph NetworkStack["Network stack (VPC, 2 AZs)"]
    subgraph Isolated["Private isolated subnets"]
      RDS[(RDS PostgreSQL 16)]
      VPCE[Interface endpoints:<br/>Secrets Manager, SQS]
    end
    S3GW[S3 gateway endpoint]
  end

  subgraph DataStack["Data stack"]
    DKEY[KMS key: data]
    DBSEC[Secrets Manager:<br/>bet-ai/stage/db]
    S3D[(S3 data bucket<br/>raw/, models/, reports/)]
  end

  subgraph MonitoringStack["Monitoring stack"]
    CW[CloudWatch alarms]
    SNS[SNS alarm topic]
    BUD[AWS Budgets<br/>50 / 80 / 100 %]
  end

  BMS[Secrets Manager:<br/>bet-ai/stage/bookmaker/*]

  user --> CF --> S3W
  user -->|sign in| HD --> COG
  user -->|HTTPS + token| APIGW --> APIFN
  APIGW -. checks token .-> COG
  APIFN --> RDS
  APIFN -->|read| DBSEC
  APIFN -->|accepted bet| EXQ --> EXFN
  EXQ -->|failed once| EXDLQ
  EXFN --> RDS
  EXFN -->|read, only this role| BMS
  BMS -. encrypted by .-> BKEY
  EB -.-> INQ
  DBSEC -. encrypted by .-> DKEY
  RDS -. encrypted by .-> DKEY
  S3D -. encrypted by .-> DKEY
  CFG --> S3W
  CW --> SNS
  BUD --> SNS
```

## 2. The six stacks

CDK creates one CloudFormation stack per box below, named `BetAi-<Stage>-<Name>` (for example `BetAi-Dev-Api`). Deploy order follows the references: Network, Data, Web, Auth, Api, Monitoring.

| Stack | What it holds | Plain-words job |
|---|---|---|
| **Network** (`lib/network-stack.ts`) | VPC over 2 Availability Zones, public subnets, private isolated subnets, a private-with-egress tier only when `natGateways > 0`, S3 gateway endpoint, Secrets Manager and SQS interface endpoints, the three Lambda security groups (API, execution, worker), optional VPC flow logs (prod) | A private network. The database and the Lambdas live in the part with no road to the internet. |
| **Data** (`lib/data-stack.ts`) | Customer KMS key (rotation on), RDS PostgreSQL 16 (`t4g.micro` in dev, `t4g.small` in prod), generated admin password in Secrets Manager (`bet-ai/<stage>/db`), TLS forced (`rds.force_ssl=1`), backups (1 day dev, 7 days prod), database security group that only accepts the three Lambda security groups on port 5432, S3 data bucket (KMS, block public access, TLS only, lifecycle tiering) | Where your bets, settings and history are stored, locked and encrypted. |
| **Web** (`lib/web-stack.ts`) | Private S3 bucket, CloudFront with Origin Access Control, SPA fallback (403 and 404 serve `/index.html`), strict response headers (CSP, HSTS, no framing, nosniff, referrer policy, permissions policy), deploys `apps/web/dist` only if it exists | Serves the web app quickly and safely. Nobody can read the bucket directly. |
| **Auth** (`lib/auth-stack.ts`) | Cognito user pool: self sign-up off, email sign-in, 14+ character passwords with all character types, TOTP MFA (optional in dev and test, required in prod), Plus feature plan with threat protection in prod, hosted sign-in domain, SPA app client (no secret, authorization code flow with PKCE) | The front door. Only people the owner creates can sign in. |
| **Api** (`lib/api-stack.ts`) | HTTP API with a Cognito JWT authorizer on every `/v1/{proxy+}` route (only `GET /v1/health` is public), CORS limited to the web origin, throttling, JSON access logs without headers or bodies; Dashboard API Lambda; execution Lambda with its own role; execution queue and DLQ; ingestion queue and DLQ; three EventBridge schedules created **disabled**; KMS keys for bookmaker secrets and queues; writes `config.json` (API URL, Cognito ids) into the web bucket | The brain you talk to, plus the one isolated part that is ever allowed to talk to a bookmaker. |
| **Monitoring** (`lib/monitoring-stack.ts`) | Alarms for API 5xx, Lambda errors, any message in a DLQ, RDS CPU above 80 %, RDS free storage below 2 GiB; SNS topic (optional email from `-c alarmEmail=...`); AWS Budgets monthly budget with alerts at 50, 80 and 100 % actual plus 100 % forecast | Tells you when something breaks or costs more than planned. |

### Placeholder Lambdas before the API is built

If `apps/api/dist/lambda/index.js` does not exist at synth time, the Dashboard API Lambda gets a tiny inline placeholder that answers **503 "The app server is not installed yet"**, and CDK prints a warning. The same happens for `execution.js`: the execution placeholder **never** contacts anything; it marks every message as failed so it moves straight to the DLQ and the DLQ alarm fires. This keeps `cdk synth` and the tests working before the app is built.

### Runtime config for the web app

The Web stack is deployed before Auth and Api, so the built SPA cannot know the API URL or Cognito ids at build time. The Api stack therefore writes `/config.json` into the web bucket (no-cache, CloudFront invalidated):

```json
{
  "stage": "dev",
  "apiBaseUrl": "https://<api-id>.execute-api.eu-north-1.amazonaws.com",
  "auth": { "mode": "cognito", "region": "eu-north-1", "userPoolId": "...", "clientId": "...",
            "hostedDomain": "https://bet-ai-dev.auth.eu-north-1.amazoncognito.com", "redirectPath": "/auth/callback" }
}
```

None of these values are secrets. The web deployment excludes `config.json` so a new web build never deletes it.

## 3. Network

```mermaid
flowchart LR
  subgraph VPC["VPC 10.40.0.0/16 (dev), 10.42.0.0/16 (prod)"]
    subgraph AZa["Availability Zone A"]
      PUBa[Public /24<br/>NAT gateway in prod]
      ISOa[Isolated /24<br/>Lambdas, RDS, endpoint ENIs]
      PRIa[Private with egress /24<br/>only when natGateways > 0]
    end
    subgraph AZb["Availability Zone B"]
      PUBb[Public /24]
      ISOb[Isolated /24<br/>Lambdas, RDS standby subnet]
      PRIb[Private with egress /24<br/>only when natGateways > 0]
    end
    S3GW[S3 gateway endpoint<br/>free]
    VPCE[Secrets Manager + SQS<br/>interface endpoints]
  end
  IGW[Internet gateway]
  PUBa --- IGW
  PUBb --- IGW
  ISOa --> VPCE
  ISOb --> VPCE
  ISOa --> S3GW
```

- **Isolated subnets have no route to the internet at all.** Lambdas reach AWS services only through the VPC endpoints: Secrets Manager (DB password, bookmaker keys), SQS (put accepted bets on the queue), S3 (gateway endpoint). The Lambda service itself handles CloudWatch Logs and SQS polling outside the VPC.
- **Dev and test have 0 NAT gateways** to save about USD 35 a month. That is fine for Stage 1 because nothing in the VPC needs the internet yet.
- **Stage 2 (ingestion) and Stage 7 (real bookmaker calls) need the internet.** Then set `natGateways: 1` for that stage (or pass `-c natGateways=1`) and move the worker and execution Lambdas into the private-with-egress tier. Prod already has 1 NAT gateway.
- In dev and test, interface endpoints sit in 1 AZ (halves their cost). If that AZ fails, Lambdas cannot read secrets until it recovers. Prod uses 2 AZs.

## 4. IAM boundaries

| Principal | May do | May NOT do |
|---|---|---|
| API Lambda role | Read `bet-ai/<stage>/db` (KMS decrypt only via Secrets Manager), send to the execution queue, write its own logs | Read any bookmaker or feed secret, read the data bucket, call a bookmaker |
| Execution Lambda role | Read `bet-ai/<stage>/bookmaker/*` and decrypt with the bookmaker KMS key (only via Secrets Manager), read the DB secret, consume the execution queue, write its own logs | Anything else. No API route reaches it. |
| Execution queue policy | Explicitly **denies** `sqs:SendMessage` to every principal except the API role | |
| EventBridge | Send schedule messages to the ingestion queue (KMS key policy allows `events.amazonaws.com`) | |
| AWS Budgets | Publish to the alarm topic, only for this account (`aws:SourceAccount`) | |
| Future worker role (Stage 2) | Should read `bet-ai/<stage>/feed/*` only | Bookmaker secrets |

Secret naming: `bet-ai/<stage>/<kind>/<name>`, for example `bet-ai/prod/bookmaker/demobook-alpha`. Separate stages never share a secret. The CDK assertion tests check that the execution role is the only principal with any statement on `secret:bet-ai/<stage>/bookmaker/*`, that no statement grants `secretsmanager:GetSecretValue` on `*`, and that only the execution role can use the bookmaker KMS key.

### Why the queue tries a bet only once

The execution queue has `maxReceiveCount: 1`. If the execution Lambda fails or times out, the message goes to the DLQ instead of being retried. A blind retry after a timeout could place the same bet twice. A message in the DLQ fires an alarm, and the runbook (`docs/OPERATIONS.md`, SUBMISSION_UNKNOWN reconciliation) says to check the bookmaker before doing anything else. The visibility timeout (180 s) is 6 times the Lambda timeout, as AWS recommends for Lambda event sources. Batch size is 1 and partial batch failures are reported, so one bad message never affects another.

## 5. Encryption and TLS

- **At rest:** RDS storage, the DB secret and the data bucket use the customer KMS key `alias/bet-ai-<stage>-data`. Bookmaker secrets must be created with `alias/bet-ai-<stage>-bookmaker`. Queues use `alias/bet-ai-<stage>-queues`. Key rotation is on for all three. The web bucket uses S3 managed keys (CloudFront OAC with KMS needs extra key policy and adds no real value for public web files).
- **In transit:** every bucket and queue denies non-TLS requests; RDS forces TLS; CloudFront redirects HTTP to HTTPS and sends HSTS (2 years, preload).
- **TLS version at CloudFront:** with the default `*.cloudfront.net` certificate, AWS fixes the security policy and CDK cannot enforce "TLS 1.2 or newer" (modern browsers negotiate TLS 1.2 or 1.3 anyway). To enforce TLS 1.2+, attach a custom domain with an ACM certificate in **us-east-1**: `-c webDomainName=app.example.com -c webCertificateArn=arn:aws:acm:us-east-1:...`. The stack then sets `TLSv1.2_2021`.

## 6. Content Security Policy

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self';
connect-src 'self' https://*.execute-api.<region>.amazonaws.com https://<prefix>.auth.<region>.amazoncognito.com https://cognito-idp.<region>.amazonaws.com;
form-action 'self' https://<prefix>.auth.<region>.amazoncognito.com;
frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests
```

`connect-src` uses the regional `execute-api` wildcard because the Web stack deploys before the API exists (otherwise the stacks would depend on each other in a circle). Tightening it to the exact API host needs a custom API domain, a later improvement. `'unsafe-inline'` is allowed for styles only (React style attributes and the liquid-glass SVG filters), never for scripts.

## 7. Environments

| | dev | test | prod |
|---|---|---|---|
| Purpose | Your first cloud copy, disposable | Pre-release checks, disposable | Real use |
| NAT gateways | 0 | 0 | 1 |
| Interface endpoint AZs | 1 | 1 | 2 |
| RDS | t4g.micro, 1-day backups, no deletion protection | same as dev | t4g.small, 7-day backups, deletion protection, Single-AZ (Multi-AZ is one config switch) |
| On stack delete | Database, buckets, keys and logs are deleted | same as dev | Database, buckets, KMS keys, user pool and logs are **kept** |
| Cognito MFA | Optional TOTP | Optional TOTP | Required TOTP, Plus plan threat protection |
| Log retention | 7 days | 14 days | 90 days |
| Budget | USD 50 | USD 50 | USD 150 |
| VPC flow logs | off | off | rejected traffic only |

All stage values live in one table: `infra/lib/config.ts`. Every resource is tagged `project=bet-ai`, `stage=<stage>`, `managed-by=cdk`. Stages should ideally live in separate AWS accounts (AWS Organizations); the code also works with several stages in one account because every name includes the stage.

## 8. Trade-offs considered

| Decision | Chosen | Alternative | Why |
|---|---|---|---|
| Database | RDS PostgreSQL 16, `db.t4g.micro` | Aurora Serverless v2 | Aurora Serverless v2 has a minimum of 0.5 ACU (about USD 45 or more a month) unless it scales to zero, and resuming from zero takes seconds, which hurts a "bet now" click. A micro RDS instance costs about USD 13 a month and is always warm. Revisit if load or high-availability needs grow. |
| Internet egress | No NAT in dev and test, 1 NAT in prod | NAT everywhere, or Lambdas outside the VPC | A NAT gateway costs about USD 35 a month before traffic. Lambdas outside the VPC could not reach a private database. Endpoints cover everything Stage 1 needs. |
| Compute | Lambda (ARM64) | ECS Fargate | One user, bursty traffic: Lambda costs cents and needs no servers. Fargate makes sense later for long-running streaming ingestion or websockets. |
| API front door | API Gateway HTTP API | REST API, Lambda function URL | HTTP API is cheaper, has a native JWT authorizer and CORS. REST API adds WAF and usage plans we do not need yet. Function URLs lack a JWT authorizer. |
| Database connections | Direct from Lambda | RDS Proxy | RDS Proxy costs extra per vCPU and is not justified for one user. Revisit if connections run out. |
| Web hosting | S3 + CloudFront | Amplify Hosting | Full control of headers and CSP, cheaper, all in CDK. |
| Cache | None | ElastiCache | Not justified for one user (the brief says only when justified). |
| WAF | Not yet | AWS WAF on CloudFront and API | About USD 5 to 10 a month per web ACL plus rules. Throttling, Cognito and no self sign-up cover the current risk. Planned before LIVE mode (Stage 7). |
| Infra as code | AWS CDK v2 (TypeScript) | Terraform | See ADR 0005. |

## 9. Known limits and follow-ups

1. **Cognito JWKS from inside the VPC.** With 0 NAT gateways the API Lambda cannot fetch `https://cognito-idp.<region>.amazonaws.com/<pool>/.well-known/jwks.json`. API Gateway already verifies the token before the Lambda runs, so the API should trust the verified claims in `requestContext.authorizer.jwt.claims` in AWS mode, or a NAT gateway must be enabled.
2. **Ingestion and execution need the internet** (Stage 2 and Stage 7): enable a NAT gateway and use the private-with-egress tier for those Lambdas.
3. **DB secret rotation** is not scheduled yet (needs a rotation Lambda with network access to Secrets Manager and RDS). Manual rotation is in `docs/OPERATIONS.md`.
4. **The budget covers the whole AWS account**, not just bet-ai, because cost allocation tags must first be activated in the Billing console. After activating the `stage` tag, a cost filter can be added.
5. **CloudTrail** is not created by this app. Most accounts already have an organization trail; if not, create one per `docs/SECURITY.md`.
6. **Reserved concurrency** for the execution Lambda is not set (new accounts often have a concurrency quota of 10, and reserving would fail the deploy). The event source limits it to 2 concurrent runs instead.
