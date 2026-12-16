# Architecture Decision Records

Each record has Context, Decision, Alternatives, Consequences and a Status. New records take the next number. A replaced decision gets Status "Superseded by ADR NNNN" and stays in the folder.

| # | Decision | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-monorepo-npm-workspaces.md) | Monorepo with npm workspaces | Superseded by 0013 | 2026-11-29 |
| [0002](0002-vite-react-spa-over-nextjs.md) | Vite + React SPA instead of Next.js | Accepted | 2026-11-29 |
| [0003](0003-fastify-on-lambda.md) | Fastify API running locally and on Lambda | Superseded by 0013 | 2026-11-29 |
| [0004](0004-postgresql-rds-with-pglite-for-local-dev.md) | PostgreSQL on RDS, PGlite for local dev | Superseded by 0013 | 2026-11-29 |
| [0005](0005-aws-cdk-over-terraform.md) | AWS CDK instead of Terraform | Superseded by 0013 | 2026-11-29 |
| [0006](0006-decimal-strings-for-money-and-odds.md) | Decimal strings for money, odds and probabilities | Accepted | 2026-11-29 |
| [0007](0007-paper-first-execution-and-state-machine.md) | Paper-first execution with explicit state machine | Accepted | 2026-11-29 |
| [0008](0008-liquid-glass-refraction-rendering.md) | Liquid-glass rendering with real refraction | Accepted | 2026-11-29 |
| [0009](0009-settings-orchard-information-architecture.md) | Settings organised as an orchard | Accepted | 2026-11-29 |
| [0010](0010-demo-data-policy.md) | DEMO data policy | Accepted | 2026-11-29 |
| [0011](0011-cognito-auth-with-dev-mode.md) | Cognito authentication with local dev mode | Accepted | 2026-11-29 |
| [0012](0012-model-selection.md) | Model selection and configuration | Accepted | 2026-11-29 |
| [0013](0013-python-terraform-react-serverless.md) | Python backend, Terraform infrastructure, React frontend, serverless on AWS | Accepted | 2026-11-30 |
| [0014](0014-local-postgres.md) | Local PostgreSQL through an embedded pip package | Accepted | 2026-11-30 |
| [0015](0015-mcp-bookmaker-connectors.md) | Connecting bookmakers through MCP (design, not enabled) | Proposed | 2026-11-30 |
| [0016](0016-gateway-verified-claims.md) | The API trusts claims verified by API Gateway (`AUTH_MODE=cognito-gateway`) | Accepted | 2026-11-30 |
| [0017](0017-graduated-glass-motion-system.md) | Graduated glass motion system: refraction on chrome, LITE while moving | Accepted | 2026-12-14 |
| [0018](0018-paper-execution-queue-handoff.md) | Paper bets on AWS go through the execution queue, guarded by a submit claim | Accepted | 2026-12-14 |
| [0019](0019-multitenancy-and-one-administrator.md) | Private accounts for many people and one administrator | Accepted | 2026-12-16 |
| [0020](0020-ai-analyst-and-model-choice.md) | AI analyst and a per-person model choice (amends 0012) | Accepted | 2026-12-16 |
| [0021](0021-desktop-shell-tauri.md) | Desktop apps are a small Tauri v2 window around the web app | Accepted | 2026-12-16 |

## Template

```markdown
# ADR NNNN: Title

- Status: Proposed | Accepted | Superseded by ADR NNNN
- Date: YYYY-MM-DD

## Context
## Decision
## Alternatives
## Consequences
```
