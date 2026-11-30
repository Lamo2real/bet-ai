# ADR 0013: Python backend, Terraform infrastructure, React frontend, serverless on AWS

- Status: Accepted (supersedes ADR 0003, ADR 0005, and the TypeScript parts of ADR 0001 and ADR 0004)
- Date: 2026-11-30

## Context

Stage 1 was first built in TypeScript end to end (Fastify API, AWS CDK, shared zod contract). The owner has since stated that the fundamental stack is fixed:

- infrastructure as code: **Terraform**
- application (backend): **Python**
- frontend: **React**
- architecture: **serverless**

Within those constraints the owner has given freedom of choice. The TypeScript backend and CDK code are therefore a first draft and become the executable specification for the port. They are deleted only after the Python and Terraform versions pass the same checks.

## Decision

| Concern | Choice |
|---|---|
| Backend language | Python 3.13 (an AWS Lambda managed runtime) |
| API framework | FastAPI with pydantic v2, served on Lambda through Mangum |
| Domain logic | pure Python package `betai.core` (no I/O), exact `decimal.Decimal` for money, odds and probabilities |
| Persistence | PostgreSQL schema through SQLAlchemy 2 and Alembic. AWS: Aurora Serverless v2 PostgreSQL (minimum 0 ACU, so it pauses when idle). |
| DB access from Lambda | psycopg 3 with NullPool and IAM database authentication (token signed locally, no Secrets Manager call on the hot path) |
| Local database | embedded or containerised PostgreSQL, chosen by a spike (see `docs/MIGRATION_PYTHON_TERRAFORM.md`). Must work on Windows without admin rights. |
| Frontend | React 19 + Vite SPA (unchanged), hosted on S3 + CloudFront |
| Frontend contract | the OpenAPI document exported from the FastAPI app is the single source of truth. TypeScript types are generated from it. The web app no longer imports backend domain code. |
| Infrastructure | Terraform (HCL) in `terraform/`, one root module per stage with shared child modules, remote state in S3 with locking (documented, created by a bootstrap module) |
| Serverless services | Lambda, API Gateway HTTP API, Cognito, S3, CloudFront, SQS, EventBridge Scheduler, Step Functions (only where a workflow needs it), Secrets Manager, KMS, CloudWatch, Aurora Serverless v2 |
| Python tooling | `uv` (installed with `pip install uv`), `ruff`, `mypy --strict` on `betai.core`, `pytest` |
| Infra tests | `terraform fmt -check`, `terraform validate`, and `terraform test` with a mocked AWS provider (no credentials needed) |

## Alternatives considered

- Keep CDK and TypeScript: rejected, it contradicts the owner's stated stack.
- Python CDK: rejected, the owner asked for Terraform.
- DynamoDB instead of PostgreSQL: it is the most serverless store, but the model depends on relational constraints (idempotency uniqueness, partial unique index against duplicate bets, immutability triggers, ledger queries). Reconsider only if Aurora cost or cold starts prove a problem.
- Containers on Fargate: not serverless in the Lambda sense and costs while idle.

## Consequences

- The domain logic (about 3,000 lines, 128 tests) is ported once, using golden-file parity tests generated from the TypeScript implementation so the port cannot silently drift.
- Money safety is preserved: `Decimal` only, never `float`, with a ruff rule and a test that rejects float arithmetic in `betai.core`.
- Lambda in a VPC needs private subnets and endpoints. Cold starts with Aurora auto-pause (resume takes seconds) must be handled in the UI with an honest "waking up" state.
- Terraform has no built-in unit tests as strong as CDK assertions, so `terraform test` plans against a mocked provider plus static checks stand in for them.
- Hosting and cost estimates (`docs/COST_ESTIMATE.md`) are redone for Aurora Serverless v2.

## Status of the previous drafts

`packages/core`, `apps/api` and `infra/` (CDK) stayed in the repo until the replacements reached parity. They were removed afterwards (see `docs/MIGRATION_PYTHON_TERRAFORM.md`). The parity fixtures they generated are committed in `backend/tests/parity/fixtures`.
