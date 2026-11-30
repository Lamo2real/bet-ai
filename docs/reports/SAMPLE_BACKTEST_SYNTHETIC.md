# Backtest report: synthetic league, seed 1

> **DEMO DATA, NOT EVIDENCE OF AN EDGE**
>
> Every number below comes from fictional, generated data. It shows that the pipeline runs, nothing more.

- Mode: BACKTEST. P&L is PAPER (simulated, never real money).
- Data source: DEMO. Seed: 1. Currency: EUR.
- Headline slice: TEST. Dataset fingerprint: `f69bc7fbe2663ea7`.
- bankroll: 1000.00
- decision_lead_minutes: 30
- leakage_findings: 0
- strategies: defender-to-attacker@1.0.0

## Headline

**TOO EARLY TO TELL (13 settled bets, at least 300 needed) | Against the market baseline: TOO EARLY TO TELL (112 scored predictions, at least 200 needed)**

| Settled bets | Staked | Profit | Yield | 95% interval (bootstrap) | ROI on bankroll | Hit rate |
|---|---|---|---|---|---|---|
| 13 | 65.00 | 3.50 | 0.0538 | -1.0000 to 1.7131 | 0.0035 | 0.1538 |

Thresholds: at least 300 settled bets to judge a yield, at least 200 scored predictions to judge skill. Below that the answer is TOO EARLY TO TELL. A positive number in a small sample is noise, not an edge.

## What is in the data

- Fixtures replayed: 264. Decisions kept: 483. Skill evaluations that abstained: 5739.
- By outcome: {"NO_BET": 264, "RECOMMEND": 219}
- By user action: {"ACCEPT": 55, "NONE": 264, "REJECT": 164}
- Rejection reasons: {"ALREADY_BET_ON_PLAYER": 164}
- By settlement result: {"LOST": 334, "WON": 149}
- Rejected recommendations, NO_BET estimates, voids and losers are all kept. Rejected recommendations never count in P&L.

Most common abstain reasons:

- 5721 x This player is not a defender playing in an attacking role.
- 3 x Not enough past playing time to judge him (0 minutes, we need 450).
- 3 x Not enough past playing time to judge him (90 minutes, we need 450).
- 3 x The lineup information is too old (older than 120 minutes).
- 3 x We have no player statistics with a known date.

## Probability quality (headline slice)

| Scored | Brier (lower is better) | Log loss | Mean predicted | Observed frequency |
|---|---|---|---|---|
| 112 | 0.1493 | 0.4678 | 0.3261 | 0.2946 |

Reliability curve: when the model says X, does it happen X of the time?

| Bucket | Count | Mean predicted | Observed |
|---|---|---|---|
| 0.0000 to 0.1000 | 18 | 0.0805 | 0.0556 |
| 0.1000 to 0.2000 | 33 | 0.1428 | 0.1515 |
| 0.2000 to 0.3000 | 9 | 0.2395 | 0.1111 |
| 0.3000 to 0.4000 | 14 | 0.3598 | 0.1429 |
| 0.4000 to 0.5000 | 16 | 0.4505 | 0.3750 |
| 0.5000 to 0.6000 | 4 | 0.5318 | 1.0000 |
| 0.6000 to 0.7000 | 4 | 0.6509 | 1.0000 |
| 0.7000 to 0.8000 | 7 | 0.7683 | 0.7143 |
| 0.8000 to 0.9000 | 7 | 0.8359 | 0.7143 |
| 0.9000 to 1.0000 | 0 | n/a | n/a |

## Baselines

| Baseline | Rows | Model Brier | Baseline Brier | Skill | Brier diff 95% interval | Verdict |
|---|---|---|---|---|---|---|
| market | 112 | 0.1493 | 0.1579 | 0.0545 | -0.0204 to 0.0033 | TOO EARLY TO TELL (112 scored predictions, at least 200 needed) |
| league_base_rate | 112 | 0.1493 | 0.1672 | 0.1071 | -0.0370 to -0.0006 | TOO EARLY TO TELL (112 scored predictions, at least 200 needed) |

Skill = 1 minus (model score / baseline score). Positive means better than the baseline. The difference interval is a paired bootstrap of the per-row Brier difference (below 0 favours the model).

No-bet baseline: Never betting earns exactly zero. A strategy must beat zero with an interval that excludes zero. Model profit on the headline slice: 3.50 (no-bet: 0.00).

## Closing line value

| Group | n | Mean CLV | Share positive | 95% interval |
|---|---|---|---|---|
| bets | 13 | 0.2949 | 0.9231 | 0.2099 to 0.3726 |
| recommendations | 53 | 0.2936 | 0.9623 | 0.2588 to 0.3244 |

Only where a later OPEN price from the same bookmaker and selection exists.

## Leakage and information checks

- Leakage findings that failed the run: 0.
- Label shuffle: Brier 0.1545 with real labels versus 0.2699 with shuffled labels (predictions carry information about outcomes).

## Breakdowns

Slices are small. Read the verdict column, not the yield.

### By split (all decisions)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| PURGED | 7 | 7 | 0.3580 | 1 | 1.8500 | n/a | TOO EARLY TO TELL |
| TEST | 112 | 112 | 0.1493 | 13 | 0.0538 | -1.0000 to 1.7131 | TOO EARLY TO TELL |
| TRAIN | 266 | 266 | 0.1480 | 28 | -0.1550 | -0.7836 to 0.7761 | TOO EARLY TO TELL |
| VALIDATION | 98 | 98 | 0.1634 | 13 | 0.3400 | -0.6954 to 1.5508 | TOO EARLY TO TELL |

### By market

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ANYTIME_GOALSCORER | 16 | 16 | 0.0500 | 1 | -1.0000 | n/a | TOO EARLY TO TELL |
| PLAYER_ASSIST | 16 | 16 | 0.1024 | 4 | 0.4575 | -1.0000 to 3.3725 | TOO EARLY TO TELL |
| PLAYER_SHOTS 0.5 | 16 | 16 | 0.1895 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS 1.5 | 16 | 16 | 0.2162 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS 2.5 | 16 | 16 | 0.1087 | 3 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 0.5 | 16 | 16 | 0.1891 | 0 | n/a | n/a | TOO EARLY TO TELL |
| PLAYER_SHOTS_ON_TARGET 1.5 | 16 | 16 | 0.1892 | 3 | 1.6233 | -1.0000 to 6.8700 | TOO EARLY TO TELL |

### By competition

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Premier Division (fictional) | 112 | 112 | 0.1493 | 13 | 0.0538 | -1.0000 to 1.7131 | TOO EARLY TO TELL |

### By bookmaker

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| Demo Book Alpha | 91 | 91 | 0.1444 | 11 | 0.2455 | -1.0000 to 2.0209 | TOO EARLY TO TELL |
| Demo Book Beta | 21 | 21 | 0.1704 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |

### By strategy

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| defender-to-attacker@1.0.0 | 112 | 112 | 0.1493 | 13 | 0.0538 | -1.0000 to 1.7131 | TOO EARLY TO TELL |

### By confidence band

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 60 to 79 | 89 | 89 | 0.1634 | 11 | 0.2455 | -1.0000 to 2.0209 | TOO EARLY TO TELL |
| 80 to 100 | 23 | 23 | 0.0946 | 2 | -1.0000 | -1.0000 to -1.0000 | TOO EARLY TO TELL |

### By period (decision month)

| Slice | Decisions | Scored | Brier | Bets | Yield | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| 2026-06 | 35 | 35 | 0.1198 | 3 | 0.9433 | -1.0000 to 4.8300 | TOO EARLY TO TELL |
| 2026-07 | 77 | 77 | 0.1627 | 10 | -0.2130 | -1.0000 to 1.3610 | TOO EARLY TO TELL |

## Honest reporting

This report is an analysis of a model, not financial advice and not a promise of profit. Betting can lose the whole stake.
