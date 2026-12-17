# Tab speed: measurements and what was changed

Moving between tabs (Home, Picks, Matches, My bets, Accounts, Results, Settings, System health, Help) should feel like a native app: the new page is on screen on the next frame. This document records how it was measured, the numbers before and after the change of 2026-12-17 (branch `feature/fast-tab-navigation`), and what is left for the owner to decide on AWS.

## How it was measured

- Production build (`npm run build`) served by `vite preview`, proxying `/v1` to the local Python API (`STAGE=local`, DEMO seed). Chromium through Playwright at 1440 x 900.
- In the page: the time from the click on a navigation link until the new page's main area has its content (old page gone, no skeleton, no "Loading" region), checked on every animation frame, plus the time until any view transition had finished. Resource timings give the API calls and code chunks fetched per navigation.
- Each tab is opened twice in a row: first visit, then a repeat visit. The tables "Before and after" start on Get the app **after the background prefetch has finished** (2.5 s idle in the first run; since the queue change of the review round, 5 s on the plain machine and 8 s phone-like). So their "first visit" is a first visit after the app got ready in the background, not a tap straight after the page appears. That case has its own table below ("Clicked straight after the page appears").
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

After the review round (background prefetch one page at a time, see "Clicked straight after the page appears"), measured again on the same setup, phone-like after 8 s: first visit 42 to 128 ms, repeat 25 to 79 ms; plain machine after 5 s: first visit 15 to 72 ms, repeat 8 to 72 ms. 0 API calls and 0 code files on every click, 0 view transitions.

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

## Clicked straight after the page appears (no idle wait)

The case a person who taps a tab at once meets: open Get the app, wait only until its first heading is on screen, then click a tab (a script click, no hover before it). Phone-like (4x CPU, 150 ms latency, 10 Mbit/s), production builds of `origin/main` and of this branch side by side on the same API, a fresh page load for every click. Milliseconds from the click until the content is on screen; for main also until its view transition had settled.

| Tab | main (content / settled) | First version of this branch (review) | This branch now |
|---|---:|---:|---:|
| Home | 908 to 937 / 976 to 1013 | 1431 to 1459 | 637 to 669 |
| Picks | 1387 to 1406 / same | | 1118 to 1292 |
| Matches | 459 to 494 / 659 to 696 | | 278 to 307 |
| My bets | 792 to 801 / 937 to 989 | | 598 to 619 |
| Accounts | 645 to 649 / 841 to 870 | | 473 to 525 |
| Results | 819 to 829 / 885 to 929 | | 699 to 736 |
| Settings | 647 to 660 / 1098 to 1109 | | 594 to 615 |
| System health | 644 to 648 / 826 to 842 | | 439 to 449 |
| Help | 333 to 367 / 682 to 726 | | 304 to 315 |

The first version of this branch was slower than main here (review measurement: Home 1431 to 1459 ms): an idle callback with a 2 s timeout started all 11 page chunks at once, about 35 files with no priority, and the page that was clicked queued behind them. Now:

- The background prefetch starts 1.5 s after the load event, at an idle moment (`usePrefetchOnIdle`), so a tap in the first seconds has the network to itself.
- It then loads one page at a time, most used first, with a 50 ms gap (`prefetchAllRoutes`).
- A page a person asks for (hover, focus, touch or click of a link, the router itself, the search palette) is loaded through `loadPage`, and the queue waits until it has arrived before it loads the next page.
- A click on a navigation link also starts that tab's lists, so code and data load side by side instead of one after the other (this is most of the gain over main on a first click: one round trip less).

Clicked 2.5 s and 3.5 s after the page appeared (while the queue runs): Home in 140 and 98 ms. A first click on a tab whose lists the queue has not reached yet still waits for its GET (about 200 to 250 ms phone-like), as on main, but it no longer waits for the code first.

## What caused the delay and what changed

1. **The route view transition** (cross-fade 180 ms plus an 8 px rise of 220 ms) ran on every tab change. Chromium first captures the old page (expensive with glass), then swaps, then animates: content was in the DOM after 80 to 190 ms and fully visible only after 410 to 600 ms, even with everything cached. Tab changes are now an instant cut, as in a native tab bar (`app/prefetch/PrefetchLink.tsx`), and so are the links on Home (Review picks, the waiting picks) and the search palette (measured: Review picks to Picks 26 ms plain, 120 ms phone-like, was 107 ms content and 431 ms fully visible). `useRouteTransition` is gone. The pick card to pick details view transition is unchanged. The sliding pill in the navigation still glides (it never delayed the page).
2. **Code loaded on click.** React Router waits for a lazy page chunk before it moves, so the old page stayed on screen while the chunk loaded. Every page chunk now loads in the background, one at a time, from 1.5 s after the load event (`app/prefetch/routeModules.ts`, `usePrefetchOnIdle`), and at once on pointer enter, focus, touch start and click of a navigation link, ahead of the queue. The router and the prefetch share one import per page; a failed import is forgotten so the click tries again.
3. **Data loaded after the code (a waterfall).** The lists every tab reads first are prefetched (`api/prefetch.ts`) on hover, focus, touch and click, and once the app is idle. A Picks link with filters in its address prefetches that filtered list. The idle prefetch waits until no request is on its way for 1 s, the server is not waking up and none of its own lists is in error (an error elsewhere, such as a pick that no longer exists, does not stop it), then sends one GET at a time (on AWS, parallel requests can each start their own Lambda instance). Prefetch uses the same key and fetch function as the page hook (`queries` in `api/hooks.ts`) and treats an answer younger than 30 s as fresh, so moving the pointer over the navigation never becomes a burst of requests.
4. **Cache too short.** Answers now stay fresh for 30 s (was 15 s) and in memory for 30 minutes (was the default 5), so a tab opened again later shows its last answer at once and refreshes in the background.
5. **Picks drew 19 heavy cards before the first paint** (about 300 ms of script at 4x CPU). The first 4 are drawn in the first frame and the rest on the next frame as a React transition (`pages/picks/progressive.ts`). Back and Forward draw everything at once so the scroll position is restored.
6. **Backend:** the recommendations list loaded and assembled every tip the user ever had, then dropped most of them in Python. The status filter (Home and Picks ask for waiting picks every 30 s) now runs in SQL on the existing `(user_id, status, created_at)` index, with the same expiry rule and the same UTC reading of `now` (`services/recommendations._status_prefilter`, tests in `tests/api/test_api.py`). There was no N+1 query: the list reads its related rows in 5 batched queries.

Not changed, on purpose: ACCEPT BET, DON'T BET, bet intents and every other write. Mutations are never retried, prefetched or cached (`retry: false`, and the prefetch only calls GET). The cold start retry in `api/waking.ts` only acts on 500, 503 and 504 answers, so a warm request costs one `Request.clone()` and nothing else.

Tests: `src/app/prefetch/prefetch.test.tsx` (path to page mapping, shared imports, prefetch once while fresh, GET only, filtered Picks links, idle queue waits for quiet and sends one at a time, ignores errors outside its lists, page code one at a time, a wanted page jumps the queue, cancel, progressive picks) and `e2e/tab-speed.spec.ts`: a tab clicked straight after the first page appears opens within 1500 ms on the dev server with no other page's code on the network, and after the idle prefetch every tab opens within 1000 ms on first visit and 300 ms on repeat, with no view transition and no API call waited for on repeat. On the production build the warmed part measured 30 to 80 ms for every tab.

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
