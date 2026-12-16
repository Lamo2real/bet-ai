# Roadmap

Last updated 2026-12-16. Stages follow the project brief section 15. Each stage ships working code, tests, documentation and a demonstration. Status words: **done**, **in progress**, **not started**, **blocked**.

## 1. Overview

```mermaid
flowchart LR
  S0[Stage 0<br/>Discovery and design] --> S1[Stage 1<br/>Foundation]
  S1 --> S2[Stage 2<br/>Football and odds ingestion]
  S2 --> S3[Stage 3<br/>First tactical strategy]
  S3 --> S4[Stage 4<br/>Probability and recommendation engine]
  S4 --> S5[Stage 5<br/>Inbox and notifications]
  S5 --> S6[Stage 6<br/>Backtesting and live paper trading]
  S6 --> S7[Stage 7<br/>First live bookmaker]
  S7 --> S8[Stage 8<br/>More platforms and strategies]
  D1{{Approval: paid data}} -.-> S2
  D2{{Approval: AWS spend and deploy}} -.-> S1
  D3{{Approval: real money and account eligibility}} -.-> S7
```

Stages 3 to 5 can be built on DEMO data while Stage 2 waits for provider approval; only claims about real performance need real data.

## 2. Stages

| Stage | Scope | Exit criteria | Status |
| --- | --- | --- | --- |
| 0 Discovery and design | Inspect repo, environment, models, skills, MCP; provider capability matrix; PRD, architecture, ADRs, user journeys, wireframes, threat model, test plan, operations, roadmap | Design and unresolved decisions documented | **done** (this document set, `docs/PROVIDER_CAPABILITY_MATRIX.md`); the brief's "diagram drawing" skills were not found under those names, so diagrams are Mermaid |
| 1 Foundation | Monorepo with a Python 3.13 backend (FastAPI on Lambda, pure `betai.core`), React SPA, auth (dev mode locally, Cognito in AWS), PostgreSQL schema and Alembic migrations (embedded PostgreSQL locally), Terraform, secrets and logging, responsive shell. Stage 1 was first drafted in TypeScript, then ported under ADR 0013 | Authenticated app deploys to a dev AWS environment; basic UI tests pass | **in progress**: local foundation built; the AWS `dev` stage is deployed (2026-12-15, every push to `main` applies it). The exit criterion "Authenticated app deploys to a dev AWS environment" is met only once a real Cognito sign-in is verified on dev, which has not happened yet |
| 2 Football and odds ingestion | One football data provider, one odds provider, normalisation, snapshots, feed health | Real data visible with provenance and timestamps | **blocked**: needs paid provider approval |
| 3 First tactical strategy | Position history, lineups, defender-to-attacker skill, evidence records | Skill identifies test cases and abstains when data is insufficient | not started (can start on DEMO data) |
| 4 Probability and recommendation engine | Baseline model, probability, EV, confidence score, ranking, thresholds, immutable snapshots | Recommendations explainable; evaluation metrics available | not started |
| 5 Inbox and notifications | Full inbox, ACCEPT BET and DON'T BET in paper mode, notifications, history, performance, responsive testing | End-to-end paper workflow passes at every tested viewport | not started (shell parts in Stage 1) |
| 6 Backtesting and live paper trading | Historical backtests, leakage checks, calibration, current-feed paper trading, reports | Documented evidence and limitations; no automatic profitability claim | not started; needs licensed historical data |
| 7 First live bookmaker | Verify official API and eligibility, read-only first, sandbox submission, execution state machine, reconciliation, duplicate protection, limits, audit, global stop, explicit enablement | Provider behaviour verified end to end; unknown or failed submissions handled safely | **blocked**: needs real-money approval and account eligibility |
| 8 More platforms and strategies | More adapters, skills, markets, competitions, optional channels, model improvements | Each new integration or skill has documented capabilities, tests and measured performance | not started |

## 3. Near-term plan (Stage 1)

1. Core domain in `backend/src/betai/core`: schemas, odds math, confidence, risk checks, state machine, pytest tests (done).
2. API: health, auth (dev), overview, recommendations, accept and reject in paper mode, settings, stop, DEMO seed; integration tests on a real local PostgreSQL (pytest).
3. Web: liquid-glass shell, bottom navbar on phones, rail and sidebar, Overview, Picks inbox, Settings orchard, Bet History; component tests; Playwright responsive suite.
4. Infra: Terraform modules and env roots for dev, test and prod in `terraform/`, `terraform test` with a mocked provider and `npm run terraform:check` passing (done). Dev is deployed through `deploy.yml` since 2026-12-15; test and prod need the owner's approval first.

## 4. Decisions needing user approval

| # | Decision | Options and cost | Recommendation | Blocks |
| --- | --- | --- | --- | --- |
| 1 | Paid football data provider | Sportmonks Starter EUR 29, Growth EUR 99, Pro EUR 249 per month (free plan covers 2 leagues for building); terms Art. 6.2 and 6.3 need written clarification | Build on the free plan, then Starter or Growth after terms clarification | Stage 2, 6 |
| 2 | Paid odds provider | The Odds API free 500 credits, then USD 30 to 249 per month for prop history; Sportmonks odds add-ons about EUR 15 to 129 per month | Start free tier, upgrade when backtests need history | Stage 2, 6 |
| 3 | AWS spend and deploy | Dev environment estimate in `docs/COST_ESTIMATE.md`; monthly budget USD 50 for dev (USD 150 for prod) | **Approved for dev and done (2026-12-15):** dev is deployed with the USD 50 budget (`docs/COST_ESTIMATE.md`). Test and prod are still pending the owner's decision | Test and prod deploys |
| 4 | Real-money enablement | Switching any account from PAPER to LIVE | Only after Stage 6 evidence, Stage 7 verification and the user's legal review of provider terms and local law | Stage 7 |
| 5 | Bookmaker account eligibility | Cloudbet player account (crypto only, about 10 EUR minimum, KYC at USD 2,200 deposits, restricted jurisdictions in its Terms) or Betfair (GBP 499 live key, full KYC, personal use only) | Confirm the owner is eligible where they are; request Cloudbet PLAY_EUR test funds first | Stage 7 |
| 6 | Polymarket reference prices | Free to read; ToS 4.2 and 5.1 need review | Defer | Stage 8 |
| 7 | Accessibility rules engine (for example axe-core) as a dev dependency | Free, open source | **Approved and done (2026-12-14).** `@axe-core/playwright` 4.14.1 (MPL-2.0) is a pinned dev dependency of `apps/web`; `apps/web/e2e/axe.spec.ts` runs it on every page and the main open states | Nothing |

Full details and sources: `docs/PROVIDER_CAPABILITY_MATRIX.md` section 5.
