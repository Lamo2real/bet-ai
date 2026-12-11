# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `706dc1808ed04760`.
- bankroll: 1000.00
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.0.0, formation-change@1.0.2, expected-minutes-mismatch@1.1.0, position-mismatch@1.0.0, advanced-full-back@1.0.0, penalty-responsibility@1.0.0, odds-comparison@1.0.1, market-lag@1.0.1, opponent-weakness@1.1.0, set-piece-responsibility@1.0.0

## Headline

**TOO EARLY TO TELL (40 settled bets, at least 300 needed) | Against the market baseline: INCONCLUSIVE (no clear difference from the baseline)**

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
| odds-comparison | 5808 | 1458 | 4350 | 20412 | 1089 | 75 | 75 | 20090 | TOO EARLY TO TELL |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 627 | 51 | 51 | 3408 | TOO EARLY TO TELL |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 43 | 2 | 2 | 45 | TOO EARLY TO TELL |
| position-mismatch | 5808 | 15 | 5793 | 83 | 5 | 1 | 1 | 83 | TOO EARLY TO TELL |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 138 | 14 | 14 | 253 | TOO EARLY TO TELL |

Runs: starters the skill looked at. Estimates: runs that gave a probability. A decision is one estimate checked against a price. Tips: decisions the value check recommended. Bets: tips the simulated user accepted.

These counts come from a fictional, generated league. The generator plants each scenario on purpose, so a skill that looks good here only shows that the code runs as designed. Synthetic data proves nothing about real profit.

## Probability quality (headline slice)

| Scored | Brier (lower is better) | Log loss | Mean predicted | Observed frequency |
|---|---|---|---|---|
| 5149 | 0.1620 | 0.5002 | 0.4592 | 0.4539 |

Reliability curve: when the model says X, does it happen X of the time?

| Bucket | Count | Mean predicted | Observed |
|---|---|---|---|
| 0.0000 to 0.1000 | 647 | 0.0536 | 0.0711 |
| 0.1000 to 0.2000 | 792 | 0.1516 | 0.1452 |
| 0.2000 to 0.3000 | 589 | 0.2466 | 0.2530 |
| 0.3000 to 0.4000 | 438 | 0.3476 | 0.3311 |
| 0.4000 to 0.5000 | 422 | 0.4514 | 0.4431 |
| 0.5000 to 0.6000 | 397 | 0.5477 | 0.5441 |
| 0.6000 to 0.7000 | 359 | 0.6507 | 0.6462 |
| 0.7000 to 0.8000 | 480 | 0.7531 | 0.7292 |
| 0.8000 to 0.9000 | 599 | 0.8473 | 0.8364 |
| 0.9000 to 1.0000 | 426 | 0.9430 | 0.9296 |

## Baselines

| Baseline | Rows | Model Brier | Baseline Brier | Skill | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|
| market | 4383 | 0.1605 | 0.1603 | -0.0012 | -0.0012 to 0.0015 | INCONCLUSIVE (no clear difference from the baseline) |
| league_base_rate | 4941 | 0.1591 | 0.1672 | 0.0484 | -0.0108 to -0.0053 | Model Brier score is better than the baseline (interval below zero) |

Skill = 1 minus (model score / baseline score). Positive means better than the baseline. The difference interval is a paired bootstrap of the per-row Brier difference (below 0 favours the model).

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: 194.25 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 40 | 0.0681 | 0.2500 | 0.0143 to 0.1304 |
| recommendations | 689 | 0.1808 | 0.5457 | 0.1641 to 0.1971 |

Only where a later OPEN price from the same bookmaker and selection exists.

## Leakage and information checks

- Leakage findings that failed the run: 0.
- Label shuffle: Brier 0.1671 with real labels versus 0.3376 with shuffled labels (predictions carry information about outcomes).

## Breakdowns

Slices are small. Read the verdict column, not the yield.

### By split (all decisions)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| PURGED | 583 | 583 | 0.1812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| TEST | 5251 | 5149 | 0.1620 | 40 | 0.9712 | -0.2312 to 2.5492 | TOO EARLY TO TELL |
| TRAIN | 16091 | 15719 | 0.1687 | 110 | -0.1212 | -0.6206 to 0.5724 | TOO EARLY TO TELL |
| VALIDATION | 5677 | 5677 | 0.1658 | 45 | 0.3640 | -0.4984 to 1.4851 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 737 | 721 | 0.1343 | 13 | -0.7492 | -1.0000 to -0.2477 | TOO EARLY TO TELL |
| PLAYER_ASSIST | 616 | 604 | 0.1026 | 4 | 0.0275 | -1.0000 to 2.0825 | TOO EARLY TO TELL |
| PLAYER_PASSES 19.5 | 2 | 2 | 0.7680 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 29.5 | 8 | 8 | 0.2736 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 39.5 | 17 | 17 | 0.2186 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 49.5 | 28 | 28 | 0.2812 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_PASSES 59.5 | 17 | 17 | 0.2286 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 759 | 745 | 0.1459 | 9 | 3.0022 | -1.0000 to 8.4878 | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 749 | 735 | 0.1979 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 693 | 679 | 0.1833 | 5 | 4.2860 | 0.1440 to 8.5220 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 761 | 745 | 0.2210 | 2 | 1.4200 | 0.8300 to 2.0100 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 728 | 712 | 0.1178 | 5 | -0.1620 | -1.0000 to 1.5140 | TOO EARLY TO TELL |
| PLAYER_TACKLES 0.5 | 49 | 49 | 0.2017 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 1.5 | 45 | 45 | 0.2503 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_TACKLES 2.5 | 42 | 42 | 0.1859 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 5251 | 5149 | 0.1620 | 40 | 0.9712 | -0.2312 to 2.5492 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 1803 | 1774 | 0.1721 | 19 | 0.7274 | -0.7795 to 2.8284 | TOO EARLY TO TELL |
| Demo Book Beta | 2673 | 2609 | 0.1526 | 21 | 1.1919 | -0.5462 to 3.6495 | TOO EARLY TO TELL |
| no price | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| advanced-full-back@1.0.0 | 20 | 20 | 0.1568 | 0 | n/a | n/a | TOO EARLY TO TELL |
| defender-to-attacker@1.0.0 | 105 | 105 | 0.1792 | 2 | 1.8600 | -1.0000 to 4.7200 | TOO EARLY TO TELL |
| expected-minutes-mismatch@1.1.0 | 130 | 130 | 0.1580 | 9 | 0.1411 | -1.0000 to 1.9511 | TOO EARLY TO TELL |
| formation-change@1.0.2 | 330 | 330 | 0.2111 | 2 | 5.7250 | -1.0000 to 12.4500 | TOO EARLY TO TELL |
| market-lag@1.0.1 | 76 | 76 | 0.1274 | 0 | n/a | n/a | TOO EARLY TO TELL |
| odds-comparison@1.0.1 | 3612 | 3528 | 0.1567 | 10 | 2.6020 | -1.0000 to 7.5390 | TOO EARLY TO TELL |
| opponent-weakness@1.1.0 | 885 | 867 | 0.1653 | 11 | -0.3227 | -1.0000 to 0.6509 | TOO EARLY TO TELL |
| penalty-responsibility@1.0.0 | 3 | 3 | 0.2116 | 0 | n/a | n/a | TOO EARLY TO TELL |
| position-mismatch@1.0.0 | 30 | 30 | 0.1154 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| set-piece-responsibility@1.0.0 | 60 | 60 | 0.1999 | 5 | 0.1880 | -1.0000 to 1.8320 | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 40 to 59 | 20 | 20 | 0.2539 | 0 | n/a | n/a | TOO EARLY TO TELL |
| 60 to 79 | 3864 | 3778 | 0.1563 | 16 | 1.6088 | -1.0000 to 4.9462 | TOO EARLY TO TELL |
| 80 to 100 | 592 | 585 | 0.1842 | 24 | 0.5462 | -0.5288 to 2.0162 | TOO EARLY TO TELL |
| no score | 775 | 766 | 0.1706 | 0 | n/a | n/a | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 1716 | 1716 | 0.1572 | 10 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| 2026-07 | 3018 | 2916 | 0.1664 | 25 | 1.9896 | 0.0196 to 4.4080 | TOO EARLY TO TELL |
| 2026-08 | 517 | 517 | 0.1529 | 5 | -0.1780 | -1.0000 to 1.4660 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
