# ADR 0009: Settings organised as an orchard

- Status: Accepted
- Date: 2026-11-29

## Context

Settings cover money limits, stake rules, pick thresholds, competitions, alerts, accounts and appearance. A long flat list overwhelms a non-expert, and some settings are dangerous (raising limits, switching to real money, turning off STOP BETTING). The UI must pass the "12-year-old test".

## Decision

Organise settings in a fixed four-level hierarchy with a plain-language preview:

- **Orchard** (category): 1 Money & Safety, 2 Picks & Strategy, 3 Accounts & Alerts, 4 Look & Feel. These map to `Settings.money`, `Settings.picks`, `Settings.alerts` and `Settings.appearance` in `packages/core/src/schemas.ts`, and to the reset sections of `POST /v1/settings/reset`.
- **Tree** (topic), **Branch** (group of related controls), **Leaf** (one setting).
- **Fruit:** a live plain-language sentence under each leaf describing its effect ("With this, the biggest single bet is EUR 10.00").

Always present: breadcrumb, search across all leaves with synonyms, "Reset this branch to safe values", undo after every change, confirmation for dangerous changes. Desktop shows tree plus panel; phones drill down one level per screen. The full leaf map is in `docs/PRD.md` section 6.12.

## Alternatives

- **Flat list with sections:** long scrolling, hard to find things on phones.
- **Tabs only:** too shallow for the number of settings.
- **Wizard:** good for first run, poor for later changes.

## Consequences

- Every settings field has exactly one home, which tests can check.
- The Fruit text must be written and maintained for every leaf; it doubles as help text.
- Adding a setting requires choosing its orchard, tree and branch, which keeps the structure tidy.
