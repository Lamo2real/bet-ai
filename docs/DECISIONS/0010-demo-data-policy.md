# ADR 0010: DEMO data policy

- Status: Accepted
- Date: 2026-11-29

## Context

No licensed football or odds feed is connected yet (paid providers need approval). The app still needs realistic data to build and test the UI and workflows. The brief forbids inventing real APIs, odds quotes, balances or bookmaker responses.

## Decision

- All seed and test data uses **fictional** entities only: clubs such as "Northbridge FC", "Eastvale Town", "Westmoor Rovers", "Harbour City"; fictional players; fictional bookmakers such as "DemoBook Alpha", "DemoBook Beta"; a fictional "Demo League".
- Every such record carries `dataSource: "DEMO"`. Accounts use `connection: "DEMO"`.
- The UI shows a visible **DEMO** badge (icon plus word) on every screen and every DEMO record, with the tooltip "Made-up example data, not real prices".
- DEMO data is seeded by `apps/api/src/seed/` when `SEED_DEMO=true` (default in dev) and never in production unless explicitly enabled.
- Real names of clubs, players or bookmakers never appear in DEMO data.

## Alternatives

- **Scrape or copy real odds:** violates provider terms and the "no invented data" rule.
- **Real club names with made-up odds:** could be mistaken for real quotes.
- **Empty app until feeds are approved:** blocks UI and workflow development.

## Consequences

- Development and demos are safe and honest.
- When licensed feeds arrive, records switch to `dataSource: "LIVE"` and the badge disappears only for those records.
- Tests can assert the badge is present wherever DEMO records render.
