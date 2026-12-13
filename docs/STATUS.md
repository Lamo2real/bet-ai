# Status

Last updated 2026-11-30, after the TypeScript draft was removed (ADR 0013). This is the honest per-feature status. When code or docs change, update this file in the same branch.

Test counts, measured on 2026-11-30 on the merged main: backend 1,653 collected, 1,647 passed and 6 skipped (the skipped ones are live contract tests that need real provider keys); web 187 (vitest, 22 files); Playwright end-to-end and responsive suite 314 passed on chromium against the real Python API with DEMO data (`apps/web/e2e`, about 13 minutes); Terraform: 12 `.tftest.hcl` files run by `terraform test` with a mocked AWS provider. Nothing has been run against real AWS, a real Cognito pool, a real data provider or a real bookmaker.

## Status words

| Word | Meaning |
|---|---|
| Designed | Described in docs, no code yet |
| Implemented | Code exists and runs locally |
| Unit-tested | Automated tests of the logic itself |
| Integration-tested | Automated tests through several layers (API plus a real PostgreSQL, or Terraform plans against a mocked provider) |
| Verified against a real service | Proven against the real external service (real AWS, a real provider, a real user pool). **Nothing is at this level yet** |
| Mocked | Works, but against a made-up stand-in (DEMO data, paper adapter, recorded provider responses, mocked AWS provider) |
| Blocked | Cannot start until an approval, credential or provider decision arrives |
| Pending credentials | Code exists, but it cannot run for real without API keys or an AWS account |

## Summary of the honest picture

- Everything the user sees runs on **DEMO data** (fictional clubs, players and bookmakers). No real football or odds feed is connected.
- "Bets" are **paper bets** made by a simulated bookmaker. No real bookmaker was ever contacted.
- **LIVE mode is locked and disabled.** Real-money use needs a verified bookmaker adapter, provider eligibility, legal review and the owner's explicit decision.
- The AWS stack is **never deployed**. It is checked only by `terraform validate` and `terraform test` against a mocked provider.
- **Nothing is verified against a real service.**

## Features

### Backend (`backend/`, Python 3.13)

| Area | Feature | Status | Notes |
|---|---|---|---|
| Core | Domain contract (pydantic models, camelCase on the wire) | Implemented, unit-tested | `betai.core.schemas`. `backend/openapi.json` is generated, committed and drift-checked in CI |
| Core | Decimal-only money, odds, probabilities | Implemented, unit-tested | `Decimal`, floats rejected. `tests/core/test_no_float.py` scans the package |
| Core | Odds math, margin removal, expected value | Implemented, unit-tested | Parity fixtures from the original TypeScript draft |
| Core | Confidence score | Implemented, unit-tested | Factor weights in `docs/STRATEGY_SKILLS.md` |
| Core | Risk checks and stake sizing | Implemented, unit-tested | Each risk code covered |
| Core | Revalidation at click time | Implemented, unit-tested | Drop, rise, suspended, expired, line changed |
| Core | Bet intent state machine | Implemented, unit-tested | Legal and illegal transitions |
| Core | Settings defaults, merge, reset | Implemented, unit-tested | Safe defaults, PAPER mode |
| Core | Metrics (Brier, log loss, calibration, ROI, CLV, Wilson) | Implemented, unit-tested | Known-value tests. Not fed by real outcomes |
| Core | Parity with the removed TypeScript draft | Unit-tested | 938 cases from committed JSON fixtures |
| Strategy | Defender-to-attacker skill (v1.0.0) | Implemented, unit-tested | Poisson baseline with documented priors. Not validated on real matches |
| Strategy | Formation-change skill (v1.0.2) | Implemented, unit-tested | Usual shape from the last 5 matches, slot map for 14 common formations, slot load ratios with a Poisson baseline. Slot loads are illustrative, not fitted on real matches. The engine fills `team.formation` and `team.formationHistory` from stored lineups. The DEMO seed has a scenario where it fires (Millbrook United switch to a back three). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`) |
| Strategy | Expected-minutes mismatch skill (v1.1.0) | Implemented, unit-tested | Official lineup only. Compares our expected minutes with the minutes the current price implies (Poisson inversion at the career per 90 rate). Reads `team.lineup`, `minutesHistory`, `team.availability` and `oddsSnapshots`, which the engine fills from the database. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`). Not validated on real matches |
| Strategy | Position-mismatch skill (v1.0.0) | Implemented, unit-tested | Any change of position group (GK, DEF, MID, FWD) except the defender-to-attacker case and the advanced-full-back case (LB or RB playing LM or RM), which it leaves to those skills. Reuses its blending helpers; estimates shots, shots on target, goal, assist, passes and tackles markets whose rate moves more than 15%. On by default. Illustrative priors, not validated on real matches. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`) (a defensive midfielder at centre-back). The synthetic backtest has holding midfielders named at centre-back, so it fires and abstains there too |
| Strategy | Advanced-full-back skill (v1.0.0) | Implemented, unit-tested | Usual LB or RB pushed higher (LWB, RWB, LM, RM, or an overlapping, inverted or only-wide-player instruction). Poisson baseline with documented priors. The engine fills the formation, instruction, cross and key pass fields from the database. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`). Not validated on real matches |
| Strategy | Penalty-responsibility skill (v1.0.0) | Implemented, unit-tested | The usual penalty taker is missing and this starter is next in line (official list, inferred list or taker history). Adds penalty goals to his open-play rate for goalscorer and shots on target. Priors are illustrative, not validated on real matches. On by default. The engine fills the set-piece and lineup fields from stored match events and lineups. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`) |
| Strategy | Set-piece responsibility skill (v1.0.0) | Implemented, unit-tested | Corner and free-kick stand-in when the usual taker is not starting. The engine fills the set-piece and lineup fields from stored match events and lineups. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`). Priors not validated on real matches |
| Strategy | Substitution or tactical change skill (v1.0.0, in play) | Implemented, unit-tested | Off by default and never run by the engine or the backtest (they decide before kickoff and have no in-play price gate). Without a live feed it would always abstain. Hard latency gates (feed delay under 10 s, live state, event and in-play prices no older than 10 s, change at most 120 s old). Priors are illustrative, not validated on real matches |
| Strategy | Market-lag skill (v1.0.1) | Implemented, unit-tested | Flags a bookmaker whose price stayed unchanged for more than 3 minutes after the official lineup while other bookmakers (same, known settlement rules) dropped by more than 3%. Estimate is the margin-free consensus of the bookmakers that moved. The engine fills the lineup news time and the price history (`oddsSnapshots`) from the database. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`) |
| Strategy | Odds comparison skill (v1.0.1) | Implemented, unit-tested | Compares fresh, open, pre-match prices for the same bet (market, line, selection, settlement rules) across bookmakers in `oddsSnapshots`, reports the best price and a consensus fair probability. On by default. The engine fills `oddsSnapshots` from the stored DEMO prices of the two fictional bookmakers. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`). Real feeds do not fill it yet |
| Strategy | Opponent-weakness skill (v1.1.0) | Implemented, unit-tested | Zone matchup multiplier on the player's per-90 rates (blended with role-group priors), estimates only for markets where the opponent is clearly weak. Thresholds are starting values, not validated on real matches. The engine derives `opponent.zoneWeakness` and `zoneUsage` from stored shot events with a pitch zone. The DEMO seed has a fictional scenario where it fires and the engine makes a tip from it (`tests/api/test_demo_seed_skills.py`). The synthetic backtest fills the same fields point in time and has DEMO cases where it fires and abstains (`tests/evaluation/test_backtest_strategy_inputs.py`) |
| Strategy | Designed-only skills | None | All 11 skills from the brief are implemented. Each is specified in `docs/STRATEGY_SKILLS.md` |
| Strategy | Optional input fields for the designed skills | Implemented, integration-tested | Formation, lineup, availability, set-piece takers, zone weakness and usage, role instructions, minutes history, odds snapshots, live state. The engine fills all but live state from the database, point in time (`services/strategy_inputs.py`); a field with no data stays empty and the skill abstains. The backtest builds the same fields with the same rules from its point-in-time view (`evaluation/inputs.py`), checked against the engine's builders on the same data, and every field is covered by the leakage checks. Live state is never filled |
| Model | Probability model | Implemented (baseline), unit-tested | Transparent Poisson baseline, no learned model, not calibrated on real data |
| API | 20 routes under `/v1` (FastAPI) | Implemented, integration-tested | Run against a real embedded PostgreSQL, never SQLite. List in `docs/ARCHITECTURE.md` section 6 |
| API | Recommendation engine and DEMO seed | Implemented, integration-tested, mocked | Runs the real skills, confidence and opportunity evaluation on fictional lineups and prices. Keeps one estimate per bet across skills (the most specific skill's, see "Combining skills" in `docs/STRATEGY_SKILLS.md`), lists every skill that estimated the bet on the tip with evidence labelled per skill and version and features merged once by key, and one cap of 2 tips per player across skills; a signal without an estimate is stored as INSUFFICIENT_DATA. Stores every run, including abstains for role-changed players. The seed has one fictional scenario per pre-match skill (each skill is the main strategy of at least one tip and abstains at least once); the in-play skill never runs. Seed is idempotent |
| API | ACCEPT BET and DON'T BET (paper) | Implemented, integration-tested | Intent stored and committed before the adapter call, idempotency key, NEEDS_REAPPROVAL, BLOCKED, SUBMISSION_UNKNOWN, STOP BETTING, LIVE refused, limits re-checked under a per-user lock. Concurrency tests included |
| API | Paper adapter and paper settlement | Implemented, mocked | The only adapter. Simulated bookmaker, fictional results |
| API | Reconciliation of SUBMISSION_UNKNOWN | Implemented (service and scheduled job), integration-tested; never deployed | `reconcile_intent` and `reconcile_unresolved` send status queries only, under the same per-user lock as ACCEPT BET. Lambda entry point `betai.services.reconcile_job.handler` wraps every adapter status-only (submit raises), logs counts only, is idempotent and safe under concurrent runs. Terraform creates the Lambda and an EventBridge Scheduler schedule (every 5 minutes) that is DISABLED by default (`reconcile_schedule_enabled`). NOT_FOUND is trusted only from an adapter that declares it definitive; the paper adapter does not (its memory is per process), so a stuck paper intent stays SUBMISSION_UNKNOWN and blocked until resolved by hand. A late acceptance after a final "no bet" is escalated (audit, error log, notification) and blocks the tip. Unclear intents rotate to the back of the queue. No Lambda async retries. Stuck bet alert: every run logs a `stuck bet check` line with `unknownIntents` (all intents still SUBMISSION_UNKNOWN) and `oldestUnknownMinutes` (age of the oldest, from `created_at`), counts only; Terraform metric filters turn them into the custom metrics `UnknownIntents` and `OldestUnknownIntentMinutes` (namespace `bet-ai/<stage>/reconcile`) and the alarm `bet-ai-<stage>-stuck-bet` fires to the alarm topic when a bet stays unclear for more than 30 minutes (`stuck_bet_alarm_minutes`). Unit and Terraform tested; never deployed |
| API | Execution queue handoff (API to SQS to execution Lambda) | Designed | Queue and Lambda exist in Terraform. The backend places paper bets in process and never sends to the queue. The execution worker refuses every message |
| API | Settings, reset, STOP BETTING | Implemented, integration-tested | LIVE cannot be switched on |
| API | Audit log, immutability triggers | Implemented, integration-tested | Database triggers on audit and snapshot tables |
| API | Dev auth (single local user) | Implemented, integration-tested | Refused unless `STAGE=local` |
| API | Cognito JWT verification | Implemented, unit-tested, pending credentials | RS256 signatures from a local test key. Never run against a real user pool or the real JWKS endpoint |
| API | Hardening (headers, 64 KB body limit, rate limit, CORS, log redaction) | Implemented, integration-tested | Rate limit is in memory per Lambda instance (each warm instance counts on its own). ACCEPT BET has a per-user limit (5 per minute per signed-in user, `betai.api.limits`) on top of the per-address limit (10 per minute); DON'T BET has its own per-user bucket (30 per minute). The limit is checked after body validation, so a malformed request (400) never uses up a click. A refused click answers 429 `RATE_LIMITED` with `Retry-After` and creates no bet intent and no audit event; the global per-address 429 also carries `Retry-After`. The API Gateway CORS config exposes `Retry-After` and `x-settings-warnings` (Terraform, offline-tested, not deployed) |
| API | PostgreSQL schema and Alembic migrations (35 tables) | Implemented, integration-tested | Real embedded PostgreSQL 16. Never run against Aurora |
| API | Aurora IAM database authentication | Implemented, unit-tested with a fake token | Never run against Aurora |
| API | Lambda package (`scripts/build_lambda.py`) | Implemented | arm64 wheels, about 35 MB zipped. The zip was not run in AWS or on Linux |
| API | Migrations on AWS | Designed | Direct invoke `{"betaiAction": "migrate"}` exists and only its refusals are unit-tested. Not run against Aurora |
| Data | Provider clients (Sportmonks, The Odds API) | Implemented, unit-tested, mocked, pending credentials | Written from the providers' documentation, tested against recorded responses. Live contract tests exist and are skipped without keys |
| Data | Ingestion cycle (fixtures, lineups, stats, odds) | Implemented, integration-tested, mocked, pending credentials | `betai.ingestion`. Immutable odds snapshots, dead letters, feed health. Never run against a real provider. Not wired into Terraform (the worker is a placeholder, schedules are disabled) |
| Data | Real football data and odds in the app | Blocked | Needs paid provider approval and keys. The app shows DEMO data only |
| Model | Backtests and leakage checks | Implemented, unit-tested, mocked | `betai.evaluation` runs on a synthetic dataset only. All 10 pre-match skills run in it with the optional inputs filled point in time; the report lists sample sizes per skill. Both sides of a two-way market from one skill are scored as one event, and odds-comparison (whose estimate is the market consensus) is left out of the market baseline comparison. The synthetic league plants each scenario on purpose, so its numbers prove nothing about real profit. Real backtests need licensed historical data |
| Bookmaker | Real bookmaker adapters | Designed, blocked | Needs real-money approval and account eligibility (Stage 7) |
| Bookmaker | Cloudbet adapter (`betai.adapters.cloudbet`) | Implemented, LOCKED, unit-tested with mocked HTTP, never run against Cloudbet | Typed client for Feed v2, Account v1 and Trading v4, rate limit 2 per second, deterministic UUID referenceId, no blind retry, key redacted. Not enabled: LIVE_DISABLED unchanged, no registry returns it for submit, `submit` refuses unless armed. Everything is UNVERIFIED or PENDING_CREDENTIALS. See `docs/BOOKMAKER_CLOUDBET.md` |
| Bookmaker | Cloudbet read access (odds, balance, history, status) | Implemented, mocked, optional | Registered for reads only. Accounts page shows a "Cloudbet (read only)" row: PENDING_CREDENTIALS without `CLOUDBET_API_KEY`. In AWS the API role cannot read the bookmaker secret, so the row stays pending there |
| Bookmaker | Cloudbet market mapping | Implemented, partial | Only `soccer.anytime_goalscorer` (YES) has a documented key, and its player outcome format is UNVERIFIED. All other player markets are unsupported |
| Bookmaker | Cloudbet selection resolver (`betai.adapters.cloudbet_resolver`) | Implemented, LOCKED, unit-tested with mocked HTTP, not wired in | Maps fixture, player and anytime goalscorer market to a Cloudbet event id, `marketUrl` and current price from Feed v2 reads. Explicit unresolved result on any inexact match, stale data or missing price. Needs an owner-verified player matcher (outcome format UNVERIFIED). No production module imports it. See `docs/BOOKMAKER_CLOUDBET.md` section 8 |
| Bookmaker | Per-provider kill switch and first-trial caps (`betai.core.provider_guard`) | Implemented, integration-tested, inert | The execution service refuses any non-paper adapter unless its kill switch is `off` and the stake, daily worst-case loss and currency fit the caps from `BETAI_PROVIDER_<KEY>_*` settings. Fails closed (killed, zero caps) when unset. Runs in addition to LIVE_DISABLED, which is unchanged, so it has no effect on real money today. Paper is not affected. See `docs/BOOKMAKER_CLOUDBET.md` section 6a |
| Bookmaker | Cloudbet live contract tests | Written, never run, blocked | Read-only tests (`test_cloudbet_live.py`, `pytest -m live`) are skipped without `CLOUDBET_API_KEY`. PLAY_EUR placement tests (`test_cloudbet_play_placement.py`: accepted bet, below minimum stake, duplicate referenceId, forced timeout then status query) are skipped unless `CLOUDBET_API_KEY` is set, `CLOUDBET_PLAY_PLACEMENT=1` and the run selects `-m live`; they arm the adapter inside the test only, refuse any currency except `PLAY_EUR` before any call and use the feed's minimum stake. An offline test (`test_cloudbet_play_guard.py`) proves that refusal. How to run them: `docs/BOOKMAKER_CLOUDBET.md` section 6, step 6. The core currency code accepts `PLAY_EUR` (play-money codes `PLAY_` plus three letters) for bookmaker money and bet intents; the paper practice wallet currency in settings still refuses `PLAY_` codes |
| Notifications | In-app notifications | Implemented | Email, push and chat channels are designed only |

### Web (`apps/web`)

| Area | Feature | Status | Notes |
|---|---|---|---|
| Web | Runs on the Python API with generated OpenAPI types | Implemented, unit-tested | `npm run check:api` fails on stale types. App constants come from `GET /v1/meta` |
| Web | App shell, responsive navigation | Implemented, unit-tested | Bottom bar on phones, rail and sidebar larger |
| Web | Overview, Picks, My bets, Accounts, Performance, Live, Health, Help pages | Implemented | Run against the DEMO API. Several have component tests, not all |
| Web | Accept sheet and decline flow | Implemented, unit-tested | Component tests |
| Web | New version pop-up (`apps/web/src/app/update`) | Implemented, unit-tested, e2e-tested (mocked `version.json`) | Each build writes `version.json` with its build id (a hash of the built files, so commits that do not change the web app keep the id) and puts the same id in `index.html`. An open, visible tab checks it every 5 minutes and when it becomes visible again; a different id shows "A new version is ready" with Update now (reloads) and Later (hidden for that version until a newer one or the next full load). Waits while any modal (ACCEPT BET sheet, confirmations) is open; while a change is being saved or a DON'T BET can still be undone, Update now waits. While a skip can be undone it also shrinks to one line and, on phones, moves to the top when at the bottom it would cover a button of the skipped row (Undo, reason chips, Send now). e2e sweeps the row through the window at 320 to 480 px: nothing is covered from 360 px up; at 320 x 568 with the sticky decide bar a tall row can reach both ends at some scroll positions, and the card then covers the fewer buttons. Toasts stack above it. Off in development unless `VITE_UPDATE_CHECK=on`. `deploy.yml` uploads `index.html` and `version.json` with `Cache-Control: no-cache` and keeps old hashed assets. **Never seen against a real CloudFront deploy** |
| Web | Settings orchard | Implemented, unit-tested | Tree, search and editors tested |
| Web | Help: "How betting edge works" (`apps/web/src/lib/edgeTopics.ts`) | Implemented, unit-tested | Ten plain-word topics from `docs/EDGE_RESEARCH.md`: price versus chance, removing the margin, expected value, closing line value, luck (about 2,500 bets at a 4% edge), fractional Kelly, singles only, no in-play bets, account limits, never accounts in other people's names. No brand names. New glossary words: Fair chance (InfoTip on the pick card), Luck (variance) (InfoTip on Results), Kelly (bet sizing), Single bet. `/help#edge` opens at the section |
| Web | Safer gambling note (`ResponsibleGamblingNote`) | Implemented, unit-tested | 18+, "set a loss limit before you start and stop when you hit it" and support contacts (UK GamCare, US 1-800-GAMBLER, from the research report) in one constants file, `apps/web/src/lib/responsibleGambling.ts`. **The owner should confirm the contacts are right for their country.** Shown in the ACCEPT BET confirm step, when a bet is blocked by a loss limit (`DAILY_LOSS`, `PROVIDER_DAILY_LOSS_CAP`), in the Home footer and in Help, Staying safe. No change to execution |
| Web | Dimensional drawings and motion films of every main screen (`docs/design/dimensional/`) | Implemented | Measured from the running app at 390, 834 and 1440 px with `tools/measure.mjs`, rebuilt by script. They are the reference for UI layout and spacing. Films are rendered headless (Playwright frames, ffmpeg) |
| Web | Liquid-glass renderer with fallbacks | Implemented, unit-tested | Displacement math tested. Visual quality checked by eye only |
| Web | Cognito sign-in in the browser (`apps/web/src/auth`) | Implemented, unit-tested, mocked | Hosted UI, authorization code flow with PKCE, public client. Reads `/config.json` (written by Terraform) or `VITE_*`. Access token in memory, refresh token in `sessionStorage`, one refresh and retry on a 401. Local dev mode has no sign-in. **Never verified against a real user pool** |
| Web | Sign-in browser tests (`apps/web/e2e/auth.spec.ts`) | Implemented, mocked | Playwright with a fake `/config.json` and a fake Cognito answered by `page.route`. No real AWS |
| Web | Playwright responsive suite (`apps/web/e2e`) | Designed | See `docs/TEST_PLAN.md` section 5. Runs non-blocking in `web-ci.yml` once the folder exists |
| Web | Accessibility audit (WCAG 2.2 AA) | Designed | No automated rules engine yet (roadmap decision 7) |

### Infrastructure (`terraform/`)

| Area | Feature | Status | Notes |
|---|---|---|---|
| Infra | Modules: network, database, auth, web, execution, api, ingestion, monitoring | Implemented, integration-tested, mocked | `terraform fmt`, `validate` and `terraform test` with a mocked AWS provider. Checks configuration, not real AWS behaviour |
| Infra | Stage roots dev, test, prod and the state bootstrap | Implemented, integration-tested, mocked | Never applied |
| Infra | Execution isolation (only the execution role reads bookmaker secrets) | Implemented, integration-tested, mocked | Asserted on the planned policies |
| Infra | Execution queue with DLQ and `maxReceiveCount` 1 | Implemented, integration-tested, mocked | Plus DLQ alarm |
| Infra | Budgets and alarms | Implemented, integration-tested, mocked | 50, 80, 100 percent alerts |
| Infra | Deployment to AWS | Blocked | No valid credentials, spend and deploy approval pending |
| Infra | WAF | Designed | Planned before LIVE mode |

### CI and tooling

| Area | Feature | Status | Notes |
|---|---|---|---|
| CI | Backend CI (ruff, mypy on core, pytest, OpenAPI drift) | Implemented | `backend-ci.yml`. Lints clean with actionlint. Needs a first run on GitHub to confirm |
| CI | Web CI (type drift, typecheck, vitest, build) | Implemented | `web-ci.yml`, plus a non-blocking Playwright job. `@types/node` (major 22, matching `.nvmrc`) is a declared dev dependency of `apps/web`, so typecheck and build also pass locally. Only `vite.config.ts` and `src/lib/audit.test.ts` reference the Node types; app code stays browser only |
| CI | Terraform CI (fmt, validate, test, optional tflint) | Implemented | `terraform-ci.yml` |
| CI | Deploy pipeline (plan on pull request, apply from main) | Implemented, pending credentials | `deploy.yml`, GitHub OIDC, never run. Setup in `docs/CICD.md` |
| MCP | Project MCP servers | Designed | `docs/MCP_INTEGRATIONS.md`, `docs/DECISIONS/0015`. None built |
| Docs | Product, architecture, data model, security, tests, runbooks, ADRs | Implemented | Index in `docs/INDEX.md` |

## Deliberate non-goals

Things bet-ai will not do, on purpose. Background in `docs/EDGE_RESEARCH.md`.

| Non-goal | Why |
|---|---|
| Horse racing | Pool takes of 15% to 25% and edges that mostly reduce losses; the app is built for football player markets and role changes |
| Matched betting | Depends on bookmaker promotions that run out and get accounts restricted, and more than half of participants in one study had lost money at some point; it is not an analysis problem |
| In-play latency betting | Streams run 5 to 8 seconds behind and bookmakers delay acceptance and suspend markets to cover it; the app decides before kick-off only |
| Courtsiding | Acting on live venue information before feeds update breaks bookmaker terms and is prohibited in many venues and jurisdictions |
| Multiple accounts or accounts in other people's names | Breaks bookmaker terms and can end with balances confiscated; the app has no feature for it |
| Accumulators and same-game multiples | The margin multiplies with every leg, so they work against an edge; the app recommends singles only |

## Pending decisions and credentials

See `docs/ROADMAP.md` section 4 for the full list: paid football data and odds providers, AWS spend and credentials, real-money enablement, bookmaker eligibility, Polymarket terms, and an accessibility rules engine.

## Known gaps worth knowing

- No claim about real-world profitability can be made. There is no real data and no backtest on real data.
- Cognito, Aurora, Lambda, API Gateway, CloudFront, SQS and the provider APIs are unproven until the first deploy and the first real call.
- The DEMO world rebuilds when its tips expire (about 30 minutes), so a long-open browser tab can show expired tips.
- The scheduled reconciliation job for SUBMISSION_UNKNOWN is built but its schedule is DISABLED by default and has never run on AWS. Each run logs the `UnknownIntents` count and the age of the oldest unclear bet, and the `bet-ai-<stage>-stuck-bet` alarm fires when one stays unclear for more than 30 minutes; it only works while the schedule is enabled (no run means no data; missing data keeps the alarm's last state, so a failed or late run never clears it), and the metric path (Lambda JSON log fields read by a metric filter) has not been seen working on AWS yet. The Lambda errors alarm still fires when an intent cannot be checked.
