# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `6f39844c74873280`.
- bankroll: 1000.00
- consensus_min_books: 1
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.0.0, formation-change@1.0.2, expected-minutes-mismatch@1.1.0, position-mismatch@1.0.0, advanced-full-back@1.0.0, penalty-responsibility@1.0.0, odds-comparison@1.1.0, market-lag@1.1.0, opponent-weakness@1.1.0, set-piece-responsibility@1.0.0

## Headline

**TOO EARLY TO TELL (40 settled bets, at least 300 needed) | Against the market baseline: INCONCLUSIVE (no clear difference from the baseline) | Against the closing line: NO EDGE YET (the closing line has the lower log loss)**

| Settled bets | Staked | Profit | Yield | 95% interval (bootstrap) | ROI on bankroll | Hit rate |
|---|---|---|---|---|---|---|
| 40 | 200.00 | -0.90 | -0.0045 | -0.7138 to 1.0088 | -0.0009 | 0.1750 |

Thresholds: at least 300 settled bets to judge a yield, at least 200 scored predictions to judge skill. Below that the answer is TOO EARLY TO TELL. A positive number in a small sample is noise, not an edge.

## What is in the data

- Fixtures replayed: 264. Decisions kept: 7889. Skill evaluations that abstained: 56207.
- By outcome: {"INSUFFICIENT_DATA": 170, "NO_BET": 1882, "NO_PRICE": 3208, "RECOMMEND": 2629}
- By user action: {"ACCEPT": 194, "NONE": 5260, "REJECT": 2435}
- Rejection reasons: {"ALREADY_BET_ON_PLAYER": 368, "DAILY_BET_LIMIT": 2067}
- By settlement result: {"LOST": 5049, "VOID": 160, "WON": 2680}
- Rejected recommendations, NO_BET estimates, voids and losers are all kept. Rejected recommendations never count in P&L.

Most common abstain reasons:

- 5764 x This player is not a full-back set to play higher up than usual.
- 5728 x This player is not a defender playing in an attacking role.
- 5690 x His position in this match is in the same group as his usual one (for example centre-back to left-back), so this is not a position mismatch.
- 4686 x The lineup news is older than 30 minutes, so the market has had time to react.
- 4610 x This is not a minutes mismatch: he is neither a usual substitute who starts nor a usual starter on the bench.

### Sample size per skill (all splits)

| Skill | Runs | Estimates | Abstained | Decisions | Tips | Bets | Settled bets | Scored | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| advanced-full-back | 5808 | 36 | 5772 | 181 | 55 | 2 | 2 | 171 | TOO EARLY TO TELL |
| defender-to-attacker | 5808 | 65 | 5743 | 455 | 259 | 7 | 7 | 455 | TOO EARLY TO TELL |
| expected-minutes-mismatch | 5808 | 128 | 5680 | 455 | 453 | 24 | 24 | 446 | TOO EARLY TO TELL |
| formation-change | 5808 | 231 | 5577 | 1657 | 259 | 23 | 23 | 1600 | TOO EARLY TO TELL |
| market-lag | 5808 | 96 | 5712 | 581 | 361 | 3 | 3 | 576 | TOO EARLY TO TELL |
| odds-comparison | 5808 | 455 | 5353 | 700 | 408 | 59 | 59 | 652 | TOO EARLY TO TELL |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 644 | 58 | 58 | 3408 | TOO EARLY TO TELL |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 44 | 2 | 2 | 45 | TOO EARLY TO TELL |
| position-mismatch | 5808 | 15 | 5793 | 83 | 5 | 1 | 1 | 83 | TOO EARLY TO TELL |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 141 | 15 | 15 | 253 | TOO EARLY TO TELL |

Runs: starters the skill looked at. Estimates: runs that gave a probability. A decision is one estimate checked against a price. Tips: decisions the value check recommended. Bets: tips the simulated user accepted.

These counts come from a fictional, generated league. The generator plants each scenario on purpose, so a skill that looks good here only shows that the code runs as designed. Synthetic data proves nothing about real profit.

## Probability quality (headline slice)

| Scored | Brier (lower is better) | Log loss | Mean predicted | Observed frequency |
|---|---|---|---|---|
| 1740 | 0.1710 | 0.5396 | 0.3615 | 0.3443 |

Reliability curve: when the model says X, does it happen X of the time?

| Bucket | Count | Mean predicted | Observed |
|---|---|---|---|
| 0.0000 to 0.1000 | 346 | 0.0525 | 0.0896 |
| 0.1000 to 0.2000 | 300 | 0.1467 | 0.1433 |
| 0.2000 to 0.3000 | 244 | 0.2472 | 0.2336 |
| 0.3000 to 0.4000 | 189 | 0.3449 | 0.3439 |
| 0.4000 to 0.5000 | 150 | 0.4477 | 0.4467 |
| 0.5000 to 0.6000 | 116 | 0.5493 | 0.4828 |
| 0.6000 to 0.7000 | 106 | 0.6513 | 0.5755 |
| 0.7000 to 0.8000 | 121 | 0.7491 | 0.7107 |
| 0.8000 to 0.9000 | 79 | 0.8550 | 0.7215 |
| 0.9000 to 1.0000 | 89 | 0.9347 | 0.8539 |

## Baselines

| Baseline | Rows | Model Brier | Baseline Brier | Skill | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|
| market | 782 | 0.1799 | 0.1798 | -0.0006 | -0.0068 to 0.0069 | INCONCLUSIVE (no clear difference from the baseline) |
| league_base_rate | 1532 | 0.1628 | 0.1681 | 0.0315 | -0.0111 to 0.0004 | INCONCLUSIVE (no clear difference from the baseline) |
| closing_market | 782 | 0.1799 | 0.1756 | -0.0245 | -0.0019 to 0.0104 | INCONCLUSIVE (no clear difference from the baseline) |

Skill = 1 minus (model score / baseline score). Positive means better than the baseline. The difference interval is a paired bootstrap of the per-row Brier difference (below 0 favours the model). Each event is scored once: when a skill prices both sides of a two-way market (OVER and UNDER, YES and NO), only the OVER or YES side counts. Rows from skills whose estimate is the market consensus itself (market-lag, odds-comparison) are left out of the market and closing_market comparisons.

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: -0.90 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 40 | 0.0973 | 0.3250 | 0.0445 to 0.1522 |
| recommendations | 572 | 0.1632 | 0.5245 | 0.1470 to 0.1807 |

Only where a later OPEN price from the same bookmaker and selection exists.

## Benchmark: the closing line

**If the closing line has a lower log loss than the model on the same events, the model has no edge yet, whatever the profit says.**

| Skill | Events | Model log loss | Closing log loss | Model Brier | Closing Brier | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| all skills | 782 | 0.5384 | 0.5292 | 0.1799 | 0.1756 | -0.0019 to 0.0104 | NO EDGE YET: the closing line has the lower log loss on the same events |
| advanced-full-back@1.0.0 | 12 | 0.3553 | 0.2728 | 0.1037 | 0.0686 | 0.0035 to 0.0736 | NO EDGE YET: the closing line has the lower log loss on the same events |
| defender-to-attacker@1.0.0 | 105 | 0.5378 | 0.5515 | 0.1792 | 0.1855 | -0.0175 to 0.0041 | TOO EARLY TO TELL (105 events, at least 200 needed) |
| expected-minutes-mismatch@1.1.0 | 133 | 0.4713 | 0.4629 | 0.1525 | 0.1500 | -0.0118 to 0.0165 | NO EDGE YET: the closing line has the lower log loss on the same events |
| formation-change@1.0.2 | 89 | 0.5208 | 0.4351 | 0.1745 | 0.1375 | 0.0040 to 0.0696 | NO EDGE YET: the closing line has the lower log loss on the same events |
| market-lag@1.1.0 | 76 | 0.3899 | 0.3721 | 0.1266 | 0.1182 | 0.0004 to 0.0174 | NO EDGE YET: the closing line has the lower log loss on the same events |
| odds-comparison@1.1.0 | 116 | 0.4560 | 0.4488 | 0.1433 | 0.1394 | -0.0021 to 0.0105 | NO EDGE YET: the closing line has the lower log loss on the same events |
| opponent-weakness@1.1.0 | 366 | 0.5811 | 0.5869 | 0.1968 | 0.1977 | -0.0070 to 0.0061 | INCONCLUSIVE (lower log loss, but the Brier difference interval includes zero) |
| penalty-responsibility@1.0.0 | 3 | 0.6069 | 0.9333 | 0.2116 | 0.3472 | -0.2885 to 0.0392 | TOO EARLY TO TELL (3 events, at least 200 needed) |
| position-mismatch@1.0.0 | 18 | 0.1590 | 0.1469 | 0.0397 | 0.0328 | -0.0019 to 0.0192 | NO EDGE YET: the closing line has the lower log loss on the same events |
| set-piece-responsibility@1.0.0 | 56 | 0.6054 | 0.5733 | 0.2043 | 0.1934 | -0.0174 to 0.0376 | NO EDGE YET: the closing line has the lower log loss on the same events |

Closing line: the last OPEN prices of both sides at the same bookmaker between the decision and kickoff, with the margin removed. If the closing line has the lower log loss, the model has no edge yet, whatever the profit says. The "all skills" row leaves out skills whose estimate is the decision-time market itself (market-lag, odds-comparison); their own row only shows how the decision-time market compares with the close.

## Benchmark: the bookmaker consensus (Kaunitz rule)

Minimum other bookmakers for a consensus: 1.

| Skill | Events | Model log loss | Consensus log loss | Model Brier | Consensus Brier | Brier diff 95% interval | Beats consensus |
|---|---|---|---|---|---|---|---|
| all skills | 782 | 0.5384 | 0.5374 | 0.1799 | 0.1794 | -0.0063 to 0.0070 | NO |
| advanced-full-back@1.0.0 | 12 | 0.3553 | 0.2970 | 0.1037 | 0.0820 | -0.0065 to 0.0587 | NO |
| defender-to-attacker@1.0.0 | 105 | 0.5378 | 0.5875 | 0.1792 | 0.2010 | -0.0355 to -0.0076 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 133 | 0.4713 | 0.4822 | 0.1525 | 0.1592 | -0.0262 to 0.0136 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 89 | 0.5208 | 0.4461 | 0.1745 | 0.1427 | -0.0001 to 0.0635 | NO |
| opponent-weakness@1.1.0 | 366 | 0.5811 | 0.5844 | 0.1968 | 0.1967 | -0.0071 to 0.0076 | UNCLEAR |
| penalty-responsibility@1.0.0 | 3 | 0.6069 | 0.9007 | 0.2116 | 0.3343 | -0.2742 to 0.0377 | TOO EARLY TO TELL |
| position-mismatch@1.0.0 | 18 | 0.1590 | 0.1526 | 0.0397 | 0.0343 | -0.0032 to 0.0162 | NO |
| set-piece-responsibility@1.0.0 | 56 | 0.6054 | 0.5688 | 0.2043 | 0.1909 | -0.0136 to 0.0383 | NO |

The rule itself (back a price above 1 / (consensus minus 0.05)): 60 bets out of 906 events with a consensus, flat yield -0.1355 (95% interval -0.6217 to 0.4442), hit rate 0.1864. Flat 1 unit per bet, each event once. The rule needs no model at all; a model should beat it before it is trusted.

Consensus: at decision time, the mean margin-free probability of every OTHER bookmaker that priced both sides (leave one out: the bookmaker whose price was taken is left out). It needs at least the configured number of bookmakers. Skills whose estimate is the consensus itself are left out of this comparison.

## Closing line value deciles and expected value by odds band

> **NOT VALIDATED: on synthetic DEMO data these groups only show that the code runs. They say nothing about real prices.**

### By closing line value decile (recommendations)

| Decile | CLV from | CLV to | Count | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|---|
| 1 | -0.4965 | 0.0000 | 57 | -0.0629 | 0.2196 | -0.5284 to 1.1333 | 0.2321 |
| 2 | 0.0000 | 0.0000 | 57 | 0.0000 | -0.0228 | -0.5118 to 0.6311 | 0.2679 |
| 3 | 0.0000 | 0.0000 | 57 | 0.0000 | -0.0946 | -0.5682 to 0.4254 | 0.2679 |
| 4 | 0.0000 | 0.0000 | 57 | 0.0000 | -0.1067 | -0.5440 to 0.3944 | 0.2500 |
| 5 | 0.0000 | 0.0889 | 58 | 0.0169 | 0.5584 | -0.2702 to 1.4997 | 0.3214 |
| 6 | 0.0897 | 0.1765 | 57 | 0.1319 | -0.1639 | -0.4818 to 0.1858 | 0.3889 |
| 7 | 0.1765 | 0.2780 | 57 | 0.2405 | 0.1898 | -0.1393 to 0.5065 | 0.5357 |
| 8 | 0.2806 | 0.3824 | 57 | 0.3135 | -0.2121 | -0.6291 to 0.2768 | 0.2281 |
| 9 | 0.3841 | 0.4450 | 57 | 0.4213 | 0.3977 | -0.3577 to 1.2895 | 0.2456 |
| 10 | 0.4454 | 0.7882 | 58 | 0.5664 | 0.1052 | -0.4029 to 0.6945 | 0.2241 |

### Expected value by odds band (recommendations)

| Odds band | Count | Mean EV | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|
| 1.01 to 1.49 | 30 | 0.1415 | 0.1107 | 0.0893 | -0.0950 to 0.2597 | 0.8276 |
| 1.50 to 1.99 | 57 | 0.2141 | 0.0811 | 0.0321 | -0.1933 to 0.2658 | 0.6000 |
| 2.00 to 2.99 | 77 | 0.3350 | 0.1923 | 0.2047 | -0.0836 to 0.4827 | 0.4868 |
| 3.00 to 4.99 | 132 | 0.3617 | 0.1708 | 0.1861 | -0.0985 to 0.4970 | 0.3130 |
| 5.00 and up | 276 | 0.7189 | 0.1741 | 0.0198 | -0.3223 to 0.4068 | 0.1144 |

Every recommendation in the headline slice at a flat 1 unit stake (not the simulated user's bets). If value is real, higher CLV deciles should earn more; a pattern on a small or synthetic sample is noise.

## Isotonic recalibration (offline only)

| Skill | Fit rows | Test rows | Blocks | Brier before | Brier after | Log loss before | Log loss after | Note |
|---|---|---|---|---|---|---|---|---|
| advanced-full-back@1.0.0 | 35 | 20 | 6 | 0.1568 | 0.1354 | 0.4802 | 0.4152 | n/a |
| defender-to-attacker@1.0.0 | 105 | 105 | 8 | 0.1792 | 0.1827 | 0.5378 | 0.5918 | n/a |
| expected-minutes-mismatch@1.1.0 | 151 | 133 | 11 | 0.1525 | 0.1558 | 0.4713 | 0.4766 | n/a |
| formation-change@1.0.2 | 466 | 330 | 10 | 0.2111 | 0.2046 | 0.7163 | 0.6337 | n/a |
| market-lag@1.1.0 | 109 | 76 | 6 | 0.1266 | 0.1243 | 0.3899 | 0.3828 | n/a |
| odds-comparison@1.1.0 | 118 | 116 | 10 | 0.1433 | 0.1461 | 0.4560 | 0.4675 | n/a |
| opponent-weakness@1.1.0 | 915 | 867 | 22 | 0.1653 | 0.1653 | 0.5108 | 0.5114 | n/a |
| penalty-responsibility@1.0.0 | 9 | 3 | n/a | n/a | n/a | n/a | n/a | Not fitted: 9 validation rows, at least 30 needed. |
| position-mismatch@1.0.0 | 14 | 30 | n/a | n/a | n/a | n/a | n/a | Not fitted: 14 validation rows, at least 30 needed. |
| set-piece-responsibility@1.0.0 | 49 | 60 | 4 | 0.1999 | 0.2788 | 0.5952 | 1.3632 | n/a |

All fitted skills on the test split (1707 rows): Brier 0.1719 to 0.1737, log loss 0.5426 to 0.5574.

Monotone map fitted per skill version on the validation split only, scored on the test split. Offline evaluation only: the live engine does not apply it.

## Walk-forward folds

Mode: expanding, 4 folds, first 0.5 of fixtures before the first test window, purge gap 7 days. Leakage findings: 0.

| Fold | Test window | Test fixtures | Scored | Brier | Log loss | Model / closing log loss (same events) | Recalibrated log loss | Bets | Yield |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-03-11 to 2026-04-15 | 33 | 946 | 0.1726 | 0.5238 | 0.5483 / 0.5284 (n 450) | 0.5786 | 30 | 0.5180 |
| 2 | 2026-04-22 to 2026-05-20 | 30 | 1110 | 0.1691 | 0.5743 | 0.5177 / 0.5107 (n 526) | 0.5654 | 25 | 1.1392 |
| 3 | 2026-05-27 to 2026-07-01 | 30 | 1151 | 0.1595 | 0.4858 | 0.5114 / 0.5005 (n 502) | 0.5021 | 25 | -0.1364 |
| 4 | 2026-07-08 to 2026-08-05 | 30 | 1037 | 0.1723 | 0.5590 | 0.5483 / 0.5471 (n 476) | 0.5605 | 25 | 0.3640 |

Stability across folds:

- Brier: mean 0.1684, from 0.1595 to 0.1726 (4 folds)
- Log loss: mean 0.5357, from 0.4858 to 0.5743 (4 folds)
- Yield: mean 0.4712, from -0.1364 to 1.1392 (4 folds)
- Folds where the model beat the closing line: 0 of 4. Folds where it beat the market at decision time: 2 of 4.
- The closing line had the lower log loss in every fold: no edge yet.

Each fold is scored on its own later test window only. A model must beat the closing line in every fold, not on average, before anyone calls it an edge.

## Leakage and information checks

- Leakage findings that failed the run: 0.
- Label shuffle: Brier 0.1646 with real labels versus 0.3012 with shuffled labels (predictions carry information about outcomes).

## Breakdowns

Slices are small. Read the verdict column, not the yield.

### By split (all decisions)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| PURGED | 215 | 213 | 0.1624 | 0 | n/a | n/a | TOO EARLY TO TELL |
| TEST | 1768 | 1740 | 0.1710 | 40 | -0.0045 | -0.7138 to 1.0088 | TOO EARLY TO TELL |
| TRAIN | 3927 | 3765 | 0.1636 | 109 | 0.3751 | -0.2235 to 1.1392 | TOO EARLY TO TELL |
| VALIDATION | 1979 | 1971 | 0.1613 | 45 | 0.8980 | -0.3511 to 2.5596 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 222 | 218 | 0.1273 | 17 | -0.8082 | -1.0000 to -0.4247 | TOO EARLY TO TELL |
| PLAYER_ASSIST | 100 | 100 | 0.1093 | 4 | 0.0275 | -1.0000 to 2.0825 | TOO EARLY TO TELL |
| PLAYER_PASSES 19.5 | 2 | 2 | 0.7680 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 29.5 | 8 | 8 | 0.2736 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 39.5 | 17 | 17 | 0.2186 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 49.5 | 28 | 28 | 0.2812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 59.5 | 17 | 17 | 0.2286 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 325 | 316 | 0.1667 | 4 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 267 | 262 | 0.1971 | 4 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 183 | 181 | 0.1659 | 5 | 4.2860 | 0.1440 to 8.5220 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 251 | 247 | 0.2194 | 1 | 0.8300 | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 212 | 208 | 0.1067 | 5 | -0.1620 | -1.0000 to 1.5140 | TOO EARLY TO TELL |
| PLAYER_TACKLES 0.5 | 49 | 49 | 0.2017 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 1.5 | 45 | 45 | 0.2503 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 2.5 | 42 | 42 | 0.1859 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 1768 | 1740 | 0.1710 | 40 | -0.0045 | -0.7138 to 1.0088 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 355 | 355 | 0.1594 | 15 | 0.2980 | -0.8780 to 2.2487 | TOO EARLY TO TELL |
| Demo Book Beta | 323 | 323 | 0.2059 | 16 | 0.2719 | -0.7431 to 1.5438 | TOO EARLY TO TELL |
| Demo Book Delta | 127 | 121 | 0.1575 | 3 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| Demo Book Gamma | 188 | 183 | 0.1444 | 6 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| no price | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| advanced-full-back@1.0.0 | 20 | 20 | 0.1568 | 0 | n/a | n/a | TOO EARLY TO TELL |
| defender-to-attacker@1.0.0 | 105 | 105 | 0.1792 | 2 | 1.8600 | -1.0000 to 4.7200 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 133 | 133 | 0.1525 | 9 | -0.1933 | -1.0000 to 1.4200 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 330 | 330 | 0.2111 | 2 | 5.7250 | -1.0000 to 12.4500 | TOO EARLY TO TELL |
| market-lag@1.1.0 | 76 | 76 | 0.1266 | 0 | n/a | n/a | TOO EARLY TO TELL |
| odds-comparison@1.1.0 | 126 | 116 | 0.1433 | 6 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| opponent-weakness@1.1.0 | 885 | 867 | 0.1653 | 14 | -0.4679 | -1.0000 to 0.2971 | TOO EARLY TO TELL |
| penalty-responsibility@1.0.0 | 3 | 3 | 0.2116 | 0 | n/a | n/a | TOO EARLY TO TELL |
| position-mismatch@1.0.0 | 30 | 30 | 0.1154 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| set-piece-responsibility@1.0.0 | 60 | 60 | 0.1999 | 6 | -0.0100 | -1.0000 to 1.3600 | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 40 to 59 | 1 | 1 | 0.6999 | 0 | n/a | n/a | TOO EARLY TO TELL |
| 60 to 79 | 399 | 387 | 0.1522 | 12 | -0.5233 | -1.0000 to 0.4300 | TOO EARLY TO TELL |
| 80 to 100 | 593 | 586 | 0.1831 | 28 | 0.2179 | -0.7196 to 1.3807 | TOO EARLY TO TELL |
| no score | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 525 | 523 | 0.1649 | 10 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| 2026-07 | 991 | 965 | 0.1748 | 25 | 0.4284 | -0.6364 to 1.7584 | TOO EARLY TO TELL |
| 2026-08 | 252 | 252 | 0.1691 | 5 | -0.1780 | -1.0000 to 1.4660 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
