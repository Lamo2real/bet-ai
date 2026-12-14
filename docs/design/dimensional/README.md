# Dimensional drawings and motion films

One monochrome dimensional drawing per main screen (and the new version pop-up) of the web app, measured from the running app, plus a motion film of each sheet. They are the reference for designing and checking the UI: layout, spacing, grid, sizes, radii, type scale and touch targets. Made with the `dimensional-drawing` and `dimensional-drawing-motion` skills.

Open a sheet in a browser (`sheets/*.html`, no scripts). Each sheet has a title block, general notes and key variables, then one drawing: plan views at phone 390×844, tablet 834×1112 and desktop 1440×900 (first screen), an exploded layer stack, measured component details, a nested-corner detail, radius details, the shadow envelope, the type scale and the variable tables. Every dimension is a code; the tables give the variable and value.

| Dwg | Screen | Sheet | Film |
|---|---|---|---|
| UI-SCR-001 | App shell and navigation (bottom bar, rail, sidebar) | `sheets/001-shell.html` | `films/001-shell.mp4` |
| UI-SCR-002 | Overview | `sheets/002-overview.html` | `films/002-overview.mp4` |
| UI-SCR-003 | Picks (pick card, ACCEPT BET and DON'T BET) | `sheets/003-picks.html` | `films/003-picks.mp4` |
| UI-SCR-004 | Accept sheet and decline (skipped card) | `sheets/004-accept-decline.html` | `films/004-accept-decline.mp4` |
| UI-SCR-005 | My bets | `sheets/005-bets.html` | `films/005-bets.mp4` |
| UI-SCR-006 | Accounts | `sheets/006-accounts.html` | `films/006-accounts.mp4` |
| UI-SCR-007 | Performance (Results): "Is there an edge?" panel and evidence cards (measured as `performance-evidence` and `performance-edge`) | `sheets/007-performance.html` | `films/007-performance.mp4` |
| UI-SCR-008 | Live | `sheets/008-live.html` | `films/008-live.mp4` |
| UI-SCR-009 | Health | `sheets/009-health.html` | `films/009-health.mp4` |
| UI-SCR-010 | Help | `sheets/010-help.html` | `films/010-help.mp4` |
| UI-SCR-011 | Settings orchard (list, two panes, leaf) | `sheets/011-settings.html` | `films/011-settings.mp4` |
| UI-SCR-012 | New version pop-up ("A new version is ready", Later and Update now) over Home, and its one-line form while a skip can be undone | `sheets/012-update.html` | `films/012-update.mp4` |

`films/*.html` are the same films as live pages (they loop in a browser). Each film is 11 s at 1920×1080, 30 fps: close-up on the phone plan while it draws, pull back to all three plan views, the layer stack lifts while the component details draw, then the whole sheet resolves and holds.

## Rebuild

With the API and the web dev server running (`npm run dev`, with `VITE_UPDATE_CHECK=on` in the environment so the new version pop-up can appear in development), from the repo root:

```
node docs/design/dimensional/tools/measure.mjs http://localhost:5173 > docs/design/dimensional/measurements.json
node docs/design/dimensional/tools/build-sheets.mjs
node docs/design/dimensional/tools/build-films.mjs --render
```

`measure.mjs` opens every screen in Chromium at the three widths and records boxes and computed styles. It opens the ACCEPT BET sheet and closes it, and presses DON'T BET then Undo inside the undo window (also for `update-skip`, the pop-up while a skip can be undone), so nothing is sent and no bet is placed. For the `update` screen it answers `/version.json` with a newer build id through `page.route` and makes the tab visible again, so the pop-up opens without waiting 5 minutes; `ONLY=update` measures one screen (merge it into `measurements.json` by key). A screen entry can list `parts`, selectors measured with all their descendants when they sit deeper than the detail walk (the ACCEPT BET sheet uses it for the safer gambling note). `build-sheets.mjs` draws the sheets from `measurements.json` and `tools/sheets.config.mjs` (notes and tables). `build-films.mjs --render` needs `ffmpeg`.

## Audit (2026-12-10)

Everything the drawings showed out of line, and what happened to it. FIXED items are in the source; RECORDED items are kept on purpose.

| # | Finding | Result |
|---|---|---|
| 1 | Card padding differed per card: pick card 20/16 then 24 from 480, match card 20/16 then 20 from 480, feature panels 20 then 24 from 768, bet and result cards 20/16 always, skipped card 16 | FIXED: `--card-pad-block` / `--card-pad-inline` tokens (20/16, 20/20 from 480, 24/24 from 768) used by every card and panel |
| 2 | Navigation insets 10 (bar), 12 (rail) and 16 (sidebar); phone sheet 8 | FIXED: one `--nav-inset` 16 (= phone gutter). The bar and phone sheets line up with the content column, the rail top with the title |
| 3 | Sidebar item radius 14 inside a 28 panel with 12 padding (nested corner should be 16) | FIXED: `calc(var(--radius-xl) - var(--space-3))` |
| 4 | Bar and rail tab radii 20 and 18 were right but hard-coded, navbar radius a raw 26 | FIXED: `--radius-navbar` with derived tab radii |
| 5 | Rail tabs 58 tall with 22 px icons, bar tabs 56 with 24 | FIXED: `--nav-tab-h` 56 and `--nav-tab-icon` 24 for both |
| 6 | Tablet content: 24 px gap after the rail but the fluid gutter (about 23) on the right | FIXED: 24 on both sides |
| 7 | Icon tiles 34 to 60 px with radii 10 to 18 in mixed ratios (44 px tiles 12 and 14, 56 px tiles 16 and 18) | FIXED: radius = size × `--tile-ratio` (0.3) |
| 8 | Raw `999px` pill radii (settings, scrollbar) | FIXED: `--radius-pill` |
| 9 | Bet title links in the table 22 px tall (under the 24 × 24 target size) | FIXED: min height 24 |
| 10 | Picks use 24 between head, list and cards; other pages 32 between sections | RECORDED: Picks is one continuous list of tall cards |
| 11 | Stat tiles and help steps keep pad 20 at every width; filter bar 16; table panels 8/12 | RECORDED: tile, toolbar and table variants (small cards, a toolbar, cells with their own padding) |
| 12 | Settings rhythm 20, leaf title 32, branch titles 19 at weight 640 | RECORDED: the orchard is a two-level tool; the leaf title is that page's heading; branch titles label groups |
| 13 | Health top bar wraps on tablet (about 200 tall, others 144) | RECORDED: the long title plus status chips do not fit 674 px; content-driven |
| 14 | New version pop-up: tablet right and bottom edge on the fluid gutter (about 23) while the content column ends 24 from the edge | FIXED: edge 24 on tablets (GT), 32 on desktops (GD), the phone gutter and NB + NI + 16 above the bottom bar on phones |
| 15 | New version pop-up: lead tile aligned to the top of the text block, not centred on the title line | RECORDED: the same as the notice panels |
| 16 | New version pop-up (2026-12-11): on a 390 px phone the card covered the reason chips of a skipped row while Undo was open | FIXED: one line while a skip can be undone (DETAIL C, measured as `update-skip`), on phones at the top (UT = NI = 16) when at the bottom it would cover a button of the row (Undo, reason chips, Send now) |
| 17 | One-line pop-up: Update now (a pill, radius 22) sat 8 inside a 22 radius card, so the corners did not nest; the 32 px lead sat 12 from the start but 14 from the top | FIXED: the one-line card is a pill (RC = T1 ÷ 2 + PC = 30) and the lead is 14 from the start, centred in the round end |
| 18 | Safer gambling note (2026-12-13): new footer on Home (UI-SCR-002) and a note inside the ACCEPT BET sheet (UI-SCR-004); Help (UI-SCR-010) gained "How betting edge works" | RECORDED: built from existing tokens only (hairline `--color-line`, pad-top 16 on Home and 12 in the sheet, lines 4 apart, text-sm muted), no new small targets. Edge topics reuse the question disclosures. Measured: the Home footer as a block of `overview`; the sheet note (too deep for the detail walk) through the new `parts` option of `measure.mjs`, drawn as DETAIL C on UI-SCR-004 (RG 12, RGL 4, W 318 / 520 / 520, text 14, links 24 tall) |
| 19 | Results evidence (2026-12-13): new "Is there an edge?" panel and evidence cards | FOLLOWED: P1 / P2 card padding, R1 = 22, inner gap 16, evidence grid like the account grid (one column, two on desktop, gap 16). Measured with `ONLY=performance,performance-evidence,performance-edge` and merged by key |
| 20 | Graduated glass foundation (2026-12-14, ADR 0017): sheet handle 36 x 4 at radius 2 (was 40 x 5 at 3, off the grid), chip padding 0 8, meter track 6 at radius 3 (was 10, pill), stat tiles on a three-row grid, mono figures, tab underline 2 px at inset 0 (was 3 px at -1), no handle and 20 top padding on sheets from 768 | FIXED: re-measured all screens with `measure.mjs` against a fresh DEMO stack and rebuilt every sheet. Area screens (page head, plate bands, tick scales) follow in their own branches |
| 21 | Frame budget (2026-12-14, review of the foundation): 16.7 ms p95 at 390 x 844 with 4x CPU throttle, rAF frame times | MEASURED: `/picks` scroll p50 16.7, p95 16.8, 4 of 136 frames over 20 ms, 1 refracting surface (main before the foundation: p95 50, 67 frames over 20 ms, 20 surfaces). ACCEPT BET sheet open (5 opens, 700 ms each): p50 16.7, p95 33.4, 18 of 171 frames over 20 ms. The entrance (LITE, state `entering`) holds 16.7 ms; the slow frames come in the 400 to 1,000 ms after it settles, while the sheet and the bottom bar both refract. OVER BUDGET, open: candidates are keeping a phone-width sheet LITE or limiting the settled refraction to the sheet rim. Noted on UI-SCR-004 |
| 22 | Shell and Home (2026-12-14, Graduated glass): top bar as one row with a fixed chip column, sticky from 768; nav icons 24 to 20 at stroke 1.5, bar padding 6 to 8 (tab radius 20 to 18), sidebar list gap 2 to 4, one nav pill per track; Home stat tiles replaced by the 8/4 desk (money facts list, picks with mini tick scales); section heads one 44 px band 12 above the card (was 16) | FIXED: re-measured with `measure.mjs` against a fresh DEMO stack and rebuilt the sheets. The overview detail now measures `.ov-facts-panel` and `.ov-picks-panel`. Checked the top bar keeps one height on Home, System health and Live matches at 768, 834 and 1024 |
| 23 | Shell and Home review (2026-12-14): the chip text sat 10 above the title baseline (the bell set the column's baseline); on a busy backdrop section titles moved 7 to 8 off the card's inner edge (the band's padding 16); `--bottom-nav-h` stayed 68 while the bar grew to 72 (toasts and the update pop-up sat 4 into the bar); UI-SCR-001 tables still said icon 24, bar pad 6, bar h 68, tab radius 20; on phones the data feeds came before the picks | FIXED: only the chip row takes part in baseline alignment, the bell is centred with -8 margins (chip and title baselines equal at 768, 1024 and 1440); the band adds block padding only; `--bottom-nav-h` = NT + 2 x BP = 72; NAV table I1 20, BP 8, NB 72, R2 18; Home order money, picks, feeds. Re-measured and rebuilt |

No values were invented: anything the source does not define would be marked `[TBD]` on a sheet. The sheets are unbranded and carry no copy, only slot names. All data in the app is DEMO data in paper mode; nothing on the sheets implies real-money betting.
