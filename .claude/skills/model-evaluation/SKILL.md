---
name: model-evaluation
description: Evaluate bet-ai probability models and strategy skills (Brier score, log loss, calibration, ROI with intervals, closing-line value, backtests) with strict leakage checks and honest sample-size reporting. Use when building backtests, evaluation reports or the Strategy Performance metrics.
---

# Model evaluation (bet-ai)

## Where things live

- Metric functions: `backend/src/betai/core/metrics.py` (Brier, log loss, calibration buckets, ROI, yield, CLV, Wilson interval); confidence score in `backend/src/betai/core/confidence.py`.
- Backtest and evaluation code: `backend/src/betai/evaluation/` (point-in-time data, leakage checks, splits, baselines, reports); tests in `backend/tests/evaluation/`.
- Strategies under test: `backend/src/betai/core/strategies/`.
- Performance API: `GET /v1/performance` in `backend/src/betai/api/routes/read.py`, computed by `backend/src/betai/services/performance.py` (`StrategyPerformance` in `backend/src/betai/core/schemas.py`).
- Reports: `docs/reports/backtests/<date>-<strategy>.md`. Plan: `docs/TEST_PLAN.md` section 7.

## Metrics (always with sample size n)

Brier score, log loss, reliability curve (10 buckets), predicted vs actual frequency, ROI and yield with bootstrap 95% intervals, closing-line value only where valid comparable closing odds exist. Slice by market, competition, bookmaker, strategy, confidence band and period.

## Baselines and benchmarks (the model must beat all of them out of sample)

1. Margin-adjusted market probability (raw implied when the market is incomplete).
2. Player's historical rate for the market in the usual role.
3. The margin-free closing line of the same bookmaker on the same events (`closing_market`). If the closing line has the lower log loss, the model has no edge yet, whatever the profit says.
4. The leave-one-out bookmaker consensus at decision time (the Kaunitz rule), with a "beats consensus" column.
5. Stable across walk-forward folds (`evaluation/walkforward.py`, `--walk-forward`), not only on one test split.

Recalibration (`evaluation/calibrate.py`, isotonic) is fitted on VALIDATION only, scored on TEST, and never applied in the live engine.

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
5. `Decimal` and decimal strings for ROI and money, never `float` in `betai.core`.

## Run

```
npm run test:backend -- tests/core
npm run test:backend -- tests/evaluation
npm run test:backend -- tests/api
```
