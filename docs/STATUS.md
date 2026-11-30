# Status

Last updated 2026-11-29. This is the honest per-feature status. When code or docs change, update this file in the same branch.

Test counts (all passing at this date): core 128, API 45, web 114, infra 29, total 316. The Playwright responsive suite (`apps/web/e2e`) is designed but not part of that total.

## Status words

| Word | Meaning |
|---|---|
| Designed | Described in docs, no code yet |
| Implemented | Code exists and runs locally |
| Unit-tested | Automated tests of the logic itself |
| Integration-tested | Automated tests through several layers (API plus database, or synthesized CloudFormation) |
| Verified against a real service | Proven against the real external service. **Nothing is at this level yet** |
| Mocked | Works, but against a made-up stand-in (DEMO data, paper adapter, fake token verifier) |
| Blocked | Cannot start until an approval, credential or provider decision arrives |

## Summary of the honest picture

- Everything the user sees runs on **DEMO data** (fictional clubs, players and bookmakers). No real football or odds feed is connected.
- "Bets" are **paper bets** made by a simulated bookmaker. No real bookmaker was contacted, ever.
- **LIVE mode is locked and disabled.** Real-money use needs a verified bookmaker adapter, provider eligibility, legal review and the owner's explicit decision.
- The AWS stack is **never deployed**. It is verified only by synthesized-template tests.

## Features

| Area | Feature | Status | Notes |
|---|---|---|---|
| Core | Shared API contract (zod schemas) | Implemented, unit-tested | `packages/core/src/schemas.ts` |
| Core | Decimal-string money, odds, probabilities | Implemented, unit-tested | decimal.js, no floats |
| Core | Odds math, margin removal, expected value | Implemented, unit-tested | Brief example p=0.28 at 5.00 gives EV 0.4000 |
| Core | Confidence score | Implemented, unit-tested | Factor weights in `docs/STRATEGY_SKILLS.md` |
| Core | Risk checks and stake sizing | Implemented, unit-tested | Each risk code covered |
| Core | Revalidation at click time | Implemented, unit-tested | Drop, rise, suspended, expired, line changed |
| Core | Bet intent state machine | Implemented, unit-tested | Legal and illegal transitions |
| Core | Settings defaults, merge, reset | Implemented, unit-tested | Safe defaults, PAPER mode |
| Core | Metrics (Brier, log loss, calibration, ROI, CLV, Wilson) | Implemented, unit-tested | Known-value tests. Not yet fed by real outcomes |
| Strategy | Defender-to-attacker skill (v1.0.0) | Implemented, unit-tested | Poisson baseline with documented priors. Not validated on real matches |
| Strategy | Ten other skills | Designed | Specified in `docs/STRATEGY_SKILLS.md`, registered as DESIGNED |
| Model | Probability model | Implemented (baseline), unit-tested | Transparent Poisson baseline, no learned model, not calibrated on real data |
| Model | Backtests and leakage checks | Designed, blocked | Needs licensed historical data (Stage 2 and 6) |
| API | Health, me, overview, fixtures, accounts, performance, notifications, system health | Implemented, integration-tested | Over PGlite with DEMO data |
| API | Recommendations list and detail with filters | Implemented, integration-tested | Produced by the engine from DEMO data |
| API | Recommendation engine | Implemented, integration-tested, mocked | Runs the skill on DEMO lineups and DEMO prices. Stores every run, including abstains |
| API | ACCEPT BET and DON'T BET (paper) | Implemented, integration-tested | Idempotency, revalidation, risk checks, intent stored before adapter call |
| API | Paper adapter | Implemented, mocked | Simulated bookmaker, accepts at the current price |
| API | Paper settlement | Implemented, mocked | Settles paper bets on fictional results |
| API | Settings, reset, STOP BETTING | Implemented, integration-tested | LIVE cannot be switched on |
| API | Audit log, immutability triggers | Implemented, integration-tested | Database triggers on audit and snapshot tables |
| API | Dev auth (single local user) | Implemented, integration-tested | Refused when `NODE_ENV=production` |
| API | Cognito JWT verification | Implemented, mocked | Tested with a fake token verifier. Never run against a real user pool |
| API | PostgreSQL schema and migrations | Implemented, integration-tested | Run on PGlite. Not run against real PostgreSQL or RDS |
| API | Lambda bundle (API and execution handlers) | Implemented | Built by `npm run build`. Not run in AWS |
| API | Football data and odds ingestion | Designed, blocked | Needs paid provider approval. Schedules exist in CDK but are disabled |
| API | Bookmaker adapters (real) | Designed, blocked | Needs real-money approval and account eligibility (Stage 7). Python Cloudbet adapter exists but is locked, see the Python backend table |
| API | Reconciliation of SUBMISSION_UNKNOWN | Designed | State and blocking rule exist. The reconciliation job against a real bookmaker does not |
| API | Notifications | Implemented (in-app only) | Email, push and chat channels are designed only |
| Web | App shell, responsive navigation | Implemented, unit-tested | Bottom bar on phones, rail and sidebar larger |
| Web | Overview, Picks, Pick detail, My bets, Accounts, Performance, Live, Health, Help pages | Implemented | Run against the DEMO API. Several have component tests, not all |
| Web | Accept sheet and decline flow | Implemented, unit-tested | Component tests |
| Web | Settings orchard | Implemented, unit-tested | Tree, search and editors tested |
| Web | Liquid-glass renderer with fallbacks | Implemented, unit-tested | Displacement math tested. Visual quality checked by eye only |
| Web | Cognito sign-in in the browser | Designed, mocked | Env variables exist. Not verified against a real pool |
| Web | Playwright responsive suite (`apps/web/e2e`) | Designed | `docs/TEST_PLAN.md` section 5. Not part of the passing totals |
| Web | Accessibility audit (WCAG 2.2 AA) | Designed | No automated rules engine yet (needs approval, roadmap decision 7) |
| Infra | Network, Data, Auth, Api, Web, Monitoring stacks | Implemented, integration-tested | Synthesized-template assertions, 29 tests, `cdk synth` passes |
| Infra | Execution isolation (only the execution role reads bookmaker secrets) | Implemented, integration-tested | Asserted on the template, never run in AWS |
| Infra | Execution queue with DLQ and `maxReceiveCount` 1 | Implemented, integration-tested | Plus DLQ alarm |
| Infra | Budgets and alarms | Implemented, integration-tested | 50, 80, 100 percent alerts |
| Infra | Deployment to AWS | Blocked | Credentials invalid, spend and deploy approval pending |
| Infra | WAF | Designed | Planned before LIVE mode |
| CI | Typecheck, test, build, dev synth on every pull request | Implemented | `.github/workflows/ci.yml`. Needs a first run on GitHub to confirm |
| CI | Playwright job | Implemented, non-blocking | `.github/workflows/e2e.yml`. Skips until `apps/web/e2e` exists |
| CI | Deploy pipeline | Designed, blocked | Intentionally absent, see `docs/DEPLOYMENT.md` section 8 |
| MCP | Project MCP servers | Designed | `docs/MCP_INTEGRATIONS.md`. None built |
| Docs | Product, architecture, data model, security, test plan, operations, ADRs | Implemented | Stage 0 and Stage 1 |

## Python backend (ADR 0013, P3b, branch `feature/p3b-python-api`)

The TypeScript rows above describe the first draft, which stays in the repo as the executable specification until the legacy cleanup. The Python port in `backend/` replaces `apps/api`:

| Area | Feature | Status | Notes |
|---|---|---|---|
| Backend | All 19 `/v1` routes (FastAPI, pydantic response models) | Implemented, integration-tested | Same paths, methods, JSON and status codes as `apps/api`. Tested against a real embedded PostgreSQL, never SQLite. `backend/openapi.json` is generated and drift-checked |
| Backend | Recommendation engine and DEMO seed | Implemented, integration-tested, mocked | Runs the real core strategy skill, confidence and `evaluate_opportunity` on fictional lineups and prices. No hardcoded recommendation text. Seed is idempotent and detects a half-built world |
| Backend | ACCEPT BET and DON'T BET (paper) | Implemented, integration-tested | Intent stored and committed before the adapter call, idempotency, NEEDS_REAPPROVAL, BLOCKED, SUBMISSION_UNKNOWN, STOP BETTING, LIVE disabled. Limits and stop are re-checked under a per-user lock in the storing transaction. Concurrency tests included |
| Backend | Reconciliation of SUBMISSION_UNKNOWN | Implemented (service), integration-tested | `reconcile_intent` sends status queries only. The scheduled job that calls it is not built. The Cloudbet `get_status` (lookup by referenceId) exists but is unverified live and treats an empty answer as UNKNOWN |
| Backend | Paper adapter, paper settlement | Implemented, mocked | The only adapter that can place a bet. LIVE has none |
| Backend | Cloudbet adapter (`betai.adapters.cloudbet`) | Implemented, LOCKED, unit-tested with mocked HTTP, never run against Cloudbet | Typed client for Feed v2, Account v1 and Trading v4, rate limit 2 per second, deterministic UUID referenceId, no blind retry, key redacted. Not enabled: LIVE_DISABLED unchanged, no registry returns it for submit, `submit` refuses unless armed. Everything is UNVERIFIED or PENDING_CREDENTIALS. See `docs/BOOKMAKER_CLOUDBET.md` |
| Backend | Cloudbet read access (odds, balance, history, status) | Implemented, mocked, optional | Registered for reads only. Accounts page shows a "Cloudbet (read only)" row: PENDING_CREDENTIALS without `CLOUDBET_API_KEY`. In AWS the API role cannot read the bookmaker secret, so the row stays pending there |
| Backend | Cloudbet market mapping | Implemented, partial | Only `soccer.anytime_goalscorer` (YES) has a documented key, and its player outcome format is UNVERIFIED. All other player markets are unsupported |
| Backend | Cloudbet live contract tests | Designed, blocked | Read-only tests exist (`pytest -m live`), skipped without `CLOUDBET_API_KEY`. Placement tests with PLAY_EUR are not written. `PLAY_EUR` does not fit the core currency code |
| Backend | Dev auth | Implemented, integration-tested | Refused unless `STAGE=local` |
| Backend | Cognito JWT verification | Implemented, unit-tested with real RS256 signatures from a local key | Never run against a real user pool or the real JWKS endpoint |
| Backend | Hardening (headers, body limit, rate limit, CORS, redaction) | Implemented, integration-tested | Rate limit is in memory per Lambda instance |
| Backend | Aurora IAM database authentication | Implemented (P3a), unit-tested with a fake token | Never run against Aurora |
| Backend | Lambda package (`scripts/build_lambda.py`) | Implemented | arm64 wheels installed and packaged (about 35 MB zipped). The zip was not run in AWS or on Linux |
| Backend | Migrations on AWS | Designed | Direct invoke `{"betaiAction": "migrate"}` is implemented and unit-tested only for refusals. Not run against Aurora |
| Backend | Web app against the Python API | Not started | P4. The web app still uses the TypeScript API and `@bet-ai/core` |

## Pending decisions and credentials

See `docs/ROADMAP.md` section 4 for the full list: paid football data and odds providers, AWS spend and credentials, real-money enablement, bookmaker eligibility, Polymarket terms, and an accessibility rules engine.

## Known gaps worth knowing

- No claim about real-world profitability can be made. There is no real data and no backtest.
- Cognito, RDS, Lambda, API Gateway and CloudFront behaviour is unproven until the first deploy.
- The DEMO world rebuilds when its tips expire (about 30 minutes), so a long-open browser tab can show expired tips.
