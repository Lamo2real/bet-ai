# Migration plan: TypeScript draft to Python + Terraform

**Status: complete and historical.** The migration is finished: `packages/core`, `apps/api` and `infra/` (the CDK app) were deleted after parity was proven, and the parity fixtures are committed in `backend/tests/parity/fixtures`. Mentions of the legacy folders below describe the plan as it was. Section 4 (environment variable names) is still the shared contract between backend, Terraform and docs.

Decision record: `docs/DECISIONS/0013-python-terraform-react-serverless.md`. This file was the contract between the work packages so they could run in parallel without colliding.

## Target layout

```
backend/                      Python 3.13 (uv project)
  pyproject.toml              one project, src layout, console scripts
  src/betai/
    core/                     pure domain logic, no I/O (port of packages/core)
      schemas.py              pydantic models = the API contract
      odds.py confidence.py stake.py risk.py revalidate.py settings.py
      state_machine.py opportunity.py metrics.py
      strategies/             strategy skills (defender_to_attacker, registry)
    db/                       SQLAlchemy models, Alembic migrations, session factory
    adapters/                 bookmaker adapters (paper adapter now)
    services/                 recommendation, decision, execution, settings, accounts
    api/                      FastAPI app (routers under /v1), Lambda handler
    seed/                     DEMO data seed (fictional entities)
  tests/                      pytest (unit, parity, API integration)
  scripts/                    export_openapi.py, build_lambda.py
  openapi.json                generated, committed, checked for drift in CI
apps/web/                     React SPA (unchanged path)
terraform/                    Terraform: modules/ and envs/{dev,test,prod}/
packages/core, apps/api, infra/   legacy TypeScript draft, kept until parity, then deleted
```

## Interfaces between packages

1. **Domain contract.** Python pydantic models in `betai.core.schemas` mirror `packages/core/src/schemas.ts` field for field (same JSON names, camelCase on the wire through pydantic aliases). Money, odds and probabilities are decimal strings on the wire and `Decimal` in code.
2. **OpenAPI.** `backend/scripts/export_openapi.py` writes `backend/openapi.json`. The web app generates `apps/web/src/api/generated/schema.d.ts` from it.
3. **Lambda artifact.** `backend/scripts/build_lambda.py` produces `backend/dist/api.zip` (handler `betai.api.lambda_handler.handler`, Linux x86_64 or arm64 wheels, no dev dependencies). Terraform references that path through a variable and never builds Python itself.
4. **Environment variables** (names shared by backend, Terraform and docs): `AUTH_MODE` (`dev` | `cognito`), `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `DATABASE_URL` (local), `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_REGION` (Aurora with IAM auth), `WEB_ORIGIN`, `SEED_DEMO`, `LOG_LEVEL`, `STAGE`. The API refuses `AUTH_MODE=dev` when `STAGE` is not `local`.
5. **Parity fixtures.** `backend/tests/parity/fixtures/*.json` are generated from the TypeScript implementation by `packages/core/scripts/export-parity-fixtures.ts` (inputs and expected outputs for odds, EV, margin, confidence, stake, risk, revalidate, state machine, metrics, defender-to-attacker). The Python tests load them. Fixtures are committed so the TypeScript draft can be deleted later.

## Work packages and order

| # | Package | Depends on | Owns |
|---|---|---|---|
| P1 | Python domain core and pydantic contract | none | `backend/` (core, tests, pyproject), `packages/core/scripts/` |
| P2 | Terraform infrastructure | none | `terraform/`, `docs/AWS_ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/COST_ESTIMATE.md` |
| P3 | FastAPI service, DB, seed, paper execution, Lambda build | P1 | `backend/src/betai/{db,adapters,services,api,seed}`, `backend/scripts`, `backend/alembic`, `docs/DATA_MODEL.md` |
| P4 | Web decoupling: generated types, no `@bet-ai/core` import | P3 | `apps/web` |
| P5 | Docs, CI, README, cleanup of the TypeScript draft | P2, P3, P4 | root docs, `.github`, deletion of legacy folders |

## Definition of parity

- Every behaviour covered by the 128 core tests and 49 API tests exists as a Python test with the same intent.
- The web app runs against the Python API with the Playwright flows green (accept in paper mode, reject with undo, settings change, custom background).
- `terraform validate` and `terraform test` pass for all environments.
- Only then is the legacy TypeScript removed.
