# ADR 0006: Decimal strings for money, odds and probabilities

- Status: Accepted
- Date: 2026-11-29

## Context

JavaScript numbers are binary floating point: `0.1 + 0.2` is not `0.3`. Stakes, returns, balances, odds and probabilities feed limits and P&L, where rounding errors are unacceptable. The brief forbids floating-point arithmetic for financial values.

## Decision

- Money, odds and probabilities cross every boundary (API, DB, UI state) as **decimal strings** validated by `DecimalString`, `DecimalOdds` and `Probability` in `packages/core/src/schemas.ts` (up to 8 fractional digits).
- All arithmetic uses **decimal.js** in `packages/core`.
- PostgreSQL stores them as `numeric` with explicit precision; currency is always stored next to the amount (`Money = { amount, currency }`).
- Formatting for display happens only in the UI, at the last moment.

## Alternatives

- **Integer minor units (cents):** fine for fiat, awkward for crypto with 8 decimals and for odds and probabilities.
- **JS numbers with rounding:** error-prone and hard to audit.
- **BigInt:** no fractional support without manual scaling.

## Consequences

- No silent float drift in limits, exposure or P&L.
- Slightly more verbose code (`new Decimal(a).mul(b)`); helpers in core keep it readable.
- Tests must assert string outputs (for example EV of `p=0.28, O=5.00` is `"0.4000"`).
- The confidence score (1 to 100) and factor weights are not money and remain plain numbers.
