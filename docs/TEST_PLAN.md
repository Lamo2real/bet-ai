# Test Plan

Status: backend, Terraform, web and Playwright e2e and responsive suites **implemented** for Stage 1 (stack: ADR 0013). The AWS `dev` stage has been applied (2026-12-15) and is smoke tested after every deploy; nothing has been verified against a real provider, and the Cognito sign-in and bet paths are not tested on AWS. Last updated 2026-12-16.

Principle: a feature is not done until its acceptance criteria (`docs/PRD.md`, AC-x) are covered by automated tests that pass, and mocked behaviour is reported as mocked.

## 1. Test pyramid

```mermaid
flowchart TB
  E2E["Playwright e2e + responsive suite<br/>apps/web/e2e<br/>few, slow, full stack"]
  COMP["Web component tests<br/>apps/web (vitest + jsdom + Testing Library)"]
  INT["API and DB tests<br/>backend/tests/api, tests/db (pytest on a real local PostgreSQL)"]
  TF["Terraform tests<br/>terraform/**/tests (terraform test, mocked AWS provider)"]
  UNIT["Core unit and parity tests<br/>backend/tests/core, tests/parity (pytest)<br/>many, fast, pure"]
  E2E --> COMP --> INT --> UNIT
  TF --> UNIT
```

| Layer | Tooling | Location | Count and speed |
| --- | --- | --- | --- |
| Core unit and parity | pytest | `backend/tests/core`, `backend/tests/parity` (golden fixtures generated from the original TypeScript draft) | pure, seconds |
| DB | pytest, embedded PostgreSQL, Alembic migrations | `backend/tests/db` | real database, constraints, triggers, decimals |
| API integration | pytest, FastAPI test client, a migrated and seeded template database cloned per test | `backend/tests/api` | real commits, no network |
| Providers, ingestion, evaluation | pytest, recorded fixtures, no network | `backend/tests/providers`, `backend/tests/ingestion`, `backend/tests/evaluation` | fixtures only |
| Web component | vitest, jsdom, `@testing-library/react`, `user-event`, `jest-dom` | `apps/web/src/**/*.test.ts(x)` | 451 tests in 53 files (2026-12-16), about 2 minutes |
| E2E and responsive | `@playwright/test` (Chromium, plus WebKit and Firefox for glass fallback checks) | `apps/web/e2e/` | about 10 flows x 33 viewport projects (21 required widths plus 12 landscape, zoom, text-scale and intermediate), minutes |
| Infrastructure | `terraform fmt`, `validate`, `terraform test` with a mocked AWS provider, optional tflint and checkov | `terraform/modules/*/tests`, `terraform/envs/*/tests`, `terraform/bootstrap/tests` (`*.tftest.hcl`) | 13 test files, no credentials |
| CI gate before apply | `deploy.yml` calls `backend-ci.yml`, `web-ci.yml` (without Playwright) and `terraform-ci.yml`; the apply job needs all three | `.github/workflows/deploy.yml` | every push to `main` (since 2026-12-16), about 10 minutes |
| Destroy guard | `terraform show -json tfplan` and `jq` in the plan job: fails when a database, KMS key, user pool, bucket, queue or secret would be deleted or replaced | `.github/workflows/deploy.yml` (plan job) | every plan, seconds |
| Post-deploy smoke test | `curl` on `<api_url>/v1/health`, must answer 200 (retries for an Aurora wake-up) | `.github/workflows/deploy.yml` (smoke job) | after every apply, real AWS dev |

The whole backend collects 3,201 pytest tests (2026-12-16) (`cd backend && python -m pytest --collect-only -q`). The full run starts a real PostgreSQL and takes several minutes (see `backend/README.md`); `tests/core` and `tests/parity` are the fast subset.

Accessibility is checked automatically by the axe-core rules engine (`@axe-core/playwright`, pinned, MPL-2.0, approved as roadmap decision 7) in `apps/web/e2e/axe.spec.ts`, see section 5.5, plus Playwright role queries, focus and keyboard checks in `a11y.spec.ts`. A manual screen reader pass is still needed and has not been done.

## 2. Core unit and parity tests (`backend/tests/core`, `backend/tests/parity`)

| Area | What is tested | Example cases |
| --- | --- | --- |
| Schemas | pydantic models in `betai.core.schemas` accept valid and reject invalid shapes; `Num` refuses floats | odds "1.00" and "abc" rejected; probability "1.01" rejected; a float input is rejected |
| Odds math (`Decimal`) | implied probability, EV, margin-adjusted probability, potential return | `p=0.28, O=5.00` gives EV "0.4000"; implied of "5.00" is "0.2000"; margin-adjusted only when all selections are priced; no float drift (0.1 + 0.2 cases) |
| No float guard | `tests/core/test_no_float.py` rejects float arithmetic in `betai.core` | a float literal in money code fails the test |
| Confidence | weighted sum of ten factors, weights sum to 1, range 1 to 100, `INSUFFICIENT_DATA` when critical inputs missing | missing lineup returns INSUFFICIENT_DATA, not a low score |
| Risk checks | max stake, max exposure, daily loss, bets per day, odds tolerance, recommendation age, global stop | each limit at, just below and just above its threshold |
| Stake sizing | FIXED, PERCENT_OF_BANKROLL, FRACTIONAL_KELLY (default quarter Kelly), caps, rounding step, unknown bankroll | Kelly with negative EV gives 0; never exceeds `maxStakePerBet` or `maxStakePercentOfBankroll` of the bankroll; `roundTo` only rounds down and less than one step gives 0; no wallet falls back to the fixed amount (`tests/core/test_stake.py`) |
| Per-bet bankroll cap at ACCEPT BET | `check_risk` with the wallet balance | `MAX_STAKE_BANKROLL` above the share, after `MAX_STAKE` (`tests/core/test_risk.py`, `tests/api/test_execution.py`) |
| State machine (`state_machine.py`) | every legal transition allowed, every illegal one raises `IllegalTransitionError` | table-driven over all state pairs; `SUBMISSION_UNKNOWN` cannot go to `SUBMISSION_PENDING` |
| Strategies (`betai/core/strategies`) | trigger, abstain, evidence, no I/O | defender-to-attacker fires for CB at ST with CONFIRMED lineup; abstains on UNCERTAIN role or stale data; correlated features counted once |
| Settings and metrics | defaults, merge, reset, safe-limit warnings, Brier, log loss, calibration | invalid patch changes nothing |
| Parity with the TypeScript draft | `tests/parity/fixtures/*.json` were generated from the original TypeScript implementation; `test_parity.py` replays them | the Python port returns the same decimal strings |

Coverage: run `uv run pytest --cov=betai --cov-report=term-missing` from `backend/`. The target for `betai.core` is 90% lines and 100% of state machine transitions and risk checks; the measured figure is not recorded in this plan. `mypy --strict` on `src/betai/core` is part of CI.

## 3. API and database tests (`backend/tests/api`, `backend/tests/db`)

Each API test clones a migrated and seeded template PostgreSQL database, builds the FastAPI app and calls routes through the test client. Every commit is real and tests never share rows. No network. Database tests (`tests/db`) cover migrations, constraints, immutability triggers and decimal round trips.

| Area | Cases |
| --- | --- |
| Auth | 401 without token; dev auth works only with `AUTH_MODE=dev` and is refused unless `STAGE=local`; Cognito access tokens verified with PyJWT against a JWKS (valid, expired, wrong issuer, wrong client, unsigned) |
| Contract | responses match the pydantic models; `backend/openapi.json` is current and deterministic (`test_the_openapi_file_is_current_and_deterministic`); the web types are generated from it (`npm run check:api`) |
| Recommendations | list filters, 404 for unknown id, DEMO records have `dataSource: "DEMO"` |
| ACCEPT BET (AC-50 to AC-65) | happy path to `BOOKMAKER_ACCEPTED` via the paper adapter; same idempotency key twice returns the same intent; parallel double submit (threads, separate sessions) creates one intent; expired pick `BLOCKED`; odds moved beyond tolerance `NEEDS_REAPPROVAL` with nothing submitted; global stop `BLOCKED`; each limit `BLOCKED`; paper adapter "unknown" response gives `SUBMISSION_UNKNOWN` and blocks resubmission until reconciled (`test_execution.py`, `test_execution_safety.py`) |
| Scheduled reconciliation | the job resolves UNKNOWN from a fake status answer (accepted, rejected, not found), leaves a still-unclear answer UNKNOWN and blocking, waits for a fresh PENDING and checks a stale one, never calls submit (status-only wrapper raises, paper adapter path spied), two concurrent runs resolve once (one status query, one bet row), one failing intent does not stop the others and fails the invocation, a NOT_FOUND that is not declared definitive (including the real default paper path) leaves the intent UNKNOWN and blocking, unclear intents rotate so newer ones are not starved, a late acceptance after a final "no bet" is escalated (conflict audit, error log, notification) and blocks the tip, logs carry counts only (`test_reconcile_job.py`); Terraform: schedule DISABLED by default, no scheduler or Lambda async retries, minimal roles (`modules/execution/tests`) |
| DON'T BET (AC-70 to AC-77) | reject with and without reason; snapshot unchanged; no intent row; P&L excludes rejected |
| Settings | PATCH deep merge then full validation; invalid patch returns 400 and saves nothing; reset restores defaults |
| Execution queue handoff (ADR 0018) | with a fake SQS client and SQS-shaped events, no network (`test_execution_queue.py`): ACCEPT BET answers SUBMISSION_PENDING and sends `{"intentId"}` only; the worker places it through the same state machine (paper adapter only); a duplicate delivery, a redelivery after a crash mid-submit and three concurrent workers submit once; unknown intent ids and malformed bodies go to the DLQ and change nothing; a message for an intent in the wrong state is ignored; extra fields (stake, odds, user, mode) are ignored; an adapter timeout becomes SUBMISSION_UNKNOWN and blocks a second bet; LIVE settings and a LIVE intent are refused before any adapter call; STOP BETTING, a message older than 2 minutes, changed market terms or a changed stake end in FAILED with nothing sent; a failed send closes the intent as FAILED; reconciliation closes a stale unclaimed intent as FAILED and a claimed one as SUBMISSION_UNKNOWN; config refuses queue mode without a queue URL. Web: the sheet shows "Sending your paper bet", reads the bet again and shows the real answer (`RecommendationCard.test.tsx`, `hooks.test.tsx`). Terraform: the API Lambda has `EXECUTION_HANDOFF=queue` and the queue URL, the worker handler is `betai.execution.lambda_handler.handler` |
| Global stop | `POST /v1/stop` toggles; queued paper submission processed while stopped ends in `FAILED` (`test_execution_queue.py`) |
| Hardening (`test_hardening.py`) | security headers, 64 KB body limit (declared and chunked), global rate limit with `Retry-After` and CORS headers kept, plain 500 without details, docs only on the local stage, log redaction of tokens, cookies and secrets |
| Lambda packaging | the handler serves an API Gateway HTTP API event; operations (`migrate`, `seed`) cannot be triggered over HTTP; the zip has the handler and migrations and no dev files |
| Source scans | adapters are imported only by the execution service |
| Seed | the DEMO seed is built through the real engine and execution flow (`test_seed_db.py`) |

Per-user rate limits (`test_accept_rate_limit.py`): ACCEPT BET under the per-user limit goes through; over it answers 429 with `Retry-After` and leaves no bet intent, no audit event and the tip unchanged; refused clicks are not counted; malformed (400) ACCEPT BET and DON'T BET requests do not use up the limit; two users have independent limits; the per-address limit still applies; signed-out attempts are 401 and do not count; DON'T BET has its own bucket in both directions; the limiter counts all buckets or none and reports the right wait.

## 4. Web component tests (`apps/web`)

| Component | Cases |
| --- | --- |
| Recommendation card | collapsed shows all "C" fields from PRD section 6.4; expand and collapse with keyboard; probability vs confidence labels distinct; risks always visible; DEMO chip present |
| Decision buttons | ACCEPT BET and DON'T BET have accessible names, icons, size class; disabled with visible reason when STOP is on; double click sends one request |
| Accept outcomes | `SUBMITTED` shows "Paper bet placed" only for `BOOKMAKER_ACCEPTED`; `NEEDS_REAPPROVAL` dialog shows old and new price; `BLOCKED` shows reason; result announced in a live region |
| Reject flow | optional reason chips, undo toast |
| Settings orchard | breadcrumb, search finds leaf by synonym, Fruit updates live, reset branch confirmation, undo toast, dangerous change confirmation |
| Background | rejects files over 10 MB and wrong types; stores in IndexedDB mock; never calls fetch |
| Navigation | below 768 px renders bottom navbar with Home, Picks, Bets, Live, More; More sheet traps focus and closes with Escape |
| States | loading skeleton, empty, error with Retry, disabled for every page |
| Glass | `glass=OFF` renders solid panels; `prefers-reduced-transparency` forces Lite |

## 5. Playwright e2e and responsive suite (`apps/web/e2e`)

### 5.1 Flows

1. First run onboarding "How it works in 4 steps", skip and finish.
2. Inbox: open card, expand evidence, ACCEPT BET (paper) to "Paper bet placed", see it in Bets and Overview.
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

### 5.4 Motion and timing in a real browser

Behaviour of the redesign that unit tests cannot prove, checked in Chromium against the real API. The DEMO seed has none of these situations, so `apps/web/e2e/intercept.ts` changes the real GET answers on the way to the page (`page.route`) and `page.clock` reaches refetches and deadlines. Fixtures stay fictional. Each spec passed with `--repeat-each=5`.

| Spec | What it proves |
| --- | --- |
| `live-motion.spec.ts` | A Live role change row new in the tab enters once (stagger capped at 200 ms); a revisit and a same-data refetch replay nothing; a row added by a refetch is the only one that enters; reduced motion is opacity only. Lineup freshness "Expired." shows, and appears in place when the window runs out |
| `health-motion.spec.ts` | A status icon draws when first shown and again only when that status changes, never on a refetch with the same answer; reduced motion never draws |
| `picks-timing.spec.ts` | A pick that runs out while open says "Ran out of time" in place, loses ACCEPT BET and DON'T BET, sends no accept or reject and creates no bet intent; held arrivals ("2 new picks, show them") never move or cover the card being read |
| `skip-double-tap.spec.ts` | Two fast DON'T BET taps (real double click or tap, and two clicks in one task) make one skip, one undo window, one reject request and one toast on desktop with View Transitions; on phones one skipped row and no toast |

### 5.5 Responsive report

After a run, a script writes `docs/reports/responsive/YYYY-MM-DD.md` with columns: viewport, browser, page, pass or fail, issue, fix. The latest report is linked from `docs/STATUS.md`.

### 5.5 Accessibility rules engine (`apps/web/e2e/axe.spec.ts`)

axe-core with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa`, at 390x844 and 1440x900. Any violation of any impact fails the test. No rule is disabled and no element is excluded.

| Scanned | What |
| --- | --- |
| Pages | Home, Picks, Pick details, Live matches, My bets, Accounts, Results, Settings, a settings leaf (Limits), System health, Help, Page not found, the sign-in screen (fake `/config.json`, nothing sent) |
| Open states | ACCEPT BET sheet (closed with Escape, nothing placed), DON'T BET undo row (undone afterwards), new version pop-up, notifications panel, "What does this mean?" tip, the "Allow betting again?" confirmation (cancelled), the command palette opened with "/" and showing results (closed with Escape), the More menu on a phone |
| Contrast | A second `color-contrast` pass with the 1 px decorative glass rims (`.lg::before`, `.lg::after`) hidden, because axe marks any text under a pseudo element as "needs review" instead of measuring it. Text and surface colours are unchanged. A small remainder (bgOverlap, partly covered elements, gradients, very short text) is still "needs review" after this pass (3 to about 100 nodes per scan in a December 2026 run); each scan logs and annotates that count, and the remainder is left to the manual contrast check below |

Limits: axe cannot read the canvas backdrop pixels under translucent glass, so contrast over the moving backdrop is still a manual check; the scan runs in Chromium only.

## 6. Terraform tests (`terraform/**/tests/*.tftest.hcl`)

`terraform test` runs plans and assertions against a mocked AWS provider, so no credentials or account are needed. Each child module (network, database, auth, api, execution, web, monitoring, ingestion, waf), the bootstrap module and the three env roots (dev, test, prod) has a test file. `terraform/scripts/check.sh` (or `check.ps1`, or `npm run terraform:check` from the repo root) runs `terraform fmt -check -recursive`, `init -backend=false` plus `validate` for each env and bootstrap, every `terraform test`, and optional tflint and checkov when installed. These are plan-level checks against a mock, not proof of behaviour in a real account.

| Assertion area | Why |
| --- | --- |
| Database not publicly accessible, storage encrypted, in private subnets | Security |
| Least-privilege IAM per Lambda role (only the execution role reads bookmaker secrets) | Least privilege |
| API Lambda has `AUTH_MODE=cognito`, never `dev`, and `SEED_DEMO=false` in AWS | Prevent dev auth in AWS |
| API Gateway routes (except `/v1/health`) use the Cognito JWT authorizer | Auth |
| SQS queues have a DLQ and encryption | Reliability, security |
| S3 buckets block public access, enforce TLS, CloudFront uses OAC | Security |
| Budget with notifications exists | Cost |
| Alarms exist for 5xx, DLQ depth and unknown submissions | Operations |
| Stage names produce separate resources and secrets | Environment separation |
| WAF web ACL: scope CLOUDFRONT in us-east-1, Common, KnownBadInputs and AmazonIpReputationList not overridden to count, per IP rate limits (configurable, blocking, API rule scoped to `/v1/`), body size rule, metrics and sampled requests on every rule, log group `aws-waf-logs-*` with short retention, `authorization` and `cookie` redacted; off by default in every stage and attached to CloudFront when switched on; a regional ACL ARN is rejected by the web module | Edge security, privacy of logs |

The exact assertions are in the `*.tftest.hcl` files; read them before relying on a row above.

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
| 1 Foundation | pytest core, parity, db and api tests pass; `backend/openapi.json` and the generated web types are in sync; dashboard shell renders at all 33 viewport projects without horizontal scroll; `npm run terraform:check` passes (fmt, validate, terraform test) |
| 2 Ingestion | Adapter contract tests with recorded fixtures (licensed data only); freshness and dedupe tests; feed health visible |
| 3 First strategy | Defender-to-attacker unit tests for trigger and abstain cases; historical case tests |
| 4 Engine | EV, confidence and ranking tests; immutability tests for prediction snapshots |
| 5 Inbox | Full paper ACCEPT and DON'T BET e2e flows pass at every viewport project; notifications tests |
| 6 Backtest | Leakage checks pass; backtest report generated; calibration report |
| 7 Live adapter | Sandbox or PLAY_EUR submission tests; timeout produces `SUBMISSION_UNKNOWN` and reconciliation resolves it; duplicate protection under concurrency; global stop blocks queued messages; restore drill done |
| 8 Expansion | Each new adapter and skill has its own contract tests and measured performance |

## 9. How to run each suite

All commands from the repo root unless stated. First run `npm run setup` (creates `backend/.venv` and installs dependencies).

| Suite | Command |
| --- | --- |
| Web typecheck | `npm run typecheck` |
| Web components (vitest) | `npm test` |
| Backend, everything (starts a real PostgreSQL, several minutes) | `npm run test:backend` |
| Core unit and parity (fast) | `npm run test:backend -- tests/core tests/parity` |
| API and execution safety | `npm run test:backend -- tests/api` |
| Database | `npm run test:backend -- tests/db` |
| Backend lint | `npm run lint:backend` (CI also runs `ruff format --check` and `mypy --strict src/betai/core`) |
| OpenAPI and generated web types in sync | `npm run check:api` (regenerate with `npm run generate:api`; `backend/scripts/export_openapi.py --check` for the backend side) |
| E2E and responsive | `npm run test:e2e` (first time run `npx playwright install chromium` with approval) |
| One viewport project | `npm run test:e2e -- --project=phone-375` |
| One spec, five times in a row | `npm run test:e2e -- health-motion.spec.ts --repeat-each=5` (the root script ends in `--`, so Playwright flags reach Playwright) |
| Terraform checks (no credentials) | `npm run terraform:check` (needs Terraform 1.11 or newer on PATH) |

In CI: `backend-ci.yml`, `web-ci.yml` (its Playwright job is non-blocking for now) and `terraform-ci.yml` run these (see `docs/CICD.md`).

## 10. Current status (2026-12-16)

| Suite | Status |
| --- | --- |
| Backend core, parity, db, api, providers, ingestion, evaluation (pytest) | implemented, 3,201 tests collected (`pytest --collect-only -q`, 2026-12-16). Providers use recorded fixtures only. |
| Web component (vitest) | implemented, 451 passed in 53 files (2026-12-16) |
| Terraform tests | implemented (13 `*.tftest.hcl` files, mocked provider). The `dev` stage root is applied to a real account by `deploy.yml`; test and prod are not |
| E2E responsive | in `apps/web/e2e` (22 spec files); 402 passed in the latest recorded run (2026-12-15, chromium plus the `@cross` subset), before `whatsnew.spec.ts` and `admin.spec.ts` were added. Runs as a non-blocking CI job, not in the deploy gate |
| Post-deploy smoke test | `deploy.yml` smoke job: `GET /v1/health` on dev must answer 200. Green on the dev deploys of 2026-12-15 and 2026-12-16 |
| CI gate and destroy guard in `deploy.yml` | implemented 2026-12-16, checked with actionlint and a `jq` run on a sample plan; not yet run on GitHub |
| Model evaluation and backtests | evaluation code and synthetic tests exist in `betai.evaluation`; real backtests blocked on licensed historical data (Stage 2 approval) |
