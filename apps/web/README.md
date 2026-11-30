# @bet-ai/web

The bet-ai web app: React 19, Vite, TypeScript, React Router, TanStack Query. It is a single-page app that talks to the API under `/v1` and uses a "liquid glass" design system (see `docs/DESIGN_SYSTEM.md` and ADR 0008).

## Run it

From the repo root, `npm run dev` starts the Python API (`scripts/dev-api.mjs`, needs `backend/.venv`, see `backend/README.md`) and the web app together and you open http://localhost:5173. To run only the web app: `npm run dev -w @bet-ai/web`. In development Vite forwards `/v1` to `http://localhost:4000`, so start the API too or every page shows its error state. API types are generated from `backend/openapi.json`: `npm run generate:api -w @bet-ai/web` (and `npm run check:api` fails when the committed file is stale). App constants (defaults, strategies, risky-setting rules) come from `GET /v1/meta`.

Locally you are signed in automatically (`dev` auth, a single local user). Every screen shows a DEMO badge because there is no real data feed yet.

## Environment variables

Copy `.env.example` to `.env.local` to change anything. Names only here. Everything with a `VITE_` prefix is **visible in the browser**: never put a secret in one.

| Name | Purpose | Default |
|---|---|---|
| `VITE_API_BASE_URL` | Where the API lives. Empty means same origin (Vite proxies `/v1` in dev) | empty |
| `VITE_AUTH_MODE` | `dev` (local single user) or `cognito` (AWS sign-in) | `dev` |
| `VITE_COGNITO_REGION` | Only for `cognito` | empty |
| `VITE_COGNITO_USER_POOL_ID` | Only for `cognito`, from the infra stack outputs | empty |
| `VITE_COGNITO_CLIENT_ID` | Only for `cognito`, from the infra stack outputs | empty |
| `VITE_COGNITO_DOMAIN` | Only for `cognito`, hosted sign-in domain | empty |
| `VITE_COGNITO_REDIRECT_URI` | Only for `cognito`, callback URL | empty |

## Commands

| Command | What it does |
|---|---|
| `npm run dev -w @bet-ai/web` | Vite dev server on port 5173 (strict port) |
| `npm run build -w @bet-ai/web` | Type checks, then builds to `apps/web/dist` |
| `npm run preview -w @bet-ai/web` | Serves the build on port 4173 |
| `npm run typecheck -w @bet-ai/web` | Type checks only |
| `npm run test -w @bet-ai/web` | Vitest with jsdom and Testing Library (114 tests) |
| `npm run test:e2e -w @bet-ai/web` | Playwright suite in `apps/web/e2e`. First run `npx playwright install chromium` |

## Structure

```
src/
├─ main.tsx                    Entry point
├─ app/                        Shell: routes, top bar, navigation (bottom bar on phones, rail and sidebar larger), error pages
├─ pages/                      One folder per route: overview, picks, live, bets, accounts, performance, settings, health, help
├─ components/
│  ├─ ui/                      Buttons, inputs, dialogs, bottom sheet, toast, badges, skeletons
│  ├─ glass/                   Liquid-glass renderer with fallbacks
│  ├─ features/                Recommendation card, bets view, charts, help illustrations
│  ├─ settings/                The settings "orchard" tree, editors and search
│  └─ background/              Appearance backgrounds
├─ api/                        Typed client, TanStack Query hooks, response schemas
├─ lib/                        Formatting and the plain-language glossary
├─ styles/                     Design tokens and global CSS
└─ test/                       Test setup
```

## Rules

- Plain words first, jargon second. Every number should be explainable.
- Money, odds and probabilities are decimal strings; format them for display, never do float math on them.
- A DEMO badge must stay visible on every screen while data is DEMO.
- LIVE mode is shown as locked. The UI never submits anything to a bookmaker: it only calls the API.

## Testing

Component and unit tests run with `npm run test -w @bet-ai/web` and need no API. The Playwright responsive suite (`docs/TEST_PLAN.md` section 5, the `responsive-ui-audit` skill) starts the API and web app itself and writes screenshots under `apps/web/e2e/.artifacts` (git-ignored). The `e2e.yml` workflow runs it in CI without blocking merges.
