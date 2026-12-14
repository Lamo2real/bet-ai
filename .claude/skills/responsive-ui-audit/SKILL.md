---
name: responsive-ui-audit
description: Audit and test the bet-ai web app (apps/web) for responsive layout, accessibility (WCAG 2.2 AA) and idiot-proof wording across the exact viewport list, using the Playwright suite in apps/web/e2e. Use after any UI change or when asked to check mobile, tablet or desktop layouts.
---

# Responsive UI audit (bet-ai)

## Where things live

- Web app: `apps/web/src/`. E2E and responsive tests: `apps/web/e2e/` (Playwright config with one project per viewport).
- Screenshots: `apps/web/e2e/.artifacts/` (gitignored). Report: `docs/reports/responsive/YYYY-MM-DD.md`.
- Requirements: `docs/PRD.md` (FR-160 to FR-174, NFR-1 to NFR-16); wireframes and states: `docs/USER_JOURNEYS.md`; test plan: `docs/TEST_PLAN.md` section 5.

## Viewports (all required)

- Phones: 320, 360, 375, 390, 414, 430, 480
- Tablets: 600, 768, 820, 834, 1024, 1180
- Laptops and desktops: 1280, 1366, 1440, 1536, 1728, 1920, 2560, 3840
- Plus: phone and tablet landscape, 200% zoom (640 x 400 at `deviceScaleFactor: 2`), text scale 130%, intermediate 700, 900, 1100.

## Checks at every viewport

1. No horizontal page scroll (`scrollWidth <= innerWidth`).
2. No clipped or overlapping text and controls.
3. Navigation: phones show the bottom navbar (Home, Picks, Bets, Live, More), never a sidebar; tablets the rail; desktops the sidebar.
4. ACCEPT BET and DON'T BET visible, at least 44 x 44 px, not covered by the navbar, icon plus word.
5. All targets at least 24 x 24 px. Focus visible and not hidden by sticky bars.
6. Status never by colour alone (chip = icon + word). DEMO and PAPER chips visible.
7. Tables become cards below 768 px (Bet History).
8. Loading, empty, error, disabled and confirmation states exist and read well.
9. Glass: Full in Chromium, blur fallback in WebKit and Firefox, Off mode readable; contrast at least 4.5:1 for text.
10. Wording passes the 12-year-old test: plain words first, jargon second with a "What does this mean?" help.

## Dimensional drawings

Spacing, grid, sizes, radii and type are measured against the sheets in `docs/design/dimensional/` (one per main screen). Run `node docs/design/dimensional/tools/measure.mjs <web url>` with the app running, compare with the sheet tables, fix in shared tokens (`apps/web/src/styles/tokens.css`), then rebuild the sheets and films (see the README there).

## Commands

```
npm test                                          # web component tests (vitest)
npm run test:e2e                                  # full Playwright suite
npm run test:e2e -- --project=phone-375           # one viewport
```

Do not add dependencies without user approval. The axe-core rules engine (`@axe-core/playwright`, roadmap decision 7) runs in `e2e/axe.spec.ts` on every page and the main open states; keep it passing with no disabled rules. Report every failing viewport with page, issue and fix, and re-run the suite after fixes.
