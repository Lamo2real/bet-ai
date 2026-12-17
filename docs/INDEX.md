# Documentation index

Every document and diagram in the repository, with its purpose. Start with the root `README.md`. Add new documents here.

## Start here

| Document | Purpose |
|---|---|
| `README.md` | What bet-ai is, honest status, 5-step Quick start, commands, troubleshooting |
| `CLAUDE.md` | Rules for Claude Code: commands, stack rules, safety rules, writing style, git workflow |
| `docs/STATUS.md` | Honest per-feature status with fixed status words |
| `docs/ARCHITECTURE.md` | How the system is built: AWS and local diagrams, API routes, ACCEPT BET sequence, state machine |

## Product and design

| Document | Purpose |
|---|---|
| `docs/PRD.md` | Product requirements, functional requirements and acceptance criteria |
| `docs/USER_JOURNEYS.md` | User journeys, sitemap and wireframes |
| `docs/DESIGN_SYSTEM.md` | Liquid-glass design system and UI rules |
| `docs/PERFORMANCE.md` | Tab speed: how it is measured, before and after numbers per tab, prefetch and caching, and the AWS cold start options for the owner |
| `docs/design/dimensional/README.md` | Dimensional drawings (one sheet per main screen) and motion films, measured from the running app: the reference for UI layout, spacing and the alignment audit |
| `docs/ROADMAP.md` | Stages and the decisions waiting for the owner |

## Data, models and strategies

| Document | Purpose |
|---|---|
| `docs/DATA_MODEL.md` | PostgreSQL schema, constraints and the entity diagram |
| `docs/STRATEGY_SKILLS.md` | Strategy skill contract, the confidence score, the defender-to-attacker skill |
| `docs/EVALUATION.md` | Backtests, paper trading and honest model evaluation |
| `docs/EDGE_RESEARCH.md` | Summary of the owner's research report on where betting edge comes from, how each finding maps to the app, and the safer gambling contacts |
| `docs/PROVIDERS.md` | Football data and odds clients and the ingestion cycle |
| `docs/PROVIDER_CAPABILITY_MATRIX.md` | What each data and bookmaker provider allows |
| `docs/MCP_INTEGRATIONS.md` | Designed MCP servers (none built) |
| `docs/reports/SAMPLE_BACKTEST_SYNTHETIC.md` | Sample backtest report on synthetic DEMO data |

## Security, testing and operations

| Document | Purpose |
|---|---|
| `docs/SECURITY.md` | Threat model, controls and the execution safety rules |
| `docs/TEST_PLAN.md` | Test strategy, layers and commands |
| `docs/OPERATIONS.md` | Runbooks for local and AWS operation |
| `docs/BOOKMAKER_CLOUDBET.md` | Cloudbet adapter (Stage 7, locked): what exists, why real money is not enabled, how it stays off until the owner decides |
| `docs/reports/RESPONSIVE_TEST_REPORT.md` | Responsive and end-to-end test report (Playwright against the real Python API with DEMO data) |
| `apps/web/e2e/README.md` | How to run the Playwright end-to-end and responsive suite, ports, projects and reports |

## AWS and delivery

| Document | Purpose |
|---|---|
| `docs/AWS_ARCHITECTURE.md` | Terraform modules, network, IAM boundaries, environments, trade-offs |
| `docs/DEPLOYMENT.md` | Bootstrap, plan, apply, first database setup (dev deployed 2026-12-15), grants for new tables, teardown |
| `docs/COST_ESTIMATE.md` | Monthly cost estimate per stage |
| `docs/CICD.md` | GitHub Actions workflows and the OIDC setup |
| `terraform/README.md` | Terraform layout, offline checks, conventions |

## Decisions and history

| Document | Purpose |
|---|---|
| `docs/DECISIONS/README.md` | Index of architecture decision records 0001 to 0021 |
| `docs/DECISIONS/0013-python-terraform-react-serverless.md` | The fixed stack: Python, Terraform, React, serverless AWS |
| `docs/DECISIONS/0017-graduated-glass-motion-system.md` | Graduated glass: refraction on chrome only, LITE while moving, one motion system |
| `docs/MULTITENANCY.md` | Private accounts, the one administrator, what the administrator can and cannot do, how sign-ins are managed |
| `docs/DECISIONS/0019-multitenancy-and-one-administrator.md` | Admin by Cognito group, a separate identity function, no decisions made for other people |
| `docs/DECISIONS/0020-ai-analyst-and-model-choice.md` | AI analyst: model registry, the `picks.aiModel` setting, official SDKs, analyst Lambda outside the VPC, write-only AI keys, caps |
| `docs/DECISIONS/0021-desktop-shell-tauri.md` | Desktop apps: a Tauri v2 window around the web app, navigation allowlist, no IPC, optional signing, the Get the app page |
| `docs/DECISIONS/0018-paper-execution-queue-handoff.md` | Paper bets on AWS: API to SQS (intent id only) to the execution Lambda, submit claim, no double submit |
| `docs/MIGRATION_PYTHON_TERRAFORM.md` | Historical plan for replacing the TypeScript draft (complete) |
| `docs/DISCOVERY_REPORT.md` | Historical Stage 0 snapshot of the development machine and early choices |

## Area guides

| Document | Purpose |
|---|---|
| `backend/README.md` | Python backend: setup, commands, environment variables, packages |
| `apps/web/README.md` | Web app: run, environment variables, structure |
| `apps/desktop/README.md` | Desktop apps (Tauri v2): what the window allows, download names, signing secrets, local build, manual check |
| `terraform/modules/<name>/README.md` | One guide per Terraform module (network, database, auth, web, execution, api, ingestion, monitoring, waf) |
| `.claude/skills/*/SKILL.md` | Project skills for Claude Code (aws-deployment, bet-execution-safety-review, football-strategy-development, model-evaluation, odds-market-analysis, responsive-ui-audit) |

## Diagrams

| Diagram | Where |
|---|---|
| AWS runtime, local development, backend layers, ACCEPT BET sequence, state machine | `docs/ARCHITECTURE.md` |
| AWS resources, IAM boundaries | `docs/AWS_ARCHITECTURE.md` |
| Pipelines | `docs/CICD.md` |
| Entity relationships | `docs/DATA_MODEL.md` |
| Journeys and sitemap | `docs/USER_JOURNEYS.md` |
| Settings tree | `docs/PRD.md` |
| Test pyramid | `docs/TEST_PLAN.md` |
| Trust boundaries | `docs/SECURITY.md` |
| Stages | `docs/ROADMAP.md` |
| MCP servers | `docs/MCP_INTEGRATIONS.md` |
| Recommendation card design-intent drawing and animation | `docs/diagrams/` (see `docs/diagrams/README.md` and `docs/diagrams/recommendation-card-design-intent-motion/README.md`) |
| Screen dimensional drawings (UI-SCR-001 to 011) and motion films | `docs/design/dimensional/sheets/` and `docs/design/dimensional/films/` (see `docs/design/dimensional/README.md`) |
