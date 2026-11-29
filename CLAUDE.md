# CLAUDE.md

Rules for Claude Code working in this repository. Read `README.md` first and `docs/STATUS.md` for what is real.

## What this is

bet-ai: a private AI football betting intelligence platform. The AI recommends, the human decides. Paper mode only. npm-workspaces TypeScript monorepo.

## Layout

| Path | Role |
|---|---|
| `packages/core` | Pure domain logic and zod schemas (the API contract). No I/O. Build it before other workspaces |
| `apps/api` | Fastify API under `/v1`, Drizzle, PGlite locally, Lambda in AWS |
| `apps/web` | React + Vite SPA, liquid-glass design system |
| `infra` | AWS CDK app. Never deploy |
| `docs` | Design, security, tests, runbooks, ADRs in `docs/DECISIONS` |

Project skills are in `.claude/skills/` (aws-deployment, bet-execution-safety-review, football-strategy-development, model-evaluation, odds-market-analysis, responsive-ui-audit). Use them when the task matches.

## Commands (run from the repo root)

```
npm ci                 install (use ci, not install)
npm run dev            API on 4000 and web on 5173
npm run typecheck      all workspaces
npm test               all workspaces (builds core first)
npm run build          core, api (Lambda bundle), web
npm run test:e2e       Playwright suite in apps/web/e2e (npx playwright install chromium once)
npm run db:migrate     API migrations
npm run db:seed        DEMO seed (-- --reset to rebuild)
npm run synth          CDK synth (no AWS access needed)
```

Before saying a task is done, run `npm run typecheck`, `npm test` and `npm run build`. Report real results; if something fails or was not run, say so.

## Hard safety rules

1. **Only the bet execution service submits bets.** Nothing else (routes, strategies, web code, scripts) may call a bookmaker. A bet intent is created only after an authenticated ACCEPT BET click, stored before any adapter call, with an idempotency key. No blind retries. An unclear answer becomes SUBMISSION_UNKNOWN and blocks resubmission until reconciled.
2. **LIVE mode is disabled.** Only the paper adapter exists. Do not enable, simulate or hint at real-money submission. It needs provider eligibility, legal review and the owner's explicit decision.
3. **No secrets.** Never commit credentials, tokens, keys or `.env` files. `.env.example` holds names and placeholders only. `VITE_` variables are public. Do not read, print or invent secrets.
4. **Never deploy to AWS** or run `cdk bootstrap`, `deploy` or `destroy`. AWS credentials on this machine are invalid anyway. Synth and tests only, unless the owner asks in chat.
5. Changes touching ACCEPT BET, DON'T BET, bet intents, the state machine, risk limits, global stop or adapters need the `bet-execution-safety-review` skill.
6. Nothing in the app or docs is financial advice, and the UI must not claim guaranteed profit.

## Data and code rules

- **Decimal strings.** Money, odds, probabilities and stakes are decimal strings in the API, `numeric` in PostgreSQL, and decimal.js in code. Never use floating point for them and never compare them as numbers.
- **DEMO data.** Until licensed feeds exist, all data is fictional and carries `dataSource: "DEMO"`, with a visible DEMO badge in the UI. Never use real club, player or bookmaker names or real odds in seed or test data, and never invent provider APIs or responses.
- UTC in storage, local time in the UI (default Europe/Stockholm).
- Plain words first in the UI, jargon second.
- `packages/core` stays pure (take `now` as a parameter, no network or filesystem).
- Strategy skills abstain when data is stale or missing and separate FACT from INFERENCE.
- Changing a schema in `packages/core` means updating API, web and docs in the same branch.
- `.gitignore` anchors build folders (`/lib/`, `/dist/`); source folders named `lib` are tracked. Run `git status` and make sure new source files are not ignored.

## Writing style

In code comments, docs, commit messages and chat: **no em dashes, no en dashes and no double hyphens used as punctuation.** Use commas, colons, parentheses or separate sentences. Write ranges with "to" (2024 to 2026). Hyphens inside compound words are fine. Command line flags such as `--reset` are fine inside code.

## Git workflow

- One feature branch per task: `git switch -c feature/<short-name>` from an up to date `main`.
- Commit with clear messages. Merge into `main`, then delete the branch locally and on the remote. Only `main` is kept.
- CI (`.github/workflows/ci.yml`) runs typecheck, test, build and a dev `cdk synth` on every pull request. `e2e.yml` runs Playwright separately and does not block merges. There is no deploy workflow, on purpose (`docs/DEPLOYMENT.md`).
- Do not push, merge or delete branches unless the task says to.

## Docs to keep in sync

When behaviour changes, update the matching doc in the same branch: `docs/STATUS.md` (honest feature status), `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/SECURITY.md`, the README of the area, and for infra `docs/AWS_ARCHITECTURE.md`, `docs/DEPLOYMENT.md` and `docs/COST_ESTIMATE.md`.
