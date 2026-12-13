# Where the edge is: research summary

A short summary of the owner's research report "Where the edge is in betting" (2026-12-11), and how each finding shows up in bet-ai. The app teaches the same points in plain words on the Help page, section "How betting edge works" (`apps/web/src/lib/edgeTopics.ts`).

Nothing here is financial advice. No bet is ever sure to win. Gambling law differs by country and state. Bookmakers are described by type ("sharp bookmaker", "soft bookmaker", "exchange"), never by brand.

## Bottom line

Winning at betting means finding prices that are worse than the true chance, more often and by more than the bookmaker's margin. Picking winners is not the goal: a 70% hit rate loses money if the odds were too short, and a 20% hit rate can win if the odds were long enough.

## The five calculations

| # | Calculation | In short | In bet-ai |
|---|---|---|---|
| 1 | Fair chance | Implied chance is 1 divided by the odds. The implied chances of all results add up to more than 100%; the excess is the margin. Divide each by the total to remove it. Example: 2.10 / 3.40 / 3.60 imply 47.6% / 29.4% / 27.8% (104.8%, a 4.8% margin), fair 45.4% / 28.1% / 26.5% | `betai.core` margin removal (`margin_adjusted_probabilities`); the pick card row "Price without the bookmaker's extra" (glossary "Fair chance") |
| 2 | Expected value | EV = chance × odds − 1. At 45.4% and 2.30: about +4.4% | `evaluate_opportunity` and the minimum value filter in Settings; glossary "Expected value" |
| 3 | Closing line value (CLV) | Compare your odds with the final odds before kick-off. Average CLV explains much of long-run returns, but beating the close is necessary, not sufficient: you must beat it by more than the margin | Results page "Beat the final price"; glossary "Closing line value" |
| 4 | Variance | With a 4% edge at odds near 2.0, profit is about 0.04 × N stakes and luck about √N stakes. Profit reaches two standard deviations only near N = 2,500 bets. Under a few hundred bets, results say almost nothing about skill | Results shows "Too early to tell" under 30 finished bets; Results notice and glossary "Luck (variance)" |
| 5 | Stake size (fractional Kelly) | f* = (b·p − q) / b with b = odds − 1, q = 1 − p. Example: about 3.5% of bankroll. Estimates make full Kelly overbet; twice Kelly gives zero growth. Use a quarter to a half (about 0.9% to 1.7% here) | Settings stake method Kelly, default fraction 0.25, a warning above 0.5, and every stake capped by the risk limits; glossary "Kelly (bet sizing)" |

## Edges ranked by reliability

| Edge | How it works | Typical edge | Main limit | In bet-ai |
|---|---|---|---|---|
| Matched betting | Back a free bet, lay the same result on an exchange | Most of each free bet | Offers run out, accounts get restricted; a study found over half of participants had lost money at some point | Non-goal (see `docs/STATUS.md`) |
| Soft bookmaker against the sharp price | Treat the average of many bookmakers, or a sharp bookmaker or exchange, as the fair price; bet any bookmaker well above it. A 10-year study of about 480,000 football matches found real profit before the researchers were limited | 2% to 6% | Accounts limited within months | `odds-comparison` skill (consensus fair probability across bookmakers) |
| Soft bookmaker lag after news | Sharp prices move first; some soft bookmakers follow minutes to over an hour later | Varies | Needs automated odds feeds; flags accounts fast | `market-lag` skill (one price unchanged after the official lineup while others dropped) |
| Player markets and role changes | Player markets are priced in bulk from a player's usual role and repriced late when the role changes | Often larger than main markets | Low maximum stakes; edges shrink as pricing is automated | The role-change skills: `defender-to-attacker`, `position-mismatch`, `advanced-full-back`, `formation-change`, `penalty-responsibility`, `set-piece-responsibility`, `expected-minutes-mismatch` |
| Own model in a niche | A probability model that beats the market where data is thin. The documented success blended its model with the market odds instead of replacing them | 1% to 5% if it works | Years of work; most models are worse than the closing line | Evaluation is scored with Brier score, calibration and CLV, never accuracy (`docs/EVALUATION.md`) |
| Horse racing behaviour | Favourite and longshot bias, late money, draw and pace bias | Small; inputs, not a system | Pool takes of 15% to 25% | Non-goal |

## Role changes as a system

The report backs the app's core idea (a defender playing up front): player prices are anchored to the usual role, so a role change can double or triple expected shots before the price moves. Its recipe matches the skills: per-90 profiles per position, watching team sheets about 60 minutes before kick-off, repricing the player in the new role (chance of at least one goal = 1 − e^(−xG)), betting only on a clear margin (about 5% EV or more, since the role estimate is uncertain), checking whether sharp prices already moved, and logging CLV on every bet. Best ground: lower leagues, shots and shots on target markets, and the window right after the lineup. The same logic applies to goalkeeper changes, rested starters, weather and referee assignments.

## A machine learning blueprint

The report's steps, summarised:

1. Pick a narrow market (one league, one market type).
2. Collect odds history (opening and closing, several bookmakers), not only results.
3. Baseline first (a Poisson or Dixon-Coles goals model on xG), then gradient boosting.
4. Use the market as a feature or blend with it.
5. Score with log loss or Brier score and a calibration curve, never accuracy. A cited study found calibration-selected models far outperformed accuracy-selected ones in one season's backtest.
6. Walk-forward backtest with only information known at bet time. Leakage is the top reason backtests look brilliant and live betting loses.
7. Selection rule: a quarter Kelly only when EV clears a threshold (3% to 5%) against the best price.
8. Paper trade and compare with the closing line. If the closing line's log loss beats the model's, there is no edge yet.

Benchmark: the "average of many bookmakers" rule. Any model should beat it before it is trusted. In bet-ai this is what the backtest engine (`betai.evaluation`) and the model-evaluation skill check, on DEMO data until licensed feeds exist.

## Account limits

Soft bookmakers restrict accounts that win, mostly on behaviour: often beating the closing line, betting only outlier prices, odd stake sizes, betting seconds after news and heavy volume in low-limit markets. Regulators report that a few percent of active accounts are restricted or closed for commercial reasons. Sharp bookmakers and exchanges take winners, at smaller edges. The report's point is that a winning approach should expect limits; bet-ai never supports accounts in other people's names.

Opening accounts in other people's names, or several accounts of your own, breaks bookmaker terms and can end with balances confiscated. bet-ai never supports it.

## Things to avoid

- In-play betting off a TV or stream: streams run 5 to 8 seconds behind, and bookmakers suspend markets and delay bet acceptance to cover the gap. bet-ai only decides before kick-off; the in-play skill is off and never runs.
- Accumulators and same-game multiples: the margin multiplies with every leg, so they are the opposite of an edge unless every leg is good value on its own. bet-ai only recommends singles.
- Courtsiding, inside information and match fixing: not covered and never supported.

## What the report says about testing an idea

The report suggests judging any approach on closing line value rather than on profit, and only after a large sample (it names 500 or more bets), because profit over a few hundred bets is mostly luck. It also suggests running a no-model comparison first and testing any model with a walk-forward backtest, so the model never sees the future. In bet-ai that maps to paper mode (the only mode), the CLV and walk-forward benchmarks in `backend/src/betai/evaluation` and the Results page. This is a summary of the report, not advice or a plan to bet: bet-ai stays in paper mode and LIVE mode stays disabled (see `CLAUDE.md`).

## Safer gambling

Set a hard loss limit before starting and stop when you hit it. The app shows a safer gambling note (18+, loss limit, support contacts) in the ACCEPT BET confirm step, when a loss limit blocks a bet, and in the Home page footer. Contacts from the report: UK, GamCare 0808 8020 133; US, 1-800-GAMBLER. They live in `apps/web/src/lib/responsibleGambling.ts`; the owner should confirm they are right for their country.

## Sources named in the report

Kaunitz, Zhong and Kreiner, "Beating the bookies with their own numbers" (arXiv 1710.02824); Benter (1994), computer based horse race handicapping; Bolton and Chapman (1986), a multinomial logit model for horse races; Snowberg and Wolfers, explaining the favourite and longshot bias (NBER); Gramm and McKinney, late money; Walsh and Joshi, model selection by accuracy or calibration; Uhrín et al., optimal sports betting strategies in practice (arXiv 2107.08827); Whelan, the truth about closing line value; UK Gambling Commission, commercial restrictions by betting operators; a Bournemouth University study of matched betting risk; trade press on stream delay and soft bookmaker lag. Figures are the report's; they were not re-checked here.
