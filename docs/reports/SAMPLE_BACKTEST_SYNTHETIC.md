# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `2986e1e00fe95f25`.
- bankroll: 1000.00
- consensus_min_books: 1
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.1.0, formation-change@1.0.2, expected-minutes-mismatch@1.1.0, position-mismatch@1.1.0, advanced-full-back@1.1.0, penalty-responsibility@1.1.0, odds-comparison@1.1.0, market-lag@1.1.0, opponent-weakness@1.1.0, set-piece-responsibility@1.0.0, goalkeeper-change@1.0.0

## Headline

**TOO EARLY TO TELL (40 settled bets, at least 300 needed) | Against the market baseline: INCONCLUSIVE (no clear difference from the baseline) | Against the closing line: NO EDGE YET (the closing line has the lower log loss)**

| Settled bets | Staked | Profit | Yield | 95% interval (bootstrap) | ROI on bankroll | Hit rate |
|---|---|---|---|---|---|---|
| 40 | 255.90 | -19.23 | -0.0751 | -0.6033 to 0.5664 | -0.0192 | 0.2051 |

Thresholds: at least 300 settled bets to judge a yield, at least 200 scored predictions to judge skill. Below that the answer is TOO EARLY TO TELL. A positive number in a small sample is noise, not an edge.

## What is in the data

- Fixtures replayed: 264. Decisions kept: 7939. Skill evaluations that abstained: 61967.
- By outcome: {"INSUFFICIENT_DATA": 170, "NO_BET": 3570, "NO_PRICE": 3210, "RECOMMEND": 989}
- By user action: {"ACCEPT": 192, "NONE": 6950, "REJECT": 797}
- Rejection reasons: {"ALREADY_BET_ON_PLAYER": 228, "DAILY_BET_LIMIT": 569}
- By settlement result: {"LOST": 5092, "VOID": 160, "WON": 2687}
- Rejected recommendations, NO_BET estimates, voids and losers are all kept. Rejected recommendations never count in P&L.

Most common abstain reasons:

- 5764 x This player is not a full-back set to play higher up than usual.
- 5728 x This player is not a defender playing in an attacking role.
- 5690 x His position in this match is in the same group as his usual one (for example centre-back to left-back), so this is not a position mismatch.
- 4686 x The lineup news is older than 30 minutes, so the market has had time to react.
- 4570 x This is not a minutes mismatch: he is neither a usual substitute who starts nor a usual starter on the bench.

### Sample size per skill (all splits)

| Skill | Runs | Estimates | Abstained | Decisions | Tips | Bets | Settled bets | Scored | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| advanced-full-back | 5808 | 36 | 5772 | 183 | 11 | 0 | 0 | 173 | TOO EARLY TO TELL |
| defender-to-attacker | 5808 | 65 | 5743 | 455 | 32 | 2 | 2 | 455 | TOO EARLY TO TELL |
| expected-minutes-mismatch | 5808 | 129 | 5679 | 456 | 145 | 13 | 13 | 447 | TOO EARLY TO TELL |
| formation-change | 5808 | 231 | 5577 | 1657 | 82 | 17 | 17 | 1600 | TOO EARLY TO TELL |
| goalkeeper-change | 5808 | 33 | 5775 | 33 | 5 | 2 | 2 | 33 | TOO EARLY TO TELL |
| market-lag | 5808 | 110 | 5698 | 595 | 345 | 35 | 35 | 590 | TOO EARLY TO TELL |
| odds-comparison | 5808 | 455 | 5353 | 700 | 293 | 109 | 109 | 652 | TOO EARLY TO TELL |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 33 | 6 | 6 | 3408 | TOO EARLY TO TELL |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 17 | 3 | 3 | 45 | TOO EARLY TO TELL |
| position-mismatch | 5808 | 15 | 5793 | 83 | 0 | 0 | 0 | 83 | TOO EARLY TO TELL |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 26 | 5 | 5 | 253 | TOO EARLY TO TELL |

Runs: starters the skill looked at. Estimates: runs that gave a probability. A decision is one estimate checked against a price. Tips: decisions the value check recommended. Bets: tips the simulated user accepted.

These counts come from a fictional, generated league. The generator plants each scenario on purpose, so a skill that looks good here only shows that the code runs as designed. Synthetic data proves nothing about real profit.

## Probability quality (headline slice)

| Scored | Brier (lower is better) | Log loss | Mean predicted | Observed frequency |
|---|---|---|---|---|
| 1762 | 0.1719 | 0.5415 | 0.3616 | 0.3422 |

Reliability curve: when the model says X, does it happen X of the time?

| Bucket | Count | Mean predicted | Observed |
|---|---|---|---|
| 0.0000 to 0.1000 | 347 | 0.0527 | 0.0922 |
| 0.1000 to 0.2000 | 306 | 0.1470 | 0.1471 |
| 0.2000 to 0.3000 | 240 | 0.2466 | 0.2250 |
| 0.3000 to 0.4000 | 201 | 0.3455 | 0.3333 |
| 0.4000 to 0.5000 | 152 | 0.4488 | 0.4474 |
| 0.5000 to 0.6000 | 121 | 0.5493 | 0.4711 |
| 0.6000 to 0.7000 | 106 | 0.6526 | 0.5755 |
| 0.7000 to 0.8000 | 121 | 0.7492 | 0.7107 |
| 0.8000 to 0.9000 | 81 | 0.8554 | 0.7284 |
| 0.9000 to 1.0000 | 87 | 0.9357 | 0.8506 |

## Baselines

| Baseline | Rows | Model Brier | Baseline Brier | Skill | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|
| market | 798 | 0.1804 | 0.1796 | -0.0045 | -0.0059 to 0.0073 | INCONCLUSIVE (no clear difference from the baseline) |
| league_base_rate | 1554 | 0.1639 | 0.1687 | 0.0285 | -0.0104 to 0.0005 | INCONCLUSIVE (no clear difference from the baseline) |
| closing_market | 798 | 0.1804 | 0.1755 | -0.0279 | -0.0013 to 0.0105 | INCONCLUSIVE (no clear difference from the baseline) |

Skill = 1 minus (model score / baseline score). Positive means better than the baseline. The difference interval is a paired bootstrap of the per-row Brier difference (below 0 favours the model). Each event is scored once: when a skill prices both sides of a two-way market (OVER and UNDER, YES and NO), only the OVER or YES side counts. Rows from skills whose estimate is the market consensus itself (market-lag, odds-comparison) are left out of the market and closing_market comparisons.

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: -19.23 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 40 | 0.1355 | 0.3500 | 0.0430 to 0.2309 |
| recommendations | 189 | 0.1872 | 0.5291 | 0.1547 to 0.2218 |

Only where a later OPEN price from the same bookmaker and selection exists.

## Benchmark: the closing line

**If the closing line has a lower log loss than the model on the same events, the model has no edge yet, whatever the profit says.**

| Skill | Events | Model log loss | Closing log loss | Model Brier | Closing Brier | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| all skills | 798 | 0.5398 | 0.5290 | 0.1804 | 0.1755 | -0.0013 to 0.0105 | NO EDGE YET: the closing line has the lower log loss on the same events |
| advanced-full-back@1.1.0 | 12 | 0.3573 | 0.2728 | 0.1047 | 0.0686 | 0.0038 to 0.0741 | NO EDGE YET: the closing line has the lower log loss on the same events |
| defender-to-attacker@1.1.0 | 105 | 0.5411 | 0.5497 | 0.1806 | 0.1850 | -0.0151 to 0.0063 | TOO EARLY TO TELL (105 events, at least 200 needed) |
| expected-minutes-mismatch@1.1.0 | 134 | 0.4651 | 0.4522 | 0.1494 | 0.1451 | -0.0105 to 0.0186 | NO EDGE YET: the closing line has the lower log loss on the same events |
| formation-change@1.0.2 | 89 | 0.5203 | 0.4351 | 0.1744 | 0.1375 | 0.0039 to 0.0694 | NO EDGE YET: the closing line has the lower log loss on the same events |
| goalkeeper-change@1.0.0 | 9 | 0.7325 | 0.6287 | 0.2588 | 0.2186 | -0.0513 to 0.1204 | NO EDGE YET: the closing line has the lower log loss on the same events |
| market-lag@1.1.0 | 82 | 0.4119 | 0.3938 | 0.1342 | 0.1259 | 0.0006 to 0.0172 | NO EDGE YET: the closing line has the lower log loss on the same events |
| odds-comparison@1.1.0 | 116 | 0.4690 | 0.4634 | 0.1488 | 0.1453 | -0.0025 to 0.0102 | NO EDGE YET: the closing line has the lower log loss on the same events |
| opponent-weakness@1.1.0 | 366 | 0.5818 | 0.5875 | 0.1971 | 0.1979 | -0.0077 to 0.0061 | INCONCLUSIVE (lower log loss, but the Brier difference interval includes zero) |
| penalty-responsibility@1.1.0 | 9 | 0.5424 | 0.7143 | 0.1824 | 0.2532 | -0.1822 to 0.0297 | TOO EARLY TO TELL (9 events, at least 200 needed) |
| position-mismatch@1.1.0 | 18 | 0.1536 | 0.1469 | 0.0377 | 0.0328 | -0.0031 to 0.0158 | NO EDGE YET: the closing line has the lower log loss on the same events |
| set-piece-responsibility@1.0.0 | 56 | 0.6042 | 0.5733 | 0.2038 | 0.1934 | -0.0177 to 0.0373 | NO EDGE YET: the closing line has the lower log loss on the same events |

Closing line: the last OPEN prices of both sides at the same bookmaker between the decision and kickoff, with the margin removed. If the closing line has the lower log loss, the model has no edge yet, whatever the profit says. The "all skills" row leaves out skills whose estimate is the decision-time market itself (market-lag, odds-comparison); their own row only shows how the decision-time market compares with the close.

## Benchmark: the bookmaker consensus (Kaunitz rule)

Minimum other bookmakers for a consensus: 1.

| Skill | Events | Model log loss | Consensus log loss | Model Brier | Consensus Brier | Brier diff 95% interval | Beats consensus |
|---|---|---|---|---|---|---|---|
| all skills | 798 | 0.5398 | 0.5379 | 0.1804 | 0.1795 | -0.0055 to 0.0075 | NO |
| advanced-full-back@1.1.0 | 12 | 0.3573 | 0.2970 | 0.1047 | 0.0820 | -0.0057 to 0.0599 | NO |
| defender-to-attacker@1.1.0 | 105 | 0.5411 | 0.5860 | 0.1806 | 0.2006 | -0.0334 to -0.0054 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 134 | 0.4651 | 0.4720 | 0.1494 | 0.1544 | -0.0261 to 0.0146 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 89 | 0.5203 | 0.4461 | 0.1744 | 0.1427 | -0.0001 to 0.0632 | NO |
| goalkeeper-change@1.0.0 | 9 | 0.7325 | 0.6278 | 0.2588 | 0.2176 | -0.0433 to 0.1166 | NO |
| opponent-weakness@1.1.0 | 366 | 0.5818 | 0.5860 | 0.1971 | 0.1974 | -0.0073 to 0.0069 | UNCLEAR |
| penalty-responsibility@1.1.0 | 9 | 0.5424 | 0.7148 | 0.1824 | 0.2545 | -0.1769 to 0.0218 | TOO EARLY TO TELL |
| position-mismatch@1.1.0 | 18 | 0.1536 | 0.1526 | 0.0377 | 0.0343 | -0.0042 to 0.0131 | NO |
| set-piece-responsibility@1.0.0 | 56 | 0.6042 | 0.5688 | 0.2038 | 0.1909 | -0.0141 to 0.0381 | NO |

The rule itself (back a price above 1 / (consensus minus 0.05)): 60 bets out of 920 events with a consensus, flat yield -0.1355 (95% interval -0.6217 to 0.4442), hit rate 0.1864. Flat 1 unit per bet, each event once. The rule needs no model at all; a model should beat it before it is trusted.

Consensus: at decision time, the mean margin-free probability of every OTHER bookmaker that priced both sides (leave one out: the bookmaker whose price was taken is left out). It needs at least the configured number of bookmakers. Skills whose estimate is the consensus itself are left out of this comparison.

## Closing line value deciles and expected value by odds band

> **NOT VALIDATED: on synthetic DEMO data these groups only show that the code runs. They say nothing about real prices.**

### By closing line value decile (recommendations)

| Decile | CLV from | CLV to | Count | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|---|
| 1 | -0.3876 | 0.0000 | 18 | -0.1193 | 0.6139 | -1.0000 to 3.4317 | 0.1176 |
| 2 | 0.0000 | 0.0000 | 19 | 0.0000 | 0.1984 | -0.9063 to 1.8063 | 0.2105 |
| 3 | 0.0000 | 0.0000 | 19 | 0.0000 | 0.5463 | -0.6168 to 2.0847 | 0.3158 |
| 4 | 0.0000 | 0.0000 | 19 | 0.0000 | -0.4732 | -1.0000 to 0.2358 | 0.1579 |
| 5 | 0.0000 | 0.0777 | 19 | 0.0186 | 0.8468 | -0.4716 to 2.5989 | 0.3333 |
| 6 | 0.0945 | 0.2513 | 19 | 0.1883 | 0.3368 | -0.1363 to 0.8200 | 0.7059 |
| 7 | 0.2565 | 0.3312 | 19 | 0.2868 | -0.4158 | -0.8579 to 0.1579 | 0.2632 |
| 8 | 0.3333 | 0.4094 | 19 | 0.3788 | 0.3495 | -0.1821 to 0.8579 | 0.5789 |
| 9 | 0.4094 | 0.5117 | 19 | 0.4454 | 0.6763 | -0.3768 to 1.7500 | 0.3684 |
| 10 | 0.5173 | 0.7882 | 19 | 0.6571 | -0.7474 | -1.0000 to -0.2421 | 0.0526 |

### Expected value by odds band (recommendations)

| Odds band | Count | Mean EV | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|
| 1.01 to 1.49 | 10 | 0.1195 | 0.1741 | 0.2100 | -0.0700 to 0.3730 | 0.9000 |
| 1.50 to 1.99 | 14 | 0.1146 | 0.1221 | 0.0829 | -0.3593 to 0.5007 | 0.6154 |
| 2.00 to 2.99 | 39 | 0.1852 | 0.2353 | 0.0813 | -0.2674 to 0.4223 | 0.4474 |
| 3.00 to 4.99 | 28 | 0.2708 | 0.3187 | 0.7204 | -0.0350 to 1.4593 | 0.4444 |
| 5.00 and up | 98 | 0.2897 | 0.1411 | 0.0968 | -0.5119 to 0.8214 | 0.1134 |

Every recommendation in the headline slice at a flat 1 unit stake (not the simulated user's bets). If value is real, higher CLV deciles should earn more; a pattern on a small or synthetic sample is noise.

## Isotonic recalibration (offline only)

| Skill | Fit rows | Test rows | Blocks | Brier before | Brier after | Log loss before | Log loss after | Note |
|---|---|---|---|---|---|---|---|---|
| advanced-full-back@1.1.0 | 36 | 20 | 5 | 0.1521 | 0.1512 | 0.4689 | 0.4785 | n/a |
| defender-to-attacker@1.1.0 | 105 | 105 | 9 | 0.1806 | 0.1832 | 0.5411 | 0.5926 | n/a |
| expected-minutes-mismatch@1.1.0 | 150 | 134 | 9 | 0.1494 | 0.1509 | 0.4651 | 0.4659 | n/a |
| formation-change@1.0.2 | 466 | 330 | 10 | 0.2111 | 0.2039 | 0.7162 | 0.6319 | n/a |
| goalkeeper-change@1.0.0 | 8 | 9 | n/a | n/a | n/a | n/a | n/a | Not fitted: 8 validation rows, at least 30 needed. |
| market-lag@1.1.0 | 109 | 82 | 6 | 0.1342 | 0.1307 | 0.4119 | 0.4044 | n/a |
| odds-comparison@1.1.0 | 118 | 116 | 9 | 0.1488 | 0.1533 | 0.4690 | 0.4833 | n/a |
| opponent-weakness@1.1.0 | 915 | 867 | 24 | 0.1655 | 0.1658 | 0.5113 | 0.5127 | n/a |
| penalty-responsibility@1.1.0 | 6 | 9 | n/a | n/a | n/a | n/a | n/a | Not fitted: 6 validation rows, at least 30 needed. |
| position-mismatch@1.1.0 | 14 | 30 | n/a | n/a | n/a | n/a | n/a | Not fitted: 14 validation rows, at least 30 needed. |
| set-piece-responsibility@1.0.0 | 49 | 60 | 4 | 0.1995 | 0.2768 | 0.5941 | 1.2854 | n/a |

All fitted skills on the test split (1714 rows): Brier 0.1724 to 0.1742, log loss 0.5438 to 0.5563.

Monotone map fitted per skill version on the validation split only, scored on the test split. Offline evaluation only: the live engine does not apply it.

## Blend of model and market (offline only)

Live weights (benter-blend-0.1.0): model 0.3, market 0.7 (illustrative, not fitted). Validation rows 952, test rows 798.

Fitted on the validation split: model 0.5000, market 0.5000.

| Probability | Validation log loss | Test log loss |
|---|---|---|
| Fitted weights | 0.5011 | 0.5301 |
| Live weights | 0.5026 | 0.5313 |
| Market alone | 0.5104 | 0.5383 |
| Model alone | 0.5104 | 0.5398 |

Weights fitted on the validation split by log loss (coarse grid, then a finer one), scored on the test split. Offline evaluation only: the live engine keeps its versioned weights.

## Walk-forward folds

Mode: expanding, 4 folds, first 0.5 of fixtures before the first test window, purge gap 7 days. Leakage findings: 0.

| Fold | Test window | Test fixtures | Scored | Brier | Log loss | Model / closing log loss (same events) | Recalibrated log loss | Bets | Yield |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-03-11 to 2026-04-15 | 33 | 951 | 0.1728 | 0.5240 | 0.5474 / 0.5272 (n 450) | 0.5784 | 30 | 0.7158 |
| 2 | 2026-04-22 to 2026-05-20 | 30 | 1120 | 0.1707 | 0.5782 | 0.5203 / 0.5090 (n 535) | 0.5731 | 24 | -0.4603 |
| 3 | 2026-05-27 to 2026-07-01 | 30 | 1160 | 0.1592 | 0.4854 | 0.5100 / 0.5013 (n 511) | 0.5020 | 25 | -0.2717 |
| 4 | 2026-07-08 to 2026-08-05 | 30 | 1050 | 0.1736 | 0.5617 | 0.5500 / 0.5418 (n 483) | 0.5652 | 25 | 0.2754 |

Stability across folds:

- Brier: mean 0.1691, from 0.1592 to 0.1736 (4 folds)
- Log loss: mean 0.5373, from 0.4854 to 0.5782 (4 folds)
- Yield: mean 0.0648, from -0.4603 to 0.7158 (4 folds)
- Folds where the model beat the closing line: 0 of 4. Folds where it beat the market at decision time: 1 of 4.
- The closing line had the lower log loss in every fold: no edge yet.

Each fold is scored on its own later test window only. A model must beat the closing line in every fold, not on average, before anyone calls it an edge.

## Leakage and information checks

- Leakage findings that failed the run: 0.
- Label shuffle: Brier 0.1647 with real labels versus 0.3020 with shuffled labels (predictions carry information about outcomes).

## Breakdowns

Slices are small. Read the verdict column, not the yield.

### By split (all decisions)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| PURGED | 218 | 216 | 0.1604 | 2 | 1.6121 | -1.0000 to 2.3000 | TOO EARLY TO TELL |
| TEST | 1790 | 1762 | 0.1719 | 40 | -0.0751 | -0.6033 to 0.5664 | TOO EARLY TO TELL |
| TRAIN | 3947 | 3785 | 0.1630 | 108 | 0.1267 | -0.3761 to 0.6401 | TOO EARLY TO TELL |
| VALIDATION | 1984 | 1976 | 0.1623 | 42 | -0.5056 | -0.8459 to -0.0736 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 240 | 236 | 0.1326 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_ASSIST | 100 | 100 | 0.1093 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 19.5 | 2 | 2 | 0.7680 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 29.5 | 8 | 8 | 0.2622 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 39.5 | 17 | 17 | 0.2177 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 49.5 | 28 | 28 | 0.2812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 59.5 | 17 | 17 | 0.2286 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 325 | 316 | 0.1687 | 21 | 0.4301 | -0.5269 to 1.5079 | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 267 | 262 | 0.1970 | 12 | -0.3185 | -1.0000 to 0.5825 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 183 | 181 | 0.1656 | 3 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 253 | 249 | 0.2214 | 2 | 0.2364 | -1.0000 to 1.9300 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 214 | 210 | 0.1073 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 0.5 | 49 | 49 | 0.2014 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 1.5 | 45 | 45 | 0.2505 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 2.5 | 42 | 42 | 0.1861 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 1790 | 1762 | 0.1719 | 40 | -0.0751 | -0.6033 to 0.5664 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 373 | 373 | 0.1614 | 16 | -0.1994 | -1.0000 to 0.6696 | TOO EARLY TO TELL |
| Demo Book Beta | 321 | 321 | 0.2071 | 11 | 0.6932 | -0.5043 to 2.3356 | TOO EARLY TO TELL |
| Demo Book Delta | 131 | 125 | 0.1567 | 3 | 1.1474 | -1.0000 to 4.3800 | TOO EARLY TO TELL |
| Demo Book Gamma | 190 | 185 | 0.1493 | 10 | -0.8591 | -1.0000 to -0.5714 | TOO EARLY TO TELL |
| no price | 775 | 766 | 0.1705 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| advanced-full-back@1.1.0 | 20 | 20 | 0.1521 | 0 | n/a | n/a | TOO EARLY TO TELL |
| defender-to-attacker@1.1.0 | 105 | 105 | 0.1806 | 1 | 1.7000 | n/a | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 134 | 134 | 0.1494 | 4 | 0.2891 | -1.0000 to 1.7801 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 330 | 330 | 0.2111 | 2 | 0.9450 | -1.0000 to 2.8900 | TOO EARLY TO TELL |
| goalkeeper-change@1.0.0 | 9 | 9 | 0.2588 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| market-lag@1.1.0 | 82 | 82 | 0.1342 | 8 | -0.4326 | -1.0000 to 0.7075 | TOO EARLY TO TELL |
| odds-comparison@1.1.0 | 126 | 116 | 0.1488 | 21 | -0.2232 | -1.0000 to 0.9112 | TOO EARLY TO TELL |
| opponent-weakness@1.1.0 | 885 | 867 | 0.1655 | 1 | 2.2800 | n/a | TOO EARLY TO TELL |
| penalty-responsibility@1.1.0 | 9 | 9 | 0.1824 | 0 | n/a | n/a | TOO EARLY TO TELL |
| position-mismatch@1.1.0 | 30 | 30 | 0.1143 | 0 | n/a | n/a | TOO EARLY TO TELL |
| set-piece-responsibility@1.0.0 | 60 | 60 | 0.1995 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 40 to 59 | 1 | 1 | 0.6999 | 0 | n/a | n/a | TOO EARLY TO TELL |
| 60 to 79 | 413 | 401 | 0.1564 | 33 | -0.0700 | -0.6745 to 0.6596 | TOO EARLY TO TELL |
| 80 to 100 | 601 | 594 | 0.1832 | 7 | -0.0920 | -1.0000 to 1.0899 | TOO EARLY TO TELL |
| no score | 775 | 766 | 0.1705 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 534 | 532 | 0.1654 | 10 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| 2026-07 | 1004 | 978 | 0.1763 | 25 | 0.1700 | -0.5694 to 0.9679 | TOO EARLY TO TELL |
| 2026-08 | 252 | 252 | 0.1684 | 5 | 0.5332 | -1.0000 to 2.2281 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
