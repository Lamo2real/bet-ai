# terraform

Infrastructure for bet-ai (AWS, eu-north-1 by default). Serverless, paper mode only. It replaced the earlier AWS CDK draft, which was deleted (ADR 0013). **Never apply from CI or without the owner asking.** Documentation: `docs/AWS_ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/COST_ESTIMATE.md`.

## Layout

| Path | Role |
|---|---|
| `modules/network`, `database`, `auth`, `web`, `execution`, `api`, `ingestion`, `monitoring`, `waf` | Child modules, each with `main.tf`, `variables.tf`, `outputs.tf`, `versions.tf`, `README.md` and `tests/` |
| `envs/dev`, `envs/test`, `envs/prod` | One root module per stage. Per-stage settings are in the `locals.config` block of `main.tf`. S3 backend (`backend.tf` plus an untracked `backend.hcl`) |
| `bootstrap` | Creates the state bucket (and optional lock table). Local state, run once |
| `scripts/check.sh`, `scripts/check.ps1` | All offline checks |

Provider versions are pinned (`aws ~> 6.0`, `archive ~> 2.7`, Terraform 1.11 or newer). Every resource gets the default tags `project`, `stage` and `managed-by`.

## Checks (no AWS credentials)

```powershell
powershell -File terraform/scripts/check.ps1
```

or `bash terraform/scripts/check.sh`. They run `terraform fmt -check -recursive`, `init -backend=false` and `validate` for each env and the bootstrap, and `terraform test` for every module, the bootstrap and every env. `tflint` and `checkov` run only when already installed.

`terraform test` uses `mock_provider "aws"` and `mock_provider "archive"`, so it plans and applies against fake responses. It asserts that the database is private, encrypted and uses IAM auth, every S3 bucket blocks public access and enforces TLS, Cognito self sign-up is off, the JWT authorizer exists and only `GET /v1/health` is public, only the execution role can read `bet-ai/<stage>/bookmaker/*`, the DLQ `maxReceiveCount` is 1, ingestion schedules are DISABLED, a budget exists, prod has deletion protection and required MFA, and the optional WAF web ACL has scope CLOUDFRONT in us-east-1, the three AWS managed rule groups, per IP rate limits and a log that redacts `authorization` and `cookie`.

## WAF

`modules/waf` builds an AWS WAF web ACL for the CloudFront distribution. It is off in every stage by default; set `waf_enabled = true` in a stage's `terraform.tfvars` to create it (about USD 11 a month, see `docs/COST_ESTIMATE.md`). Its resources set `region = "us-east-1"` (a CloudFront rule) through the provider's per-resource region argument. It does not protect the HTTP API, which AWS WAF cannot attach to; see `modules/waf/README.md`.

## Using a stage

```powershell
cd terraform/envs/dev
terraform init -backend-config=backend.hcl
terraform plan -out tfplan
```

See `docs/DEPLOYMENT.md` for the bootstrap, build order and post-deploy steps.

## Conventions

- Policies are written with `jsonencode` (not policy document data sources) so tests can read them under a mocked provider.
- Roles that must be named before they exist (API role in the execution queue policy, execution role in the bookmaker key policy) use deterministic names and ARNs to avoid dependency cycles.
- Outputs hold names, ids, ARNs and URLs only. Never secret values.
- Child module tests live in `modules/<name>/tests`. Run one with `cd modules/<name>; terraform init -backend=false; terraform test`.
