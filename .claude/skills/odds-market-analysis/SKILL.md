---
name: odds-market-analysis
description: Work on bet-ai odds math and market comparison (implied probability, margin removal, expected value, price equivalence, odds movement tolerance) using decimal strings and decimal.js. Use when touching odds, value or market normalisation code.
---

# Odds and market analysis (bet-ai)

## Where things live

- Math: `packages/core/src/odds.ts` (implied, EV, margin), `packages/core/src/decimal.ts` (decimal.js helpers), `packages/core/src/revalidate.ts` (ACCEPT BET revalidation and odds tolerance), `packages/core/src/opportunity.ts`; tests in `*.test.ts` next to them.
- Types: `MarketSpec`, `OddsQuote`, `DecimalOdds`, `Probability`, `DecimalString` in `packages/core/src/schemas.ts`.
- Adapters and normalisation: `apps/api/src/adapters/`.
- Provider facts: `docs/PROVIDER_CAPABILITY_MATRIX.md`. Never invent endpoints or quotes.

## Formulas (decimal odds O, estimated probability p)

- Raw implied probability = `1 / O`.
- Expected value per unit = `p * O - 1` (for `p = 0.28`, `O = 5.00`: `"0.4000"`).
- Margin-adjusted probability for selection i = `(1/O_i) / sum(1/O_j)`, **only** when every selection of the comparable market is priced by the same source at about the same time. Otherwise return `null` and say why.
- Odds movement check at ACCEPT BET: relative drop `(seen - current) / seen` compared with `picks.maxOddsMovement`; beyond tolerance means `NEEDS_REAPPROVAL`.

## Rules

1. Decimal strings in and out; decimal.js inside. Never `Number()` for arithmetic on money, odds or probabilities. Round only for display.
2. Two quotes are equivalent only if event, player, market type, line, selection, settlement rules and void conditions all match. Otherwise `equivalent: false` with a reason.
3. Every quote keeps `bookmaker`, `capturedAtUtc`, `marketStatus` and `dataSource`. Stale or `SUSPENDED` quotes are not used for value.
4. EV is an estimate: always surface assumptions (margin, void rules, currency, fees).
5. Probability and confidence are different things. Never derive one from the other.
6. DEMO quotes use fictional bookmakers and carry `dataSource: "DEMO"`.

## Required tests

- Implied, EV and margin-adjusted values at known points, as exact strings.
- Margin removal returns `null` for incomplete markets.
- Float traps (`0.1 + 0.2`) produce exact results.
- Tolerance boundary: exactly at tolerance passes, just beyond fails.

## Run

```
npm run test -w @bet-ai/core
npm run test -w @bet-ai/api
```
