# Edgeline (working name: bet-ai)

The app is called **Edgeline** on screen. The repository, AWS resources and storage keys keep the working name `bet-ai` so nothing has to be recreated. The visible name lives in `apps/web/src/brand.ts`.

A private AI football betting **intelligence** platform. It looks for tactical edges in player markets (for example a defender who is lined up as an attacker today), explains each suggestion in plain words, and waits for a human to press **ACCEPT BET** or **DON'T BET**. The AI recommends, the human decides.

> **Nothing here is financial or betting advice.** bet-ai is a personal research and engineering project. It runs in **paper mode** (no real money). Real-money use is **locked**, is not implemented, and would need a verified bookmaker integration, a legal check of the provider's terms and your local law, provider eligibility for your account and country, and your own explicit decision. Betting can lose money.

The stack is fixed (ADR 0013): a **Python 3.13** backend (FastAPI), **Terraform** infrastructure for serverless AWS, and a **React** web app. There is no TypeScript backend and no CDK.

## Honest status

| Topic | State |
|---|---|
| Mode | **Paper mode** only. A simulated bookmaker accepts paper bets. No real bookmaker was ever contacted |
| Data | Everything you see is **DEMO data** (fictional clubs, players, bookmakers), labelled with a DEMO badge |
| Real money | **LIVE is locked and disabled.** Only the paper adapter exists |
| AWS | Terraform and the GitHub Actions pipeline deployed the `dev` stage to a lab AWS account on 2026-12-15 (API answers `/v1/health` 200 with the database OK, web app on CloudFront, DEMO data seeded). `test` and `prod` are not deployed, sign-in with a real Cognito user is untested |
| Real data feeds | Provider clients exist and are tested against recorded responses. **Never run against the real services** |

The per-feature table, with exact status words, is in [docs/STATUS.md](docs/STATUS.md).

## Quick start (Windows, macOS, Linux)

You need no Docker, no AWS account and no API key.

**Prerequisites**

| Tool | Version | Check it with |
|---|---|---|
| Git | any recent | `git --version` |
| Node.js | 22 or newer (see `.nvmrc`) | `node --version` |
| Python | 3.13 or newer | `python --version` (on macOS and Linux often `python3 --version`) |
| Terraform | 1.11 or newer, optional, only for `npm run terraform:check` | `terraform -version` |

**Steps** (the same on every system; use PowerShell, Terminal or any shell):

```
1. git clone https://github.com/Lamo2real/bet-ai.git
   cd bet-ai
2. npm ci
3. npm run setup
4. npm run dev
5. open http://localhost:5173 in your browser
```

- Step 2 installs the web dependencies from the lock file.
- Step 3 creates the Python environment `backend/.venv`, installs the backend packages (including a local PostgreSQL that needs no Docker and no admin rights) and prints plain-language progress. It takes a few minutes the first time and is safe to repeat.
- Step 4 starts the Python API on http://localhost:4000 and the web app on http://localhost:5173. The first start also creates the local database and the DEMO data, so the API needs a few extra seconds.
- Stop everything with `Ctrl+C`.

You are signed in automatically (local dev sign-in, one user, no password). The app is clearly marked DEMO.

## Where API keys go later

Nothing needs a key today. When real feeds are approved:

- **Locally:** put names and values in `backend/.env` (git-ignored, read by `betai-api` from the current folder). Provider variables are `SPORTMONKS_API_TOKEN` and `ODDS_API_KEY` (see `backend/src/betai/ingestion/handler.py`). Never commit a `.env` file. Web settings (names only, public) are in `apps/web/.env.example`: anything starting with `VITE_` is visible in the browser, so never put a secret there.
- **In AWS:** secrets live in AWS Secrets Manager (bookmaker credentials under `bet-ai/<stage>/bookmaker/*`, readable only by the execution role). They are never environment variables in Terraform and never in git.

## What each command does

Run all of these from the repository root.

| Command | What it does |
|---|---|
| `npm run setup` | Creates `backend/.venv`, installs the backend, runs `npm ci` if needed. Safe to repeat |
| `npm run dev` | Python API on port 4000 and Vite web app on port 5173 |
| `npm run build` | Type checks and builds the web app into `apps/web/dist` |
| `npm run typecheck` | Type checks the web app |
| `npm test` | Web unit tests (vitest) |
| `npm run test:e2e` | Playwright browser tests in `apps/web/e2e` (first run `npx playwright install chromium` in `apps/web`) |
| `npm run test:backend` | All backend tests with pytest (a real local PostgreSQL starts, several minutes). Add a subset after `--`, for example `npm run test:backend -- tests/core tests/parity -q` |
| `npm run lint:backend` | `ruff check` on the backend |
| `npm run generate:api` | Regenerates the web app's TypeScript types from `backend/openapi.json` |
| `npm run check:api` | Fails if the generated types are out of date |
| `npm run terraform:check` | Offline Terraform checks: fmt, validate, `terraform test` (needs Terraform, no AWS access) |

## Repository tour

```
bet-ai/
├─ backend/            Python 3.13 backend
│  ├─ src/betai/core/       pure domain logic and pydantic contract (no I/O)
│  ├─ src/betai/services/   recommendation engine, ACCEPT BET and DON'T BET, settlement, settings
│  ├─ src/betai/api/        FastAPI app (routes under /v1), auth, Lambda handler
│  ├─ src/betai/db/         SQLAlchemy models, Alembic migrations, local PostgreSQL
│  ├─ src/betai/adapters/   bookmaker adapters (paper only)
│  ├─ src/betai/providers/  football data and odds clients (Sportmonks, The Odds API)
│  ├─ src/betai/ingestion/  ingestion cycle and Lambda entry point
│  ├─ src/betai/evaluation/ backtest and reporting engine
│  ├─ src/betai/seed/       DEMO world
│  ├─ tests/                pytest, including parity tests against committed JSON fixtures
│  └─ openapi.json          generated API contract, committed
├─ apps/web/           React 19 + Vite single-page app (liquid-glass design)
├─ apps/desktop/       Tauri v2 desktop window for macOS, Windows and Linux (opens the web app, ADR 0021)
├─ terraform/          Terraform: modules/, envs/{dev,test,prod}, bootstrap/
├─ docs/               Product, architecture, security, tests, runbooks, ADRs (see docs/INDEX.md)
├─ scripts/            setup.mjs, dev-api.mjs, py.mjs, terraform-check.mjs
└─ .claude/skills/     Project skills for Claude Code
```

## Troubleshooting

| Problem | What to do |
|---|---|
| **Port already in use** (`EADDRINUSE`, or the API says it cannot bind 4000, or Vite says 5173 is taken) | A previous `npm run dev` is still running. Close that terminal or press `Ctrl+C` in it. Windows: `netstat -ano \| findstr :4000`, then `taskkill /PID <pid> /F`. macOS and Linux: `lsof -i :4000`, then `kill <pid>`. Vite is strict about 5173 on purpose, so free the port instead of changing it |
| **`EPERM` or "operation not permitted" during `npm ci` or `npm install` on Windows** | A dev server or an editor still holds files in `node_modules`. Stop `npm run dev` (including any hidden Node processes), close tools that watch the folder, then retry |
| **PowerShell says running scripts is disabled** (when it runs `npm.ps1`) | Run once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. Or use `npm.cmd run dev`, or Git Bash, which has no such rule |
| **Python not found, or too old** | Install Python 3.13 from https://www.python.org/downloads/ . On Windows tick "Add python.exe to PATH" and open a new terminal. `npm run setup` says exactly which version it found |
| **`npm run dev` says `backend/.venv` is missing** | Run `npm run setup` first |
| **The web app shows error cards** | The API is not up yet or failed to start. Look at the yellow `api` lines in the terminal. The first start needs extra seconds to create the database |
| **Reset the local database** | Stop the app, then from `backend/` run `.venv/Scripts/python scripts/dev_db.py reset` (Windows) or `.venv/bin/python scripts/dev_db.py reset` (macOS, Linux). It deletes `backend/.data/postgres` and all local data, then starts clean. The DEMO data is rebuilt at the next `npm run dev` |
| **The embedded PostgreSQL will not start** | Run `dev_db.py stop` (same folder and Python as above), then start `npm run dev` again. As a last resort use `dev_db.py reset`. A regular PostgreSQL also works: set `DATABASE_URL` in `backend/.env` (see `docker-compose.yml`) |
| **A tip shows as expired** | DEMO tips expire after about 30 minutes. A stale DEMO world is rebuilt at the next API start |

## Documentation

Start with [docs/INDEX.md](docs/INDEX.md), the table of every document.

| Document | Purpose |
|---|---|
| [docs/STATUS.md](docs/STATUS.md) | What is real, per feature |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system is built, diagrams, API routes |
| [docs/PRD.md](docs/PRD.md) | Product requirements |
| [docs/USER_JOURNEYS.md](docs/USER_JOURNEYS.md) | Screens and flows |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | Liquid-glass design system |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | Database design |
| [docs/STRATEGY_SKILLS.md](docs/STRATEGY_SKILLS.md) | Strategy skills and the confidence score |
| [docs/EVALUATION.md](docs/EVALUATION.md) | How models and strategies are judged |
| [docs/PROVIDERS.md](docs/PROVIDERS.md), [docs/PROVIDER_CAPABILITY_MATRIX.md](docs/PROVIDER_CAPABILITY_MATRIX.md) | Data and bookmaker providers |
| [docs/MCP_INTEGRATIONS.md](docs/MCP_INTEGRATIONS.md) | Designed MCP servers |
| [docs/SECURITY.md](docs/SECURITY.md) | Threat model and controls |
| [docs/TEST_PLAN.md](docs/TEST_PLAN.md) | Test strategy and commands |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Runbooks |
| [docs/AWS_ARCHITECTURE.md](docs/AWS_ARCHITECTURE.md), [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/COST_ESTIMATE.md](docs/COST_ESTIMATE.md), [docs/CICD.md](docs/CICD.md) | AWS design, deploying, cost, pipelines |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Stages and open decisions |
| [docs/MIGRATION_PYTHON_TERRAFORM.md](docs/MIGRATION_PYTHON_TERRAFORM.md) | How the TypeScript draft was replaced (historical) |
| [docs/DECISIONS/README.md](docs/DECISIONS/README.md) | Architecture decision records |
| [docs/DISCOVERY_REPORT.md](docs/DISCOVERY_REPORT.md) | Machine discovery snapshot (historical) |
| [docs/diagrams/README.md](docs/diagrams/README.md) | Design diagrams |
| [backend/README.md](backend/README.md), [apps/web/README.md](apps/web/README.md), [terraform/README.md](terraform/README.md) | Area guides |
| [CLAUDE.md](CLAUDE.md) | Rules for Claude Code working in this repo |

## Git workflow

One feature branch per task: `git switch -c feature/<short-name>` from an up to date `main`. Commit, merge into `main`, then delete the branch locally and on the remote. Only `main` is kept. Pull requests run the backend, web and Terraform checks (`docs/CICD.md`).

## License and safety

MIT, see [LICENSE](LICENSE). Nothing in this repository is financial advice. Real-money use is locked: the only adapter is the paper adapter, and enabling LIVE needs a verified provider integration, a legal review and the owner's explicit decision.
