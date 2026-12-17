# Tab speed: measurements and what was changed

Moving between tabs (Home, Picks, Matches, My bets, Accounts, Results, Settings, System health, Help) should feel like a native app: the new page is on screen on the next frame. This document records how it was measured, the numbers before and after the change of 2026-12-17 (branch `feature/fast-tab-navigation`), and what is left for the owner to decide on AWS.

## How it was measured

- Production build (`npm run build`) served by `vite preview`, proxying `/v1` to the local Python API (`STAGE=local`, DEMO seed). Chromium through Playwright at 1440 x 900.
- In the page: the time from the click on a navigation link until the new page's main area has its content (old page gone, no skeleton, no "Loading" region), checked on every animation frame, plus the time until any view transition had finished. Resource timings give the API calls and code chunks fetched per navigation.
- Each tab is opened twice in a row: first visit, then a repeat visit. The run starts on Get the app, after the first page has been idle for 2.5 s.
- Two settings: the plain machine (a fast Mac), and "phone-like": 4x CPU slowdown with 150 ms network latency and 10 Mbit/s, which is close to a phone on the live site (CloudFront plus a warm API).
- The script click does not hover first, so these numbers do not include the head start that pointing at a link gives on a computer.

## Before and after (milliseconds, click to content on screen)

Phone-like (4x CPU, 150 ms latency). "Before" content is when the page was in the DOM; with the old view transition it was only fully visible at "settled".

| Tab | Before, first visit (content / settled) | After, first visit | Before, repeat (content / settled) | After, repeat |
|---|---:|---:|---:|---:|
| Home | 722 / 804 | 78 | 174 / 557 | 41 |
| Picks | 660 / 1029 | 111 | 330 / 732 | 108 |
| Matches | 467 / 719 | 56 | 277 / 622 | 48 |
| My bets | 408 / 615 | 48 | 134 / 478 | 42 |
| Accounts | 390 / 621 | 32 | 115 / 433 | 41 |
| Results | 402 / 723 | 49 | 136 / 586 | 52 |
| Settings | 389 / 750 | 83 | 259 / 642 | 38 |
| System health | 407 / 769 | 43 | 200 / 550 | 39 |
| Help | 364 / 714 | 41 | 189 / 631 | 27 |

Plain machine, settled (fully visible):

| Tab | Before, first | After, first | Before, repeat | After, repeat |
|---|---:|---:|---:|---:|
| Home | 439 | 17 | 512 | 10 |
| Picks | 455 | 27 | 421 | 17 |
| Matches | 524 | 11 | 470 | 18 |
| My bets | 431 | 9 | 423 | 14 |
| Accounts | 446 | 6 | 410 | 10 |
| Results | 539 | 14 | 505 | 12 |
| Settings | 599 | 18 | 573 | 5 |
| System health | 521 | 8 | 509 | 8 |
| Help | 489 | 8 | 510 | 9 |

API calls the page waited for: before, every first visit waited for one or two GETs after its code chunk had loaded (a waterfall: chunk, then data). After, none: code and data are already in memory. Code chunks fetched on a tab click: before 2 to 12 per first visit, after 0.

Chunk sizes (gzip): the main bundle is 206.6 kB (was 205.2 kB); the largest page chunks are Settings 14.1 kB, Picks (shared card code) 13.1 kB, Results 5.3 kB, Help 5.4 kB. Route splitting already existed; what was missing was loading the chunks before the click.

Local API answers are 2 to 10 ms for every list endpoint (`curl`, three calls each), so the backend is not the bottleneck locally.

## What caused the delay and what changed

1. **The route view transition** (cross-fade 180 ms plus an 8 px rise of 220 ms) ran on every tab change. Chromium first captures the old page (expensive with glass), then swaps, then animates: content was in the DOM after 80 to 190 ms and fully visible only after 410 to 600 ms, even with everything cached. Tab changes are now an instant cut, as in a native tab bar (`app/prefetch/PrefetchLink.tsx`). The pick card to pick details view transition is unchanged. The sliding pill in the navigation still glides (it never delayed the page).
2. **Code loaded on click.** React Router waits for a lazy page chunk before it moves, so the old page stayed on screen while the chunk loaded. Every page chunk now loads once the first page is idle (`app/prefetch/routeModules.ts`, `usePrefetchOnIdle`), and again on pointer enter, focus and touch start of a navigation link. The router and the prefetch share one import per page; a failed import is forgotten so the click tries again.
3. **Data loaded after the code (a waterfall).** The lists every tab reads first are prefetched (`api/prefetch.ts`) on hover, focus and touch, and once the app is idle. The idle prefetch waits until no request is on its way for 1 s and the server is not waking up, then sends one GET at a time (on AWS, parallel requests can each start their own Lambda instance). Prefetch uses the same key and fetch function as the page hook (`queries` in `api/hooks.ts`) and treats an answer younger than 30 s as fresh, so moving the pointer over the navigation never becomes a burst of requests.
4. **Cache too short.** Answers now stay fresh for 30 s (was 15 s) and in memory for 30 minutes (was the default 5), so a tab opened again later shows its last answer at once and refreshes in the background.
5. **Picks drew 19 heavy cards before the first paint** (about 300 ms of script at 4x CPU). The first 4 are drawn in the first frame and the rest on the next frame as a React transition (`pages/picks/progressive.ts`). Back and Forward draw everything at once so the scroll position is restored.
6. **Backend:** the recommendations list loaded and assembled every tip the user ever had, then dropped most of them in Python. The status filter (Home and Picks ask for waiting picks every 30 s) now runs in SQL on the existing `(user_id, status, created_at)` index, with the same expiry rule (`services/recommendations._status_prefilter`, tests in `tests/api/test_api.py`). There was no N+1 query: the list reads its related rows in 5 batched queries.

Not changed, on purpose: ACCEPT BET, DON'T BET, bet intents and every other write. Mutations are never retried, prefetched or cached (`retry: false`, and the prefetch only calls GET). The cold start retry in `api/waking.ts` only acts on 500, 503 and 504 answers, so a warm request costs one `Request.clone()` and nothing else.

Tests: `src/app/prefetch/prefetch.test.tsx` (path to page mapping, shared imports, prefetch once while fresh, GET only, idle queue waits for quiet and sends one at a time, cancel, progressive picks) and `e2e/tab-speed.spec.ts` (every tab within 1000 ms on first visit after the idle prefetch and 300 ms on repeat, no view transition, no API call waited for on repeat). On the production build the spec measured 30 to 80 ms for every tab.

## On the live dev site: cold starts (owner decision)

Measured earlier (`docs/DEPLOYMENT.md` section 6a, `docs/STATUS.md`): the first request after the dev database has paused took 29.4 to 29.9 s and failed, then 13.1 to 13.7 s, then 0.2 to 0.4 s. Aurora resuming costs about 13 to 15 s; a fresh API Lambda instance took about 11 s before the route ran. The bounded wake-up retry is merged but not deployed. None of this can be fixed in the web app: prefetch and caching only help once the server is awake. Nothing in Terraform was changed. Options, with rough monthly costs (eu-north-1 list prices, estimates to check before deciding):

| Option | What it fixes | Rough cost per month |
|---|---|---|
| Keep as is (pause after 5 idle minutes) | Nothing; 13 to 15 s (plus Lambda start) after each idle spell | about 3 to 4 for dev Aurora today |
| Pause later: `seconds_until_auto_pause = 3600` | Fewer pauses within a working session; the first visit of the day is still slow | about 0.07 per extra idle hour (0.5 ACU x 0.14), so roughly 1 to 3 more |
| No pause: `min_capacity = 0.5` in `terraform/envs/dev/main.tf` | No database wake-up at all | about 51 more (over the 50 dev budget) |
| Lambda provisioned concurrency 1 on the API function (512 MB) | No Lambda start-up for one request at a time | roughly 5 to 6 |
| Lambda SnapStart for Python on the API function | Shorter Lambda start-up (snapshot restore instead of imports) | small (cache and restore charges), check pricing |
| Shorter start-up in code (lazy imports in the Lambda handler) | Shorter Lambda start-up | free, needs measuring on AWS |

A warm-up ping on a schedule would keep a Lambda warm, but a ping that touches the database would also stop Aurora from ever pausing (the same cost as `min_capacity = 0.5`).
