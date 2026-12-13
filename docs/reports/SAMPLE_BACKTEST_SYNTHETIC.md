# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `706dc1808ed04760`.
- bankroll: 1000.00
- consensus_min_books: 1
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.0.0, formation-change@1.0.2, expected-minutes-mismatch@1.1.0, position-mismatch@1.0.0, advanced-full-back@1.0.0, penalty-responsibility@1.0.0, odds-comparison@1.0.1, market-lag@1.0.1, opponent-weakness@1.1.0, set-piece-responsibility@1.0.0

## Headline

**TOO EARLY TO TELL (40 settled bets, at least 300 needed) | Against the market baseline: INCONCLUSIVE (no clear difference from the baseline) | Against the closing line: NO EDGE YET (the closing line has the lower log loss)**

| Settled bets | Staked | Profit | Yield | 95% interval (bootstrap) | ROI on bankroll | Hit rate |
|---|---|---|---|---|---|---|
| 40 | 200.00 | 194.25 | 0.9712 | -0.2312 to 2.5492 | 0.1942 | 0.2500 |

Thresholds: at least 300 settled bets to judge a yield, at least 200 scored predictions to judge skill. Below that the answer is TOO EARLY TO TELL. A positive number in a small sample is noise, not an edge.

## What is in the data

- Fixtures replayed: 264. Decisions kept: 27602. Skill evaluations that abstained: 55204.
- By outcome: {"INSUFFICIENT_DATA": 2845, "NO_BET": 18172, "NO_PRICE": 3208, "RECOMMEND": 3377}
- By user action: {"ACCEPT": 195, "NONE": 24225, "REJECT": 3182}
- Rejection reasons: {"ALREADY_BET_ON_PLAYER": 449, "DAILY_BET_LIMIT": 2733}
- By settlement result: {"LOST": 14586, "VOID": 474, "WON": 12542}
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
| defender-to-attacker | 5808 | 65 | 5743 | 455 | 254 | 5 | 5 | 455 | TOO EARLY TO TELL |
| expected-minutes-mismatch | 5808 | 128 | 5680 | 456 | 454 | 22 | 22 | 447 | TOO EARLY TO TELL |
| formation-change | 5808 | 231 | 5577 | 1657 | 258 | 21 | 21 | 1600 | TOO EARLY TO TELL |
| market-lag | 5808 | 96 | 5712 | 581 | 454 | 2 | 2 | 576 | TOO EARLY TO TELL |
| odds-comparison | 5808 | 1458 | 4350 | 20412 | 1089 | 75 | 75 | 10045 | TOO EARLY TO TELL |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 627 | 51 | 51 | 3408 | TOO EARLY TO TELL |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 43 | 2 | 2 | 45 | TOO EARLY TO TELL |
| position-mismatch | 5808 | 15 | 5793 | 83 | 5 | 1 | 1 | 83 | TOO EARLY TO TELL |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 138 | 14 | 14 | 253 | TOO EARLY TO TELL |

Runs: starters the skill looked at. Estimates: runs that gave a probability. A decision is one estimate checked against a price. Tips: decisions the value check recommended. Bets: tips the simulated user accepted.

These counts come from a fictional, generated league. The generator plants each scenario on purpose, so a skill that looks good here only shows that the code runs as designed. Synthetic data proves nothing about real profit.

## Probability quality (headline slice)

| Scored | Brier (lower is better) | Log loss | Mean predicted | Observed frequency |
|---|---|---|---|---|
| 3385 | 0.1648 | 0.5114 | 0.3718 | 0.3589 |

Reliability curve: when the model says X, does it happen X of the time?

| Bucket | Count | Mean predicted | Observed |
|---|---|---|---|
| 0.0000 to 0.1000 | 557 | 0.0525 | 0.0736 |
| 0.1000 to 0.2000 | 678 | 0.1524 | 0.1445 |
| 0.2000 to 0.3000 | 505 | 0.2462 | 0.2416 |
| 0.3000 to 0.4000 | 307 | 0.3451 | 0.3290 |
| 0.4000 to 0.5000 | 273 | 0.4510 | 0.4396 |
| 0.5000 to 0.6000 | 268 | 0.5486 | 0.5224 |
| 0.6000 to 0.7000 | 234 | 0.6489 | 0.6197 |
| 0.7000 to 0.8000 | 206 | 0.7505 | 0.6990 |
| 0.8000 to 0.9000 | 185 | 0.8543 | 0.8000 |
| 0.9000 to 1.0000 | 172 | 0.9367 | 0.9070 |

## Baselines

| Baseline | Rows | Model Brier | Baseline Brier | Skill | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|
| market | 855 | 0.1762 | 0.1741 | -0.0121 | -0.0048 to 0.0089 | INCONCLUSIVE (no clear difference from the baseline) |
| league_base_rate | 3177 | 0.1604 | 0.1677 | 0.0435 | -0.0107 to -0.0037 | Model Brier score is better than the baseline (interval below zero) |
| closing_market | 855 | 0.1762 | 0.1716 | -0.0268 | -0.0013 to 0.0100 | INCONCLUSIVE (no clear difference from the baseline) |

Skill = 1 minus (model score / baseline score). Positive means better than the baseline. The difference interval is a paired bootstrap of the per-row Brier difference (below 0 favours the model). Each event is scored once: when a skill prices both sides of a two-way market (OVER and UNDER, YES and NO), only the OVER or YES side counts. Rows from skills whose estimate is the market consensus itself (odds-comparison) are left out of the market and closing_market comparisons.

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: 194.25 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 40 | 0.0681 | 0.2500 | 0.0143 to 0.1304 |
| recommendations | 689 | 0.1808 | 0.5457 | 0.1641 to 0.1971 |

Only where a later OPEN price from the same bookmaker and selection exists.

## Benchmark: the closing line

**If the closing line has a lower log loss than the model on the same events, the model has no edge yet, whatever the profit says.**

| Skill | Events | Model log loss | Closing log loss | Model Brier | Closing Brier | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| all skills | 855 | 0.5282 | 0.5186 | 0.1762 | 0.1716 | -0.0013 to 0.0100 | NO EDGE YET: the closing line has the lower log loss on the same events |
| advanced-full-back@1.0.0 | 12 | 0.3553 | 0.2728 | 0.1037 | 0.0686 | 0.0035 to 0.0736 | NO EDGE YET: the closing line has the lower log loss on the same events |
| defender-to-attacker@1.0.0 | 105 | 0.5378 | 0.5503 | 0.1792 | 0.1851 | -0.0170 to 0.0046 | TOO EARLY TO TELL (105 events, at least 200 needed) |
| expected-minutes-mismatch@1.1.0 | 130 | 0.4850 | 0.4750 | 0.1580 | 0.1552 | -0.0119 to 0.0167 | NO EDGE YET: the closing line has the lower log loss on the same events |
| formation-change@1.0.2 | 89 | 0.5208 | 0.4339 | 0.1745 | 0.1371 | 0.0043 to 0.0702 | NO EDGE YET: the closing line has the lower log loss on the same events |
| market-lag@1.0.1 | 76 | 0.3970 | 0.3721 | 0.1274 | 0.1182 | 0.0020 to 0.0165 | NO EDGE YET: the closing line has the lower log loss on the same events |
| odds-comparison@1.0.1 | 1764 | 0.4786 | 0.4777 | 0.1567 | 0.1561 | -0.0005 to 0.0016 | NO EDGE YET: the closing line has the lower log loss on the same events |
| opponent-weakness@1.1.0 | 366 | 0.5811 | 0.5900 | 0.1968 | 0.1984 | -0.0082 to 0.0057 | INCONCLUSIVE (lower log loss, but the Brier difference interval includes zero) |
| penalty-responsibility@1.0.0 | 3 | 0.6069 | 0.9333 | 0.2116 | 0.3472 | -0.2885 to 0.0392 | TOO EARLY TO TELL (3 events, at least 200 needed) |
| position-mismatch@1.0.0 | 18 | 0.1590 | 0.1461 | 0.0397 | 0.0326 | -0.0019 to 0.0195 | NO EDGE YET: the closing line has the lower log loss on the same events |
| set-piece-responsibility@1.0.0 | 56 | 0.6054 | 0.5768 | 0.2043 | 0.1939 | -0.0176 to 0.0374 | NO EDGE YET: the closing line has the lower log loss on the same events |

Closing line: the last OPEN prices of both sides at the same bookmaker between the decision and kickoff, with the margin removed. If the closing line has the lower log loss, the model has no edge yet, whatever the profit says. The "all skills" row leaves out skills whose estimate is the decision-time market itself (odds-comparison); their own row only shows how the decision-time market compares with the close.

## Benchmark: the bookmaker consensus (Kaunitz rule)

Minimum other bookmakers for a consensus: 1.

| Skill | Events | Model log loss | Consensus log loss | Model Brier | Consensus Brier | Brier diff 95% interval | Beats consensus |
|---|---|---|---|---|---|---|---|
| all skills | 855 | 0.5282 | 0.5280 | 0.1762 | 0.1760 | -0.0062 to 0.0062 | NO |
| advanced-full-back@1.0.0 | 12 | 0.3553 | 0.2938 | 0.1037 | 0.0806 | -0.0048 to 0.0600 | NO |
| defender-to-attacker@1.0.0 | 105 | 0.5378 | 0.5876 | 0.1792 | 0.2011 | -0.0358 to -0.0077 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 130 | 0.4850 | 0.4957 | 0.1580 | 0.1648 | -0.0259 to 0.0132 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 89 | 0.5208 | 0.4463 | 0.1745 | 0.1427 | 0.0000 to 0.0634 | NO |
| market-lag@1.0.1 | 76 | 0.3970 | 0.3967 | 0.1274 | 0.1273 | 0.0000 to 0.0002 | NO |
| opponent-weakness@1.1.0 | 366 | 0.5811 | 0.5854 | 0.1968 | 0.1974 | -0.0080 to 0.0071 | UNCLEAR |
| penalty-responsibility@1.0.0 | 3 | 0.6069 | 0.9018 | 0.2116 | 0.3346 | -0.2749 to 0.0376 | TOO EARLY TO TELL |
| position-mismatch@1.0.0 | 18 | 0.1590 | 0.1513 | 0.0397 | 0.0337 | -0.0030 to 0.0171 | NO |
| set-piece-responsibility@1.0.0 | 56 | 0.6054 | 0.5756 | 0.2043 | 0.1922 | -0.0148 to 0.0375 | NO |

The rule itself (back a price above 1 / (consensus minus 0.05)): 95 bets out of 3880 events with a consensus, flat yield 0.2138 (95% interval -0.2337 to 0.7018), hit rate 0.3263. Flat 1 unit per bet, each event once. The rule needs no model at all; a model should beat it before it is trusted.

Consensus: at decision time, the mean margin-free probability of every OTHER bookmaker that priced both sides (leave one out: the bookmaker whose price was taken is left out). It needs at least the configured number of bookmakers. Skills whose estimate is the consensus itself are left out of this comparison.

## Closing line value deciles and expected value by odds band

> **NOT VALIDATED: on synthetic DEMO data these groups only show that the code runs. They say nothing about real prices.**

### By closing line value decile (recommendations)

| Decile | CLV from | CLV to | Count | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|---|
| 1 | -0.5906 | 0.0000 | 68 | -0.0856 | 0.6637 | -0.1291 to 1.6569 | 0.3088 |
| 2 | 0.0000 | 0.0000 | 69 | 0.0000 | 0.1177 | -0.4272 to 0.7900 | 0.2239 |
| 3 | 0.0000 | 0.0000 | 69 | 0.0000 | 0.0241 | -0.4677 to 0.5861 | 0.2794 |
| 4 | 0.0000 | 0.0000 | 69 | 0.0000 | -0.0584 | -0.5075 to 0.5245 | 0.2353 |
| 5 | 0.0000 | 0.0959 | 69 | 0.0336 | 0.1467 | -0.3983 to 0.7951 | 0.2879 |
| 6 | 0.0966 | 0.2349 | 69 | 0.1695 | -0.0904 | -0.3597 to 0.2120 | 0.4545 |
| 7 | 0.2420 | 0.3032 | 69 | 0.2760 | -0.0649 | -0.4336 to 0.3081 | 0.3333 |
| 8 | 0.3050 | 0.4217 | 69 | 0.3651 | -0.0646 | -0.3661 to 0.2710 | 0.3333 |
| 9 | 0.4228 | 0.4559 | 69 | 0.4422 | -0.1461 | -0.7858 to 0.5243 | 0.0870 |
| 10 | 0.4559 | 0.7882 | 69 | 0.6032 | 0.0868 | -0.3878 to 0.6029 | 0.2174 |

### Expected value by odds band (recommendations)

| Odds band | Count | Mean EV | Mean CLV | Flat yield | 95% interval | Hit rate |
|---|---|---|---|---|---|---|
| 1.01 to 1.49 | 33 | 0.1279 | 0.1148 | 0.0400 | -0.1427 to 0.2055 | 0.7812 |
| 1.50 to 1.99 | 63 | 0.2083 | 0.0835 | 0.0344 | -0.1646 to 0.2341 | 0.6000 |
| 2.00 to 2.99 | 88 | 0.3036 | 0.2137 | 0.1798 | -0.0842 to 0.4470 | 0.4773 |
| 3.00 to 4.99 | 137 | 0.3664 | 0.1876 | 0.3198 | -0.0083 to 0.6336 | 0.3407 |
| 5.00 and up | 368 | 0.6290 | 0.1930 | -0.0581 | -0.3566 to 0.2649 | 0.1044 |

Every recommendation in the headline slice at a flat 1 unit stake (not the simulated user's bets). If value is real, higher CLV deciles should earn more; a pattern on a small or synthetic sample is noise.

## Isotonic recalibration (offline only)

| Skill | Fit rows | Test rows | Blocks | Brier before | Brier after | Log loss before | Log loss after | Note |
|---|---|---|---|---|---|---|---|---|
| advanced-full-back@1.0.0 | 35 | 20 | 6 | 0.1568 | 0.1354 | 0.4802 | 0.4152 | n/a |
| defender-to-attacker@1.0.0 | 105 | 105 | 8 | 0.1792 | 0.1827 | 0.5378 | 0.5918 | n/a |
| expected-minutes-mismatch@1.1.0 | 153 | 130 | 10 | 0.1580 | 0.1626 | 0.4850 | 0.4935 | n/a |
| formation-change@1.0.2 | 466 | 330 | 10 | 0.2111 | 0.2046 | 0.7163 | 0.6337 | n/a |
| market-lag@1.0.1 | 109 | 76 | 6 | 0.1274 | 0.1234 | 0.3970 | 0.3766 | n/a |
| odds-comparison@1.0.1 | 1911 | 1764 | 18 | 0.1567 | 0.1586 | 0.4786 | 0.4825 | n/a |
| opponent-weakness@1.1.0 | 915 | 867 | 22 | 0.1653 | 0.1653 | 0.5108 | 0.5114 | n/a |
| penalty-responsibility@1.0.0 | 9 | 3 | n/a | n/a | n/a | n/a | n/a | Not fitted: 9 validation rows, at least 30 needed. |
| position-mismatch@1.0.0 | 14 | 30 | n/a | n/a | n/a | n/a | n/a | Not fitted: 14 validation rows, at least 30 needed. |
| set-piece-responsibility@1.0.0 | 49 | 60 | 4 | 0.1999 | 0.2788 | 0.5952 | 1.3632 | n/a |

All fitted skills on the test split (3352 rows): Brier 0.1652 to 0.1670, log loss 0.5127 to 0.5217.

Monotone map fitted per skill version on the validation split only, scored on the test split. Offline evaluation only: the live engine does not apply it.

## Walk-forward folds

Mode: expanding, 4 folds, first 0.5 of fixtures before the first test window, purge gap 7 days. Leakage findings: 0.

| Fold | Test window | Test fixtures | Scored | Brier | Log loss | Model / closing log loss (same events) | Recalibrated log loss | Bets | Yield |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-03-11 to 2026-04-15 | 33 | 2060 | 0.1758 | 0.5306 | 0.5373 / 0.5189 (n 491) | 0.5415 | 30 | 0.2247 |
| 2 | 2026-04-22 to 2026-05-20 | 30 | 1994 | 0.1683 | 0.5434 | 0.5182 / 0.5133 (n 563) | 0.5406 | 25 | 0.1084 |
| 3 | 2026-05-27 to 2026-07-01 | 30 | 2445 | 0.1610 | 0.4915 | 0.4929 / 0.4823 (n 605) | 0.5013 | 25 | 0.5180 |
| 4 | 2026-07-08 to 2026-08-05 | 30 | 1844 | 0.1672 | 0.5275 | 0.5338 / 0.5306 (n 526) | 0.5293 | 25 | 1.2708 |

Stability across folds:

- Brier: mean 0.1681, from 0.1610 to 0.1758 (4 folds)
- Log loss: mean 0.5232, from 0.4915 to 0.5434 (4 folds)
- Yield: mean 0.5305, from 0.1084 to 1.2708 (4 folds)
- Folds where the model beat the closing line: 0 of 4. Folds where it beat the market at decision time: 2 of 4.
- The closing line had the lower log loss in every fold: no edge yet.

Each fold is scored on its own later test window only. A model must beat the closing line in every fold, not on average, before anyone calls it an edge.

## Leakage and information checks

- Leakage findings that failed the run: 0.
- Label shuffle: Brier 0.1671 with real labels versus 0.3376 with shuffled labels (predictions carry information about outcomes).

## Breakdowns

Slices are small. Read the verdict column, not the yield.

### By split (all decisions)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| PURGED | 583 | 394 | 0.1767 | 0 | n/a | n/a | TOO EARLY TO TELL |
| TEST | 5251 | 3385 | 0.1648 | 40 | 0.9712 | -0.2312 to 2.5492 | TOO EARLY TO TELL |
| TRAIN | 16091 | 9538 | 0.1685 | 110 | -0.1212 | -0.6206 to 0.5724 | TOO EARLY TO TELL |
| VALIDATION | 5677 | 3766 | 0.1650 | 45 | 0.3640 | -0.4984 to 1.4851 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 737 | 469 | 0.1327 | 13 | -0.7492 | -1.0000 to -0.2477 | TOO EARLY TO TELL |
| PLAYER_ASSIST | 616 | 352 | 0.1036 | 4 | 0.0275 | -1.0000 to 2.0825 | TOO EARLY TO TELL |
| PLAYER_PASSES 19.5 | 2 | 2 | 0.7680 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 29.5 | 8 | 8 | 0.2736 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 39.5 | 17 | 17 | 0.2186 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 49.5 | 28 | 28 | 0.2812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 59.5 | 17 | 17 | 0.2286 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 759 | 493 | 0.1561 | 9 | 3.0022 | -1.0000 to 8.4878 | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 749 | 483 | 0.1977 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 693 | 427 | 0.1795 | 5 | 4.2860 | 0.1440 to 8.5220 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 761 | 493 | 0.2204 | 2 | 1.4200 | 0.8300 to 2.0100 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 728 | 460 | 0.1153 | 5 | -0.1620 | -1.0000 to 1.5140 | TOO EARLY TO TELL |
| PLAYER_TACKLES 0.5 | 49 | 49 | 0.2017 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 1.5 | 45 | 45 | 0.2503 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 2.5 | 42 | 42 | 0.1859 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 5251 | 3385 | 0.1648 | 40 | 0.9712 | -0.2312 to 2.5492 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 1803 | 1774 | 0.1721 | 19 | 0.7274 | -0.7795 to 2.8284 | TOO EARLY TO TELL |
| Demo Book Beta | 2673 | 2215 | 0.1629 | 21 | 1.1919 | -0.5462 to 3.6495 | TOO EARLY TO TELL |
| no price | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| advanced-full-back@1.0.0 | 20 | 20 | 0.1568 | 0 | n/a | n/a | TOO EARLY TO TELL |
| defender-to-attacker@1.0.0 | 105 | 105 | 0.1792 | 2 | 1.8600 | -1.0000 to 4.7200 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 130 | 130 | 0.1580 | 9 | 0.1411 | -1.0000 to 1.9511 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 330 | 330 | 0.2111 | 2 | 5.7250 | -1.0000 to 12.4500 | TOO EARLY TO TELL |
| market-lag@1.0.1 | 76 | 76 | 0.1274 | 0 | n/a | n/a | TOO EARLY TO TELL |
| odds-comparison@1.0.1 | 3612 | 1764 | 0.1567 | 10 | 2.6020 | -1.0000 to 7.5390 | TOO EARLY TO TELL |
| opponent-weakness@1.1.0 | 885 | 867 | 0.1653 | 11 | -0.3227 | -1.0000 to 0.6509 | TOO EARLY TO TELL |
| penalty-responsibility@1.0.0 | 3 | 3 | 0.2116 | 0 | n/a | n/a | TOO EARLY TO TELL |
| position-mismatch@1.0.0 | 30 | 30 | 0.1154 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| set-piece-responsibility@1.0.0 | 60 | 60 | 0.1999 | 5 | 0.1880 | -1.0000 to 1.8320 | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 40 to 59 | 20 | 12 | 0.2345 | 0 | n/a | n/a | TOO EARLY TO TELL |
| 60 to 79 | 3864 | 2026 | 0.1565 | 16 | 1.6088 | -1.0000 to 4.9462 | TOO EARLY TO TELL |
| 80 to 100 | 592 | 585 | 0.1842 | 24 | 0.5462 | -0.5288 to 2.0162 | TOO EARLY TO TELL |
| no score | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 1716 | 1093 | 0.1600 | 10 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| 2026-07 | 3018 | 1908 | 0.1687 | 25 | 1.9896 | 0.0196 to 4.4080 | TOO EARLY TO TELL |
| 2026-08 | 517 | 384 | 0.1584 | 5 | -0.1780 | -1.0000 to 1.4660 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
