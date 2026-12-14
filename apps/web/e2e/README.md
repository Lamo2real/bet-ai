# End-to-end and responsive tests

Playwright tests that drive the real React app against the real Python API (DEMO seed). Nothing is mocked.

## What starts when you run it

`apps/web/playwright.config.ts` starts two servers itself and stops them afterwards:

| Server | Port | How |
|---|---|---|
| Python API | 4010 | `e2e/support/start-api.mjs`: `STAGE=local`, `SEED_DEMO=true`, a brand-new throwaway PostgreSQL in `e2e/.artifacts/pgdata` (set through `BETAI_LOCAL_PG_DIR`, the normal dev database in `backend/.data` is never touched) |
| Vite dev server | 5199 | `/v1` is proxied to the API through `API_PROXY_TARGET` |

The database is wiped before the run and stopped and deleted afterwards (`e2e/support/global-teardown.ts`). Change the ports with `E2E_API_PORT` and `E2E_WEB_PORT`.

The tests share one database and change settings and picks, so they run one at a time (`workers: 1`). A full chromium run takes about 10 minutes. DEMO picks expire after roughly 10 minutes, so `text-scale.spec.ts` rebuilds the DEMO world first (`reseedDemo` in `helpers.ts`). The API allows 300 requests a minute per client; `openPage` waits and presses Try again if a fast run hits that.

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
| `helpers.ts`, `support/` | Shared helpers, API start and stop scripts |

Generated files (`e2e/.artifacts/`, `e2e/fixtures/*.png`) are git-ignored.
