# CI/CD

**Status: the `dev` stage has been deployed through this pipeline (2026-12-15, after four runs that fixed an Aurora version, a placeholder zip that the plan builds and the apply needs, and two plan role permissions).** Every push to `main` applies `dev` with no manual approval; on 2026-12-16 the apply job also started to wait for the backend, web and Terraform checks, to refuse plans that delete stateful resources, and to run the database migrations (section "Gates before apply"). `test` and `prod` have never run. Read "First deploy" before triggering them.

Paths and script names follow `docs/MIGRATION_PYTHON_TERRAFORM.md`. Four workflows exist: `backend-ci.yml`, `web-ci.yml`, `terraform-ci.yml` and `deploy.yml`.

## What is deployed to AWS (account 552687213402, eu-north-1)

Status of the pipeline setup, done with `terraform/bootstrap` (local state, run once by a human with admin rights):

- State bucket `bet-ai-tfstate-552687213402` (versioned, private, TLS only). Locking uses S3 native lock files, no DynamoDB table.
- The account already had the GitHub OIDC provider (shared with other apps), so the bootstrap looks it up and does not create it (`create_oidc_provider = false`).
- Roles `bet-ai-github-plan` (read only) and `bet-ai-github-apply-dev`. `test` and `prod` roles are created only when those stages are wanted: add them to `apply_stages`.
- **Subject format.** This GitHub account uses immutable OIDC subject claims, so tokens carry numeric ids: `repo:Lamo2real@143636021/bet-ai@1476955126:environment:dev`, not `repo:Lamo2real/bet-ai:...`. Read the right prefix with `gh api repos/Lamo2real/bet-ai/actions/oidc/customization/sub` and pass it as `github_subject_prefix`. The trust policies below use that format.
- The apply role is fenced by name where AWS allows it. EC2, RDS, Cognito, API Gateway, CloudFront and WAF cannot be limited by name, so they are limited to the region. It cannot touch identity providers, users, access keys, other roles or its own role.
- **Deploys were blocked from 2026-12-16 to 2026-12-17.** The PR #49 deploy created the Cognito admin user, and from then on every plan failed with `AccessDeniedException: bet-ai-github-plan is not authorized to perform cognito-idp:AdminGetUser`. `terraform/bootstrap/github_oidc.tf` grants it to the plan role; once the plan role in AWS had it, the Deploy runs on main passed again (run 50111297730 for PR #64 and run 50113414815 for PR #66, both on 2026-12-17). If a plan fails on AccessDenied again, the owner re-runs the bootstrap (command below), then re-runs the latest Deploy run on main. Do not work around it by changing roles or skipping the refresh.
- **Tightened on 2026-12-16 in code, not yet in AWS** (see "Apply role scope" below): the named ARNs are limited to the role's own stage (`bet-ai-<stage>-*`, `secret:bet-ai/<stage>/*`), writes on the named services outside those names are denied, destructive EC2, RDS, Cognito and KMS calls are denied on resources not tagged `project = bet-ai` and `stage = <stage>`, and the dev role trusts only the `dev` Environment (no longer `ref:refs/heads/main`). **The owner must re-run the bootstrap by hand** (command below) for this to take effect: the pipeline never applies `terraform/bootstrap`. Watch the next Deploy run afterwards; if a call is denied, re-apply the bootstrap from the previous commit and report the action.

Reproduce it:

```
cd terraform/bootstrap
terraform init
terraform apply -var create_lock_table=false -var 'github_subject_prefix=repo:Lamo2real@143636021/bet-ai@1476955126'
```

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
  MAIN --> GCI[backend-ci, web-ci, terraform-ci called by deploy]
  BB --> PLAN[plan dev: read-only plan role, destroy guard]
  PLAN --> APPLY[apply dev: dev role, migrate, seed, S3 sync + CloudFront invalidation]
  BW --> APPLY
  GCI --> APPLY
  APPLY --> SMOKE[smoke: GET /v1/health = 200]

  DISP[Manual run: stage dev, test or prod] --> BB
  APPLY -. test and prod: required reviewers on the Environment .-> GATE{{Approval}}
```

## Workflows

| File | Trigger | What it does |
|---|---|---|
| `backend-ci.yml` | PR and push to main, `backend/**`; also called by `deploy.yml` (`workflow_call`) | Python 3.13, `uv sync --group dev`, `ruff check`, `ruff format --check`, `mypy --strict src/betai/core`, `pytest` with coverage, then regenerates `backend/openapi.json` and fails if it differs from the committed file |
| `web-ci.yml` | PR and push to main, `apps/web/**`, `backend/openapi.json`; also called by `deploy.yml` with `skip_e2e: true` and the stage | Node from `.nvmrc`, `npm ci`, regenerates `apps/web/src/api/generated/schema.d.ts` from the OpenAPI file and fails on drift, typecheck, vitest, `vite build`. A second job (non-blocking for now) runs `apps/web/e2e`, if it exists, in three parallel shards (`--shard=N/3`, `fail-fast` off, one `playwright-report-N` artifact each): each installs Chromium, Firefox and WebKit and starts its own Python API with `AUTH_MODE=dev` and DEMO data, so a spec must not rely on data an earlier spec file left behind |
| `terraform-ci.yml` | PR and push to main, `terraform/**`; also called by `deploy.yml` | `terraform fmt -check -recursive`, `init -backend=false` plus `validate` for dev, test and prod, `terraform test`, and an optional `tflint` that never fails the job. Uses the same exact Terraform version as `deploy.yml`. No AWS access |
| `desktop.yml` | PR and push to main on `apps/desktop/**`, `apps/web/brand/**`, `apps/web/public/icons/**` or the workflow; manual | Builds the Tauri desktop apps on macOS (universal DMG), Windows (setup exe and MSI) and Ubuntu 22.04 (AppImage and deb; runs the Rust allowlist tests). On main (push or manual) a publish job with `contents: write` replaces the files of the GitHub Release `desktop-latest` (stable names, `SHA256SUMS`, `latest.json`) and moves its tag. Pull request runs are cancelled by newer pushes; main runs never are. Optional signing secrets: `apps/desktop/README.md` |
| `deploy.yml` | PR (plan only), push to main (dev), manual (dev, test, prod, with an `allow_destroy` switch) | Runs the three CI workflows, builds the Lambda zip and the web app, plans, refuses plans that delete stateful resources, applies a saved plan, migrates the database, publishes the web app, smoke tests the API |

### deploy.yml jobs

| Job | Notes |
|---|---|
| `backend-ci`, `web-ci`, `terraform-ci` | Not on pull requests (the standalone workflows run there). They call the three CI workflows (`uses: ./.github/workflows/...`) with `contents: read`; `web-ci` skips its Playwright job (`skip_e2e: true`). Each gets the stage as an input, which is part of its concurrency group, so two runs for different stages do not cancel each other's checks. `apply` needs all three, so a failing test, lint, type check or Terraform check stops the deploy |
| `build-backend` | `python backend/scripts/build_lambda.py`, uploads `backend/dist/api.zip` |
| `build-web` | `npm ci`, `vite build`, with public `VITE_*` values from repository variables |
| `plan` | Fails at once if `AWS_PLAN_ROLE` is unset. Assumes the read-only plan role (the same role for every event and stage), `terraform init` with the S3 backend, `terraform plan -out`, uploads the plan, comments a summary on pull requests (job permission `pull-requests: write`, built-in `GITHUB_TOKEN` only). Then the destroy guard: `terraform show -json tfplan` piped to `jq` fails the job when any `resource_changes` entry has `delete` in `change.actions` (a delete or a replacement) for `aws_rds_cluster`, `aws_rds_cluster_instance`, `aws_kms_key`, `aws_cognito_user_pool`, `aws_s3_bucket`, `aws_sqs_queue` or `aws_secretsmanager_secret`, unless a manual run sets `allow_destroy = true`. The JSON plan is deleted, never uploaded |
| `apply` | Only on push to main or manual run from main. Uses the GitHub Environment named after the stage, so required reviewers gate test and prod. First step selects the stage's apply role from `AWS_ROLE_DEV`, `AWS_ROLE_TEST` or `AWS_ROLE_PROD` and fails with a clear message if that variable is unset. Needs `plan`, `build-web`, `backend-ci`, `web-ci` and `terraform-ci`. Downloads the saved plan and the same zip and applies exactly that plan, then invokes `bet-ai-<stage>-api` with `{"betaiAction":"migrate"}` (and for dev `{"betaiAction":"seed","refresh":true}`) through `.github/scripts/invoke-api-action.sh`: fails on a `FunctionError` or an answer without `"ok": true`, keeps trying for up to 5 minutes while the answer is `DatabaseWakingError` (a paused Aurora cluster is resuming), and retries any other failure once. Then it publishes the web app: `aws s3 sync` to the web bucket (hashed assets cached long, `index.html` not cached) and a CloudFront invalidation, all under the same approval and the same role |
| `smoke` | `curl` on `<api_url>/v1/health`, fails unless the answer is 200. No AWS access, no permissions |

Safety properties:

- Nothing reaches AWS before the backend, web and Terraform checks pass on the same commit (`main` has no branch protection and merges are pushed from a local checkout, so before 2026-12-16 the checks ran next to the deploy, not before it).
- A plan that deletes or replaces a database, KMS key, user pool, bucket, queue or secret is refused unless a person starts a manual run with `allow_destroy`. The dev database also keeps a final snapshot and its automated backups if it is ever deleted (`final_snapshot`, `keep_automated_backups` in `terraform/modules/database`).
- Migrations run in the pipeline before the new web app is published. New tables still need grants for `betai_execution` (`docs/DEPLOYMENT.md` section 6 step 2).
- Pull requests can plan but never apply. `apply` and `smoke` are skipped for `pull_request`, and the plan role cannot write anything.
- `concurrency` groups: one deploy per stage at a time (queued, never cancelled). Pull request runs are grouped per PR and cancelled when superseded. The CI workflows put `github.workflow` in their group, which is the caller's name when called, so the copy inside Deploy and the standalone run of the same commit never cancel each other.
- Every deploy job has `if: github.repository == 'Lamo2real/bet-ai'`, so forks never try to deploy.
- Fork pull requests are skipped at `plan` (they receive no OIDC token).
- Web publishing is part of the `apply` job, so it runs under the stage Environment with the stage role and needs no second approval. `smoke` depends on `apply`, so for test and prod it only runs after a reviewer approved.
- No secrets are stored in GitHub for AWS. The only credential is the short-lived OIDC token exchanged for role credentials.

See "Security model" below for role separation, pinning and token permissions.

## Security model

- **IAM enforces the stages, not only GitHub.** Each stage has its own apply role (`AWS_ROLE_DEV`, `AWS_ROLE_TEST`, `AWS_ROLE_PROD`). Every apply trust policy accepts only `repo:Lamo2real@143636021/bet-ai@1476955126:environment:<stage>`, and for test and prod a job only receives that subject after the Environment's required reviewers approved it. Until 2026-12-16 `dev` also trusted `ref:refs/heads/main`, so any job on main could assume it without the Environment; the code no longer does, and the change is live once the owner re-runs the bootstrap. A misconfigured Environment (for example missing "Deployment branches") can leak at most dev credentials.
- **Planning is read only and needs no approval.** One plan role (`AWS_PLAN_ROLE`) serves every `plan` job on every event and for every stage. It trusts the pull request subject and `ref:refs/heads/main`, has read permissions plus state read and lock only, and cannot write infrastructure or state. A manual `prod` run plans with it and only the `apply` job, after approval, gets the prod role.
- **Saved plan.** `apply` applies the plan file built by `plan` with the same zip artifact and the same exact Terraform version, so what the reviewers read is what runs.
- **Fail early.** `plan` stops when `AWS_PLAN_ROLE` is unset, `apply` stops when the variable for the chosen stage is unset or the stage is unknown, both before any AWS call.
- **Least token privilege.** Every workflow has `permissions: {}` at the top. Each job lists what it needs: `contents: read` for jobs that check out code, `id-token: write` only for `plan` and `apply`, `pull-requests: write` only for `plan` (plan comment), and none for `smoke`.
- **No persisted git credentials.** Every `actions/checkout` sets `persist-credentials: false`, so later steps and artifacts cannot reuse the token.
- **Pinned supply chain.** Every third-party action is pinned to a full 40 character commit SHA with the release tag as a trailing comment, in all four workflows. Tags are mutable, SHAs are not. SHAs were resolved with `git ls-remote --tags https://github.com/<owner>/<repo>.git refs/tags/<tag>` (the peeled `^{}` commit for annotated tags, as for `github-script`). There is deliberately no `dependabot.yml`: Dependabot version updates open a branch and pull request per update, and this repository keeps `main` as its only branch. Update pinned actions and dependencies by hand on a feature branch (resolve the new SHA with the `git ls-remote` command above, run the full checks, merge, delete the branch). GitHub's separate Dependabot security alerts can stay on in the repository settings because they do not create branches. Terraform is pinned to one exact version in `TERRAFORM_VERSION`, set at workflow level in `deploy.yml` (plan and apply) and in `terraform-ci.yml`. Change both files together. The modules still allow `>= 1.11`.
- **Time limits.** Every job has `timeout-minutes`.
- **Repository guard.** Every deploy job requires `github.repository == 'Lamo2real/bet-ai'`, and fork pull requests get no OIDC token.

## What the owner must create

### Repository variables (Settings, Secrets and variables, Actions, Variables tab)

These are variables, not secrets: none holds a credential. `VITE_*` values are public in the built web app anyway.

| Variable | Required | Example | Purpose |
|---|---|---|---|
| `AWS_PLAN_ROLE` | yes | `arn:aws:iam::123456789012:role/bet-ai-github-plan` | The one read-only role used by every `plan` job (pull request, push, manual, any stage). Unset means the plan job fails at once |
| `AWS_ROLE_DEV` | yes, to deploy dev | `arn:aws:iam::123456789012:role/bet-ai-github-apply-dev` | Apply and web publish role for the `dev` stage |
| `AWS_ROLE_TEST` | yes, to deploy test | `arn:aws:iam::123456789012:role/bet-ai-github-apply-test` | Same for `test` |
| `AWS_ROLE_PROD` | yes, to deploy prod | `arn:aws:iam::123456789012:role/bet-ai-github-apply-prod` | Same for `prod` |
| `AWS_REGION` | no | `eu-north-1` | Defaults to `eu-north-1` |
| `TF_STATE_BUCKET` | yes | `betai-tfstate-123456789012` | S3 bucket with Terraform state (created by the bootstrap module in `terraform/`) |
| `TF_STATE_KEY_PREFIX` | no | `bet-ai` | State key is `<prefix>/<stage>/terraform.tfstate`. Defaults to `bet-ai` |
| `TF_STATE_LOCK_TABLE` | no | `betai-tfstate-lock` | DynamoDB lock table. If unset, S3 native locking (`use_lockfile`, Terraform 1.11 or newer) is used |
| `VITE_API_BASE_URL` | yes for a working web build | `https://abc123.execute-api.eu-north-1.amazonaws.com` | Public API URL baked into the web build. Known only after the first apply, see "First deploy" |
| `VITE_COGNITO_USER_POOL_ID` | yes | `eu-north-1_AbCdEf` | Public Cognito ids from the Terraform outputs |
| `VITE_COGNITO_CLIENT_ID` | yes | `1h57kf5cpq17m0eml12EXAMPLE` | Same |
| `ALARM_EMAIL` | strongly advised | `owner@example.com` | Becomes `TF_VAR_alarm_email` in both the plan and the apply job. Terraform subscribes it to the `bet-ai-<stage>-alarms` SNS topic and the monthly budget. Empty means alarms and budget alerts reach nobody. After the next deploy, confirm the subscription email from AWS |
| `ADMIN_EMAIL` | yes | `owner@example.com` | The one administrator (see the last section). The plan job fails when it is empty |
| `BETAI_APP_URL` | no | `https://dg11cfk7semno.cloudfront.net` | Web app origin compiled into the desktop apps (`desktop.yml`). Empty means `apps/desktop/desktop.config.json` |
| `BETAI_AUTH_ORIGINS` | no | `https://bet-ai-dev.auth.eu-north-1.amazoncognito.com` | Comma separated sign-in origins the desktop window may show. Empty means `desktop.config.json` |

The old variables `AWS_ROLE_TO_ASSUME` and `AWS_PLAN_ROLE_TO_ASSUME` are no longer read by any workflow. Delete them after creating the new ones: `AWS_ROLE_TO_ASSUME` is replaced by the per stage `AWS_ROLE_DEV`, `AWS_ROLE_TEST`, `AWS_ROLE_PROD`, and `AWS_PLAN_ROLE_TO_ASSUME` is renamed `AWS_PLAN_ROLE`. The role ARNs are not secrets, so repository variables are fine. You may instead define `AWS_ROLE_TEST` and `AWS_ROLE_PROD` as Environment variables on `test` and `prod`, which keeps the ARN visible only to jobs of that Environment.

Because the variables are repository wide, one set of `VITE_*` values serves one stage. When test and prod exist, move these three to Environment variables (see below) and make `build-web` a per stage job, or deploy the web app per stage from a manual run. This is a known limit, listed in the open issues.

### Environments (Settings, Environments, New environment)

| Environment | Required reviewers | Deployment branches | Purpose |
|---|---|---|---|
| `dev` | none (optional) | `main` only | Applied on every push to main |
| `test` | at least 1 | `main` only | Manual runs only |
| `prod` | at least 2, and tick "Prevent self-review" | `main` only | Manual runs only |

The environment name is also part of the OIDC subject (`repo:Lamo2real@143636021/bet-ai@1476955126:environment:<name>`), which is why `apply` runs under it. The `test` and `prod` roles trust only that subject, so even a missing "Deployment branches" or reviewer setting on `dev` cannot hand out test or prod credentials. The reviewer gate for `prod` is therefore a GitHub rule and an IAM rule at the same time.

### GitHub UI steps

1. Repository, Settings, Secrets and variables, Actions, Variables tab, New repository variable. Add each row of the first table.
2. Settings, Environments, New environment. Create `dev`, `test`, `prod`. For each: Deployment branches and tags, Selected branches and tags, add `main`. For `test` and `prod` tick Required reviewers and add people.
3. Settings, Actions, General: Workflow permissions "Read repository contents and packages permissions" (the workflows request what they need per job). Allow actions: "Allow Lamo2real, and select non-Lamo2real, actions" and list `actions/*`, `aws-actions/*`, `hashicorp/*`, `astral-sh/*`, `terraform-linters/*`, and tick "Require actions to be pinned to a full-length commit SHA".
4. Settings, Actions, General, "Fork pull request workflows": require approval for all outside collaborators.

### AWS side (once per account, done by a human)

1. IAM, Identity providers, Add provider, OpenID Connect. Provider URL `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com`.
2. Create the three apply roles `bet-ai-github-apply-dev`, `bet-ai-github-apply-test`, `bet-ai-github-apply-prod`, each with its own trust policy below and the write permissions outline below (scoped to that stage's resources and, best, in that stage's AWS account).
3. Create the one plan role `bet-ai-github-plan` with the plan trust policy below and read only permissions.
4. Create the state bucket (Terraform bootstrap module, or by hand: versioning on, public access blocked, encryption on).

## IAM trust policies

Replace `123456789012` with the account id.

One role per stage, plus one read-only plan role. Each trust policy has no wildcard in the subject. The `aud` condition is the same everywhere.

Apply role for dev (`AWS_ROLE_DEV`, `bet-ai-github-apply-dev`): only the `dev` Environment (the `apply` job sets `environment: dev`). Pull requests and other jobs on `main` cannot assume it. The role in AWS still trusts `ref:refs/heads/main` until the bootstrap is re-run.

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
          "token.actions.githubusercontent.com:sub": "repo:Lamo2real@143636021/bet-ai@1476955126:environment:dev"
        }
      }
    }
  ]
}
```

Apply role for test (`AWS_ROLE_TEST`, `bet-ai-github-apply-test`): only the `test` Environment.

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
          "token.actions.githubusercontent.com:sub": "repo:Lamo2real@143636021/bet-ai@1476955126:environment:test"
        }
      }
    }
  ]
}
```

Apply role for prod (`AWS_ROLE_PROD`, `bet-ai-github-apply-prod`): only the `prod` Environment, so only a job that passed the prod required reviewers can assume it.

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
          "token.actions.githubusercontent.com:sub": "repo:Lamo2real@143636021/bet-ai@1476955126:environment:prod"
        }
      }
    }
  ]
}
```

Plan role (`AWS_PLAN_ROLE`, `bet-ai-github-plan`): pull requests and runs on `main` (push and manual). Read only permissions, so no approval is needed.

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
          "token.actions.githubusercontent.com:sub": [
            "repo:Lamo2real@143636021/bet-ai@1476955126:pull_request",
            "repo:Lamo2real@143636021/bet-ai@1476955126:ref:refs/heads/main"
          ]
        }
      }
    }
  ]
}
```

Notes:

- The `test` and `prod` roles trust only their Environment subject, so they cannot be assumed from a branch run, a pull request, the `dev` Environment, or a `plan` job. A manual `prod` run therefore plans with the read-only role and only gets write access after the reviewers approve the `apply` job.
- A job running under `environment: dev` can only get the dev role, whatever the dev Environment's "Deployment branches" setting says. Keep that setting on `main` anyway.
- Manual runs started from another branch carry a `ref:refs/heads/<branch>` subject that no role trusts, and the `if` conditions also skip them.
- Pull requests from forks get no OIDC token, so they cannot assume any role.
- If you use the Environment name customisation of the OIDC `sub` claim, update the subjects accordingly.

## Apply role scope (as in `terraform/bootstrap/github_oidc.tf`)

What the code grants since 2026-12-16 (live after the owner re-runs the bootstrap):

- `NamedResources`: Lambda, SQS, SNS, Scheduler, DynamoDB, S3, CloudWatch Logs, CloudWatch alarms, Secrets Manager and KMS aliases, only on this stage's names (`bet-ai-<stage>-*`, `/aws/*/bet-ai-<stage>-*`, `/bet-ai/<stage>/*`, `schedule/default/bet-ai-<stage>-*`, `secret:bet-ai/<stage>/*`, `aws-waf-logs-bet-ai-<stage>-*` in us-east-1). It includes `lambda:InvokeFunction` on `bet-ai-<stage>-api`, which the migrate and seed steps use.
- `RegionScoped`: still `ec2:*`, `rds:*`, `cognito-idp:*`, `apigateway:*`, `kms:*`, `lambda:*`, `sqs:*`, `sns:*`, `scheduler:*`, `logs:*`, `cloudwatch:*`, `secretsmanager:*`, `dynamodb:*`, `application-autoscaling:*`, `cloudfront:*`, `wafv2:*` on `*` in eu-north-1 and us-east-1. Creates, lists and describes need it.
- `DenyNamedWritesOutsideStage`: single-resource writes on the named services (for example `lambda:UpdateFunctionCode`, `lambda:InvokeFunction`, `sqs:DeleteQueue`, `secretsmanager:PutSecretValue`, `logs:DeleteLogGroup`, `cloudwatch:PutMetricAlarm`) are denied on anything outside the stage names above. So the dev role can no longer change `bet-ai-prod-*` functions or another app's queues.
- `DenyDestructiveUntaggedProject` and `DenyDestructiveOtherStage`: `rds:DeleteDBCluster`, `rds:DeleteDBInstance`, `rds:StopDBCluster`, `rds:DeleteDBSubnetGroup`, `rds:DeleteDBClusterParameterGroup`, `cognito-idp:DeleteUserPool`, `cognito-idp:DeleteUserPoolClient`, `kms:ScheduleKeyDeletion`, `kms:DisableKey` and the EC2 deletes of VPCs, subnets, security groups, route tables, VPC endpoints, internet and NAT gateways and `ec2:TerminateInstances` are denied unless the resource carries `project = bet-ai` and `stage = <stage>` (the provider's `default_tags` put both on every resource).

Still broad (region scoped only), on purpose, because a tag condition there could break a normal apply or a create call: every create call; modify and update calls on EC2, RDS, Cognito and KMS (for example `rds:ModifyDBCluster`, `cognito-idp:UpdateUserPool`, `kms:PutKeyPolicy`, `ec2:AuthorizeSecurityGroupIngress`); all of `apigateway:*`, `cloudfront:*`, `wafv2:*` and `application-autoscaling:*`; `lambda:CreateEventSourceMapping`; and every list, get and describe call. Best fix later: a separate AWS account per stage.

## Least-privilege permissions outline

Scope every statement to resource names with the project prefix (for example `betai-*`) and to the chosen region. Exact actions depend on the final `terraform/` modules (P2), so review `terraform plan` output and tighten, never widen to `*`.

Plan role (`bet-ai-github-plan`, read only, covers every stage):

- S3: `GetObject`, `ListBucket` on the state bucket and the prefix of every stage. With S3 native locking, plan also needs `PutObject` and `DeleteObject` on the `*.tflock` objects only. Without it, `dynamodb:GetItem`, `PutItem`, `DeleteItem` on the lock table. It must not be able to write the `terraform.tfstate` objects.
- Read and describe actions for the services below (`Describe*`, `Get*`, `List*`), including `kms:Decrypt` on the state key if the bucket uses a customer key.
- No `Create*`, `Update*`, `Delete*`, `Put*` (other than the lock above), `iam:PassRole`.

Apply roles (`bet-ai-github-apply-<stage>`, add write, scoped by prefix and, where possible, to that stage's resources or account). They also cover the web publish step:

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

Add a permissions boundary on all roles created by Terraform so an apply role cannot create a role more powerful than itself. No apply role may edit its own policy, another role's trust policy, the plan role, or the OIDC provider.

## Branch protection (Settings, Branches, Add rule for `main`)

- Require a pull request before merging, at least 1 approval, dismiss stale approvals.
- Require status checks: `Backend CI / Lint, types, tests, OpenAPI drift`, `Web CI / Types, tests, build`, `Terraform CI / Format`, `Terraform CI / Validate (dev)`, `(test)`, `(prod)`, `Terraform CI / terraform test`. Path filtered workflows do not report on pull requests that do not touch their paths, so a required check can show "Expected" forever. Either leave path filtered checks non-required, or add a small always-run aggregate job later.
- Require branches to be up to date, require conversation resolution, require linear history, block force pushes and deletions.
- Do not require the `Deploy / Terraform plan` check at first (it needs AWS variables). Make it required once the plan role works.
- Restrict who can push to `main`. Note that every push to `main` deploys dev. Branch protection is still not set (2026-12-16); the CI gate inside `deploy.yml` covers the deploy, not the merge.

## First deploy (safe order)

Steps 1 to 6 were done for `dev` on 2026-12-15. Steps 7 and 8 (test, prod) are not done. Do it in this order and stop at any surprise.

1. Merge the CI workflows and the code. Confirm `backend-ci`, `web-ci` and `terraform-ci` are green on `main` with no AWS involved.
2. Create the OIDC provider, the plan role, the three apply roles, the state bucket and every variable and Environment from this document. Leave `VITE_*` variables empty for now.
3. Open a pull request that touches `terraform/`. Read the `Deploy / Terraform plan` comment. For a first run expect only creations. Check for anything surprising (public buckets, wide IAM, unexpected regions).
4. Run the workflow manually: Actions, Deploy, Run workflow, branch `main`, stage `dev`. The `plan` job produces the plan, `apply` applies exactly that plan. The first push to `main` after the variables exist also deploys dev.
5. From the Terraform outputs (`api_url`, Cognito pool and client ids), set `VITE_API_BASE_URL`, `VITE_COGNITO_USER_POOL_ID` and `VITE_COGNITO_CLIENT_ID`, then run the workflow again so the web app is built with them. Open the CloudFront URL and check the DEMO badge is visible.
6. Confirm `smoke` is green, and check `/v1/health` by hand once.
7. Only then run `test`, and approve in the Environment prompt after reading the plan in the job summary. Do `prod` last, after test has been stable. LIVE bet submission stays disabled in every stage: only the paper adapter exists.
8. To roll back, revert the commit on `main` and run again (a new plan is reviewed and applied the same way). Never run `terraform destroy` from CI.

## Terraform contract assumed by deploy.yml

`deploy.yml` relies on the following, which match `terraform/` as merged:

- Root modules at `terraform/envs/{dev,test,prod}` with an empty `backend "s3" {}` block (configured by `-backend-config` at init).
- An input variable `api_zip_path` (string), set through `TF_VAR_api_zip_path` to `backend/dist/api.zip`.
- Outputs `api_url`, `site_bucket_name`, `distribution_id`.
- Terraform 1.11 or newer (as in `versions.tf`). CI runs the exact version in `TERRAFORM_VERSION` (currently 1.14.9).

The web workflows assume `openapi-typescript` generates `apps/web/src/api/generated/schema.d.ts`, that the FastAPI app is built by the factory `betai.api.app:create_app`, and that the web app reads `VITE_API_BASE_URL`, `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID` and `VITE_COGNITO_REGION`.

Nothing in this pipeline is financial advice, and no step enables real money submission.

## Repository variable for the administrator

`ADMIN_EMAIL` (GitHub, Settings, Secrets and variables, Variables) becomes `TF_VAR_admin_email` in `deploy.yml`. The plan job stops when it is empty, so it is required for every deploy (the Deploy run on main on 2026-12-16 06:36 UTC failed for that reason). It names the one administrator: Terraform creates the Cognito user and puts them in the group `admin`. The address is therefore in GitHub and in the Terraform state, never in a committed file. Empty creates the group without a user. See `docs/MULTITENANCY.md`.
