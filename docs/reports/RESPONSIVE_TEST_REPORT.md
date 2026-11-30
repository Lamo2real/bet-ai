# Responsive and end-to-end test report

Date: 2026-11-30. Suite: `apps/web/e2e` (Playwright 1.65.1), run against the real Python API with the DEMO seed (throwaway PostgreSQL, API on port 4010, Vite on 5199). How to run it: `apps/web/e2e/README.md`.

## Result summary

| Project | Scope | Result |
|---|---|---|
| chromium | full suite (responsive 184, accessibility 40, paper flow 6, settings 8, text size and zoom 7, smoke 6) | 251 passed, 0 failed (9.4 minutes) |
| webkit | smoke subset tagged `@cross` at 390x844 and 1440x900 | 6 passed |
| firefox | same smoke subset | 0 run. Firefox does not start on this machine ("side-by-side configuration is incorrect", the Visual C++ runtime for Playwright's Firefox build is missing). Environment problem, not an app failure. Needs a machine or CI image where Firefox starts. |

Also green: `npx tsc -p tsconfig.json --noEmit`, `npx vitest run` (126 tests), `npx vite build`, backend `ruff check .` and `mypy --strict src/betai`.

## Viewport by page (chromium)

Each cell checks: no horizontal page scroll, the right navigation for the width, headings not clipped, last content not under the navbar, and on Picks the ACCEPT BET and DON'T BET buttons visible, at least 44 px high and not covered. Landscape phones are wider than 767 px, so the app (correctly, by its width rule) shows the tablet rail there.

| Viewport | Navigation | Overview | Picks | Bets | Accounts | Performance | Settings | Health | Help |
|---|---|---|---|---|---|---|---|---|---|
| 320x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 360x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 375x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 390x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 414x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 430x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 480x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 600x800 | bottom navbar | pass | pass | pass | pass | pass | pass | pass | pass |
| 768x1024 | rail | pass | pass | pass | pass | pass | pass | pass | pass |
| 820x1024 | rail | pass | pass | pass | pass | pass | pass | pass | pass |
| 834x1024 | rail | pass | pass | pass | pass | pass | pass | pass | pass |
| 1024x1024 | rail | pass | pass | pass | pass | pass | pass | pass | pass |
| 1180x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1280x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1366x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1440x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1536x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1728x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 1920x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 2560x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 3840x1000 | sidebar | pass | pass | pass | pass | pass | pass | pass | pass |
| 844x390 landscape | rail | pass | pass | pass | pass | pass | pass | pass | pass |
| 932x430 landscape | rail | pass | pass | pass | pass | pass | pass | pass | pass |

Cross-browser smoke (every page opens without sideways scroll with the right navigation, Picks buttons at least 44 px, accept sheet opens and cancels, settings search): webkit 390x844 pass, webkit 1440x900 pass, firefox not run (see above).

## Bugs found by the tests and fixed

| # | Found by | Problem | Fix |
|---|---|---|---|
| 1 | responsive, Bets at 768 to 932 px and landscape | The page scrolled sideways (996 px at 768). Visually hidden text inside the scrolling bets table escaped the table wrapper | `.f-table-wrap` is now a positioned container (`features.css`) |
| 2 | text size 130 percent, Settings at 375 px | Page 4 px too wide: the search box grid had no `minmax(0, 1fr)` column | `.st-page` and `.st-search` use `grid-template-columns: minmax(0, 1fr)` (`settings.css`) |
| 3 | settings spec | Pressing Enter in a limit field opened the "Are you sure?" dialog and the same key press immediately answered it (it hit the Cancel button that got focus), so a risky change could never be confirmed with Enter | Enter now calls `preventDefault()` before saving (`LeafView.tsx`). Unit test added in `SettingsPage.test.tsx` (fails without the fix) |
| 4 | a11y, keyboard on phones | Tab could leave the focused control hidden under the floating bottom navbar (WCAG 2.4.11) | `scroll-padding-block-end` on phones (`shell.css`) |
| 5 | a11y, heading order | Picks jumped from h1 to h3 (card names) | A visually hidden h2 "Your picks" before the list (`PicksPage.tsx`) |
| 6 | axe | The toast container had `aria-label` without a role | `role="region"` (`Toast.tsx`) |

Backend: one small addition, `BETAI_LOCAL_PG_DIR` (`betai/db/local.py`, default unchanged, 4 unit tests, documented in `backend/README.md`) so each run uses its own database.

## Open issues

- Settings tree items (`li[role=treeitem]`) carry a short `aria-label` ("1. Money & Safety") over long visible content; axe reports label-content-name-mismatch. The spec lists this one rule as a known exception. Fix: label only the row, not the whole item.
- The hidden file input in Look & Feel is also exposed as a second "Choose a picture" control next to the visible button (duplicate tab stop for keyboard and screen reader users).
- API rate limit: 300 requests per minute per client. A fast test run reaches it and the app then shows its friendly "could not be loaded" page. The tests wait and press Try again. For people with several tabs open and 30 to 60 second polling the limit may also be reached; worth reviewing.
- DEMO picks expire after about 10 minutes in a long run (shorter than the 30 minute headline), so the text size spec rebuilds the DEMO world first.
- axe `color-contrast` is switched off: text sits on glass over a changing canvas or picture, which axe cannot judge. Contrast needs a manual check per background and glass mode.
- Full-page screenshots show the fixed bottom navbar in the middle of the picture and the fixed background ending after one screen. That is how a full-page capture treats fixed elements, not an app bug.

## Screenshots

Saved in `docs/reports/responsive/screenshots/`: [overview-375](responsive/screenshots/overview-375.png), [overview-768](responsive/screenshots/overview-768.png), [overview-1440](responsive/screenshots/overview-1440.png), [overview-1920](responsive/screenshots/overview-1920.png), [picks-375](responsive/screenshots/picks-375.png), [picks-768](responsive/screenshots/picks-768.png), [picks-1440](responsive/screenshots/picks-1440.png), [picks-1920](responsive/screenshots/picks-1920.png), [settings-375](responsive/screenshots/settings-375.png), [settings-768](responsive/screenshots/settings-768.png), [settings-1440](responsive/screenshots/settings-1440.png), [settings-1920](responsive/screenshots/settings-1920.png). Looked at: picks-375, picks-768, settings-375, settings-1440 (layouts correct, buttons large with icon and words, no overflow).

## Not tested

- Real phones and tablets, touch gestures, real browser zoom and pinch zoom (zoom is emulated with a smaller window and a higher pixel ratio: 200 percent as 640x400 at 2x, 400 percent as 320x256 at 4x, text size 130 percent).
- Safari on iOS (WebKit on desktop only, smoke subset), Firefox (could not start here), Edge, Samsung Internet.
- Screen readers (NVDA, JAWS, VoiceOver, TalkBack). Only the accessibility tree, names and axe were checked.
- Colour contrast of text over the glass and over custom pictures.
- Widths between the listed ones, 3840 px height beyond 1000, print.
- LIVE (real money) paths: there is no live adapter, the option is only checked to be locked.
- Odds-moved re-approval and expired pick flows in the browser (covered by backend tests).

## Independent review fixes (work package F4)

An independent reviewer drove the real app and found 14 defects. Each was reproduced against the real stack, fixed at the root cause and covered by a test that fails without the fix.

| # | Defect | Fix | Test |
|---|---|---|---|
| 1 | Picks, "The numbers" open: page 443 px wide at 320 and 375 (the other-bookmakers table stretched the card's single grid column) | `.rec-card` has `grid-template-columns: minmax(0, 1fr)`, the more-section is `min-inline-size: 0` | `responsive.spec.ts` "expanded pick card @ 320, 375, 768, 1440" (each disclosure, and all four) |
| 2 | Text unreadable over a bright custom picture (1.15:1 to 3.5:1 at dim 30) | Dark glass text plates, solid-enough chip tint, automatic extra darkening for bright pictures with an override | `custom-background.spec.ts` (bright and busy PNG, h1, eyebrow, intros, chips, card line), `luminance.test.ts` |
| 3 | "40%, about 1 in 2" | Tenths from 35% to 65%, otherwise the clearest "1 in N", never more than 5 points off | `format.test.ts` (every decile and the listed boundaries, plus a sweep of 1% to 99%) |
| 4 | Overview "+52.5%" from 4 bets | "Too early to tell (only 4 finished)" below 30 finished bets | `performance.test.ts` |
| 5 | Performance "Not taken" counted waiting picks | Counts only skipped and expired picks, label "Skipped or expired" | `performance.test.ts` |
| 6 | DON'T BET lost on reload within the undo window | Window is 10 s (PRD AC-77). Pending skips are sent with a keepalive request on `pagehide` and when the tab is hidden. Reason chips work inside the window only (the API keeps the first answer for a pick) | `skip-undo.spec.ts` (reload), `declineStore.test.ts` |
| 7 | Skip toast over the next card's decision bar on phones | On phones the skipped row carries the message, countdown, Undo and reasons, so no toast covers anything. Other toasts sit above the sticky bar | `skip-undo.spec.ts` (320 and 375) |
| 8 | No breadcrumbs in the two-pane Settings | Breadcrumbs above the panes | `settings.spec.ts` (1440 and 900) |
| 9 | PAPER and DEMO chips vanished offline; "Paper bets (0)" | "Mode unknown (offline)" chip, no counts until loaded | `offline.spec.ts` |
| 10 | "Defender playing as striker" for a left winger | Real attacking position name | `labels.test.ts` (every position pair from `/v1/meta`) |
| 11 | Raw audit codes, tied events out of order | Plain words for every code the backend writes, ties ordered by how far the bet had got | `audit.test.ts` (scans `backend/src`), `health.spec.ts` |
| 12 | Picks filters clipped at 1440 | Columns at least 12.5 rem, wrap to more rows | `responsive.spec.ts` "picks filters are not clipped" (768 to 1920) |
| 13 | Two sticky bars at once, the next card's bar over its header | Only the card with most of itself on screen sticks its bar (`stickyBar.ts`) | `responsive.spec.ts` "one sticky decision bar at a time" |
| 14 | Wording and consistency (see below) | See below | `wording.spec.ts`, `a11y.spec.ts` "tab order", `settings.spec.ts` |

Finding 14 in detail: Results and System health agree between navigation and page title; demo accounts say "Demo account. Nothing to connect."; the Settings summary says "at least 5% better than the bookmaker's price"; PRD now says 15 MB for pictures and 3 recent picks; the Paper mode chip and Review picks are glass with an orange rim; Tab order on phones is skip link, top bar, page, navbar; the picker says "Your picture is saved on this device only" and a one-time notice with "Choose a picture" appears when the saved setting is CUSTOM but this device has no picture.

Not changed on purpose: the API has no event number in the audit log, so tied events are ordered by the bet lifecycle (an exact fix needs a backend field). A reason chosen after the skip was sent cannot be stored (the reject endpoint keeps the first answer), so reasons are offered during the 10 s window only. Colour contrast over custom pictures is now measured automatically for the page headers, intros, chips and one card line; other card text relies on the automatic darkening and was not measured one by one.
