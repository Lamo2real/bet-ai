# End-to-end and responsive tests

Playwright tests that drive the real React app against the real Python API (DEMO seed). Nothing is mocked.

## What starts when you run it

`apps/web/playwright.config.ts` starts two servers itself and stops them afterwards:

| Server | Port | How |
|---|---|---|
| Python API | 4010 | `e2e/support/start-api.mjs`: `STAGE=local`, `SEED_DEMO=true`, a brand-new throwaway PostgreSQL in `e2e/.artifacts/pgdata` (set through `BETAI_LOCAL_PG_DIR`, the normal dev database in `backend/.data` is never touched) |
| Vite dev server | 5199 | `/v1` is proxied to the API through `API_PROXY_TARGET` |

The database is wiped before the run and stopped and deleted afterwards (`e2e/support/global-teardown.ts`). Change the ports with `E2E_API_PORT` and `E2E_WEB_PORT`.

The tests share one database and change settings and picks, so they run one at a time (`workers: 1`). A full chromium run takes about 10 minutes. DEMO picks expire after about 30 minutes, which is shorter than a full run, so `text-scale.spec.ts` rebuilds the DEMO world first (`reseedDemo` in `helpers.ts`). The API allows 300 requests a minute per client; `openPage` waits and presses Try again if a fast run hits that, and the direct API helpers in `helpers.ts` (settings, stop, reads) wait out a 429 too, so a clean-up call never fails and leaves a setting (for example text size 130) behind for the next spec.

## Changing what the API says (motion and timing specs)

The DEMO seed has no pick that runs out while a page is open, no background arrivals and no feed that changes status. The four motion and timing specs never change the seed: `rewriteJson` in `intercept.ts` lets `page.route` fetch the real answer and change it on the way to the page (bring an expiry forward, add a copy of a pick under a new id with a made-up DEMO player, set a feed to `DEGRADED`, add made-up role change rows). Only GET answers are changed; ACCEPT BET and DON'T BET requests go to the real API untouched. Background refetches (30 s and 60 s) and deadlines are reached with `page.clock.install()` and `page.clock.fastForward`, so no test sleeps for them. Each new spec passed 5 times in a row with `--repeat-each=5`.

## One time setup

```powershell
npm ci                                   # at the repository root
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -e ".[db,dev]"
cd ..\apps\web
npx playwright install chromium firefox webkit
```

On Linux CI use `npx playwright install --with-deps chromium firefox webkit` and `backend/.venv/bin/python`.

## Commands (run from `apps/web`)

```powershell
npx playwright test                                  # all projects
npx playwright test --project=chromium               # full suite
npx playwright test --project=firefox --project=webkit   # cross-browser smoke only (tests tagged @cross)
npx playwright test responsive.spec.ts -g "375x800"  # one viewport
npx playwright test settings.spec.ts                 # one file
npx playwright test health-motion.spec.ts --repeat-each=5   # one file, five runs (from the repo root: npm run test:e2e -- health-motion.spec.ts --repeat-each=5)
npx playwright show-report e2e/.artifacts/html-report
```

Handy for development: start the stack once yourself and reuse it (the picks you accept stay accepted, restart to get a clean world):

```powershell
node e2e/support/start-api.mjs          # terminal 1
$env:API_PROXY_TARGET="http://127.0.0.1:4010"; npx vite --port 5199 --strictPort --host localhost   # terminal 2
$env:E2E_REUSE="1"; npx playwright test --project=chromium settings.spec.ts   # terminal 3
```

`E2E_VERBOSE=1` shows the API log in the test output.

## CI

```yaml
- run: npm ci
- run: python -m venv backend/.venv && backend/.venv/bin/python -m pip install -e "backend[db,dev]"
- run: npx playwright install --with-deps chromium firefox webkit
- run: npx playwright test --project=chromium --project=firefox --project=webkit
  working-directory: apps/web
```

Upload `apps/web/e2e/.artifacts/html-report` and `apps/web/e2e/.artifacts/test-results` (traces on first retry, screenshots on failure). With `CI` set, failed tests retry once.

## Files

| File | What it checks |
|---|---|
| `responsive.spec.ts` | 21 widths (320 to 3840) plus two landscape phones, on 8 pages: no sideways scroll, right navigation (bottom navbar, rail, sidebar), headings not clipped, ACCEPT BET and DON'T BET at least 44 px and not covered, last content not under the navbar. Writes screenshots to `docs/reports/responsive/screenshots/` |
| `paper-flow.spec.ts` | Accept in paper mode, reject with undo and with a reason, STOP BETTING, LIVE locked, custom background |
| `settings.spec.ts` | Phone drill-down, change and persist a limit, search, dangerous change confirmation, branch reset |
| `a11y.spec.ts` | One h1, landmarks, accessible names, skip link, focus ring, colour independence, reduced motion |
| `axe.spec.ts` | axe-core rules engine (`@axe-core/playwright`, WCAG 2.0, 2.1 and 2.2 A and AA tags) on every page and the open states (ACCEPT BET sheet, DON'T BET undo, new version pop-up, notifications, tips, confirmation, More menu) at 390x844 and 1440x900. Any violation fails; no rule is disabled. Colour contrast gets a second pass with the decorative glass rims hidden. Run it alone with `npx playwright test --project=chromium axe.spec.ts` |
| `text-scale.spec.ts` | Text size 130 percent and 200 and 400 percent browser zoom emulation |
| `palette.spec.ts` | Command palette: Cmd or Ctrl+K and "/" (not from text fields), the top bar trigger, search, arrow keys, navigation to a page and a single setting, no bet actions offered, axe while open, Escape and Close give focus back, phone bottom sheet from More, reduced motion fade, a motion choice saved and undone |
| `cross.spec.ts` | Smoke subset (`@cross`) for Firefox and WebKit at 390x844 and 1440x900 |
| `live-motion.spec.ts` | Live: a role change row that is new in the tab rises in once (per card stagger 0, 40 ... 200 ms, capped), a client side revisit and a same-data refetch start no entrance, a row a refetch adds is the only one that enters; reduced motion animates opacity only and the rule does not draw. Lineup freshness says "Expired." (icon, words, full hairline) and turns Expired in place while the page is open |
| `health-motion.spec.ts` | System health: every status icon draws once when first shown, a 30 s refetch with the same answer redraws nothing, a feed that goes from Working to Slow redraws only its own icon (each stroke once), the next refetch redraws nothing; reduced motion never draws |
| `picks-timing.spec.ts` | Picks at 1280 and 390: a pick whose time runs out while the page is open shows "Ran out of time" in place (no ACCEPT BET or DON'T BET, card and scroll unchanged), stays when the server drops it, leaves with "Clear the pick that ran out of time", and no accept or reject request, no bet intent and no server change happened. New picks from a background refetch wait behind "2 new picks, show them" (announced once), the card being read keeps its place and size, the notice sits in a zero-height slot over no decision button, and pressing it shows them |
| `skip-double-tap.spec.ts` | DON'T BET double tap at 1280 (View Transitions on) and 390 (touch): a real double click or tap and two clicks in one task each make exactly one skipped row, one undo window of about 10 s, one reject request and one toast on desktop (none on phones, where the skipped row is the message) |
| `intercept.ts` | `rewriteJson` (fetch the real API answer, change it, hand it to the page), `recordMotion` (records `animationstart` and added toasts), `demoId` |
| `helpers.ts`, `support/` | Shared helpers, API start and stop scripts |

Generated files (`e2e/.artifacts/`, `e2e/fixtures/*.png`) are git-ignored.
