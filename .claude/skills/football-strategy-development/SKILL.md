---
name: football-strategy-development
description: Create or change a bet-ai strategy skill (pure tactical signal module such as defender-to-attacker) in packages/core/src/strategies, with versioning, abstain rules, evidence and tests. Use when adding, editing or reviewing a strategy skill.
---

# Football strategy development (bet-ai)

Strategy skills turn lineup, role, stats and market inputs into signals. They never fetch data and never bet.

## Where things live

- Skills: `packages/core/src/strategies/<camelCaseKey>.ts`, one file per skill (first one: `defenderToAttacker.ts`), registered in `packages/core/src/strategies/registry.ts`. Contract types in `packages/core/src/strategies/types.ts`; helpers in `positions.ts` and `poisson.ts`.
- Tests: `packages/core/src/strategies/<camelCaseKey>.test.ts` (vitest); shared DEMO fixtures in `packages/core/src/testing/fixtures.ts`.
- Shared types: `packages/core/src/schemas.ts` (`MarketType`, `Position`, `Certainty`, `Evidence`, `StrategyRef`).
- Docs: add or update the skill's section in `docs/STRATEGY_SKILLS.md`.

## Contract (exact current shape in `strategies/types.ts`)

```ts
interface StrategySkill {
  key: string; version: string; name: string; description: string;
  plainDescription: string; // one or two sentences a 12-year-old understands
  relevantMarkets: MarketType[];
  evaluate(input: StrategyInput): StrategyResult; // pure, no I/O
}
// StrategyResult = { kind: 'ABSTAIN', reasons } | { kind: 'SIGNAL', signals, evidence, probabilityAdjustments }
```

## Rules

1. Pure function: no network, DB, clock (pass `nowUtc` in the input), randomness or logging.
2. Abstain when required fields are missing or stale (respect freshness thresholds), when the role is `UNCERTAIN` unless the skill is explicitly designed for it, or when the sample is too small. Abstaining is a correct answer.
3. Label every evidence item `FACT` (provider data), `INFERENCE` (our reading), `STATISTIC` or `MARKET`, with `source` and `observedAtUtc`. Never present an inference as a fact.
4. A role change alone is not a bet. The skill outputs signals and probability adjustments; value is decided by the engine against the price.
5. Feature keys must be stable and unique so the combiner counts correlated features once.
6. Use decimal strings and decimal.js for any probability adjustment. No floats for probabilities passed downstream.
7. Bump `version` (semver) on any behaviour change and record it in `docs/STRATEGY_SKILLS.md`.
8. Skills cannot call execution, MCP tools or the API.

## Required tests

- Fires on a clear positive case (for example `CB` usual position, `ST` match role, `CONFIRMED`).
- Abstains on: missing lineup, `UNCERTAIN` role, stale data, too few matches, irrelevant market.
- Evidence kinds and sources are correct.
- Output validates against the shared types.
- No leakage: inputs observed after `decisionTimeUtc` are rejected.

Test fixtures use fictional DEMO entities only ("Northbridge FC", "DemoBook Alpha").

## Run

```
npm run test -w @bet-ai/core
npm run typecheck
```

Writing style for docs and comments: no em dashes, en dashes or double hyphens as punctuation; ranges with "to".
