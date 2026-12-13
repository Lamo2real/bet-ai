# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `405bf7a4ce2068f5`.
- bankroll: 1000.00
- consensus_min_books: 1
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.1.0, formation-change@1.0.2, expected-minutes-mismatch@1.1.0, position-mismatch@1.1.0, advanced-full-back@1.1.0, penalty-responsibility@1.1.0, odds-comparison@1.1.0, market-lag@1.1.0, opponent-weakness@1.1.0, set-piece-responsibility@1.0.0, goalkeeper-change@1.0.0

## Headline

**TOO EARLY TO TELL (40 settled bets, at least 300 needed) | Against the market baseline: INCONCLUSIVE (no clear difference from the baseline) | Against the closing line: NO EDGE YET (the closing line has the lower log loss)**

| Settled bets | Staked | Profit | Yield | 95% interval (bootstrap) | ROI on bankroll | Hit rate |
|---|---|---|---|---|---|---|
| 40 | 200.00 | -3.50 | -0.0175 | -0.7138 to 0.9885 | -0.0035 | 0.1750 |

Thresholds: at least 300 settled bets to judge a yield, at least 200 scored predictions to judge skill. Below that the answer is TOO EARLY TO TELL. A positive number in a small sample is noise, not an edge.

## What is in the data

- Fixtures replayed: 264. Decisions kept: 7939. Skill evaluations that abstained: 61967.
- By outcome: {"INSUFFICIENT_DATA": 170, "NO_BET": 2082, "NO_PRICE": 3210, "RECOMMEND": 2477}
- By user action: {"ACCEPT": 194, "NONE": 5462, "REJECT": 2283}
- Rejection reasons: {"ALREADY_BET_ON_PLAYER": 380, "DAILY_BET_LIMIT": 1903}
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
| advanced-full-back | 5808 | 36 | 5772 | 183 | 54 | 3 | 3 | 173 | TOO EARLY TO TELL |
| defender-to-attacker | 5808 | 65 | 5743 | 455 | 251 | 9 | 9 | 455 | TOO EARLY TO TELL |
| expected-minutes-mismatch | 5808 | 129 | 5679 | 456 | 454 | 23 | 23 | 447 | TOO EARLY TO TELL |
| formation-change | 5808 | 231 | 5577 | 1657 | 254 | 24 | 24 | 1600 | TOO EARLY TO TELL |
| goalkeeper-change | 5808 | 33 | 5775 | 33 | 24 | 4 | 4 | 33 | TOO EARLY TO TELL |
| market-lag | 5808 | 110 | 5698 | 595 | 345 | 4 | 4 | 590 | TOO EARLY TO TELL |
| odds-comparison | 5808 | 455 | 5353 | 700 | 293 | 52 | 52 | 652 | TOO EARLY TO TELL |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 621 | 59 | 59 | 3408 | TOO EARLY TO TELL |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 38 | 1 | 1 | 45 | TOO EARLY TO TELL |
| position-mismatch | 5808 | 15 | 5793 | 83 | 5 | 1 | 1 | 83 | TOO EARLY TO TELL |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 138 | 14 | 14 | 253 | TOO EARLY TO TELL |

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

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: -3.50 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 40 | 0.0901 | 0.3500 | 0.0408 to 0.1459 |
| recommendations | 541 | 0.1706 | 0.5434 | 0.1527 to 0.1881 |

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
| 1 | -0.3876 | 0.0000 | 54 | -0.0452 | 0.2278 | -0.5257 to 1.1954 | 0.2642 |
| 2 | 0.0000 | 0.0000 | 54 | 0.0000 | -0.0741 | -0.5802 to 0.5735 | 0.2453 |
| 3 | 0.0000 | 0.0000 | 54 | 0.0000 | -0.1369 | -0.6098 to 0.4872 | 0.2642 |
| 4 | 0.0000 | 0.0000 | 54 | 0.0000 | 0.0907 | -0.4689 to 0.7759 | 0.2453 |
| 5 | 0.0000 | 0.0914 | 54 | 0.0312 | 0.5324 | -0.2076 to 1.4674 | 0.3462 |
| 6 | 0.0927 | 0.1815 | 54 | 0.1378 | 0.0433 | -0.3041 to 0.4069 | 0.5000 |
| 7 | 0.1913 | 0.2830 | 54 | 0.2510 | 0.0952 | -0.2326 to 0.4469 | 0.4815 |
| 8 | 0.2833 | 0.3869 | 54 | 0.3232 | -0.2250 | -0.5906 to 0.1998 | 0.2593 |
| 9 | 0.3953 | 0.4455 | 54 | 0.4256 | 0.3913 | -0.4433 to 1.3776 | 0.2222 |
| 10 | 0.4469 | 0.7882 | 55 | 0.5750 | 0.0816 | -0.4538 to 0.6873 | 0.2182 |

### Expected value by odds band (recommendations)

| Odds band | Count | Mean EV | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|
| 1.01 to 1.49 | 30 | 0.1406 | 0.1107 | 0.0893 | -0.0950 to 0.2597 | 0.8276 |
| 1.50 to 1.99 | 58 | 0.2148 | 0.0797 | 0.0450 | -0.1693 to 0.2571 | 0.6071 |
| 2.00 to 2.99 | 80 | 0.3359 | 0.1867 | 0.2032 | -0.0696 to 0.4701 | 0.4810 |
| 3.00 to 4.99 | 127 | 0.4049 | 0.1766 | 0.0931 | -0.2040 to 0.3928 | 0.2857 |
| 5.00 and up | 246 | 0.7879 | 0.1910 | 0.0900 | -0.2747 to 0.5487 | 0.1203 |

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

## Walk-forward folds

Mode: expanding, 4 folds, first 0.5 of fixtures before the first test window, purge gap 7 days. Leakage findings: 0.

| Fold | Test window | Test fixtures | Scored | Brier | Log loss | Model / closing log loss (same events) | Recalibrated log loss | Bets | Yield |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-03-11 to 2026-04-15 | 33 | 951 | 0.1728 | 0.5240 | 0.5474 / 0.5272 (n 450) | 0.5784 | 30 | 0.4100 |
| 2 | 2026-04-22 to 2026-05-20 | 30 | 1120 | 0.1707 | 0.5782 | 0.5203 / 0.5090 (n 535) | 0.5731 | 25 | 0.9780 |
| 3 | 2026-05-27 to 2026-07-01 | 30 | 1160 | 0.1592 | 0.4854 | 0.5100 / 0.5013 (n 511) | 0.5020 | 25 | -0.1364 |
| 4 | 2026-07-08 to 2026-08-05 | 30 | 1050 | 0.1736 | 0.5617 | 0.5500 / 0.5418 (n 483) | 0.5652 | 25 | 0.3432 |

Stability across folds:

- Brier: mean 0.1691, from 0.1592 to 0.1736 (4 folds)
- Log loss: mean 0.5373, from 0.4854 to 0.5782 (4 folds)
- Yield: mean 0.3987, from -0.1364 to 0.9780 (4 folds)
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
| PURGED | 218 | 216 | 0.1604 | 0 | n/a | n/a | TOO EARLY TO TELL |
| TEST | 1790 | 1762 | 0.1719 | 40 | -0.0175 | -0.7138 to 0.9885 | TOO EARLY TO TELL |
| TRAIN | 3947 | 3785 | 0.1630 | 109 | -0.0992 | -0.4349 to 0.3006 | TOO EARLY TO TELL |
| VALIDATION | 1984 | 1976 | 0.1623 | 45 | 0.8084 | -0.4353 to 2.4700 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 240 | 236 | 0.1326 | 16 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_ASSIST | 100 | 100 | 0.1093 | 5 | -0.1780 | -1.0000 to 1.4660 | TOO EARLY TO TELL |
| PLAYER_PASSES 19.5 | 2 | 2 | 0.7680 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 29.5 | 8 | 8 | 0.2622 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 39.5 | 17 | 17 | 0.2177 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 49.5 | 28 | 28 | 0.2812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 59.5 | 17 | 17 | 0.2286 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 325 | 316 | 0.1687 | 4 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 267 | 262 | 0.1970 | 3 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 183 | 181 | 0.1656 | 5 | 4.2860 | 0.1440 to 8.5220 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 253 | 249 | 0.2214 | 1 | 0.8300 | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 214 | 210 | 0.1073 | 6 | 0.1550 | -1.0000 to 1.5517 | TOO EARLY TO TELL |
| PLAYER_TACKLES 0.5 | 49 | 49 | 0.2014 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 1.5 | 45 | 45 | 0.2505 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 2.5 | 42 | 42 | 0.1861 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 1790 | 1762 | 0.1719 | 40 | -0.0175 | -0.7138 to 0.9885 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 373 | 373 | 0.1614 | 17 | 0.3065 | -0.8388 to 2.1647 | TOO EARLY TO TELL |
| Demo Book Beta | 321 | 321 | 0.2071 | 16 | 0.0681 | -1.0000 to 1.3288 | TOO EARLY TO TELL |
| Demo Book Delta | 131 | 125 | 0.1567 | 4 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| Demo Book Gamma | 190 | 185 | 0.1493 | 3 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| no price | 775 | 766 | 0.1705 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| advanced-full-back@1.1.0 | 20 | 20 | 0.1521 | 0 | n/a | n/a | TOO EARLY TO TELL |
| defender-to-attacker@1.1.0 | 105 | 105 | 0.1806 | 3 | 0.9067 | -1.0000 to 4.7200 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 134 | 134 | 0.1494 | 8 | -0.0925 | -1.0000 to 1.7225 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 330 | 330 | 0.2111 | 2 | 5.7250 | -1.0000 to 12.4500 | TOO EARLY TO TELL |
| goalkeeper-change@1.0.0 | 9 | 9 | 0.2588 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| market-lag@1.1.0 | 82 | 82 | 0.1342 | 0 | n/a | n/a | TOO EARLY TO TELL |
| odds-comparison@1.1.0 | 126 | 116 | 0.1488 | 5 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| opponent-weakness@1.1.0 | 885 | 867 | 0.1655 | 14 | -0.5050 | -1.0000 to 0.1971 | TOO EARLY TO TELL |
| penalty-responsibility@1.1.0 | 9 | 9 | 0.1824 | 0 | n/a | n/a | TOO EARLY TO TELL |
| position-mismatch@1.1.0 | 30 | 30 | 0.1143 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| set-piece-responsibility@1.0.0 | 60 | 60 | 0.1995 | 6 | -0.0100 | -1.0000 to 1.3600 | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 40 to 59 | 1 | 1 | 0.6999 | 0 | n/a | n/a | TOO EARLY TO TELL |
| 60 to 79 | 413 | 401 | 0.1564 | 10 | -0.4280 | -1.0000 to 0.7160 | TOO EARLY TO TELL |
| 80 to 100 | 601 | 594 | 0.1832 | 30 | 0.1193 | -0.7410 to 1.2013 | TOO EARLY TO TELL |
| no score | 775 | 766 | 0.1705 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 534 | 532 | 0.1654 | 10 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| 2026-07 | 1004 | 978 | 0.1763 | 25 | 0.4076 | -0.6344 to 1.8004 | TOO EARLY TO TELL |
| 2026-08 | 252 | 252 | 0.1684 | 5 | -0.1780 | -1.0000 to 1.4660 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
