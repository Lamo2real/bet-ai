---
name: model-evaluation
description: Evaluate bet-ai probability models and strategy skills (Brier score, log loss, calibration, ROI with intervals, closing-line value, backtests) with strict leakage checks and honest sample-size reporting. Use when building backtests, evaluation reports or the Strategy Performance metrics.
---

# Model evaluation (bet-ai)

## Where things live

- Metric functions: `packages/core/src/metrics.ts` (Brier, log loss, calibration buckets, ROI, yield, CLV, Wilson interval); confidence score in `packages/core/src/confidence.ts`.
- Strategies under test: `packages/core/src/strategies/`.
- Performance API: `GET /v1/performance` in `apps/api/src/routes/` (`StrategyPerformance` in `packages/core/src/schemas.ts`).
- Reports: `docs/reports/backtests/<date>-<strategy>.md`. Plan: `docs/TEST_PLAN.md` section 7.

## Metrics (always with sample size n)

Brier score, log loss, reliability curve (10 buckets), predicted vs actual frequency, ROI and yield with bootstrap 95% intervals, closing-line value only where valid comparable closing odds exist. Slice by market, competition, bookmaker, strategy, confidence band and period.

## Baselines (the model must beat both out of sample)

1. Margin-adjusted market probability (raw implied when the market is incomplete).
2. Player's historical rate for the market in the usual role.

## Leakage checks (fail the run if any trips)

- Splits by kick-off date, never random; test strictly after validation.
- Every input has `observedAtUtc` before `decisionTimeUtc`.
- No post-match tables in pre-match features (allowlist).
- Backtests use the odds snapshot available at decision time; closing odds only for CLV.
- Include postponed, voided and rejected picks (no survivorship bias).
- Model, feature and prediction snapshot versions are immutable.
- Label-shuffle test drops performance to baseline.

## Honesty rules

1. Never claim an edge from a small sample. Below the threshold the UI says "Too early to tell" (`sampleSizeWarning`).
2. Confidence (1 to 100) is not a calibrated probability unless calibration proves it; do not label it as one.
3. Report losing and rejected picks.
4. Use only licensed historical data; until it is approved, evaluate on DEMO data and label every result DEMO.
5. Decimal strings and decimal.js for ROI and money.

## Run

```
npm run test -w @bet-ai/core
npm run test -w @bet-ai/api
```
