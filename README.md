# bet-ai

A private AI football betting **intelligence** platform. It looks for tactical edges in player markets (for example a defender who is lined up as an attacker today), explains each suggestion in plain words, and waits for a human to press **ACCEPT BET** or **DON'T BET**. The AI recommends, the human decides.

> **Nothing here is financial or betting advice.** bet-ai is a personal research and engineering project. It runs in **paper mode** (no real money). Real-money use is **locked**, is not implemented, and would need a verified bookmaker integration, a legal check of the provider's terms and your local law, provider eligibility for your account and country, and your own explicit decision. Betting can lose money.

## What it does today (honest status)

| Feature | Status |
|---|---|
| Paper mode: ACCEPT BET and DON'T BET flow with a simulated bookmaker | Works locally |
| Recommendations inbox with evidence, confidence, expected value and risks | Works, on **DEMO data** |
| One strategy skill: defender-to-attacker (the other ten are designed only) | Implemented, unit-tested |
| Risk limits, STOP BETTING switch, idempotent bet intents, audit log | Implemented, tested |
| Settings "orchard" (limits, strategies, notifications, appearance) | Works |
| Responsive liquid-glass web app (phone, tablet, desktop) | Works |
| REST API with a PostgreSQL schema (PGlite locally, no Docker needed) | Works |
| AWS infrastructure as code (CDK) | Written and tested, **never deployed** |
| Real football data and odds feeds | **Not connected**: all data is clearly labelled **DEMO** |
| LIVE (real money) mode | **Locked and disabled** |

The full per-feature table is in [docs/STATUS.md](docs/STATUS.md).

## Quick start

Prerequisites: **Node.js 22** (see `.nvmrc`), **npm 11** (ships with current Node 22 releases) and Git. You do **not** need Docker, an AWS account or any API key.

1. Check your tools: `node --version` shows v22.x and `npm --version` shows 11.x.
2. Clone: `git clone git@github.com:Lamo2real/bet-ai.git` (or use the HTTPS URL), then `cd bet-ai`.
3. Install: `npm ci`
4. Start the API and the web app together: `npm run dev`
5. Open **http://localhost:5173**. The API runs on http://localhost:4000. You are signed in automatically as a single local user, and every screen shows a DEMO badge.

The first start creates a local database in `apps/api/.data` and fills it with DEMO data. Demo tips expire after about 30 minutes; restarting the API rebuilds them (or run `npm run db:seed -- --reset`).

## Project tour

```
bet-ai/
├─ packages/core/   Domain logic with no I/O: schemas (the API contract), odds and
│                   expected value math, confidence, risk checks, bet state machine, strategies
├─ apps/api/        Fastify REST API under /v1, Drizzle + PostgreSQL (PGlite locally),
│                   paper execution, DEMO seed. Also runs as an AWS Lambda
├─ apps/web/        React + Vite single-page app (liquid-glass design system)
├─ infra/           AWS CDK app (6 stacks, dev/test/prod). Tested, not deployed
├─ docs/            Product, architecture, security, test plan, decisions, runbooks
└─ .github/         CI workflows (no secrets, no deploy)
```

Each area has its own README: [packages/core](packages/core/README.md), [apps/api](apps/api/README.md), [apps/web](apps/web/README.md), [infra](infra/README.md).

## Commands

Run all of these from the repo root.

| Command | What it does |
|---|---|
| `npm run dev` | Builds core, then starts the API (port 4000) and the web app (port 5173) |
| `npm run build` | Builds core, API (including the Lambda bundle) and web |
| `npm run typecheck` | Type checks every workspace |
| `npm test` | Unit and integration tests of every workspace |
| `npm run test:e2e` | Playwright browser tests in `apps/web/e2e` (once that suite exists; needs Chromium, see below) |
| `npm run db:migrate` | Applies database migrations (API workspace) |
| `npm run db:seed` | Fills the database with DEMO data. Add `-- --reset` to rebuild it |
| `npm run synth` | Synthesizes the AWS CloudFormation templates (no AWS access, no deploy) |

## Troubleshooting

- **Port already in use (4000 or 5173).** Another process holds the port. Stop it. For the API you can set `PORT` in `apps/api/.env` (and point the Vite proxy in `apps/web/vite.config.ts` at it). The web dev server uses a strict port, so it fails instead of silently picking another one.
- **Do I need Docker?** No. The API uses PGlite (PostgreSQL compiled to WebAssembly) when `DATABASE_URL` is empty. `docker-compose.yml` is optional and only for running a real local PostgreSQL 16.
- **Reset the local database.** Stop the dev server, delete the folder `apps/api/.data`, and start again. Everything is recreated as DEMO data.
- **Everything looks empty or expired.** DEMO tips expire. Restart the API or run `npm run db:seed -- --reset`.
- **Playwright says the browser is missing.** Run `npx playwright install chromium` once (on Linux add `--with-deps`).
- **Windows.** Use PowerShell, Git Bash or WSL; every command is a plain npm script. Keep the repo outside OneDrive if you see file locking errors. Git may warn that LF will be replaced by CRLF; that is harmless.
- **Wrong Node version.** Install Node 22 (nvm, fnm or the official installer; `.nvmrc` says `22`).
- **A module is missing.** Run `npm ci` again from the repo root, never inside a single app.

## Documentation

| Document | What is in it |
|---|---|
| [docs/STATUS.md](docs/STATUS.md) | Every feature and how far it really is |
| [docs/PRD.md](docs/PRD.md) | Product requirements |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system fits together |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | Database tables and rules |
| [docs/STRATEGY_SKILLS.md](docs/STRATEGY_SKILLS.md) | The 11 strategy skills, confidence and expected value |
| [docs/USER_JOURNEYS.md](docs/USER_JOURNEYS.md) | What a person does in the app |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | Liquid-glass design system |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model and bet execution safeguards |
| [docs/TEST_PLAN.md](docs/TEST_PLAN.md) | Test strategy and the Playwright suite |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Runbooks (feeds, stop switch, backups, costs) |
| [docs/AWS_ARCHITECTURE.md](docs/AWS_ARCHITECTURE.md) | AWS resources, IAM boundaries, trade-offs |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deploying, teardown and CI |
| [docs/COST_ESTIMATE.md](docs/COST_ESTIMATE.md) | Monthly AWS cost estimate |
| [docs/PROVIDER_CAPABILITY_MATRIX.md](docs/PROVIDER_CAPABILITY_MATRIX.md) | Data and bookmaker providers, terms, eligibility |
| [docs/MCP_INTEGRATIONS.md](docs/MCP_INTEGRATIONS.md) | Planned MCP tools (not built) |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Stages and decisions that need approval |
| [docs/DISCOVERY_REPORT.md](docs/DISCOVERY_REPORT.md) | Stage 0 discovery findings |
| [docs/DECISIONS/](docs/DECISIONS/README.md) | Architecture decision records |
| [CLAUDE.md](CLAUDE.md) | Rules for Claude Code working in this repo |

## Contributing and git workflow

1. Start from an up to date `main`: `git switch main && git pull`.
2. One branch per task: `git switch -c feature/<short-name>`.
3. Commit small, with clear messages. Run `npm run typecheck && npm test && npm run build` before you finish. CI runs the same checks on every pull request.
4. Merge the branch into `main` (pull request or local merge), then **delete the branch** (`git branch -d feature/<short-name>`, and on the remote `git push origin --delete feature/<short-name>`). Only `main` is kept long term.

Never commit secrets: `.env` files are ignored, and only `.env.example` files (names and placeholders) belong in the repo.

## License

MIT, see [LICENSE](LICENSE).
