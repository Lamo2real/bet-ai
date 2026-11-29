# Test Plan

Status: **designed** (Stage 0). Suites are created as each stage lands; the "Status" columns say what exists today. Last updated 2026-11-29.

Principle: a feature is not done until its acceptance criteria (`docs/PRD.md`, AC-x) are covered by automated tests that pass, and mocked behaviour is reported as mocked.

## 1. Test pyramid

```mermaid
flowchart TB
  E2E["Playwright e2e + responsive suite<br/>apps/web/e2e<br/>few, slow, full stack"]
  COMP["Web component tests<br/>apps/web (vitest + jsdom + Testing Library)"]
  INT["API integration tests<br/>apps/api (vitest + fastify.inject on PGlite)"]
  CDK["CDK assertion tests<br/>infra (vitest + aws-cdk-lib/assertions)"]
  UNIT["Core unit tests<br/>packages/core (vitest)<br/>many, fast, pure"]
  E2E --> COMP --> INT --> UNIT
  CDK --> UNIT
```

| Layer | Tooling (already installed) | Location | Target count and speed |
| --- | --- | --- | --- |
| Core unit | vitest | `packages/core/src/**/*.test.ts` | hundreds, under 5 s |
| API integration | vitest, `fastify.inject`, PGlite in memory | `apps/api/src/**/*.test.ts`, `apps/api/test/` | tens, under 30 s |
| Web component | vitest, jsdom, `@testing-library/react`, `user-event`, `jest-dom` | `apps/web/src/**/*.test.tsx` | tens, under 30 s |
| E2E and responsive | `@playwright/test` (Chromium, plus WebKit and Firefox for glass fallback checks) | `apps/web/e2e/` | about 10 flows x 33 viewport projects (21 required widths plus 12 landscape, zoom, text-scale and intermediate), minutes |
| Infrastructure | vitest, `aws-cdk-lib/assertions` | `infra/test/` | tens, under 60 s |

No new dependencies are needed. Automated accessibility rules engines (for example axe-core) are **not installed**; adding one needs approval. Until then, accessibility is checked with Playwright role queries, focus checks, contrast calculation in a small helper, and a manual screen reader pass.

## 2. Core unit tests (`packages/core`)

| Area | What is tested | Example cases |
| --- | --- | --- |
| Schemas | Every zod schema accepts valid and rejects invalid shapes | `DecimalOdds` rejects "1.00" and "abc"; `Probability` rejects "1.01"; `CurrencyCode` accepts "USDT" |
| Odds math (decimal.js) | implied probability, EV, margin-adjusted probability, potential return | `p=0.28, O=5.00` gives EV "0.4000"; implied of "5.00" is "0.2000"; margin-adjusted only when all selections are priced; no float drift (0.1 + 0.2 cases) |
| Confidence | weighted sum of ten factors, weights sum to 1, range 1 to 100, `INSUFFICIENT_DATA` when critical inputs missing | missing lineup returns INSUFFICIENT_DATA, not a low score |
| Risk checks | max stake, max exposure, daily loss, bets per day, odds tolerance, recommendation age, global stop | each limit at, just below and just above its threshold |
| Stake sizing | FIXED, PERCENT_OF_BANKROLL, FRACTIONAL_KELLY, caps | Kelly with negative EV gives 0; never exceeds `maxStakePerBet` |
| State machine (`stateMachine.ts`) | every legal transition allowed, every illegal one throws | table-driven over all 11 x 11 state pairs; `SUBMISSION_UNKNOWN` cannot go to `SUBMISSION_PENDING` |
| Strategies (`packages/core/src/strategies`) | trigger, abstain, evidence, no I/O | defender-to-attacker fires for CB at ST with CONFIRMED lineup; abstains on UNCERTAIN role or stale data; correlated features counted once |
| Approval terms hash | canonical terms hashing is stable and sensitive | changing line "0.5" to "1.5" changes the hash; key order does not |

Coverage target for `packages/core`: 90% lines, 100% of state machine transitions and risk checks.

## 3. API integration tests (`apps/api`)

Each test builds the Fastify app with an in-memory PGlite database, runs migrations, seeds DEMO data, and calls routes with `app.inject()`. No network.

| Area | Cases |
| --- | --- |
| Auth | 401 without token; dev auth works only with `AUTH_MODE=dev`; app refuses to start with dev auth when `NODE_ENV=production` |
| Contract | every response validates against the core schema (`Recommendation`, `Overview`, `BetIntent`, `ApiError`) |
| Recommendations | list filters (`RecommendationFilter`), 404 for unknown id, DEMO records have `dataSource: "DEMO"` |
| ACCEPT BET (AC-50 to AC-65) | happy path to `BOOKMAKER_ACCEPTED` via paper adapter; same idempotency key twice returns same intent; parallel double submit creates one intent; expired pick `BLOCKED`; odds moved beyond tolerance `NEEDS_REAPPROVAL` with nothing submitted; global stop `BLOCKED`; each limit `BLOCKED`; paper adapter "unknown" response gives `SUBMISSION_UNKNOWN` and blocks resubmission until reconciled |
| DON'T BET (AC-70 to AC-77) | reject with and without reason; snapshot unchanged; no intent row; P&L excludes rejected |
| Settings | PATCH deep merge then full validation; invalid patch returns 400 and saves nothing; reset per section restores defaults |
| Global stop | `POST /v1/stop` toggles; queued paper submission processed while stopped ends in `FAILED` |
| Notifications | created for each trigger; body contains no secrets (regex check) |
| Rate limit | `/accept` returns 429 above the limit |
| Logging | redaction: authorization header and `*.apiKey` never appear in captured log output |

## 4. Web component tests (`apps/web`)

| Component | Cases |
| --- | --- |
| Recommendation card | collapsed shows all "C" fields from PRD section 6.4; expand and collapse with keyboard; probability vs confidence labels distinct; risks always visible; DEMO chip present |
| Decision buttons | ACCEPT BET and DON'T BET have accessible names, icons, size class; disabled with visible reason when STOP is on; double click sends one request |
| Accept outcomes | `SUBMITTED` shows "PAPER BET PLACED" only for `BOOKMAKER_ACCEPTED`; `NEEDS_REAPPROVAL` dialog shows old and new price; `BLOCKED` shows reason; result announced in a live region |
| Reject flow | optional reason chips, undo toast |
| Settings orchard | breadcrumb, search finds leaf by synonym, Fruit updates live, reset branch confirmation, undo toast, dangerous change confirmation |
| Background | rejects files over 10 MB and wrong types; stores in IndexedDB mock; never calls fetch |
| Navigation | below 768 px renders bottom navbar with Home, Picks, Bets, Live, More; More sheet traps focus and closes with Escape |
| States | loading skeleton, empty, error with Retry, disabled for every page |
| Glass | `glass=OFF` renders solid panels; `prefers-reduced-transparency` forces Lite |

## 5. Playwright e2e and responsive suite (`apps/web/e2e`)

### 5.1 Flows

1. First run onboarding "How it works in 4 steps", skip and finish.
2. Inbox: open card, expand evidence, ACCEPT BET (paper) to PAPER BET PLACED, see it in Bets and Overview.
3. ACCEPT BET with odds moved (seeded scenario) to re-approval dialog.
4. DON'T BET with and without reason, undo.
5. STOP BETTING from the navbar or More menu, buttons disabled, banner on all pages, turn off with confirmation.
6. Settings: navigate orchard to Limits > Per bet, change value, Fruit updates, undo; search "stop".
7. Custom background upload, dim slider, glass Full, Lite, Off.
8. Bet History: table on desktop, cards on phone, open a bet timeline.
9. Error state: API stopped returns friendly error with Retry.
10. Keyboard only: complete flow 2 without a mouse.

### 5.2 Viewport projects (exact list from brief section 8)

| Group | Widths (px) | Height used |
| --- | --- | --- |
| Phones portrait | 320, 360, 375, 390, 414, 430, 480 | 568, 740, 812, 844, 896, 932, 854 |
| Tablets portrait | 600, 768, 820, 834, 1024, 1180 | 960, 1024, 1180, 1194, 1366, 820 |
| Laptops and desktops | 1280, 1366, 1440, 1536, 1728, 1920, 2560, 3840 | 800, 768, 900, 864, 1117, 1080, 1440, 2160 |
| Phone landscape | 568 x 320, 812 x 375, 932 x 430 | |
| Tablet landscape | 1024 x 768, 1180 x 820 | |
| 200% zoom | 1280 x 800 window at 200% (emulated as a 640 x 400 CSS viewport with `deviceScaleFactor: 2`) and 1920 x 1080 at 200% (960 x 540) | |
| Text scale 130% | 375 x 812 and 1440 x 900 with `appearance.textScale = 130` | |
| Intermediate | 700, 900, 1100 (between breakpoints) | 900 |

### 5.3 Checks at every viewport

| Check | How |
| --- | --- |
| No horizontal scroll | `document.documentElement.scrollWidth <= window.innerWidth` on every page |
| No clipped text | for text elements, `scrollWidth <= clientWidth` unless the element is an intentional ellipsis with a full-text tooltip |
| No overlap | bounding boxes of navbar, sticky decision bar and main buttons do not intersect |
| Navigation reachable | phones: bottom navbar visible with 5 tabs; tablets: rail; desktop: sidebar; all 8 pages reachable |
| Decision buttons | ACCEPT BET and DON'T BET visible without horizontal scroll, at least 44 x 44, not covered |
| Touch targets | all buttons and links at least 24 x 24 |
| Tables | Bet History renders cards below 768 px |
| Charts | labels do not overlap; table alternative present |
| States | loading, empty, error, disabled and confirmation states screenshot once per viewport group |
| Focus | focused element not hidden behind navbar or sticky bars |
| Screenshot | full-page PNG saved to `apps/web/e2e/.artifacts/<project>/<page>.png` |

### 5.4 Responsive report

After a run, a script writes `docs/reports/responsive/YYYY-MM-DD.md` with columns: viewport, browser, page, pass or fail, issue, fix. The latest report is linked from `docs/STATUS.md`.

## 6. CDK assertion tests (`infra/test`)

| Assertion | Why |
| --- | --- |
| RDS is not publicly accessible, storage encrypted with the project KMS key, in private subnets | Security |
| Only the exec Lambda role has `secretsmanager:GetSecretValue` on bookmaker secrets | Least privilege |
| API Lambda has `AUTH_MODE=cognito` and `NODE_ENV=production` | Prevent dev auth in AWS |
| API Gateway routes (except `/v1/health`) use the Cognito JWT authorizer | Auth |
| SQS queues have a DLQ and KMS encryption | Reliability, security |
| S3 buckets block public access, enforce TLS, CloudFront uses OAC | Security |
| AWS Budget with notifications exists | Cost |
| Alarms exist for 5xx, DLQ depth, unknown submissions | Operations |
| Stage names produce separate resources and secrets | Environment separation |
| Snapshot test of the synthesized template (reviewed on change) | Drift detection |

## 7. Model evaluation and backtest plan

### 7.1 Metrics

Brier score, log loss, reliability curve (10 buckets), predicted vs actual frequency, ROI and yield with bootstrap 95% intervals, closing-line value where valid closing odds exist, all sliced by market, competition, bookmaker, strategy, confidence band and period. Always report n.

### 7.2 Baselines

1. Market baseline: margin-adjusted market probability (or raw implied where incomplete).
2. Naive player baseline: player's historical rate for the market in the usual role.
3. The model must beat both on Brier score out of sample before any claim of edge.

### 7.3 Leakage checks (automated)

| Check | Rule |
| --- | --- |
| Time-aware splits | train, validation and test split by kick-off date, never random; test period strictly after validation |
| Point-in-time features | every feature row has `asOfUtc` before the decision time; a test fails if any input record has `observedAtUtc` after `decisionTimeUtc` |
| No post-match data | features built only from tables with pre-match timestamps; post-match stats tables are excluded by an allowlist |
| Odds snapshots | backtests use the snapshot available at decision time, not closing odds (closing odds only for CLV) |
| Lineups | confirmed lineup used only if its capture time is before the decision time |
| Survivorship | include postponed, cancelled and voided markets; include picks the user rejected |
| Immutable versions | model version, feature version and prediction snapshot stored and never updated |
| Shuffle test | shuffling labels must drop performance to baseline; if not, leakage is suspected |

### 7.4 Backtest procedure

1. Load licensed historical data and odds snapshots (Stage 2 approval needed).
2. Reconstruct the information set at each decision time.
3. Run strategy skills and model.
4. Generate historical picks, simulate decisions (accept all above thresholds) and settlement.
5. Produce `docs/reports/backtests/<date>-<strategy>.md` with metrics, sample sizes, intervals and limitations.
6. Run live paper trading for at least 4 weeks or 100 settled picks (whichever is later) before Stage 7.

No report may claim profitability from a small sample. Below the sample threshold the UI says "Too early to tell".

## 8. Acceptance criteria per stage

| Stage | Test exit criteria |
| --- | --- |
| 0 Design | Docs reviewed; no tests required |
| 1 Foundation | Core schema and math unit tests pass; API health, auth and settings integration tests pass; dashboard shell renders at all 33 viewport projects without horizontal scroll; CDK synth and assertion tests pass |
| 2 Ingestion | Adapter contract tests with recorded fixtures (licensed data only); freshness and dedupe tests; feed health visible |
| 3 First strategy | Defender-to-attacker unit tests for trigger and abstain cases; historical case tests |
| 4 Engine | EV, confidence and ranking tests; immutability tests for prediction snapshots |
| 5 Inbox | Full paper ACCEPT and DON'T BET e2e flows pass at every viewport project; notifications tests |
| 6 Backtest | Leakage checks pass; backtest report generated; calibration report |
| 7 Live adapter | Sandbox or PLAY_EUR submission tests; timeout produces `SUBMISSION_UNKNOWN` and reconciliation resolves it; duplicate protection under concurrency; global stop blocks queued messages; restore drill done |
| 8 Expansion | Each new adapter and skill has its own contract tests and measured performance |

## 9. How to run each suite

All commands from the repo root.

| Suite | Command |
| --- | --- |
| Everything (builds core first) | `npm test` |
| Typecheck all workspaces | `npm run typecheck` |
| Core unit | `npm run test -w @bet-ai/core` |
| API integration | `npm run test -w @bet-ai/api` |
| Web components | `npm run test -w @bet-ai/web` |
| E2E and responsive | `npm run test:e2e` (starts API and web via Playwright `webServer`; first time run `npx playwright install chromium` with approval) |
| One viewport project | `npm run test:e2e -- --project=phone-375` |
| CDK assertions | `npm run test -w @bet-ai/infra` |
| CDK synth | `npm run synth` |

## 10. Current status (2026-11-29)

| Suite | Status |
| --- | --- |
| Core unit | being implemented in Stage 1 |
| API integration | being implemented in Stage 1 |
| Web component | being implemented in Stage 1 |
| E2E responsive | designed; config in `apps/web/e2e` pending |
| CDK assertions | being implemented in Stage 1 |
| Model evaluation and backtests | designed; blocked on licensed historical data (Stage 2 approval) |
