# CI/CD

**Status: nothing has been deployed.** These workflows were written and linted (actionlint, YAML parse) but never run against a real AWS account or a real GitHub runner. AWS credentials on the authoring machine are invalid on purpose. Read "First deploy" before triggering anything.

Paths and script names follow `docs/MIGRATION_PYTHON_TERRAFORM.md`. The older `ci.yml` and `e2e.yml` cover the TypeScript draft and are removed in the later cleanup.

## Pipeline

```mermaid
flowchart LR
  PR[Pull request] --> BCI[backend-ci]
  PR --> WCI[web-ci]
  PR --> TCI[terraform-ci]
  PR --> DP[deploy: build + plan only]
  DP --> CMT[Plan comment on the PR]

  MAIN[Push to main] --> BB[build-backend zip]
  MAIN --> BW[build-web dist]
  BB --> PLAN[plan dev]
  PLAN --> APPLY[apply dev]
  APPLY --> PUB[publish-web: S3 sync + CloudFront invalidation]
  BW --> PUB
  PUB --> SMOKE[smoke: GET /v1/health = 200]

  DISP[Manual run: stage dev, test or prod] --> BB
  APPLY -. test and prod: required reviewers on the Environment .-> GATE{{Approval}}
```

## Workflows

| File | Trigger | What it does |
|---|---|---|
| `backend-ci.yml` | PR and push to main, `backend/**` | Python 3.13, `uv sync --group dev`, `ruff check`, `ruff format --check`, `mypy --strict src/betai/core`, `pytest` with coverage, then regenerates `backend/openapi.json` and fails if it differs from the committed file |
| `web-ci.yml` | PR and push to main, `apps/web/**`, `backend/openapi.json` | Node from `.nvmrc`, `npm ci`, regenerates `apps/web/src/api/generated/schema.d.ts` from the OpenAPI file and fails on drift, typecheck, vitest, `vite build`. A second job (non-blocking for now) installs Chromium, starts the Python API locally with `AUTH_MODE=dev` and DEMO data, and runs `apps/web/e2e` if it exists |
| `terraform-ci.yml` | PR and push to main, `terraform/**` | `terraform fmt -check -recursive`, `init -backend=false` plus `validate` for dev, test and prod, `terraform test`, and an optional `tflint` that never fails the job. No AWS access |
| `deploy.yml` | PR (plan only), push to main (dev), manual (dev, test, prod) | Builds the Lambda zip and the web app, plans, applies a saved plan, publishes the web app, smoke tests the API |

### deploy.yml jobs

| Job | Notes |
|---|---|
| `build-backend` | `python backend/scripts/build_lambda.py`, uploads `backend/dist/api.zip` |
| `build-web` | `npm ci`, `vite build`, with public `VITE_*` values from repository variables |
| `plan` | OIDC login, `terraform init` with the S3 backend, `terraform plan -out`, uploads the plan, comments a summary on pull requests (job permission `pull-requests: write`, built-in `GITHUB_TOKEN` only) |
| `apply` | Only on push to main or manual run from main. Uses the GitHub Environment named after the stage, so required reviewers gate test and prod. Downloads the saved plan and the same zip and applies exactly that plan |
| `publish-web` | `aws s3 sync` to the web bucket (hashed assets cached long, `index.html` not cached), then a CloudFront invalidation |
| `smoke` | `curl` on `<api_url>/v1/health`, fails unless the answer is 200 |

Safety properties:

- Pull requests can plan but never apply. `apply`, `publish-web` and `smoke` are skipped for `pull_request`.
- `concurrency` groups: one deploy per stage at a time (queued, never cancelled). Pull request runs are grouped per PR and cancelled when superseded.
- Every deploy job has `if: github.repository == 'Lamo2real/bet-ai'`, so forks never try to deploy.
- Fork pull requests are skipped at `plan` (they receive no OIDC token).
- `publish-web` and `smoke` depend on `apply`, so for test and prod they only run after a reviewer approved. `publish-web` does not use the Environment itself (to avoid a second approval prompt), so its OIDC subject is `repo:Lamo2real/bet-ai:ref:refs/heads/main`, and the `if` also requires `refs/heads/main`.
- Third-party actions are pinned: `configure-aws-credentials` and `setup-terraform` to full commit SHAs, the rest to exact release tags (all verified to exist through the GitHub API on 2026-11-30). Dependabot for `github-actions` is recommended to keep them current.
- No secrets are stored in GitHub for AWS. The only credential is the short-lived OIDC token exchanged for role credentials.

## What the owner must create

### Repository variables (Settings, Secrets and variables, Actions, Variables tab)

These are variables, not secrets: none holds a credential. `VITE_*` values are public in the built web app anyway.

| Variable | Required | Example | Purpose |
|---|---|---|---|
| `AWS_ROLE_TO_ASSUME` | yes | `arn:aws:iam::123456789012:role/betai-github-deploy` | Role for apply, publish and (when no plan role is set) plan |
| `AWS_PLAN_ROLE_TO_ASSUME` | recommended | `arn:aws:iam::123456789012:role/betai-github-plan` | Read-only role for pull request plans. If unset, pull request plans use `AWS_ROLE_TO_ASSUME` |
| `AWS_REGION` | no | `eu-north-1` | Defaults to `eu-north-1` |
| `TF_STATE_BUCKET` | yes | `betai-tfstate-123456789012` | S3 bucket with Terraform state (created by the bootstrap module in `terraform/`) |
| `TF_STATE_KEY_PREFIX` | no | `bet-ai` | State key is `<prefix>/<stage>/terraform.tfstate`. Defaults to `bet-ai` |
| `TF_STATE_LOCK_TABLE` | no | `betai-tfstate-lock` | DynamoDB lock table. If unset, S3 native locking (`use_lockfile`, Terraform 1.10 or newer) is used |
| `VITE_API_BASE_URL` | yes for a working web build | `https://abc123.execute-api.eu-north-1.amazonaws.com` | Public API URL baked into the web build. Known only after the first apply, see "First deploy" |
| `VITE_COGNITO_USER_POOL_ID` | yes | `eu-north-1_AbCdEf` | Public Cognito ids from the Terraform outputs |
| `VITE_COGNITO_CLIENT_ID` | yes | `1h57kf5cpq17m0eml12EXAMPLE` | Same |

Because the variables are repository wide, one set of `VITE_*` values serves one stage. When test and prod exist, move these three to Environment variables (see below) and make `build-web` a per stage job, or deploy the web app per stage from a manual run. This is a known limit, listed in the open issues.

### Environments (Settings, Environments, New environment)

| Environment | Required reviewers | Deployment branches | Purpose |
|---|---|---|---|
| `dev` | none (optional) | `main` only | Applied on every push to main |
| `test` | at least 1 | `main` only | Manual runs only |
| `prod` | at least 2, and tick "Prevent self-review" | `main` only | Manual runs only |

The environment name is also part of the OIDC subject (`repo:Lamo2real/bet-ai:environment:<name>`), which is why `apply` runs under it.

### GitHub UI steps

1. Repository, Settings, Secrets and variables, Actions, Variables tab, New repository variable. Add each row of the first table.
2. Settings, Environments, New environment. Create `dev`, `test`, `prod`. For each: Deployment branches and tags, Selected branches and tags, add `main`. For `test` and `prod` tick Required reviewers and add people.
3. Settings, Actions, General: Workflow permissions "Read repository contents and packages permissions" (the workflows request what they need per job). Allow actions: "Allow Lamo2real, and select non-Lamo2real, actions" and list `actions/*`, `aws-actions/*`, `hashicorp/*`, `astral-sh/*`, `terraform-linters/*`.
4. Settings, Actions, General, "Fork pull request workflows": require approval for all outside collaborators.

### AWS side (once per account, done by a human)

1. IAM, Identity providers, Add provider, OpenID Connect. Provider URL `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com`.
2. Create the deploy role `betai-github-deploy` with the trust policy below and the permissions outline below.
3. Create the plan role `betai-github-plan` with the pull request trust policy and read only permissions.
4. Create the state bucket (Terraform bootstrap module, or by hand: versioning on, public access blocked, encryption on).

## IAM trust policies

Replace `123456789012` with the account id.

Deploy role (`AWS_ROLE_TO_ASSUME`): main branch runs and the three environments only. Pull requests cannot assume it.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": [
            "repo:Lamo2real/bet-ai:ref:refs/heads/main",
            "repo:Lamo2real/bet-ai:environment:*"
          ]
        }
      }
    }
  ]
}
```

Plan role (`AWS_PLAN_ROLE_TO_ASSUME`): pull requests only.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:Lamo2real/bet-ai:pull_request"
        }
      }
    }
  ]
}
```

Notes:

- `environment:*` lets any Environment of this repository assume the deploy role. Only create the three Environments above and restrict their deployment branches to `main`. To be stricter, list `environment:dev`, `environment:test`, `environment:prod` instead of the wildcard.
- Push and manual runs of `plan` and `publish-web` carry the subject `ref:refs/heads/main`. Manual runs started from another branch are rejected by the `if` conditions and by this trust policy.
- Pull requests from forks get no OIDC token, so they cannot assume either role.

## Least-privilege permissions outline

Scope every statement to resource names with the project prefix (for example `betai-*`) and to the chosen region. Exact actions depend on the final `terraform/` modules (P2), so review `terraform plan` output and tighten, never widen to `*`.

Plan role (read only):

- S3: `GetObject`, `ListBucket` on the state bucket and prefix. With S3 native locking, plan also needs `PutObject` and `DeleteObject` on the `*.tflock` object only. Without it, `dynamodb:GetItem`, `PutItem`, `DeleteItem` on the lock table.
- Read and describe actions for the services below (`Describe*`, `Get*`, `List*`), including `kms:Decrypt` on the state key if the bucket uses a customer key.
- No `Create*`, `Update*`, `Delete*`, `Put*` (other than the lock above), `iam:PassRole`.

Deploy role (adds write, scoped by prefix):

| Area | Typical actions | Scope |
|---|---|---|
| Terraform state | `s3:GetObject`, `PutObject`, `DeleteObject` (lock), `ListBucket` | state bucket and key prefix |
| Lambda | `lambda:*` on functions, aliases, permissions, layers, event source mappings | `function:betai-*` |
| API Gateway | `apigateway:GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `/apis/*` in the region |
| Cognito | `cognito-idp:*` on pools and clients | the project pools |
| RDS (Aurora) | `rds:*` on clusters, instances, subnet and parameter groups, `rds-db:connect` for the app role, not the deploy role | `cluster:betai-*` |
| EC2 networking | VPC, subnet, security group, route table, endpoint actions | tagged `Project=bet-ai` |
| SQS | `sqs:*` on queues | `betai-*` |
| Secrets Manager | `secretsmanager:*` except `GetSecretValue` on application secrets | `secret:betai/*` |
| KMS | `CreateKey`, `ScheduleKeyDeletion`, alias and policy actions, `Encrypt`, `Decrypt`, `GenerateDataKey` | project keys and aliases |
| S3 (web bucket) | bucket management and `PutObject`, `DeleteObject`, `ListBucket` for publishing | `betai-web-*` |
| CloudFront | distribution, OAC, cache policy actions, `CreateInvalidation` | the project distribution |
| IAM | `CreateRole`, `DeleteRole`, `AttachRolePolicy`, `PutRolePolicy`, `PassRole` (only to Lambda and the services above, with `iam:PassedToService`) | `role/betai-*`, with a permissions boundary |
| CloudWatch | log groups, alarms, dashboards | `betai-*` |
| Budgets, SNS | budget and topic actions | project budget and topic |

Add a permissions boundary on all roles created by Terraform so the deploy role cannot create a role more powerful than itself. The deploy role must not be able to edit its own policy or the OIDC provider.

## Branch protection (Settings, Branches, Add rule for `main`)

- Require a pull request before merging, at least 1 approval, dismiss stale approvals.
- Require status checks: `Backend CI / Lint, types, tests, OpenAPI drift`, `Web CI / Types, tests, build`, `Terraform CI / Format`, `Terraform CI / Validate (dev)`, `(test)`, `(prod)`, `Terraform CI / terraform test`. Path filtered workflows do not report on pull requests that do not touch their paths, so a required check can show "Expected" forever. Either leave path filtered checks non-required, or add a small always-run aggregate job later.
- Require branches to be up to date, require conversation resolution, require linear history, block force pushes and deletions.
- Do not require the `Deploy / Terraform plan` check at first (it needs AWS variables). Make it required once the plan role works.
- Restrict who can push to `main`. Note that every push to `main` deploys dev.

## First deploy (safe order)

Nothing below has been done. Do it in this order and stop at any surprise.

1. Merge the CI workflows and the code. Confirm `backend-ci`, `web-ci` and `terraform-ci` are green on `main` with no AWS involved.
2. Create the OIDC provider, both roles, the state bucket and every variable and Environment from this document. Leave `VITE_*` variables empty for now.
3. Open a pull request that touches `terraform/`. Read the `Deploy / Terraform plan` comment. For a first run expect only creations. Check for anything surprising (public buckets, wide IAM, unexpected regions).
4. Run the workflow manually: Actions, Deploy, Run workflow, branch `main`, stage `dev`. The `plan` job produces the plan, `apply` applies exactly that plan. The first push to `main` after the variables exist also deploys dev.
5. From the Terraform outputs (`api_url`, Cognito pool and client ids), set `VITE_API_BASE_URL`, `VITE_COGNITO_USER_POOL_ID` and `VITE_COGNITO_CLIENT_ID`, then run the workflow again so the web app is built with them. Open the CloudFront URL and check the DEMO badge is visible.
6. Confirm `smoke` is green, and check `/v1/health` by hand once.
7. Only then run `test`, and approve in the Environment prompt after reading the plan in the job summary. Do `prod` last, after test has been stable. LIVE bet submission stays disabled in every stage: only the paper adapter exists.
8. To roll back, revert the commit on `main` and run again (a new plan is reviewed and applied the same way). Never run `terraform destroy` from CI.

## Terraform contract assumed by deploy.yml

The Terraform packages were not merged when these workflows were written. `deploy.yml` assumes the following, so check it against `terraform/` and change one side if they differ:

- Root modules at `terraform/envs/{dev,test,prod}` with an empty `backend "s3" {}` block (configured by `-backend-config` at init).
- An input variable `lambda_package_path` (string), set through `TF_VAR_lambda_package_path` to `backend/dist/api.zip`.
- Outputs `api_url`, `web_bucket_name`, `cloudfront_distribution_id`.
- Terraform 1.10 or newer.

The web workflows assume `openapi-typescript` generates `apps/web/src/api/generated/schema.d.ts`, that the FastAPI app is importable as `betai.api.app:app`, and that the web app reads `VITE_API_BASE_URL`, `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID` and `VITE_COGNITO_REGION`.

Nothing in this pipeline is financial advice, and no step enables real money submission.
