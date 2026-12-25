# @bet-ai/web

The bet-ai web app: React 19, Vite, TypeScript, React Router, TanStack Query. It is a single-page app that talks to the API under `/v1` and uses a "liquid glass" design system (see `docs/DESIGN_SYSTEM.md` and ADR 0008).

## Run it

From the repo root, `npm run dev` starts the Python API (`scripts/dev-api.mjs`, needs `backend/.venv`, see `backend/README.md`) and the web app together and you open http://localhost:5173. To run only the web app: `npm run dev -w @bet-ai/web`. In development Vite forwards `/v1` to `http://localhost:4000`, so start the API too or every page shows its error state. API types are generated from `backend/openapi.json`: `npm run generate:api -w @bet-ai/web` (and `npm run check:api` fails when the committed file is stale). App constants (defaults, strategies, risky-setting rules) come from `GET /v1/meta`.

Fonts: exactly two self-hosted typefaces, Instrument Serif (`@fontsource/instrument-serif`, OFL-1.1) for the name and the sign-in titles and Geist (`@fontsource-variable/geist`, OFL-1.1) for everything else, figures included. No font CDN. See `docs/DESIGN_SYSTEM.md`, section 3.

Locally you are signed in automatically (`dev` auth, a single local user). Every screen shows a DEMO badge because there is no real data feed yet.

## Environment variables

Copy `.env.example` to `.env.local` to change anything. Names only here. Everything with a `VITE_` prefix is **visible in the browser**: never put a secret in one.

| Name | Purpose | Default |
|---|---|---|
| `VITE_API_BASE_URL` | Where the API lives. Empty means same origin (Vite proxies `/v1` in dev) | empty |
| `VITE_AUTH_MODE` | `dev` (local single user) or `cognito` (AWS sign-in) | `dev` |
| `VITE_COGNITO_REGION` | Only for `cognito` | empty |
| `VITE_COGNITO_USER_POOL_ID` | Only for `cognito`, from the Terraform outputs | empty |
| `VITE_COGNITO_CLIENT_ID` | Only for `cognito`, from the Terraform outputs | empty |
| `VITE_COGNITO_DOMAIN` | Only for `cognito`, hosted sign-in domain | empty |
| `VITE_COGNITO_REDIRECT_URI` | Only for `cognito`, callback URL | empty |

## Commands

| Command | What it does |
|---|---|
| `npm run dev -w @bet-ai/web` | Vite dev server on port 5173 (strict port) |
| `npm run build -w @bet-ai/web` | Type checks, then builds to `apps/web/dist` |
| `npm run preview -w @bet-ai/web` | Serves the build on port 4173 |
| `npm run typecheck -w @bet-ai/web` | Type checks only. Node types (`@types/node`, major 22 to match `.nvmrc`) are referenced only from `vite.config.ts` and Node-side tests through `/// <reference types="node" />`, so app code cannot use Node APIs by accident |
| `npm run test -w @bet-ai/web` | Vitest with jsdom and Testing Library (510 tests in 58 files on 2026-12-16) |
| `npm run test:e2e -w @bet-ai/web` | Playwright suite in `apps/web/e2e`. First run `npx playwright install chromium` |
| `npm run icons -w @bet-ai/web` | Rebuilds the favicon and app icons in `public/` from the SVG masters in `brand/` (uses the Playwright Chromium) |

## Sign-in (Cognito)

Local development has **no sign-in**: with `VITE_AUTH_MODE=dev` (or no config at all) `npm run dev` opens the app straight away. In AWS the API refuses every `/v1` call without a Cognito access token (except `GET /v1/health`), so the app signs the person in first. Code is in `src/auth/`.

**How it looks**

The sign-in has its own style, apart from the inside of the app (`src/auth/auth.css`, sheet `docs/design/dimensional/sheets/014-auth.html`). From 960 px wide, and on phones held sideways, a near-black brand side (the mark rebuilt large: an amber bar on a white baseline, ruler ticks and a faint dot grid, plus the serif headline) sits next to a solid form side with no card frame. Under 960 px the brand side is a top band and the form follows. On a touch phone the band folds once a field on the step has had focus, so the form stays above the keyboard, and stays folded until the step changes (so a tap on a button never lands on a moving target; `auth.spec.ts` taps each main button with a field focused). The picture builds once per page load (under 1 s), then the amber reading drifts slowly (9 s loop, paused while the tab is hidden), and it is still under reduced motion. The loading screen before the first page (`AppLoading`) uses the same near-black look with the lockup in the same place. The Sign in button is the one solid amber control outside a bet decision. `e2e/auth.spec.ts` saves a picture of every step at 1440, 402 and 375 wide in `e2e/.artifacts/auth-screens`.

**How it works**

1. At startup the app loads `/config.json` from its own address. If that returns 404 (or a web page instead of JSON), it uses `VITE_AUTH_MODE` and `VITE_COGNITO_*` from `.env.example`.
2. In `cognito` mode with no token, `RequireAuth` shows a full page "Sign in to continue" with one button.
3. The button sends the browser to the Cognito Hosted UI (`/oauth2/authorize`) using the authorization code flow with PKCE (S256, random `state`). The client is public, there is no secret anywhere in the app.
4. Cognito returns to `/auth/callback`. The app checks `state`, trades the code at `/oauth2/token`, then opens the page the person first asked for. Any failure shows "We could not sign you in. Please try again." with a Try again button.
5. Sign out (More sheet on phones, rail on tablets, sidebar on desktops) clears the tokens and goes to Cognito `/logout`, which returns to `/`.

**Where tokens live**

| Token | Where | Why |
|---|---|---|
| Access token | Memory only | Lost on reload, so a stolen disk or backup never holds it |
| Refresh token | `sessionStorage` | Keeps a reload of the same tab signed in. Gone when the tab closes. Not shared with other tabs, so a new tab asks Cognito again (one click) |
| PKCE verifier, `state`, return path | `sessionStorage`, only during the redirect | Deleted as soon as the callback is read |

The access token is refreshed quietly about a minute before it expires. After a 401 from the API the app refreshes once and repeats the request once. If Cognito refuses the refresh (400 or 401), or the repeat gets a 401 too, it shows the sign-in screen. If the sign-in service only could not be reached, nothing is signed out: the request fails with "Can't reach sign-in. Check your connection.", and after a reload the app shows "We couldn't reach the sign-in service" with Try again (the stored refresh token is kept). Tokens are never logged.

**`/config.json` keys** (Terraform module `api`, resource `aws_s3_object.web_config`, `Cache-Control: no-cache`; all public):

```json
{
  "stage": "dev",
  "apiBaseUrl": "https://<api id>.execute-api.<region>.amazonaws.com",
  "auth": {
    "mode": "cognito",
    "region": "<region>",
    "userPoolId": "<region>_<id>",
    "clientId": "<public app client id>",
    "hostedDomain": "https://<prefix>.auth.<region>.amazoncognito.com",
    "redirectPath": "/auth/callback"
  }
}
```

`apiBaseUrl` replaces `VITE_API_BASE_URL` when present. The callback URL (`<origin>/auth/callback`) and logout URL (`<origin>/`) must be registered on the app client; the Terraform `auth` module already does that for each allowed origin. The environment variable fallback uses `VITE_AUTH_MODE`, `VITE_COGNITO_REGION`, `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_DOMAIN` and optionally `VITE_COGNITO_REDIRECT_URI`.

Tests: `src/auth/*.test.ts(x)` (PKCE test vector from RFC 7636, state mismatch, token exchange, refresh once, screens) and `e2e/auth.spec.ts` (fake config and fake Cognito through `page.route`). This has **never been run against a real user pool**.

## New version pop-up

When a new build is deployed while someone has the app open, a small card says **"A new version is ready"** with **Update now** (reloads the page) and **Later**. Code: `src/app/update/`.

- **Build id.** `vite.config.ts` hashes the built files (code, CSS, `index.html`; `BETAI_BUILD_ID` overrides it), writes the id into `<meta name="betai-build">` in `index.html` and into `dist/version.json` (`{"buildId": "..."}`). A commit that does not change the web app (backend, Terraform or docs only) gives the same id, so open tabs are not told about a new version that is not new. The dev server reports `dev` in both places.
- **Checking.** A visible tab fetches `/version.json?t=<now>` with `cache: 'no-store'` every 5 minutes and once each time the tab becomes visible again. Nothing runs while the tab is hidden. Network errors, a missing file or the HTML fallback page are ignored silently. A rollback to the running build hides the offer.
- **Later** hides it for that build id. A newer build, or the next full load, shows it again.
- **Never in the way.** It is non-modal (`role="dialog"`, `aria-modal="false"`, in a polite live region) and never takes the focus. Escape inside it means Later. It waits while any modal is open (the ACCEPT BET sheet, confirmations, the More sheet). While any change is still being saved the card stays put but Update now shows a spinner and waits (checked again at the click, which also refuses while a DON'T BET can still be undone), so a reload never cuts off an accept or takes away Undo.
- **Out of the way of a skip.** While a DON'T BET can still be undone the card steps aside, like it does for a modal, so it never covers Undo, the reason chips or Send now. It comes back once the skip is sent or undone. Tested in `UpdatePrompt.test.tsx` and in `e2e/update-prompt.spec.ts` at phone, tablet and desktop sizes.
- **Where.** Phones: the content column edges, above the bottom bar (and above the sticky decide bar on Picks). Tablets and desktops: bottom right, lined up with the content column (24 and 32 px). Drawing: `docs/design/dimensional/sheets/012-update.html`.
- **Development.** Off with `npm run dev`. `VITE_UPDATE_CHECK=on` turns it on (the Playwright suite does, and serves a newer id through `page.route` in `e2e/update-prompt.spec.ts`).

### Getting the app on a phone

On a phone or tablet, Home shows a card, **Put Edgeline on your phone**, that opens Get the app. The page shows numbered steps, one tap each, with the button to look for drawn beside the words. `guideFor` in `src/pages/getapp/phoneApp.ts` picks the steps for the system and browser: Safari and Chrome on iPhone and iPad, Chrome, Samsung Internet and Firefox on Android. Any other browser, and a page opened inside another app, is told to open Safari or Chrome first, with the address to copy. Where Chrome on Android offers its own install dialog, an **Install Edgeline** button comes first.

Once the app is on the phone, the Home card, the steps and Get the app in the menus are gone (`localStorage` key `bet-ai:phone-app`). The app knows this when it runs from its icon, or when the browser reports the install. Safari never tells a website that it was added to the Home Screen, so there the person taps **It's on my phone** at the end of the steps. Search still finds Get the app in the browser, and the page then offers **Show the steps again**.

### Click sounds

Buttons, links, switches, tabs and menu items make a soft tap ("Screen Tap"). A control that is off, a validation error or an action the server refuses makes a short buzz ("Double Buzz") instead. The sounds are made with the Web Audio API, there are no audio files. `src/lib/clickSounds.ts` holds the sounds, the volume (`DEFAULT_VOLUME`) and the mute setting. `src/lib/soundFeedback.ts` decides when they play: one listener for the whole app, installed in `main.tsx`, so a new button needs no code. It only listens and never stops or delays a click.

- **One sound per click.** The tap waits 50 ms. A failure in that time replaces it. A server that says no later is heard when it answers, once.
- **Refused actions** come from the query client's `MutationCache` (`app/App.tsx`). A mutation with `meta: { quietFailure: true }` stays silent. Sign-in is not a mutation, so `AuthScreens.tsx` reports its own failures with `reportFailure()`.
- **ACCEPT BET** buzzes only for the steps that say "not placed". An unclear answer ("Not sure yet") is silent, because the bet may exist.
- **Mute:** Settings, Look and feel, Sounds. Saved on this device only (`localStorage` key `bet-ai:sounds`, `on` or `off`).

Tests: `clickSounds.test.ts`, `soundFeedback.test.ts`, `e2e/click-sounds.spec.ts` (Chromium, Firefox and WebKit).

### What's new after an update

The card also names the release (`release` in `version.json`, taken from `src/whatsnew/releases.json`). After the reload the app opens a **What's new** box with everything that changed since the newest release the person saw: New, Better, Removed or Fixed, in plain words. A button that names where it goes (**Go to Settings**, or **Show all 3**) opens each page and lights up the element carrying `data-whatsnew="<anchor>"`; it keeps a "New" pill until the person clicks or focuses it. A first visit shows nothing. The Help page keeps the history. Code: `src/whatsnew/`. **Add a release to the top of `releases.json` with every change a person can see.**
- **Caching.** `index.html` and `version.json` must be served with `Cache-Control: no-cache`; `deploy.yml` uploads them that way, after the hashed assets (see `docs/DEPLOYMENT.md`). Old hashed files under `assets/` are kept, so a tab still on the previous build can load its lazy routes.
- **Toasts.** While the card is on screen it sets `--update-lift` on `<html>` and toasts stack above it, so neither covers the other's buttons.

## Download button (desktop app)

In a browser tab on a Mac, Windows or Linux computer, the top bar (tablet and desktop layouts) has a **Download for Mac** (or Windows, or Linux) button before Search. One click downloads the installer straight from the public GitHub Release `desktop-latest` under its fixed name (`bet-ai-mac-universal.dmg` for Apple silicon and Intel Macs, `bet-ai-windows-x64-setup.exe`, `bet-ai-linux-x86_64.AppImage`), with no API call, so it works under the current CSP. The click is remembered in this browser (`localStorage` key `betai.desktopDownload.clicked.v1`, bump the version to show it again), the button goes away at once, and a toast says how to open the file the first time, with **Install steps** to Get the app. A download from the Get the app page counts too. It never shows on phones or tablets (they keep Get the app in More), inside the desktop app (`window.__BETAI_DESKTOP__`, the Tauri globals or a Tauri user agent), in an installed web app, or when the system is unknown. It says "Download for Mac" from 1360 px wide and "Download" from 1024 px (the system name is still in its accessible name); below that it is a 44 px round icon with the same name and a tooltip, so page titles keep their room. When the release file list (`useDesktopRelease`, the same cached query as Get the app) can be read and the file is not in it, the button does not show; while it loads or when it cannot be read, the fixed link is trusted. While the button shows, the Home tip stays away on that computer (`useTopBarDownload` in `directDownload.ts` decides both). A middle click counts as a download; after a mouse click the button's place stays empty until the pointer leaves, so the chips do not slide under it. Get the app keeps every download, and uses the same fixed links when GitHub's file list cannot be read. Code: `src/pages/getapp/directDownload.ts` and `DownloadAppButton.tsx`; tests: `directDownload.test.ts`, `DownloadAppButton.test.tsx`, `e2e/download-button.spec.ts`.

## Install as a desktop app

bet-ai is an installable web app (a PWA without offline mode). Once it is served over HTTPS (CloudFront), it can be installed and then opens in its own window with its own icon in the Dock, the taskbar or the Start menu:

- **Chrome or Edge** (macOS, Windows, Linux): the install button at the right of the address bar, or the menu, then **Cast, save and share**, **Install page as app** (Edge: **Apps**, **Install this site as an app**).
- **Safari on macOS** (Sonoma or later): **File**, **Add to Dock**.
- **Safari on iPhone or iPad**: **Share**, **Add to Home Screen**.

What makes it installable: `public/manifest.webmanifest` (name `bet-ai`, `start_url` `/`, `display: standalone`, theme and background `#07080b`, which is `--color-base`), linked from `index.html` with `theme-color` and the Apple meta tags. Icons (all in `public/`, built by `npm run icons` from `brand/`): `favicon.svg` (hinted for 16 px), `favicon-32.png`, `favicon.ico` (16, 32 and 48), `apple-touch-icon.png` (180, full bleed), and `icons/` with 192 and 512 (desktop icon on the macOS grid), maskable 192 and 512, and a monochrome 512.

**No service worker, on purpose.** Chrome and Edge install from the manifest alone. A cache would risk showing old prices, bets or balances, so the installed app always loads live from the server like the browser tab does, and it needs a connection. The update card and What's new work the same way in the installed window. Caching: `deploy.yml` uploads the icons with a one day cache and the manifest with `no-cache` (`docs/DEPLOYMENT.md`).

## Structure

```
src/
├─ main.tsx                    Entry point
├─ app/                        Shell: routes, top bar, navigation (bottom bar on phones, rail and sidebar larger), error pages
├─ pages/                      One folder per route: overview, picks, live, bets, accounts, performance, settings, health, help
├─ components/
│  ├─ ui/                      Brand mark, buttons, inputs, dialogs, bottom sheet, toast, badges, skeletons
│  ├─ glass/                   Liquid-glass renderer with fallbacks
│  ├─ features/                Recommendation card, bets view, charts, help illustrations
│  ├─ settings/                The settings "orchard" tree, editors and search
│  └─ background/              Appearance backgrounds
├─ auth/                       Cognito sign-in: config, PKCE, session, sign-in screens
├─ api/                        Typed client, TanStack Query hooks, response schemas
├─ lib/                        Formatting and the plain-language glossary
├─ styles/                     Design tokens and global CSS
└─ test/                       Test setup
```

## Tab speed

Tab changes are an instant cut (no view transition), also from Home and the search palette; only the pick card to pick details morph keeps one. `src/app/prefetch` loads every page's code on hover, focus, touch or click of a navigation link, and, starting 1.5 s after the load event at an idle moment, one page at a time in the background (a page a person asks for pauses that queue); `src/api/prefetch.ts` does the same for the lists each tab reads, through the shared `queries` in `src/api/hooks.ts` (GET only, one at a time when idle). The query cache keeps answers fresh for 30 s and in memory for 30 minutes. Numbers and method: `docs/PERFORMANCE.md`; budget test: `e2e/tab-speed.spec.ts`.

## Rules

- Plain words first, jargon second. Every number should be explainable.
- Money, odds and probabilities are decimal strings; format them for display, never do float math on them.
- A DEMO badge must stay visible on every screen while data is DEMO.
- LIVE mode is shown as locked. The UI never submits anything to a bookmaker: it only calls the API.

## Testing

Component and unit tests run with `npm run test -w @bet-ai/web` and need no API. The Playwright responsive suite (`docs/TEST_PLAN.md` section 5, the `responsive-ui-audit` skill) starts the API and web app itself and writes screenshots under `apps/web/e2e/.artifacts` (git-ignored). The `e2e.yml` workflow runs it in CI without blocking merges.
