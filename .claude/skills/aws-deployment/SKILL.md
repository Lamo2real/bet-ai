---
name: aws-deployment
description: Change, test or review the bet-ai Terraform infrastructure in terraform/ (Cognito, API Gateway, Lambda, Aurora Serverless v2, SQS, Secrets Manager, CloudFront, budgets) and answer deployment questions. Offline checks only, never apply. Use for any infra change or deployment question.
---

# AWS deployment (bet-ai)

## Where things live

- Terraform: `terraform/` (`modules/` for network, database, auth, api, execution, web, monitoring and ingestion, `envs/{dev,test,prod}` root modules, `bootstrap/` for the state bucket). Tests are `*.tftest.hcl` files in each `tests/` folder (mocked AWS provider, no credentials).
- Lambda zip: `backend/scripts/build_lambda.py` writes `backend/dist/api.zip` (handler `betai.api.lambda_handler.handler`). Terraform never builds code.
- Pipelines: `backend-ci.yml`, `web-ci.yml`, `terraform-ci.yml` and `deploy.yml` (see `docs/CICD.md`).
- Architecture: `docs/ARCHITECTURE.md`, `docs/AWS_ARCHITECTURE.md`; security rules: `docs/SECURITY.md`; runbooks: `docs/OPERATIONS.md`; steps: `docs/DEPLOYMENT.md`; decision: ADR 0013.

## Non-negotiable rules

1. **Never run `terraform apply` or `terraform destroy`, and never bootstrap, without the user's explicit approval in chat** for that action, stage and expected cost. No AWS credentials are used or needed for the offline checks. Do not log in to AWS to "see what happens".
2. Never put secrets in code, context, committed `.tfvars`, env files or Terraform outputs. Secrets live in Secrets Manager; names follow `bet-ai/<stage>/<kind>/<name>`.
3. The database is in private subnets, not publicly accessible, KMS encrypted, backups on.
4. Only the execution Lambda role may read bookmaker secrets. The ingestion role reads feed secrets only. The API role reads neither.
5. API Lambda env: `AUTH_MODE=cognito` and `STAGE` set to the stage, never a dev sign-in. Every route except `/v1/health` uses the Cognito JWT authorizer.
6. SQS queues have DLQs and encryption. S3 blocks public access and enforces TLS; CloudFront uses origin access control.
7. An AWS Budget with alerts at 50%, 80% and 100% exists for every stage.
8. Separate stages (`terraform/envs/dev|test|prod`) with separate state, resources and secrets.

Every rule above should have an assertion in a `*.tftest.hcl` file. Add or extend the test with the change, and say so honestly when a rule is not covered.

## Commands (offline, safe)

```
npm run terraform:check                       # from the repo root: fmt, validate, terraform test
terraform/scripts/check.sh                    # fmt -check, init -backend=false, validate per env, terraform test, optional tflint and checkov
terraform -chdir=terraform/modules/api test   # one module (run init -backend=false first)
```

Needs Terraform 1.11 or newer on PATH. Do not add providers or modules without telling the user. Forbidden without explicit approval: `terraform apply`, `terraform destroy`, `terraform plan` against a real backend, `terraform import`, and any `aws` CLI call that changes anything.

## Before asking for apply approval, report

Stage, resources created or replaced (from a reviewed `terraform plan`, which the owner runs with credentials), estimated monthly cost, secrets the user must create, and the teardown command.
