# Strategy skills

Status: all 12 skills **implemented** (defender-to-attacker v1.1.0, position-mismatch v1.1.0, advanced-full-back v1.1.0, formation-change v1.0.2, penalty-responsibility v1.1.0, set-piece-responsibility v1.0.0, expected-minutes-mismatch v1.1.0, substitution-tactical-change v1.0.0, in play and off by default, market-lag v1.1.0, odds-comparison v1.1.0, opponent-weakness v1.1.0, goalkeeper-change v1.0.0). Code lives in `backend/src/betai/core/strategies/`. The list of skills and their status is in `backend/src/betai/core/strategies/registry.py`.

## What is a strategy skill? (plain version)

A strategy skill is a small, separate "detective". Each one looks for one kind of situation where a bookmaker might have priced a player bet wrongly. For example: a player who normally defends is picked to play as a striker.

A skill can only do two things:

1. Say **"I abstain"** (nothing to see here, or not enough good data), with the reasons.
2. Say **"I see a signal"**, with the evidence, the numbers it used, and its own estimate of how likely each bet is to win.

A skill **never** places bets, never talks to bookmakers, never fetches data and never reads the clock. It gets everything it needs in one input object and returns one answer. That makes every skill easy to test.

A signal is **not** a recommendation. The value check (`evaluateOpportunity`) compares the skill's estimate with the actual price. If the price is not good enough, there is no bet, however interesting the tactical story is. A role change alone is never a reason to bet.

Why these skills: the research summary in `docs/EDGE_RESEARCH.md` ranks where betting edge comes from. The role-change skills target player markets priced from a player's usual role, `market-lag` targets soft bookmakers that follow the sharp price late after news, and `odds-comparison` uses the average of many bookmakers as the fair price. The same summary explains the deliberate non-goals (no accumulators, no in-play latency betting) listed in `docs/STATUS.md`.

### Words used in this document

| Word | Meaning |
|---|---|
| Decimal odds | What you get back per 1 unit staked if you win, stake included. Odds 5.00 means 1 becomes 5. |
| Implied probability | What the price "thinks": 1 divided by the odds. Odds 5.00 means 20 in 100. |
| Estimated probability | The chance we use for the value check and the stake: our model combined with the fair market chance when the market is complete, otherwise our model alone. |
| Expected value (EV) | Average profit per 1 unit staked if our estimate is right. |
| Confidence | How much we trust the analysis, 1 to 100. **Not** a chance of winning. |
| FACT | Something a data provider states directly (for example the official lineup). |
| INFERENCE | Our own reading of the situation (for example "he will play as a striker"). |
| STATISTIC | A number computed from past data. |
| MARKET | Something about prices and odds. |
| Per 90 | Per 90 minutes played, so players with different playing time can be compared. |
| Abstain | The skill says "no opinion". This is a correct and safe answer. |

## Shared contract

```ts
interface StrategySkill {
  key: string; version: string; name: string;
  description: string; plainDescription: string;
  relevantMarkets: MarketType[];
  evaluate(input: StrategyInput): StrategyResult; // pure, no I/O, never bets
}

type StrategyResult =
  | { kind: 'ABSTAIN'; reasons: string[] }
  | { kind: 'SIGNAL';
      signals: { key: string; headline: string }[];
      evidence: Evidence[];                       // FACT | INFERENCE | STATISTIC | MARKET
      features: { key: string; value: string | number | boolean }[];
      estimates: { market: MarketType; line: string | null; selection: Selection; probability: string }[] };
```

`StrategyInput` (see `strategies/types.py`) holds: fixture, player (with usual position), match role (position, certainty, source, time observed), lineup status (CONFIRMED, EXPECTED or UNKNOWN), player history split by role group (GOALKEEPER, DEFENSIVE, MIDFIELD, ATTACKING) as totals of appearances, minutes, shots, shots on target, goals and assists, expected minutes with certainty (0 to 1), team attack index and opponent defence weakness index (1.0 = league average), data timestamps, and `now` (the decision time).

### Optional input fields for the designed skills

These were added so the designed skills below can be built. Every one is optional (None or an empty list by default), so the engine, backtest, seed and `defender-to-attacker` work unchanged when they are left out. Numbers are `Decimal` (`Num`, never float), prices are decimal strings, times are ISO UTC. Every time-sensitive item carries its own observed-at time, so a skill can check freshness per item. `input_observation_times(inp)` in `strategies/types.py` returns every such time in the input; a skill abstains if any time it reads is after `now`.

| Field | Model | Meaning |
|---|---|---|
| `history[group].passes`, `.tackles`, `.crosses`, `.keyPasses` | `RoleHistory` | Extra totals per role group (None = not supplied). |
| `history[group].xg`, `.npxg` | `RoleHistory` | Expected goals and non-penalty expected goals totals per role group, as decimals (None = not supplied, or not supplied for every match in the group). |
| `team.formation` | `FormationObservation` | Shape for this match (`"4-3-3"`), certainty (CONFIRMED = announced, FACT; INFERRED = read from the lineup, INFERENCE), source, observed at. |
| `team.formationHistory` | `FormationRecord[]` | Shape in past matches: fixture id, kickoff, formation, source, observed at. The usual formation is derived from it. |
| `team.lineup` | `TeamLineup` | Matchday squad: status, starter ids, substitute ids, source, `publishedAtUtc` (news time) and `observedAtUtc`. |
| `team.availability` | `PlayerAvailability[]` | Injury or suspension news per player: AVAILABLE, DOUBTFUL, INJURED, SUSPENDED or UNKNOWN, with certainty, source, observed at. |
| `team.setPieceTakers` | `SetPieceTakerRecord[]` | Per player and kind (PENALTY, CORNER, FREE_KICK): taken, scored, assists, window (matches, start, end), last taken at, source, observed at. |
| `team.setPieceOrders` | `SetPieceTakerOrder[]` | Ranked taker ids per kind. CONFIRMED = official club statement (FACT), INFERRED = from history (INFERENCE). |
| `team.setPieceVolume` | `TeamSetPieceVolume` | Team totals over a window: matches, minutes, penalties, corners and free kicks won. |
| `opponent.lineup` | `TeamLineup` | The opponent's matchday squad, the same row its own players get as `team.lineup`. |
| `opponent.goalkeepers` | `GoalkeeperProfile[]` | The keeper the opponent's lineup names in goal and, when that is someone else, the usual starter: id, name, `isUsualStarter` (most starts in the team's last 10 known lineups, a clear top), `startsLast10`, `windowMatches`, `matchesInGoal`, `shotsOnTargetFaced` and `goalsConceded` (the other teams' statistics in the matches he started in goal, within the team's last 40 past fixtures, penalties included), source, observed at. |
| `referee` | `RefereeProfile` | The assigned referee once the assignment is published (`assignedAtUtc`): his last 30 past matches with match events (any competition), penalties he awarded in them (both teams), the league's matches and penalties per match before `now`, window start and end, source, observed at. None when no assignment is known at `now`. |
| `opponent.zoneWeakness` | `ZoneWeakness[]` | Per zone and metric (SHOTS, SHOTS_ON_TARGET, GOALS, CHANCES_CREATED, CROSSES): weakness index (1.0 = league average) and the number of matches behind it. |
| `zoneUsage` | `ZoneUsage[]` | Share (0 to 1) of the player's actions per zone, with matches. |
| `roleInstructions` | `RoleInstruction[]` | Tactical flags for this match: OVERLAPPING, INVERTED, ONLY_WIDE_PLAYER_ON_SIDE, STAYS_BACK, with certainty, source, observed at. |
| `minutesHistory` | `MatchMinutes[]` | Minutes per past match: fixture id, kickoff, started, minutes. |
| `oddsSnapshots` | `OddsSnapshot[]` | Prices over time: bookmaker, market, line, selection, odds, market status, settlement rules, in play, data source, captured at. The latest per bookmaker, market, line and selection is the current offer; older ones form the price path. Market-implied numbers (such as implied minutes) are derived by the skill. |
| `live` | `LiveMatchState` | In play only: match minute, feed delay in seconds, events (SUBSTITUTION, POSITION_CHANGE, FORMATION_CHANGE, RED_CARD, GOAL with minute, team, players, new position or formation, occurred at, observed at). |

Pitch zones (LEFT_WING, LEFT_HALF_SPACE, CENTRE, RIGHT_HALF_SPACE, RIGHT_WING) are named from the attacking player's point of view: a right winger attacks RIGHT_WING, which is the opponent's left side. `StrategyInput` is internal and is not part of the HTTP API.

### Minutes mixture and expected goals (shared by the role skills)

From the research report (section "Stale odds and role changes"): reprice the player with his per 90 numbers in the new role times expected minutes, and convert expected goals with `P(score at least once) = 1 - e^(-xG)`. Two refinements in `strategies/minutes.py` and the role skills (defender-to-attacker 1.1.0, position-mismatch 1.1.0, advanced-full-back 1.1.0):

- **Minutes are a small distribution, not one number.** The chance of "at least one" flattens out as minutes grow, so plugging the average minutes into Poisson overstates it (Jensen's inequality). `build_minutes_distribution` builds weighted minute values from `minutesHistory` (his last 10 matches before `now`, one record per fixture) and the lineup, and every probability is `P(X >= k) = sum_i w_i * PoissonAtLeast(rate90 * m_i / 90, k)` (`prob_at_least_mixture`).
  - Chance of starting: 1 when the official lineup lists him as a starter (or his role comes from the official lineup), 0 when the official lineup puts him on the bench, **0.85** for an expected lineup (illustrative, to be re-fitted), his recent start share when there is no lineup.
  - If he starts: a full match component (average minutes of his starts with 85 or more minutes), weighted by his share of such starts, and a taken off component (average minutes of his other starts). Needs at least **3** recent starts; with fewer, the start part is one point at the expected minutes. His history gives only the shape: both start components are scaled by (expected minutes / average of his recent starts), capped at 90, so the start part keeps the expected minutes the skill was given. A provider estimate of 45 minutes (for example a player back from injury on a minutes limit) is priced on about 45, not on his usual full matches, and the abstain gate, the `minutes.expected` feature and the probabilities read the same minutes. When the engine derived the expected minutes from his history (no provider estimate) nothing moves.
  - If he does not start: a came on component (average minutes when he came on) and a did not play case, weighted by how often each happened.
  - Did not play: player bets are normally void (stake returned) when the player takes no part, so that case is left out and the other weights are scaled back up to 1 (`minutes.did_not_play_share` keeps its size). This is an assumption about settlement rules; where a bookmaker settles a non-starter's bet as lost, the mixture overstates the chance. An unused substitute on the official bench (no playing case at all) keeps a 0 minutes component.
  - No minutes history: one point at the expected minutes (`minutes.source = POINT`), the old behaviour. No minutes history and no lineup: the skill abstains. Today that case always also has no lineup status, so the reason shown is the no-lineup one ("There is no lineup yet, not even an expected one."); the minutes reason ("We have no past minutes and no lineup, so we cannot tell how long he will play.") is added only when no other reason explains the abstain.
  - Features: `minutes.distribution` ("90@0.6667|65@0.3333", minutes at weight, longest first), `minutes.source` (HISTORY or POINT), `minutes.did_not_play_share`. `model.lambda_*` features show the mean exposure (mean minutes), the probabilities use the mixture. Evidence: a STATISTIC with his record (share of full matches, typical substitution minute) and an INFERENCE with the cases we average over.
  - The engine no longer invents 80 minutes when the provider gives none: it uses the average of his recent starts (`expected_start_minutes`), and with no starts either it passes 0 minutes with certainty 0, so the skills abstain instead of pricing a guess.
- **Expected goals for goals.** When the role history the skill reads carries non-penalty expected goals (npxG), goals per 90 blend his own npxG per 90 with the positional goals prior (prior shots times prior conversion) by sample size, with the same shrinkage as the other rates (`w = minutes / (minutes + 900)`), and `P(score) = sum_i w_i * (1 - e^(-npxG90 * m_i / 90 * context))`. Without npxG the shots times conversion path stays. Feature `model.goal_model` is `NPXG` or `SHOTS_X_CONVERSION`. Evidence: the provider's npxG total is a **FACT**; the scoring chance we derive from it is an **INFERENCE** ("a model estimate, not a fact"). npxG leaves penalties out on purpose: penalty duty is the penalty-responsibility skill's job. The other goal skills (penalty-responsibility, opponent-weakness, expected-minutes-mismatch, substitution-tactical-change) keep their own goal models for now.

Shared rules for every skill:

- **No leakage:** any input dated after `now` makes the skill abstain.
- **Feature keys are stable.** When several skills fire on one bet, the combiner counts each feature key once, so correlated evidence (for example `role.position_change`) is not double counted.
- **Probabilities are 4 decimal place strings**, computed with Python `Decimal`.
- **Version bump** (semver) on every behaviour change, recorded in the skill's change history below.
- **Demo data** uses fictional clubs, players and bookmakers and carries `dataSource: "DEMO"`.

## Confidence methodology

Confidence (1 to 100) answers: "how much should we trust this analysis?" It does **not** answer "how likely is the bet to win?". A well understood long shot (28 in 100) can have confidence 90. Code: `backend/src/betai/core/confidence.py`.

### Hard gates (checked first)

If any gate fails, the result is **INSUFFICIENT DATA** and no recommendation is made:

| Gate | Default threshold |
|---|---|
| No price for the selection | always |
| Price older than the limit, or of unknown age | 10 minutes |
| Lineup unknown AND role unknown | always |
| Too few relevant past matches | fewer than 5 |

### The ten factors

Each factor scores 0 to 100. The total is the weighted sum, rounded, kept between 1 and 100. Weights sum to exactly 1 (checked by a test).

| Factor | Weight | How it is scored |
|---|---|---|
| LINEUP_STATUS: is the lineup confirmed? | 0.15 | Official 100, expected 60, unknown 10 |
| ROLE_CERTAINTY: do we know where he plays? | 0.15 | Confirmed 100, inferred 65, uncertain 30, unknown 0 |
| DATA_FRESHNESS: is the data fresh? | 0.10 | Per source (price, lineup, stats): 100 when new, 50 at its limit, 0 at twice the limit. The worst source counts. Limits: price 10 min, lineup 90 min, stats 7 days |
| STATS_QUALITY: are the stats complete? | 0.10 | Share of required fields present, times 100 |
| MINUTES_CERTAINTY: do we know how long he plays? | 0.10 | Minutes certainty (0 to 1) times 100 |
| SAMPLE_SIZE: enough past matches? | 0.10 | 100 times the square root of (matches / 30), capped at 100 |
| MODEL_CALIBRATION: has the model been right before? | 0.10 | 40 if not validated yet. Otherwise 50 + 250 times Brier skill, where skill = 1 minus (model Brier / baseline Brier) |
| MARKET_STABILITY: are the odds steady? | 0.08 | 100 minus 1000 times the recent relative odds movement (5% movement scores 50) |
| MODEL_AGREEMENT: do models agree? | 0.06 | 50 if only one model. Otherwise 100 minus 500 times the spread between model probabilities |
| ASSUMPTION_SENSITIVITY: does it hold if guesses are off? | 0.06 | 100 minus 200 times the relative change in probability when key assumptions are nudged |

Why these weights: the product's edge is knowing who plays where, so lineup and role carry the most weight (0.30 together). Data quality and model track record come next. Market and model agreement factors are lighter because they are often unavailable early on. Weights are a documented starting point; they will be reviewed against calibration results in Stage 6 and changes will be versioned here.

Until the model has been validated on enough settled results, MODEL_CALIBRATION is fixed at 40, which keeps overall scores honest.

## Expected value

For decimal odds `O` and estimated probability `p`:

- Raw implied probability: `1 / O`.
- Expected value per unit staked: `p * O - 1`.
- Example from the brief: `p = 0.28`, `O = 5.00`. EV = `0.28 * 5.00 - 1 = 0.40`, so +40% per unit on average **if** the estimate is right. The price implies `1 / 5.00 = 0.20` (20 in 100).
- Margin-adjusted ("fair") probability, **only** when every selection of the market is priced (for example YES and NO at the same bookmaker): `(1 / O_i) / sum(1 / O_j)`. With a partial market it is left empty (null).
- Bookmaker margin of a complete market: `sum(1 / O_j) - 1`.

Rounding: probabilities and EV are 4 decimal places, money 2 decimal places, both with banker's rounding (ties go to the even neighbour, so there is no upward bias). Stakes are rounded down so they never break a limit.

Decision rules in `evaluateOpportunity`:

1. Confidence gates failed: **INSUFFICIENT_DATA**.
2. Market suspended or closed, or the market type is switched off in Settings: **NO_BET**.
3. Value gates (`betai.core.value_gates`, research report: "Bet only where the offered price beats your fair price by a clear margin"), each a **NO_BET** with a plain reason:
   - Odds above `maxOdds` (optional, no cap by default).
   - EV below the required value. Required value = `max(minExpectedValue, skill floor)` times the odds band multiplier. The skill floor is `StrategySkill.min_expected_value_floor` of the skill whose estimate is used: **0.05** for every model-derived skill: the role skills (defender-to-attacker, position-mismatch, advanced-full-back, expected-minutes-mismatch, formation-change, penalty-responsibility, set-piece-responsibility, substitution-tactical-change) and opponent-weakness, whose probability comes from our own model of the player (role, minutes, duties or the opponent's leaky zones) and is less sure than the market (the report asks for "say 5% EV or more" there), and **0** for the market-derived skills (odds-comparison, market-lag), whose probability is read from the prices, so only the Settings minimum applies. The odds bands (`oddsBands`, defaults): odds up to 3.00 multiply by 1.00, above 3.00 up to 6.00 by 1.50, above 6.00 by 2.00. Longer odds win less often, so a small error in the estimate costs more (the favourite-longshot bias in the report). Bands only raise the bar: a multiplier is 1 to 10, and a minimum of 0 or less is not scaled. Example with the defaults: a role skill at odds 5.00 needs `max(0.05, 0.05) * 1.5 = 0.075`.
   - When a fair (margin-free) market probability exists: our probability minus the fair probability below `minEdgeOverFair` (default 0.02, two percentage points). This replaces the old risk note "the fair market price thinks this is at least as likely as we do": a pick the fair price does not clearly back is not shown at all.
   - Confidence below `minConfidence` (default 60).
4. Otherwise **RECOMMEND**, with plain reasons and risks (DEMO data warning, better price elsewhere, weak confidence factors, "an estimate, not a guarantee").

ACCEPT BET runs the same gates again in `check_risk` (same functions, the accepted price, the fair probability stored on the tip and the first strategy of the tip), so a tip that was shown is judged by the same rules when it is accepted: codes `LOW_VALUE_FOR_STRATEGY`, `LOW_VALUE_FOR_ODDS`, `ODDS_TOO_LONG` and `SMALL_EDGE_OVER_FAIR` next to `LOW_VALUE`. One difference: at ACCEPT BET the odds band is picked from the lower of the tip's price and the accepted price (`RiskInput.band_odds`), so a price that got better between the tip and the click never moves the bet into a stricter band and gets it blocked (its expected value only rose). The longest odds cap still uses the accepted price. `LOW_VALUE_FOR_STRATEGY` has no settings link in the app, because the skill floor is built in and no setting changes it. The backtest passes each skill's key the same way, so it uses the same gates. The floors do not change any skill's estimates, so skill versions stay the same.

EV is an estimate. It does not include fees, currency conversion, or void and push rules beyond what the market's settlement rules say. The recommendation card lists the settlement rules.

### Blend of model and market (Benter method)

Research report, "The Benter method" and "Include the market as a feature": a model of our own is usually only about as good as the market on its own, and the profit in Benter's system came from combining the two, because they make different mistakes. So for skills built on our own model the probability that is checked against the price is a blend (`betai.core.blend`):

- `p = sigmoid(a * logit(p_model) + b * logit(p_market))`, where `p_market` is the fair (margin-free) probability of the same bookmaker's complete market, worked out with the user's margin removal method. This is the two-way case of a conditional logit, `p_i proportional to p_model_i^a * p_market_i^b`, renormalised so both sides add up to 1. `a = 0, b = 1` gives the market, `a = 1, b = 0` gives the model. Pure `Decimal` `ln` and `exp`, inputs kept inside [0.0001, 0.9999] before the logs, the result rounded to 4 decimal places and kept strictly between 0 and 1.
- Weights: `DEFAULT_BLEND` (`benter-blend-0.1.0`), `a = 0.3`, `b = 0.7`, so the market counts more than twice as much as our model. **Illustrative, not fitted on real data** (there is none yet). Example: our model says 30%, the market 22%, combined about 24%.
- Who is blended: the nine model-derived skills. The market-derived skills (`MARKET_DERIVED_SKILL_KEYS`: odds-comparison and market-lag) are not, because their estimate already comes from prices (a sharp bookmaker, an exchange or the consensus of other books) and blending would count the market twice.
- Without a fair market probability (the bookmaker does not price every result) the model probability is used as it is, and the tip says so.
- The blended probability is used for expected value, every value gate (the lead over the fair price shrinks with the blend, so the gates get stricter) and the stake. The recommendation stores `modelProbability`, `marketProbability`, `blendedProbability` and `blendVersion`; `estimatedProbability` is the decision probability (the blend when there is one, otherwise the model's). A database check and a schema check keep the two equal, and ACCEPT BET re-checks value and stakes with that stored number, so the pick and the re-check cannot disagree. The model prediction row keeps the skill's own probability, and the strategy run records `blend.kind`, `blend.version`, `blend.model_probability`, `blend.market_probability` and `blend.probability` as features.
- Fitting: `betai.evaluation.blend_fit` fits `a` and `b` on the VALIDATION split by log loss (coarse grid then a finer one, Decimal only, at least 50 rows with a fair, margin-adjusted market probability; rows with only one side priced still hold the margin and are left out) and scores the fitted weights, the live weights, the market alone and the model alone on the TEST split. The evaluation report shows it under "Blend of model and market (offline only)". It is never applied live: new weights need a fit on licensed data, a new blend version and the owner's decision.

The DEMO seed prices were adjusted (fictional numbers only) so every pre-match skill still has a scenario that clears the stricter blended gates (including the goalkeeper-change goalscorer price, lengthened when that skill was merged). Two seeded tips no longer clear them and are now NO_BET: the penalty taker's goalscorer price and the advanced full-back's assist price (long odds where the blend leaves less than the 2 point lead over the fair price).

### Closing line value (how a skill is judged before results come in)

Every settled bet gets a closing line record (`bet_closing_lines`, see `docs/DATA_MODEL.md`). The closing price is the last `OPEN` price of the same selection captured after the bet was placed and at or before kick-off (`services/closing.py`; the pure `betai.core.line_history` uses the same rule and also gives the opening price, the price at the decision and the signed moves since the open and in the last hour).

- Raw CLV: `takenOdds / closingOdds - 1`. Positive means the bet got better odds than the final price.
- Fair CLV: `takenOdds * fairCloseProbability - 1`, where the fair probability removes the margin from the closing prices of the complete market proportionally (`fair_closing_line_value` in `betai.core.metrics`). Every selection's closing price must have been captured within 5 minutes of the bet side's closing price; otherwise fair CLV and the margin are left empty rather than mixing prices from different times. Raw CLV still contains the margin, so beating the final price only matters when it beats it by more than the margin; fair CLV shows that directly.
- One bet says little. A skill is only worth trusting when its average CLV over many settled bets stays clearly above zero after the margin. With the DEMO prices of the fictional bookmakers these numbers are illustrations only.

### Evidence: how many bets until we know (Results page)

`betai.core.evidence` (pure) turns the settled bets of a skill into evidence. It follows the research report the owner shared ("Variance: how many bets until you know" and "Day 90: decide on evidence").

- **Sample thresholds, in one place.** `MIN_SETTLED_SAMPLE` (30 finished bets) before ROI, win rate, Brier score and log loss are shown as figures. `MIN_CLV_SAMPLE` (10 bets with a closing price) before CLV is shown: CLV is much less noisy than profit, so it is shown earlier. `VERDICT_MIN_BETS` (500) before the verdict says more than "too early".
- **Bets needed.** `required_bets(edge, avg_odds, z=2)` by normal approximation: with win chance `p = (1 + edge) / odds`, the variance of one unit stake is `p (odds - 1)^2 + (1 - p) - edge^2` and profit reaches `z` standard deviations after `N = z^2 variance / edge^2` bets. A 4% edge at odds 2.00 needs about 2,500 bets. The edge is a planning edge of 4%, or the measured average fair CLV when that is positive over at least 10 bets and smaller than 4%; the page says which. Raw CLV still holds the bookmaker margin and a big lead over a few bets is mostly luck, so a measured edge can only raise the number of bets needed, never lower it. "Beats the margin" stays unknown, and no CLV figure is quoted in the verdict, until at least 10 bets have that kind of CLV.
- **Verdict.** `clv_verdict(n, mean, interval, min_bets=500, strong=0.03)` on fair CLV when it is known for at least half of the bets with a closing price, otherwise raw CLV. The interval is the seeded 95% bootstrap of the mean (`betai.core.bootstrap`, shared with the offline evaluation). TOO_EARLY under 500 bets; NEGATIVE when the whole range is below zero; NO_EDGE when it includes zero; WEAK_POSITIVE when it is above zero but the average is under 3%; EDGE_LIKELY when the range is above zero and the average is at least 3%. Keeping the 3% bar for fair CLV is stricter than the report's raw rule, so the verdict never overstates. Every reason is plain words and never promises profit.
- **Ranges.** ROI has a seeded bootstrap range, the win rate a Wilson range. Log loss is shown next to the Brier score.

## How much to stake

Strategy skills never size bets. The stake comes from `betai.core.stake.compute_stake`, using the user's Money & Safety settings. It follows the research report's rule "Kelly, then cut it": the Kelly fraction `f* = (p * O - 1) / (O - 1)` maximises long-run growth only when `p` is exactly right, and our `p` is an estimate, so full Kelly bets too much. Betting twice the Kelly amount gives zero expected growth even with a real edge.

Order of work:

1. **Size.** `FIXED` (the fixed amount), `PERCENT_OF_BANKROLL` (that percent of the bankroll) or `FRACTIONAL_KELLY` (`bankroll * f* * kellyFraction`, 0 when `f* <= 0`). The default for new settings is quarter Kelly (`kellyFraction` 0.25).
2. **Round down.** To cents, and when `money.stake.roundTo` is set (for example `1.00` or `5.00`) down to a whole number of steps. Never up. Less than one step means no stake, with a plain reason.
3. **Cap.** The smaller of `money.limits.maxStakePerBet` and `bankroll * money.limits.maxStakePercentOfBankroll / 100` (default 1%), then the money available right now. A cut amount is rounded down to the step again. `cappedBy` says which cap cut it: `MAX_STAKE_PER_BET`, `BANKROLL_PERCENT` or `AVAILABLE_BALANCE`.

The bankroll is the practice wallet balance. With no practice wallet (or one in another currency) the bankroll is unknown: the engine never invents one. Kelly and the share method fall back to the fixed amount, with the reason "We could not find a practice wallet balance in EUR, so there is no bankroll to size this bet from" (the currency is the one in your settings), and the bankroll cap cannot be applied until the wallet exists. An empty practice wallet (balance zero or less) gives no stake at all, with the reason "Your practice wallet is empty". The engine never shows a tip whose stake is zero (after rounding, a cap or an empty wallet): it records that candidate as NO_BET with the plain reason, so there is never an ACCEPT BET button for a bet of nothing. ACCEPT BET always has a wallet: it sizes the stake again from the wallet and `check_risk` checks the bankroll cap again (`MAX_STAKE_BANKROLL`), under the user lock.

Every tip stores a short line on how its stake was sized (`stakeExplanation`, for example "Sized to 0.5% of your money", or "Capped at your 1% limit" when a limit cut it; the Kelly method is named in the longer explanation) and `stakeCappedBy`. The pick card shows it under the Stake figure and the "Model details" section repeats it. The longer explanation is the last line of the tip's reasons.

Worked example (report): odds 2.30, estimate 0.454. `f* = (0.454 * 2.30 - 1) / 1.30 = 3.4%`. Quarter Kelly is 0.85% of the bankroll: EUR 8.50 of EUR 1,000, under the 1% cap (EUR 10.00). Half Kelly (1.7%) would be cut to the 1% cap. These are sizes for an estimate, not a promise of profit.

## Skill specifications

Every skill below follows the same template: purpose, triggers, required fields and freshness, analysis steps and features, markets, output, confidence and uncertainty, reasons to abstain, tests and evaluation plan, version and change history, status.

---

### 1. Position mismatch (`position-mismatch`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/position_mismatch.py`. Tests: `backend/tests/core/strategies/test_position_mismatch.py`.

- **Purpose:** detect a player picked in a different position group from his usual one (any direction), because his responsibilities and statistics change with the role.
- **Triggers:** usual position group differs from match position group (GK, DEF, MID, FWD; AM counts as MID), for example DM playing CB, a winger playing full-back or a striker dropping into midfield. **Not** the defender-to-attacker case (usual CB, LB, RB, LWB or RWB in AM, SS, CF, ST, LW or RW) and **not** the advanced-full-back case (usual LB or RB in LM or RM): see "No double counting" below.
- **No double counting with defender-to-attacker and advanced-full-back:** defender-to-attacker is the highest-value special case of this one. `position-mismatch` calls `defender_to_attacker_triggers` first and abstains on exactly that case ("A defender playing in attack is the defender-to-attacker skill's case..."), so for one player at most one of the two skills gives a signal. A defender moved into midfield other than AM (for example CB to DM, LWB to CM) is this skill's case. The same rule applies to advanced-full-back: a usual LB or RB picked as LM or RM is that skill's case (`advanced_full_back_triggers`), so this skill abstains there too ("A full-back pushed up into wide midfield is the advanced-full-back skill's case..."). A test runs every pair of the 16 positions and checks that this skill never gives a signal together with either of them. If defender-to-attacker or advanced-full-back is switched off in Settings (or abstains for missing data), nobody covers that case; this skill does not step in.
- **Required fields and freshness:** usual position, match role with certainty, source and time observed, lineup status, history by role group, expected minutes with certainty. Lineup time (when given) and the role observation time both no older than **120 minutes**, stats with a known date no older than **14 days**.
- **Analysis steps:**
  1. Check the trigger (group change, not the defender-to-attacker case), then the abstain rules.
  2. Baseline (usual role) per 90 for shots, shots on target, assists, passes and tackles, with the defender-to-attacker shrinkage (`blend_rate`, `history_weight`): `usual90 = w0 * ownRate90(usual role group) + (1 - w0) * prior(usual position)`, `w0 = minutes / (minutes + 900)`.
  3. Personal prior for the new position: `prior(new position) * factor`, where `factor = usual90 / prior(usual position)`, kept between 0.5 and 2. This keeps the player's own level (a quiet winger moved to midfield is not lifted to an average midfielder's numbers) and caps the effect of one unusual history.
  4. New role per 90: `rate90 = w * ownRate90(new role group) + (1 - w) * personalPrior`, `w = minutes / (minutes + 900)` over the new role group. When the two positions share a role group (for example AM to LW, both ATTACKING), that history is his usual-role history, so `w = 0`. Shots on target are capped at the shots rate.
  5. Goals per shot blends career conversion with the new position's prior: `c = v * own + (1 - v) * prior`, `v = shots / (shots + 30)` (shared helper `blended_conversion`). Goals per 90 = shots per 90 times `c`. When his usual role group has npxG (and the new group has it too, if it has minutes), goals per 90 follow steps 2 to 4 instead, with npxG per 90 as the own rate and prior shots times prior conversion as the prior (see "Minutes mixture and expected goals").
  6. Change per metric: `rate90 / usual90 - 1`. Only metrics whose change is **more than 15%** get estimates. Rising rate: OVER (or YES). Falling rate: UNDER (or NO). Direction decides which markets move.
  7. Probabilities average over the minutes mixture: `P = sum_i w_i * PoissonAtLeast(rate90 * m_i / 90 * context, k)`, with the context multiplier (team attack index times opponent defence weakness, clamped to 0.6 to 1.6) for shots, shots on target, goals and assists only. Passes and tackles use no context. UNDER and NO are `1 - P(over)`. Every emitted probability is then kept between **0.01 and 0.99**, so no outcome is ever shown as certain or impossible (Poisson is only a rough fit, see Known limits).
  8. Sensitivity: recompute every emitted probability with every minute value times 0.85 and personal priors times 0.8, and with minutes times 1.15 (max 90 each) and priors times 1.2. `sensitivity = max |high - low| / (2 * base)` over the emitted estimates.
- **Positional priors per 90 (illustrative starting values, not yet fitted on licensed data):**

  | Position | Shots | Shots on target | Assists | Goals per shot | Passes | Tackles |
  |---|---|---|---|---|---|---|
  | GK | 0.02 | 0.01 | 0.01 | 0.02 | 28 | 0.1 |
  | CB | 0.6 | 0.2 | 0.03 | 0.08 | 55 | 1.3 |
  | LB, RB | 0.5 | 0.15 | 0.08 | 0.05 | 45 | 1.9 |
  | LWB, RWB | 0.7 | 0.22 | 0.12 | 0.06 | 42 | 1.7 |
  | DM | 0.7 | 0.2 | 0.07 | 0.05 | 58 | 2.3 |
  | CM | 1.0 | 0.33 | 0.1 | 0.07 | 50 | 1.8 |
  | LM, RM | 1.2 | 0.4 | 0.15 | 0.08 | 35 | 1.5 |
  | AM | 1.7 | 0.6 | 0.2 | 0.09 | 40 | 1.1 |
  | LW, RW | 1.9 | 0.65 | 0.17 | 0.10 | 28 | 0.9 |
  | SS | 2.1 | 0.75 | 0.15 | 0.12 | 25 | 0.7 |
  | CF | 2.5 | 0.9 | 0.11 | 0.13 | 22 | 0.6 |
  | ST | 2.6 | 0.95 | 0.10 | 0.13 | 20 | 0.5 |

  Attacking rows reuse the defender-to-attacker priors (`ATTACKING_ROLE_PRIORS`) without its 0.75 and 0.85 "converted defender" adjustments. All numbers must be re-fitted and validated on licensed historical data (Stage 4) before LIVE use.
- **Features (stable keys):** `role.usual_group`, `role.match_group`, `role.match_position`, `role.position_change`, `role.certainty`, `lineup.status`, `history.total_minutes`, `history.total_appearances`, `history.match_group_minutes`, `model.history_weight`, and per metric (shots, shots_on_target, goals, assists, passes, tackles) `model.<metric>_per90`, `model.usual_<metric>_per90`, `change.<metric>`; then `model.conversion`, `model.goal_model`, `minutes.expected`, `minutes.certainty`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`, `context.multiplier`, `model.lambda_shots`, `model.lambda_goals`, `model.assumption_sensitivity`. Keys shared with defender-to-attacker (`role.*`, `model.shots_per90` and so on) mean the same thing, so the combiner counts them once.
- **Markets:** PLAYER_SHOTS (0.5, 1.5, 2.5), PLAYER_SHOTS_ON_TARGET (0.5, 1.5), ANYTIME_GOALSCORER, PLAYER_ASSIST, PLAYER_PASSES (29.5, 39.5, 49.5), PLAYER_TACKLES (0.5, 1.5, 2.5). Passes and tackles only when every history group used supplies `passes` and `tackles`. If the usual role group has no recorded minutes, there is no player data for them, so passes and tackles get no estimate (a bare positional prior never stands in for missing data).
- **Output:** standard SIGNAL with headline "X, usually a central midfielder, is set to play as striker." ("an" before a vowel, for example "usually an attacking midfielder"), estimates as 4 decimal place strings for the markets whose rate moves more than 15%.
- **Evidence, FACT versus INFERENCE:** STATISTIC for the usual role and minutes; lineup evidence from the shared helper `lineup_role_evidence` (official lineup with confirmed position is a FACT; official lineup without a stated position is a FACT that he starts plus an INFERENCE about the position; an expected lineup is INFERENCE only); an INFERENCE that the new job means more or fewer of each moved number ("our reading of the tactics, not a confirmed fact"); a STATISTIC with the new and usual per 90 rates; with npxG, a FACT with the provider's npxG for his usual role and an INFERENCE with the derived scoring chance; with a minutes history, the minutes STATISTIC and INFERENCE.
- **Confidence and uncertainty:** the skill does not compute confidence itself. Role certainty and lineup status dominate; it exposes `role.certainty`, `lineup.status`, `minutes.certainty`, `history.total_appearances` and `model.assumption_sensitivity`.
- **Reasons to abstain:** same position group (for example CB to LB); the defender-to-attacker case; the advanced-full-back case (LB or RB playing LM or RM); any input dated after `now` (every time from `input_observation_times`, optional fields included); lineup time or role observation older than 120 minutes (each is checked); stats missing or older than 14 days; no lineup at all; role UNCERTAIN while the lineup is not official; fewer than 450 career minutes; no minutes history and no lineup; no metric moves more than 15%. Like defender-to-attacker it also abstains on minutes certainty below 0.5 and fewer than 30 expected minutes, so a missing minutes estimate never produces near-certain UNDER prices.
- **Known limits:** Poisson for passes is a rough baseline (real pass counts are less spread out than Poisson). The player factor assumes his usual-role level carries over to the new role. Role groups (GOALKEEPER, DEFENSIVE, MIDFIELD, ATTACKING) count AM as attacking, while position groups count it as midfield.
- **Tests (implemented):** trigger matrix over all 256 position pairs (same group, defender-to-attacker case, group change, never both skills firing); CB to DM fires while defender-to-attacker abstains; direction (midfielder to striker raises attacking numbers, striker to centre-back lowers them); 15% threshold per market; formula check against a hand calculation; blending with new role group history; passes and tackles skipped without the optional history fields; ordering of lines; monotonic in minutes; context only on attacking numbers; determinism; no floats in the output; FACT versus INFERENCE for confirmed, partly confirmed and expected lineups; every abstain reason; future-dated core and optional fields; registry and default toggle.
- **Evaluation plan:** historical evaluation of rate prediction error in new roles versus a "same as usual role" baseline; Brier score and log loss per market, calibration buckets, closing-line value, Wilson intervals; no edge claimed below 200 settled paper bets.
- **Input fields:** existing fields (usual position, match role, lineup status, history by role group, expected minutes, team and opponent indices, timestamps). For passes and tackles markets: `history[group].passes` and `history[group].tackles`. All other optional fields are read only by the leakage check.
- **Change history:** 0.1.0 design. 1.0.0: first implementation (on by default in Settings, like every implemented skill), with review fixes before release: leaves usual LB or RB in LM or RM to advanced-full-back, probabilities kept between 0.01 and 0.99, no passes or tackles estimates without player data, both lineup and role times checked for freshness, "an" before vowel position names. 1.1.0: probabilities average over the minutes mixture from his recent matches (Jensen bias fix), npxG goal model when the history has npxG, abstain without minutes history and lineup, new features `model.goal_model`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`.

### 2. Defender to attacker (`defender-to-attacker`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/defender_to_attacker.py`. Tests: `backend/tests/core/test_strategies.py`.

- **Purpose:** a player who usually defends is picked in attack. Bookmakers may still price him like a defender, so "over shots" or "to score" may be too generous.
- **Triggers:** usual position is a defender (CB, LB, RB, LWB, RWB) AND match position is attacking (AM, SS, CF, ST, LW, RW).
- **Required fields and freshness:**
  - Match role with certainty, source and time observed; lineup status.
  - Lineup or role information no older than **120 minutes** at decision time.
  - Player statistics with a known date, no older than **14 days**.
  - Expected minutes with certainty; history by role group.
- **Analysis steps:**
  1. Check trigger, then abstain rules.
  2. For shots, shots on target and assists, compute a per 90 rate:
     `rate90 = w * playerAttackingRate90 + (1 - w) * prior * 0.75`,
     where `w = attackingMinutes / (attackingMinutes + 900)`. With no attacking history, `w = 0` and the prior is used. The factor 0.75 assumes a converted defender is less sharp than a natural attacker. Shots on target are capped at the shots rate.
  3. Goal conversion (goals per shot) blends the player's own career conversion with the positional prior times 0.85: `c = v * ownConversion + (1 - v) * priorConversion * 0.85`, `v = shots / (shots + 30)`.
  4. Expected count per minutes case `lambda_i = rate90 * m_i / 90 * context`, where `context = teamAttackIndex * opponentDefenceWeaknessIndex`, clamped to 0.6 to 1.6 (1.0 when unknown), and `(m_i, w_i)` is the minutes mixture (see "Minutes mixture and expected goals"; one point at the expected minutes without a minutes history).
  5. `P(over line) = sum_i w_i * P(X_i >= floor(line) + 1)` with Poisson distributions. Goals: with npxG in his attacking history, `npxG90 = w * ownNpxG90 + (1 - w) * prior shots * 0.75 * prior conversion * 0.85`, `P(goal) = sum_i w_i * (1 - e^(-npxG90 * m_i / 90 * context))`; otherwise goals per 90 are shots per 90 times `c`. Assist: `sum_i w_i * (1 - e^(-lambdaAssists_i))`.
  6. Sensitivity: recompute P(goal) with every minute value times 0.85 and priors times 0.8, and with minutes times 1.15 (max 90 each) and priors times 1.2. `sensitivity = (high - low) / (2 * base)`. Feed this into ASSUMPTION_SENSITIVITY.
- **Positional priors per 90 (illustrative starting values, not yet fitted on licensed data):**

  | Position | Shots | Shots on target | Assists | Goals per shot |
  |---|---|---|---|---|
  | ST | 2.6 | 0.95 | 0.10 | 0.13 |
  | CF | 2.5 | 0.90 | 0.11 | 0.13 |
  | SS | 2.1 | 0.75 | 0.15 | 0.12 |
  | LW, RW | 1.9 | 0.65 | 0.17 | 0.10 |
  | AM | 1.7 | 0.60 | 0.20 | 0.09 |

  These numbers must be re-fitted and validated on licensed historical data (Stage 4) before LIVE use.
- **Features (stable keys):** `role.usual_group`, `role.match_position`, `role.position_change`, `role.certainty`, `lineup.status`, `history.total_minutes`, `history.total_appearances`, `history.attacking_minutes`, `model.history_weight`, `model.shots_per90`, `model.shots_on_target_per90`, `model.assists_per90`, `model.conversion`, `model.goal_model`, `model.npxg_per90` (npxG path only), `minutes.expected`, `minutes.certainty`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`, `context.multiplier`, `model.lambda_shots`, `model.lambda_goals`, `model.assumption_sensitivity`.
- **Markets:** PLAYER_SHOTS (over 0.5, 1.5, 2.5), PLAYER_SHOTS_ON_TARGET (over 0.5, 1.5), ANYTIME_GOALSCORER (yes), PLAYER_ASSIST (yes).
- **Evidence, FACT versus INFERENCE:**
  - Official lineup with confirmed position: FACT "The official lineup lists X as striker (ST)".
  - Official lineup, position not stated directly: FACT "X is in the official starting lineup" plus INFERENCE "From the shape of the lineup we think he will play as striker".
  - Expected lineup: INFERENCE only ("not official yet"). Never a FACT.
  - Always: INFERENCE that the attacking role means more shots (our tactical reading), and STATISTIC items for usual role and estimated rates.
  - npxG path: FACT with the provider's npxG in attacking roles, INFERENCE with the scoring chance we derive from it.
  - With a minutes history: STATISTIC with his record, INFERENCE with the minutes cases we average over.
- **Confidence and uncertainty:** the skill does not compute confidence itself. It exposes `minutes.certainty`, `role.certainty`, `lineup.status`, `history.total_appearances` and `model.assumption_sensitivity` for the confidence engine.
- **Reasons to abstain:** not a defender in an attacking role; lineup or role older than 120 minutes; stats missing or older than 14 days; no lineup at all; role UNCERTAIN while the lineup is not official; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 career minutes in the history; no minutes history and no lineup; any input dated after `now`.
- **Known limits:** Poisson assumes shots happen independently at a steady rate. Real shot counts are a bit more spread out than Poisson, so high lines may be slightly underestimated. Shots on target is modelled with its own rate rather than as a share of shots.
- **Tests (implemented):** trigger positive case (CB to ST); non-trigger cases (CB stays CB, natural striker, CB to CM); RWB to RW triggers; formula check against a hand calculation; monotonic in minutes; ordering of lines; FACT versus INFERENCE for confirmed, partly confirmed and expected lineups; abstain on stale lineup, stale and missing stats, uncertain or few minutes, uncertain role, unknown lineup, short history, future-dated data; output validates against the pydantic models; unique feature keys.
- **Evaluation plan:** time-aware backtest on licensed history: Brier score and log loss per market versus two baselines (the player's own usual-role rates, and the margin-adjusted market price); calibration buckets; closing-line value; report sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** the original fields, plus `minutesHistory` (minutes mixture), `team.lineup` (chance of starting) and `history.ATTACKING.npxg` (goal model). Minutes records after `now` are ignored.
- **Change history:** 1.0.0 (Stage 3 foundation): first implementation. 1.1.0: minutes mixture from recent matches instead of one expected minutes value (Jensen bias fix), npxG goal model blended with the positional prior, abstain without minutes history and lineup, new features `model.goal_model`, `model.npxg_per90`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`. With no minutes history and no npxG every probability is the same as in 1.0.0 (the parity fixtures check this).

### 3. Advanced full-back (`advanced-full-back`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/advanced_full_back.py`. Tests: `backend/tests/core/strategies/test_advanced_full_back.py`.

- **Purpose:** a full-back is told to play much higher than usual (as a wing-back, as a wide midfielder, or inverted into midfield), increasing crosses, key passes and shots. Bookmakers may still price him like a normal full-back.
- **Triggers:** usual position LB or RB, AND one of:
  - match position LWB, RWB, LM or RM (trigger `POSITION`);
  - match position LB or RB with a role instruction OVERLAPPING, INVERTED or ONLY_WIDE_PLAYER_ON_SIDE (trigger `INSTRUCTION`). ONLY_WIDE_PLAYER_ON_SIDE is how the formation case ("the full-back is the only wide player on his side") reaches the skill.
  - Instructions with certainty UNCERTAIN are ignored. Any other match position (CB, CM, attacking roles) does not trigger; attacking roles belong to defender-to-attacker.
- **Role profile:** INVERTED instruction gives `INVERTED`; otherwise LM or RM gives `WIDE_MIDFIELD`; otherwise `WING_BACK`. The profile picks the prior and the uplift.
- **Required fields and freshness:**
  - Match role with certainty, source and time observed; lineup status.
  - Lineup or role information no older than **120 minutes**. Both times are checked: the lineup time (`timestamps.lineupAtUtc`, or the role time when it is missing) and the role time (`matchRole.observedAtUtc`), because the role is the trigger itself.
  - `team.formation` with certainty CONFIRMED or INFERRED, observed no more than **120 minutes** before `now`.
  - Every role instruction observed no more than **120 minutes** before `now`.
  - Player statistics with a known date, no older than **14 days**.
  - `history[group].crosses` and `keyPasses` for every role group with minutes. `passes` is optional: without it the passes estimates are left out.
  - Expected minutes with certainty.
- **Analysis steps:**
  1. Check trigger, then abstain rules.
  2. The player's own per 90 rates over his whole history (mostly as a full-back): shots, key passes, crosses, passes. Assists are chance based: `ownAssists90 = (assists90 + keyPasses90 * 0.12) / 2`, so key passes count as much as the noisy assist count.
  3. Blend with the role prior: `rate90 = w * own90 * uplift[profile] + (1 - w) * prior[profile]`, `w = historyMinutes / (historyMinutes + 900)`.
  4. Expected count per minutes case `lambda_i = rate90 * m_i / 90 * context` for shots and assists (minutes mixture, see "Minutes mixture and expected goals"), where `context = teamAttackIndex * opponentDefenceWeaknessIndex`, clamped to 0.6 to 1.6 (1.0 when unknown). Passes use no context (they follow possession more than the opponent's defence).
  5. `P(over line) = sum_i w_i * P(X_i >= floor(line) + 1)` with Poisson distributions. Assist: `sum_i w_i * (1 - e^(-lambdaAssists_i))`.
  6. Guard against false certainty: every estimate is capped at **0.95**, and a passes line is left out when its probability is below 0.05 or above 0.95 (pass counts are less spread out than Poisson, so those tails are not trusted). No estimate ever reads as a sure thing.
  7. Sensitivity: recompute P(assist) with every minute value times 0.85 and uplift and prior times 0.8, and with minutes times 1.15 (max 90 each) and both times 1.2. `sensitivity = (high - low) / (2 * base)`.
- **Priors per 90 and uplifts (illustrative starting values, not yet fitted on licensed data):**

  | Profile | Shots | Assists | Key passes | Crosses | Passes |
  |---|---|---|---|---|---|
  | WING_BACK prior | 0.9 | 0.16 | 1.2 | 3.2 | 38 |
  | WIDE_MIDFIELD prior | 1.3 | 0.18 | 1.4 | 3.0 | 32 |
  | INVERTED prior | 0.8 | 0.12 | 1.1 | 1.0 | 52 |
  | WING_BACK uplift | x1.4 | x1.3 | x1.3 | x1.35 | x0.95 |
  | WIDE_MIDFIELD uplift | x1.7 | x1.4 | x1.4 | x1.25 | x0.85 |
  | INVERTED uplift | x1.2 | x1.1 | x1.2 | x0.6 | x1.2 |

  These numbers must be re-fitted and validated on licensed historical data (Stage 4) before LIVE use.
- **Features (stable keys):** `role.usual_group`, `role.match_position`, `role.position_change`, `role.advanced_full_back`, `role.advanced_profile`, `role.advanced_trigger`, `role.certainty`, `lineup.status`, `formation.shape`, `formation.certainty`, `history.total_minutes`, `history.total_appearances`, `model.history_weight`, `model.shots_per90`, `model.assists_per90`, `model.key_passes_per90`, `model.crosses_per90`, `model.passes_per90` (when pass data exists), `minutes.expected`, `minutes.certainty`, `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`, `context.multiplier`, `model.lambda_shots`, `model.lambda_assists`, `model.lambda_passes` (when pass data exists), `model.assumption_sensitivity`.
- **Markets:** PLAYER_ASSIST (yes), PLAYER_SHOTS (over 0.5, 1.5), PLAYER_PASSES (over 29.5, 39.5, 49.5, only with pass data and only lines whose probability is between 0.05 and 0.95).
- **Evidence, FACT versus INFERENCE:**
  - Lineup and role: same rules as defender-to-attacker (official lineup with confirmed position is a FACT; official lineup with inferred position is a FACT for the selection plus an INFERENCE for the position; expected lineup is INFERENCE only).
  - Formation CONFIRMED: FACT "announced in a 3-5-2 formation". Formation INFERRED: INFERENCE "This formation has not been announced".
  - Role instruction CONFIRMED: FACT (stated by the source). INFERRED: INFERENCE (our reading).
  - Always: INFERENCE that the advanced role means more time in the opponent's half (our tactical reading), and STATISTIC items for his usual crosses and key passes and for the estimated rates.
- **Confidence and uncertainty:** the skill does not compute confidence itself. Formation inference is usually INFERENCE, so expect lower ROLE_CERTAINTY. It exposes `role.certainty`, `formation.certainty`, `lineup.status`, `minutes.certainty`, `history.total_appearances` and `model.assumption_sensitivity` for the confidence engine.
- **Reasons to abstain:** not a full-back set to play higher up; formation unknown (missing or UNCERTAIN); formation older than 120 minutes; a role instruction older than 120 minutes; told to stay back (STAYS_BACK); lineup older than 120 minutes; role observation older than 120 minutes (even when the lineup time is fresh); stats missing or older than 14 days; no lineup at all; role UNCERTAIN while the lineup is not official; no complete cross and key pass numbers; no minutes history and no lineup; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 minutes in the history; any input dated after `now` (every time from `input_observation_times`).
- **Known limits:** Poisson assumes independent events at a steady rate. Pass counts are less spread out than Poisson, so pass probabilities far from the line are overstated toward 0 or 1. The skill handles this by leaving out pass lines outside 0.05 to 0.95 and capping every estimate at 0.95. The uplift is the same for every player of a profile. The engine fills `team.formation`, instructions and cross and key pass numbers from the database, and the synthetic backtest fills them from its DEMO league, but no licensed provider supplies them yet, so on real data the skill abstains until one does.
- **Tests (implemented):** trigger per advanced position (LB to LWB, RB to RWB, LB to LM, RB to RM) and per instruction (OVERLAPPING, ONLY_WIDE_PLAYER_ON_SIDE, INVERTED); non-trigger cases (stays LB, moves to CB, attacking role, not a usual full-back, uncertain instruction, STAYS_BACK only); assist formula against a hand calculation; line ordering; monotonic in minutes and key passes; profile effects (wide midfield shoots more, inverted passes more and crosses less); context moves shots and assists but not passes; FACT versus INFERENCE for lineup, formation and instructions; every abstain reason, including a stale role with a fresh lineup time; no estimate above 0.95 and no pass line outside the band for a ball-playing full-back (80 passes per 90); future-dated lineup, role, formation, instruction and odds snapshot; determinism; no float in or out; registry status.
- **Evaluation plan:** time-aware backtest on licensed history: assist and shot rate error in the advanced role versus a usual-role baseline (the player's own full-back rates), Brier score and log loss per market, calibration buckets, closing-line value, sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** `history[group].crosses`, `history[group].keyPasses`, optionally `history[group].passes`, `team.formation`, `roleInstructions` (OVERLAPPING, INVERTED, ONLY_WIDE_PLAYER_ON_SIDE, STAYS_BACK), `minutesHistory` and `team.lineup` (minutes mixture, from 1.1.0).
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.1.0: probabilities average over the minutes mixture from his recent matches (Jensen bias fix), abstain without minutes history and lineup, minutes evidence, new features `minutes.distribution`, `minutes.source`, `minutes.did_not_play_share`.

### 4. Formation change (`formation-change`)

**Status:** IMPLEMENTED, v1.0.2. Code: `strategies/formation_change.py`. Tests: `backend/tests/core/strategies/test_formation_change.py`.

- **Purpose:** the team switches shape (for example 4-3-3 to 3-5-2), changing several players' jobs at once. Bookmakers may still price each player for his old job.
- **Triggers:** the shape for this match (`team.formation`, CONFIRMED or INFERRED) differs from the team's usual shape. The usual shape is the most common one in the last 5 matches of `team.formationHistory` (newest first by kickoff, one record per fixture, at most 10 read; when a fixture appears twice, for example after a provider correction, the record observed last wins, so input order never matters). A tie goes to the shape used most recently.
- **Required fields and freshness:**
  - `team.formation` with a non-empty source and certainty CONFIRMED or INFERRED, observed no more than **120 minutes** before `now`.
  - `team.formationHistory` with at least **5** past matches (kickoff before `now`).
  - Lineup no older than **120 minutes** (`team.lineup.observedAtUtc` when present, otherwise the lineup or role time).
  - Player statistics with a known date, no older than **14 days**. Expected minutes with certainty; history by role group.
- **Analysis steps:**
  1. Leakage check: any time in the input after `now` (`input_observation_times`) means abstain.
  2. Find the usual shape and check the trigger.
  3. Map the player to a slot in both shapes: usual position in the usual shape, match position in the new shape (`slot_of`). The back line follows the first digit (back four: centre-back pair and full-backs; back three: centre-back trio and wing-backs, LM and RM count as wing-backs; back five: centre-back trio and deep wing-backs). Midfield and attack slots come from a table for 14 supported shapes: 4-4-2, 4-4-1-1, 4-3-3, 4-1-4-1, 4-5-1, 4-2-3-1, 4-3-1-2, 4-3-2-1, 3-5-2, 3-4-3, 3-4-2-1, 3-4-1-2, 5-3-2, 5-4-1.
  4. Per market, `ratio = load[newSlot] / load[usualSlot]`, clamped to 0.5 to 2.0.
  5. `rate90 = playerRate90 * ratio`. The player rate is his career per 90 over all role groups (shots, assists). Passes and tackles use only the groups that report them and need at least 450 such minutes; otherwise those markets are skipped.
  6. Only markets whose rate moves by at least **10%** get an estimate. If none moves that much, the skill abstains.
  7. `lambda = rate90 * expectedMinutes / 90`, times `context = teamAttackIndex * opponentDefenceWeaknessIndex` (clamped 0.6 to 1.6) for shots and assists only. `P(over line) = P(X >= floor(line) + 1)` with a Poisson distribution; assist `1 - e^(-lambda)`.
  8. Sensitivity on the market with the biggest change: recompute its lowest line for all four combinations of minutes times 0.85 or 1.15 (max 90) and the slot effect times 0.8 or 1.2. `sensitivity = (highest - lowest) / (2 * base)`. All four are used because a weaker slot effect raises the rate when the change is a fall and lowers it when the change is a rise.
- **Slot loads (relative per market, illustrative starting values, not fitted on licensed data):**

  | Slot | Shots | Passes | Tackles | Assists |
  |---|---|---|---|---|
  | CENTRE_BACK_PAIR | 1.0 | 1.0 | 1.0 | 1.0 |
  | CENTRE_BACK_TRIO | 0.9 | 1.15 | 0.9 | 1.1 |
  | FULL_BACK | 1.0 | 1.0 | 1.0 | 1.0 |
  | WING_BACK | 1.4 | 1.1 | 0.85 | 1.4 |
  | WING_BACK_DEEP | 1.1 | 0.95 | 1.1 | 1.15 |
  | SINGLE_PIVOT | 0.8 | 1.2 | 1.25 | 0.85 |
  | DOUBLE_PIVOT | 0.9 | 1.1 | 1.1 | 0.9 |
  | CENTRAL_PAIR | 1.0 | 1.0 | 1.15 | 1.0 |
  | NUMBER_EIGHT | 1.15 | 1.0 | 0.95 | 1.15 |
  | NUMBER_TEN | 1.45 | 0.9 | 0.7 | 1.4 |
  | WIDE_MIDFIELDER | 1.0 | 0.9 | 1.05 | 1.1 |
  | WINGER | 1.4 | 0.85 | 0.7 | 1.3 |
  | SECOND_STRIKER | 1.3 | 0.75 | 0.6 | 1.35 |
  | STRIKE_PARTNER | 1.5 | 0.65 | 0.55 | 1.15 |
  | LONE_STRIKER | 1.6 | 0.6 | 0.5 | 1.0 |

  Only ratios between slots are used. These numbers must be re-fitted and validated on licensed historical data (Stage 4) before LIVE use.
- **Features (stable keys):** `team.formation_change`, `team.formation_from`, `team.formation_to`, `team.formation_certainty`, `team.formation_usual_count`, `team.formation_history_matches`, `formation.usual_slot`, `formation.match_slot`, `role.match_position`, `role.certainty`, `lineup.status`, `history.total_minutes`, `formation.<market>_ratio` and `formation.<market>_per90` (shots, passes, tackles, assists), `minutes.expected`, `minutes.certainty`, `context.multiplier`, `model.assumption_sensitivity`.
- **Markets:** PLAYER_SHOTS (over 0.5, 1.5, 2.5), PLAYER_PASSES (over 19.5, 29.5, 39.5, 49.5, 59.5), PLAYER_TACKLES (over 0.5, 1.5, 2.5), PLAYER_ASSIST (yes). Only the markets that move by at least 10%.
- **Output:** one SIGNAL for the player in the input (the engine calls the skill once per player, so every affected player gets his own signal).
- **Evidence, FACT versus INFERENCE:**
  - STATISTIC: how often the usual shape was used in the last 5 matches.
  - Formation CONFIRMED (announced by the provider): FACT "The announced shape ... is 3-5-2". Formation INFERRED: INFERENCE "From the lineup we think ... This shape has not been announced". Never a FACT.
  - Player role: FACT or INFERENCE exactly as in defender-to-attacker (official lineup with position, official lineup without position, expected lineup).
  - Slot assignment: always INFERENCE ("our reading of the shape, not a confirmed fact").
  - STATISTIC: the estimated change per market in percent.
- **Confidence and uncertainty:** the skill does not compute confidence itself. It exposes `team.formation_certainty`, `role.certainty`, `lineup.status`, `minutes.certainty` and `model.assumption_sensitivity` for the confidence engine.
- **Reasons to abstain:** any input dated after `now`; no shape for this match; shape source unknown (empty); shape UNCERTAIN; shape older than 120 minutes; fewer than 5 past shapes; same shape as usual; lineup older than 120 minutes; no lineup at all; player not in the team's starting lineup (when `team.lineup` is given); player reported INJURED or SUSPENDED; role UNCERTAIN while the lineup is not official; stats missing or older than 14 days; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 career minutes; a shape outside the 14 supported ones; a position with no slot in one of the shapes; no market moves by at least 10%.
- **Known limits:** one slot table for every team, so a coach's own instructions inside a shape are not seen (role instructions are not read in v1.0.0). Poisson is a poor fit for passes (real pass counts are less spread out), so pass lines far from the mean are less reliable. The player rate is his career rate in any shape, which assumes his usual job dominates his history.
- **Tests (implemented):** positive case (RB in 4-3-3 to RWB in 3-5-2); trigger function; usual shape from the last 5 only, ties to the most recent, duplicates counted once, order independent; slot mapping for common formations and unmapped shapes and positions; every abstain reason; freshness edge (exactly 120 minutes passes); leakage via shape, history kickoff and observed time, lineup published time, odds snapshot and role time; FACT versus INFERENCE for announced and inferred shapes and expected lineups; formula check against a hand calculation; ordered lines; monotonic in minutes; direction follows the slot change; ratio clamp; skipped pass and tackle markets without counts; only moving markets estimated; determinism; no floats; no dashes as punctuation; registry status.
- **Evaluation plan:** time-aware backtest on licensed history: per-player rate error after a shape change versus a "same as usual job" baseline; Brier score and log loss per market versus the margin-adjusted market price; sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** `team.formation` (now, with certainty and source), `team.formationHistory` (usual shape from the last 5 to 10 matches), `team.lineup` (starter check, lineup time), `team.availability` (injured or suspended); `history[group].passes` and `.tackles` for those markets.
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.0.1: sensitivity uses all four minutes and slot effect combinations (before, a falling rate understated it about 5 times); duplicate fixture records keep the one observed last, so the usual shape no longer depends on input order. 1.0.2: no estimate above 0.95, and over lines whose estimate is below 0.05 or above 0.95 are left out (near-certain lines where a small model error decides everything), like advanced-full-back.

### 5. Penalty responsibility (`penalty-responsibility`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/penalty_responsibility.py`. Tests: `backend/tests/core/strategies/test_penalty_responsibility.py`.

- **Purpose:** the usual penalty taker is absent, so someone else is likely to take penalties, raising his goal chances.
- **Triggers:** all of these:
  1. The usual taker is the player with the team's most recent penalty (latest `lastTakenAtUtc` among PENALTY records with `taken > 0`, more penalties taken breaks a tie).
  2. The usual taker is not in the lineup: not a starter and not a substitute in an official (CONFIRMED) lineup, or, with an EXPECTED lineup, not in it and reported INJURED or SUSPENDED (CONFIRMED or INFERRED news, no older than 24 hours).
  3. This player is in the starting lineup.
  4. This player is next in line: first starter after the usual taker on the latest PENALTY taker list (`team.setPieceOrders`), or, without a list, the starter (other than the usual taker) with the most penalties taken in the history.
- **Required fields and freshness:**
  - `team.lineup` (CONFIRMED or EXPECTED), no older than **120 minutes**.
  - `team.setPieceTakers` with kind PENALTY (window of up to 2 seasons): records observed no older than **14 days**, window ending no more than **120 days** before `now`.
  - `team.setPieceOrders` with kind PENALTY, when present: no older than **14 days**.
  - `team.setPieceVolume` (penalties won, minutes) over at least **10** team matches, observed no older than 14 days, window ending no more than 120 days before `now`.
  - Player statistics (`timestamps.statsAtUtc`) no older than **14 days**, at least **450** career minutes; expected minutes at least **30** with certainty at least **0.5**.
  - `team.availability` for the usual taker when the lineup is only expected.
- **Analysis steps:**
  1. Check every input time against `now` (`input_observation_times`), then the trigger, then the data gates.
  2. Take share (chance he takes a penalty awarded while he plays): **0.90** with an official (CONFIRMED) list. Otherwise, from history, smoothed over the starters who took at least one penalty (usual taker excluded, this player always counted; records with `taken = 0` do not count as candidates): `share = (hisTaken + 1) / (startersTaken + candidates)`, capped at **0.80**.
  3. Team penalties per 90, blended with a league prior: `pens90 = (penaltiesWon + 0.15 * 10) / (teamMinutes / 90 + 10)`. Since v1.1.0 it is multiplied by the referee factor: `refRate = (penaltiesAwarded + leagueRate * 20) / (refereeMatches + 20)` (his penalties per match pulled toward the league rate, 20 matches of prior), `factor = refRate / leagueRate` kept within **0.8 to 1.25**. The factor is 1 (no effect, the skill does not abstain) when there is no `referee`, when the referee has no past matches in the window (then there is no referee evidence either), when the league figure rests on fewer than **20** matches or is 0, when the referee profile is older than 14 days, or when the assignment is older than 120 days.
  4. Conversion, blended with a prior: `conversion = (scored + 0.76 * 10) / (taken + 10)`. When `scored` is unknown the prior is used.
  5. Open play: his history totals (all role groups) per 90, with penalties taken out. Goals: minus the penalties he scored in the window (`openGoals90`). Shots on target: minus his estimated on-target penalties, `max(scored, taken * 0.92)`, because saved penalties were on target too (`openShotsOnTarget90`).
  6. `exposure = expectedMinutes / 90 * context`, context as in defender-to-attacker (`teamAttackIndex * opponentDefenceWeaknessIndex`, clamped 0.6 to 1.6, 1.0 when unknown).
  7. `lambdaPenaltiesTaken = pens90 * exposure * share`; `lambdaGoals = openGoals90 * exposure + lambdaPenaltiesTaken * conversion`; `P(goal) = 1 - e^(-lambdaGoals)`.
  8. Shots on target: `lambda = openShotsOnTarget90 * exposure + lambdaPenaltiesTaken * 0.92` (share of penalties on target, scored or saved), `P(over line)` from a Poisson distribution.
  9. Sensitivity: recompute P(goal) with minutes times 0.85, share and penalty rate times 0.8, and with minutes times 1.15 (max 90), share times 1.2 (max 1) and penalty rate times 1.2. `sensitivity = (high - low) / (2 * base)`.
- **Priors (illustrative starting values, not yet fitted on licensed data):** 0.15 penalties won per team per 90 (strength 10 matches), conversion 0.76 (strength 10 attempts), 0.92 of penalties on target, take share 0.90 for an official list and at most 0.80 otherwise. They must be re-fitted and validated on licensed history before LIVE use.
- **Features (stable keys):** `setpiece.penalty_taker_change`, `setpiece.penalty_take_share`, `setpiece.usual_penalty_taker`, `setpiece.usual_penalty_taker_absence` (LINEUP or AVAILABILITY), `setpiece.penalty_order_basis` (CONFIRMED_ORDER, INFERRED_ORDER or HISTORY), `setpiece.penalty_candidates`, `lineup.status`, `history.total_minutes`, `history.total_appearances`, `minutes.expected`, `minutes.certainty`, `context.multiplier`, `team.penalties_per90`, `model.penalty_conversion`, `model.open_play_goals_per90`, `model.lambda_penalties_taken`, `model.lambda_penalty_goals`, `model.penalty_goal_uplift` (P(goal) minus the open-play only P(goal)), `model.penalty_assumption_sensitivity`, `referee.used`, `referee.penalty_factor`, and with a usable referee `referee.id`, `referee.matches`, `referee.penalties_per_match` (shrunk) and `referee.league_penalties_per_match`.
- **Markets:** ANYTIME_GOALSCORER (yes), PLAYER_SHOTS_ON_TARGET (over 0.5, 1.5). Card markets are out of scope: the referee is used only for penalties (see "Other stale information" below).
- **Output:** standard SIGNAL. Headline: "X usually takes the penalties but is missing, so Y is likely to take them."
- **Evidence, FACT versus INFERENCE:**
  - Official lineup without the usual taker: FACT "X is not in the official matchday squad". Expected lineup: the usual taker's absence comes from injury or suspension news, FACT when that news is CONFIRMED, INFERENCE when it is INFERRED.
  - This player in an official lineup: FACT. In an expected lineup: INFERENCE ("not official yet").
  - Official (CONFIRMED) taker list: FACT "The club's official penalty taker list has Y next in line". Inferred list: INFERENCE ("the club has not confirmed this"). History only: STATISTIC with his penalties taken plus INFERENCE "This is our reading, not a confirmed fact".
  - Always: STATISTIC for the usual taker's record and for team penalties won with the estimated rate and conversion.
  - With a usable referee: FACT "X is the assigned referee" (assignment source and time), STATISTIC for his penalties against the league average, and INFERENCE for the shrunk, capped effect ("our reading, with a cap, not a fact").
- **Confidence and uncertainty:** the skill does not compute confidence itself. It exposes `lineup.status`, `minutes.certainty`, `setpiece.penalty_order_basis`, `history.total_appearances` and `model.penalty_assumption_sensitivity` for the confidence engine. Expect lower trust when the order is only read from history.
- **Reasons to abstain:** any input dated after `now`; no team lineup (or status UNKNOWN); no penalty taker history; the usual taker cannot be told apart; this player is the usual taker; the usual taker starts or is on the bench; usual taker status unknown (expected lineup without recent INJURED or SUSPENDED news); this player does not start; nobody else on the taker list starts; someone else is ahead of him on the list; the list is marked UNCERTAIN; no other starter has taken a penalty; two or more equally likely candidates (equal penalties taken); someone else has taken more; take share below **0.40**; stale lineup, statistics, taker history, taker list or team penalty count; fewer than 10 team matches in the count; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 career minutes.
- **Known limits:** penalties in the window are assumed to be spread evenly; the taker history window and the player history window may differ, so subtracting his penalty goals and on-target penalties is approximate. The feed has no saved count, so on-target penalties are estimated with the 0.92 on-target share (at least the ones he scored). A penalty awarded while he is off the pitch is ignored, which the expected minutes already handle. Poisson assumes independent events.
- **Tests (implemented):** signal with history, confirmed list and inferred list; FACT versus INFERENCE for official and expected lineups, confirmed and inferred injury or suspension news, and each taker-list basis; formula check against a hand calculation; monotonic in minutes, take share and penalties won; penalty duty raises P(goal) above open play; ordering of lines; prior conversion when scored is unknown; determinism; no float in output and float input rejected; every non-trigger and abstain reason above; leakage on lineup, published time, taker records, last taken time, volume window, statistics and taker list; registry and default toggle.
- **Evaluation plan:** time-aware backtest on licensed history of matches where the usual taker was missing: calibration of goal probability for stand-in takers, Brier score versus the open-play only estimate and the margin-adjusted market price, with sample sizes and Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** `team.lineup` (is the usual taker in it), `team.availability`, `team.setPieceTakers` with kind PENALTY (taken, scored, last taken at), `team.setPieceOrders` with kind PENALTY (CONFIRMED order is FACT, INFERRED is INFERENCE), `team.setPieceVolume.penaltiesWon` and `.minutes` for the chance of a penalty. Also the original fields for open play (history, expected minutes, team and opponent indices, timestamps).
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.1.0: the team's penalty rate is scaled by the assigned referee's penalty rate against the league average (shrunk toward the league with 20 matches of prior, capped at 0.8 to 1.25), with FACT, STATISTIC and INFERENCE evidence and `referee.*` features. Without a usable referee the numbers are the same as in 1.0.0. Tests: referee factor formula, cap and floor, shrinkage for few matches, unusable data ignored (a referee with no past matches included), evidence kinds, and an assignment dated after `now` is leakage.

### 6. Set-piece responsibility (`set-piece-responsibility`)

**Status:** IMPLEMENTED, v1.0.0. Code: `strategies/set_piece_responsibility.py`. Tests: `backend/tests/core/strategies/test_set_piece_responsibility.py`.

- **Purpose:** the player who usually takes the team's corners or free kicks is not starting, and this player is the likely stand-in. Taking set pieces gives him extra chances to assist (corners and free kicks) and to shoot (direct free kicks).
- **Triggers (checked per kind, CORNER and FREE_KICK; one kind is enough):**
  1. The usual taker is the player with the most takes of that kind in the window, and he took at least **50%** of them.
  2. The usual taker is not in `team.lineup.starterIds`, and this player is.
  3. This player is the stand-in: either the latest taker order (CONFIRMED or INFERRED) names him as the first starter after the usual taker, or, without a usable order (none, UNCERTAIN, or it names nobody in the lineup), he has the most takes among the other starters and the next starter has fewer than **75%** of his takes.
- **Required fields and freshness:**
  - `team.lineup` with status CONFIRMED or EXPECTED, no older than **120 minutes**.
  - `team.setPieceTakers` for CORNER or FREE_KICK: observed no more than **14 days** ago, window ending no more than **30 days** ago, at least **5** team matches and at least **10** set pieces of that kind.
  - `team.setPieceOrders` (optional): no older than **14 days**.
  - `team.setPieceVolume` (optional): no older than **14 days**, at least **5** matches. Without it, set pieces per match are read from the taker counts.
  - Player statistics with a known date, no older than **14 days**, at least **450** career minutes. Expected minutes at least **30** with certainty at least **0.5**.
- **Analysis steps:**
  1. Per kind, find the usual taker, check the triggers and pick the stand-in (above).
  2. Take share (how many of the team's set pieces of that kind he takes): **0.85** when a CONFIRMED club order names him first after the absent usual taker; with an INFERRED order, or a CONFIRMED order that ranks players who are not starting ahead of him, his share among the starters who took them before, at least **0.6** and at most **0.8**; from history alone, that share capped at **0.8**.
  3. Set pieces per 90: `cornersWon` or `freeKicksWon` divided by `setPieceVolume.minutes`, times 90. Without team totals: the sum over taker records of takes divided by that record's own window matches (records may cover different windows).
  4. His takes: `per90 * expectedMinutes / 90 * takeShare`.
  5. Assists per take: `a = v * ownAssistsPerTake + (1 - v) * prior`, `v = ownTakes / (ownTakes + 100)`. Priors: **0.025** per corner, **0.02** per free kick (illustrative, to be re-fitted on licensed data).
  6. Open-play rates per 90 from the player's history (all role groups), after removing his past set-piece assists for the kinds that changed and, for free kicks, his estimated past direct free-kick shots (`ownFreeKickTakes * 0.30`, 35% of them on target).
  7. `lambdaAssists = openPlayAssists90 * minutes / 90 + sum(takes * a)`, `P(assist) = 1 - e^(-lambdaAssists)`.
  8. When the free-kick duty changed: direct shots `takesFreeKick * 0.30` (35% on target) are added to the open-play shots and shots on target, and `P(over line)` comes from a Poisson distribution.
  9. For comparison, the same model with his previous share (`model.assist_probability_before`).
  10. Sensitivity: recompute `P(assist)` with take share and priors times 0.8 and minutes times 0.85, and with them times 1.2 (share at most 1) and minutes times 1.15 (at most 90). `sensitivity = (high - low) / (2 * base)`.
- **Features (stable keys):** per kind (`corner`, `freekick`): `setpiece.<kind>_taker_change`, `setpiece.<kind>_assignment` (CONFIRMED_ORDER, CONFIRMED_ORDER_NEXT_STARTER, INFERRED_ORDER, HISTORY or NONE), `setpiece.<kind>_take_share`, `setpiece.<kind>_previous_share`, `setpiece.<kind>s_per90`, `model.<kind>_takes`, `model.<kind>_assist_per_take`. Shared: `lineup.status`, `history.total_minutes`, `history.total_appearances`, `minutes.expected`, `minutes.certainty`, `model.open_play_assists_per90`, `model.open_play_shots_per90`, `model.lambda_setpiece_assists`, `model.lambda_assists`, `model.lambda_shots`, `model.assist_probability_before`, `model.assumption_sensitivity`.
- **Backtest allowlist:** `setpiece.` is on the pre-match feature allowlist in `betai/evaluation/leakage.py`, so backtests with this skill do not fail the leakage check.
- **Markets:** PLAYER_ASSIST (yes) always; PLAYER_SHOTS (over 0.5, 1.5) and PLAYER_SHOTS_ON_TARGET (over 0.5) only when the free-kick duty changed. Corners add no shots for the taker.
- **Output:** standard SIGNAL with a plain headline ("X is likely to take the corners and free kicks while Y is not starting.", or "while Y and Z are not starting." when two different usual takers are out).
- **Evidence, FACT versus INFERENCE:**
  - Official lineup: FACT that he starts and FACT that the usual taker is not in it. Expected lineup: INFERENCE only ("not official yet"). A player who is the usual taker for both kinds is described once (absence and news are not repeated).
  - Taker counts: STATISTIC.
  - CONFIRMED club order that names him first after the usual taker: FACT "The club has named X as the next choice". CONFIRMED order with players who are not starting ranked ahead of him: FACT that the order ranks others ahead of him, plus INFERENCE that he is the next starter in the order (the club did not name him). INFERRED order: INFERENCE ("read from past matches, not announced"). History only: STATISTIC of his takes plus INFERENCE "This is our reading, not a confirmed fact".
  - Injury or suspension news on the usual taker: FACT when CONFIRMED, otherwise INFERENCE.
  - Always a STATISTIC with the estimated takes and the assist chance before and after, "an estimate, not a guarantee".
- **Confidence and uncertainty:** the skill does not compute confidence itself. It exposes the assignment (a CONFIRMED order is strongest), `lineup.status`, `minutes.certainty`, `history.total_appearances` and `model.assumption_sensitivity`.
- **Reasons to abstain:** any input dated after `now`; no team lineup, lineup UNKNOWN or older than 120 minutes; he is not starting; role UNCERTAIN while the lineup is not official; no corner or free-kick taker data; taker data, order or team totals older than 14 days; team totals window ending more than 30 days ago; taker window ending more than 30 days ago or covering fewer than 5 matches; fewer than 10 set pieces of a kind; no clear usual taker (under 50%); he already is the usual taker; the usual taker starts; the order names someone else; another starter is the more likely stand-in; takes shared between candidates; nobody in the lineup took them before; stats missing or older than 14 days; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 career minutes. Reasons for a single kind are listed only when neither kind fires.
- **Known limits:** corners and free kicks are treated as independent chances at a steady rate (Poisson). The taker window (recent matches) and the career history cover different periods, so removing past set-piece output from open-play rates is approximate. Priors are illustrative and not fitted yet.
- **Tests (implemented):** fires for corners and free kicks, corners only, free kicks only, one kind while the other does not; formula check against a hand calculation; fallback to taker counts without team totals; CONFIRMED order is FACT with share 0.85 (also with no past takes); CONFIRMED order with a higher ranked non-starter is INFERENCE with an inferred share; feature keys pass the backtest leakage allowlist; per-90 fallback with taker records over different windows; stale team totals window; headline grammar with two absent takers; one absent taker described once; INFERRED order is INFERENCE; UNCERTAIN order ignored; history stand-in is STATISTIC plus INFERENCE; expected lineup has no FACT; injury news FACT versus INFERENCE; no dashes or guarantees in text; assist chance higher than before; monotonic in minutes, corners won and order certainty; line ordering; determinism; no floats; input not mutated; every abstain reason above; future-dated taker record, lineup, order, team totals and unrelated input (leakage); registry status.
- **Evaluation plan:** time-aware backtest on licensed history of matches where the usual taker was missing: Brier score and log loss for assists versus the player's usual assist rate and the margin-adjusted market price; calibration buckets; sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** `team.lineup`, `team.availability`, `team.setPieceTakers` and `team.setPieceOrders` with kinds CORNER and FREE_KICK (taken, assists), `team.setPieceVolume.cornersWon`, `.freeKicksWon` and `.minutes`, plus the original player history, expected minutes, match role certainty and stats timestamp.
- **Change history:** 0.1.0 design. 1.0.0: first implementation.

### 7. Expected-minutes mismatch (`expected-minutes-mismatch`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/expected_minutes_mismatch.py`. Tests: `backend/tests/core/strategies/test_expected_minutes_mismatch.py`.

- **Purpose:** the player will likely play much more (or less) than the market seems to assume, for example a usual substitute who starts.
- **Triggers** (both need the official lineup and the player's last 5 matches before `now`):
  - **MORE:** the official lineup lists him as a starter and he averaged **under 45 minutes** in his last 5 matches. Affects OVER and YES markets.
  - **LESS:** the official lineup lists him as a substitute and he **started at least 4** of his last 5 matches (a usual starter). Affects UNDER and NO markets.
- **Required fields and freshness:**
  - `team.lineup` with status CONFIRMED (and `lineupStatus` CONFIRMED), received no more than **60 minutes** before `now`. The player must be in `starterIds` or `substituteIds`, not both.
  - `minutesHistory`: at least 5 past matches (kickoff before `now`, one record per fixture, newest first). The newest of the 5 records must be observed no more than **14 days** before `now`.
  - Player statistics (`history`, `timestamps.statsAtUtc`) with a known date, no older than **14 days**, and at least **450** career minutes.
  - Expected minutes with certainty of at least **0.6**.
  - `oddsSnapshots`: at least one current price for a market the skill can rate. The latest snapshot per bookmaker, market, line and selection is the current offer; it is used only when it is pre-match, OPEN and no older than **10 minutes** (the confidence price limit). Every price used must carry `settlementRules`: a market and line is skipped when any of its prices has no rules, when bookmakers (or the two sides at one bookmaker) use different rules (compared after collapsing whitespace), or, in the LESS case, when the rules need him to start (the text contains "start"), because he is on the bench and the bet would be void.
  - `team.availability` is optional. When present, the latest news about the player decides.
- **Analysis steps:**
  1. Leakage and lineup checks, then the trigger, then the remaining abstain rules.
  2. Career per 90 rate per market from the history totals over all role groups: shots, shots on target, passes and tackles (only when every role group supplies them) and goals.
  3. Market probability of the OVER (or YES) side per market and line: margin removed with `(1 / O_over) / (1 / O_over + 1 / O_under)` when a bookmaker prices both sides, otherwise a one-sided price is used only when its margin works against the signal: `1 / O_over` (OVER or YES only) in the MORE case, where the margin pushes the implied minutes up and shrinks the gap, and `1 - 1 / O_under` (UNDER or NO only) in the LESS case, where it pushes them down. A one-sided price on the other side is left out, so the margin can never create a gap. Averaged over the bookmakers used.
  4. Market-implied minutes: find the Poisson mean `lambda` with `P(X >= floor(line) + 1) = marketProbability` by bisection (Decimal only, goalscorer uses `P(X >= 1)`), then `impliedMinutes = lambda / rate90 * 90`, capped at 0 to 90.
  5. Gap: `expectedMinutes - impliedMinutes` for MORE, `impliedMinutes - expectedMinutes` for LESS. A market gets an estimate only when the gap is at least **15 minutes**.
  6. Our probability: `lambda = rate90 * expectedMinutes / 90`, `P(OVER) = P(X >= floor(line) + 1)`, `P(UNDER) = 1 - P(OVER)`. Goalscorer: `P(YES) = 1 - e^(-lambda)`, `P(NO) = e^(-lambda)`. Every estimate is kept between **0.01 and 0.99**: a model estimate is never shown as a certainty.
  7. Sensitivity: recompute the first estimate with expected minutes times 0.85 and times 1.15 (max 90). `sensitivity = |high - low| / (2 * base)`.
- **Features (stable keys):** `lineup.status`, `lineup.squad_role` (STARTER or SUBSTITUTE), `minutes.direction` (MORE or LESS), `minutes.recent_matches`, `minutes.recent_starts`, `minutes.recent_average`, `minutes.expected`, `minutes.certainty`, `minutes.market_implied` (average over the markets with an estimate), `minutes.gap` (expected minus market implied), `minutes.market_implied.<MARKET>.<line or ANY>` per market, `history.total_minutes`, `model.career_per90.<MARKET>`, `model.assumption_sensitivity`.
- **Markets:** PLAYER_SHOTS, PLAYER_SHOTS_ON_TARGET, PLAYER_PASSES, PLAYER_TACKLES (any priced line), ANYTIME_GOALSCORER. Selections OVER and YES for MORE, UNDER and NO for LESS.
- **Output:** standard SIGNAL. Only markets with a current price and a big enough gap get an estimate. The headline says how many minutes he usually plays, what the prices seem to assume and what we expect.
- **Evidence, FACT versus INFERENCE:**
  - FACT: "The official lineup lists X among the starting eleven" (or "among the substitutes"), from the lineup source.
  - STATISTIC: starts and average minutes in the last 5 matches; career per 90 rates.
  - Availability news AVAILABLE: FACT when CONFIRMED, INFERENCE ("not confirmed") when INFERRED.
  - INFERENCE: our expected minutes ("our estimate, not a confirmed fact"), and the reading that more (or less) time means more (or fewer) chances.
  - MARKET: per estimate, the minutes the price seems to assume, the bookmakers used and whether the margin was removed.
- **Confidence and uncertainty:** depends on the official lineup; never fires on expected lineups. The skill exposes `minutes.certainty`, `lineup.status` and `model.assumption_sensitivity` for the confidence engine.
- **Reasons to abstain:** no lineup; lineup not official (EXPECTED or UNKNOWN); lineup older than 60 minutes; player not in the matchday squad, or listed as both starter and substitute; fewer than 5 past matches; not a mismatch (neither trigger); minutes certainty below 0.6; injury news unclear (latest news DOUBTFUL, UNKNOWN or UNCERTAIN, or INJURED or SUSPENDED while the lineup includes him); stats missing or older than 14 days; minutes history older than 14 days; fewer than 450 career minutes; expected minutes not above his recent average (MORE) or not below it (LESS); no fresh OPEN pre-match price for a market we can rate (with a plain extra reason when prices were left out for unknown or mixed settlement rules, starter-only rules in the LESS case, or a one-sided price whose margin would make the gap look bigger); every priced market less than 15 minutes from our estimate; any input dated after `now`.
- **Known limits:** the career per 90 rate mixes minutes as a starter and as a substitute, and the inversion assumes the market prices him at that rate, so a rate difference can look like a minutes difference. Poisson is too narrow for counts such as passes, so passes probabilities can be too extreme. The context multiplier (team attack, opponent weakness) is left to other skills.
- **Tests (implemented):** both triggers and their limits (average exactly 45, 3 of 5 starts, only the last 5 matches count); not a mismatch; every abstain reason above, including stale and suspended prices, in-play prices, a newer suspended snapshot overriding an older open one, and markets without a rate; leakage from a future lineup, price, minutes record, availability item and stats date; FACT versus INFERENCE for the lineup, availability and our minutes; MARKET evidence sources and margin wording; hand calculation; lines ordered; monotonic in expected minutes for OVER and UNDER; inversion round trip and the 90 minute cap; estimates never round to 0 or 1 (capped at 0.01 to 0.99); unknown, mixed and starter-only settlement rules; one-sided prices used only on the side whose margin works against the signal; determinism and input order; no float; registry and default toggle.
- **Evaluation plan:** inversion accuracy against fair prices; time-aware backtest versus the market price (Brier score, log loss, closing-line value) split by MORE and LESS. The backtest already fills `minutesHistory`, `team.lineup` and `oddsSnapshots` point in time, but only on the synthetic DEMO league (usual substitutes who start, some bookmakers still pricing substitute minutes); a real evaluation needs licensed history and the ingestion to fill these fields. Note that the backtest, like the engine, only looks at starters, so the LESS case never runs there yet.
- **Input fields:** `team.lineup` (must be CONFIRMED, starter or substitute ids), `minutesHistory` (last 5 matches), `team.availability` (injury news unclear means abstain), `oddsSnapshots` (to invert the price into market-implied minutes).
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.1.0: review fixes. Estimates are capped at 0.01 to 0.99; prices are combined only under identical, known settlement rules, and starter-only rules are skipped in the LESS case (void bet); a one-sided price is used only when its margin works against the signal.

### 8. Substitution or tactical change (`substitution-tactical-change`)

**Status:** IMPLEMENTED, v1.0.0 (in play). Code: `strategies/substitution_tactical_change.py`. Tests: `backend/tests/core/strategies/test_substitution_tactical_change.py`. There is no live feed yet, so it would always abstain ("no live match data"). That is the correct answer until a low-latency feed exists (Stage 8). It is an **in-play skill** (`IN_PLAY_SKILL_KEYS` in the registry): it is **off by default** in Settings, and the recommendation engine and the backtest never run it, even when switched on, because they decide before kickoff and their pricing has no in-play gate (fresh, OPEN, `inPlay` quotes only). This keeps no-live abstains out of the evaluation statistics and the strategy run log, and stops an in-play probability from ever being compared with a pre-match or stale quote. An in-play decision path with its own price gate is needed before the skill can run in the app.

- **Purpose:** during a match, a substitution or tactical switch changes a player's role and creates an in-play opportunity.
- **Triggers:** the live feed reports, for this player, either a SUBSTITUTION where he comes on (`playerInId`) with a `newPosition`, or a POSITION_CHANGE (`playerId`) with a `newPosition`, AND the new position is in a different role group (DEFENSIVE, MIDFIELD, ATTACKING) from the one before. Before means his usual position for a substitute, and his position on the pitch just before the move for a position change (the pre-match match role until the feed says otherwise). Events are read in match order and the latest move counts. Moves within one group (CB to LB, ST to CF), goalkeeper moves, FORMATION_CHANGE events and events without a new position do not trigger.
- **Required fields and freshness (hard gates):**
  - `live` must be present. Feed delay (`feedDelaySeconds`) must be **under 10 seconds**; 10 or more abstains.
  - The live state (`live.observedAtUtc`) no older than **10 seconds**.
  - The triggering event delivered within **10 seconds** of happening (`observedAtUtc` minus `occurredAtUtc`).
  - The change happened at most **120 seconds** ago. This is the signal's short expiry, exposed as `live.expires_at_utc`.
  - In-play prices (`oddsSnapshots` with `inPlay` true): the latest snapshot per bookmaker, market, line and selection, no older than **10 seconds** and OPEN. When two snapshots of one slot share a capture time, a non-OPEN status wins (the safe choice), then the higher odds, so the result never depends on snapshot order.
  - Player statistics with a known date, no older than **14 days**; at least **450** career minutes.
  - At least **10** minutes of normal time left (remaining = 90 minus `live.matchMinute`).
- **Analysis steps:**
  1. Leakage check over every time in the input (`input_observation_times`), then trigger, then the gates above.
  2. Per 90 rates for the new position with the position mismatch shrinkage: `rate90 = w * playerRate90InNewRoleGroup + (1 - w) * prior[newPosition]`, `w = roleGroupMinutes / (roleGroupMinutes + 900)`. Shots on target are capped at the shots rate. No defender adjustment.
  3. Conversion: `c = v * ownConversion + (1 - v) * priorConversion`, `v = shots / (shots + 30)`.
  4. `lambda = rate90 * remainingMinutes / 90 * context`, context as in defender-to-attacker (clamped 0.6 to 1.6, 1.0 when unknown). `P(over line)` from Poisson; `P(goal) = 1 - e^(-lambda * c)`.
  5. Sensitivity of P(goal) with remaining minutes times 0.85 and 1.15 (max 90) and priors times 0.8 and 1.2.
- **Positional priors per 90 (illustrative, not fitted on licensed data):** CB 0.55 shots, 0.18 on target, 0.09 goals per shot; LB and RB 0.45, 0.14, 0.05; LWB and RWB 0.6, 0.2, 0.06; DM 0.7, 0.22, 0.06; CM 1.0, 0.33, 0.08; LM and RM 1.2, 0.4, 0.08; attacking positions use the defender-to-attacker table (AM 1.7, 0.6, 0.09 up to ST 2.6, 0.95, 0.13).
- **Markets:** PLAYER_SHOTS (OVER, any line), PLAYER_SHOTS_ON_TARGET (OVER, any line), ANYTIME_GOALSCORER (YES), in play. An estimate is only produced for a market, line and selection that has a fresh, open in-play price at some bookmaker. After a POSITION_CHANGE only ANYTIME_GOALSCORER is priced, because the feed does not carry his shot count so far in this match. For a substitute who has just come on the count starts at zero.
- **Features (stable keys):** `live.role_change`, `live.event_kind`, `live.previous_position`, `live.new_position`, `live.match_minute`, `live.minutes_remaining`, `live.feed_delay_seconds`, `live.event_age_seconds`, `live.expires_at_utc`, `role.usual_group`, `history.total_minutes`, `history.total_appearances`, `live.history.role_group_minutes`, `live.model.history_weight`, `live.model.shots_per90`, `live.model.shots_on_target_per90`, `live.model.conversion`, `context.multiplier`, `live.model.lambda_shots`, `live.model.lambda_goals`, `model.assumption_sensitivity`. Model keys carry the `live.` prefix so they are never merged with pre-match model values of other skills. The one exception is `model.assumption_sensitivity`, which keeps the shared key because the engine and the backtest read exactly that key for confidence.
- **Evidence, FACT versus INFERENCE:** FACT "The live feed reports: X came on as a substitute in minute 60 and plays as striker (ST)" (source and time of the event) and FACT for the match minute and feed delay (live state). STATISTIC for usual role, history in the new role group and the estimated rate. INFERENCE that the new role changes how often he shoots (our reading, not a confirmed fact). MARKET for the open in-play prices found.
- **Output:** standard SIGNAL with a short expiry (`live.expires_at_utc`, 120 seconds after the change).
- **Confidence and uncertainty:** latency is a hard gate in the skill itself. It exposes `live.feed_delay_seconds` and `live.event_age_seconds` for review, and `model.assumption_sensitivity`, the key the confidence step reads.
- **Reasons to abstain:** no live feed; data dated after `now`; no role-changing substitution or position change for this player; feed delay 10 seconds or more; live state older than 10 seconds; event delivered 10 seconds or more after it happened; change more than 120 seconds ago; he was taken off again; any red card in the match (the model does not adjust for it); he has already scored; fewer than 10 minutes of normal time left; stats missing or older than 14 days; fewer than 450 career minutes; no in-play prices for his shots or goal markets (the bookmaker does not offer in-play props); in-play prices older than 10 seconds; markets suspended or closed.
- **Known limits:** shots taken in the seconds between the substitution and now are not in the feed, so a substitute's shot count is assumed to be zero (the 120 second expiry keeps that window short). Stoppage time is ignored. Red cards make the skill abstain instead of adjusting.
- **Tests (implemented):** substitution and position change triggers; every non-trigger case; latest move compared with the position just before it; every abstain reason; latency gate at exactly 10 seconds and just under; stale live state, event, prices and stats; future-dated live state, event, prices, stats and minutes history (leakage); formula check; line ordering; monotonic in remaining minutes, attacking role and context; determinism and independence from snapshot and event order, including snapshots with the same capture time; the sensitivity key the engine reads; float inputs rejected; FACT versus INFERENCE; registry status and off by default. `tests/api/test_in_play_skills_engine.py` and `tests/evaluation/test_backtest_e2e.py` check that the engine and the backtest skip it even when switched on.
- **Evaluation plan:** replay of recorded live data once a licensed low-latency feed exists: Brier score and log loss per market versus the margin-adjusted in-play price, with sample sizes reported.
- **Input fields:** `live` (match minute, `feedDelaySeconds` for the latency gate, events with `occurredAtUtc` and `observedAtUtc`), `oddsSnapshots` with `inPlay` true and `marketStatus` (SUSPENDED or CLOSED means abstain), plus the original fields (player, match role, history by role group, team and opponent context, stats timestamp).
- **Change history:** 0.1.0 design. 1.0.0: first implementation (latency gates, role group trigger, remaining-minutes Poisson baseline, order-independent price selection, off by default and skipped by the pre-match engine and backtest).

### 9. Opponent weakness (`opponent-weakness`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/opponent_weakness.py`. Tests: `backend/tests/core/strategies/test_opponent_weakness.py`.

- **Purpose:** the opponent is weak exactly where this player is strong (for example concedes many shots down its left side, facing a right winger).
- **Triggers:** opponent's conceded rate in the player's zone is at least 25% above league average over the last 10 matches. In code: the player's main zone (largest share in `zoneUsage`, at least 0.25, and a unique top) has at least one `opponent.zoneWeakness` entry with `weaknessIndex >= 1.25` based on 6 to 10 opponent matches. Any metric can trigger.
- **Required fields and freshness:**
  - Opponent zone weakness (`opponent.zoneWeakness`), 6 to 10 matches behind each index used.
  - Player zone usage (`zoneUsage`).
  - Player statistics with a known date (`timestamps.statsAtUtc`), history in the role group of the match position.
  - Stats no older than **7 days**: this applies to the player statistics date and to every zone weakness and zone usage entry read. When the same zone and metric (or zone) appears twice, the latest entry is used and older ones are ignored.
  - Shared gates, as in defender-to-attacker: lineup or role no older than 120 minutes, a lineup (official or expected), expected minutes with certainty.
- **Analysis steps:**
  1. Pick the main zone, then check the trigger and every abstain rule (all reasons are reported together).
  2. Rates per 90 in the role group of the match position (for example ATTACKING for a winger): shots, shots on target (capped at shots), goals and assists. Own rates are blended with a role-group prior: `w = roleMinutes / (roleMinutes + 900)`, `rate90 = w * own + (1 - w) * prior`. Priors per 90 (shots, shots on target, goals, assists): ATTACKING 2.2, 0.8, 0.3, 0.15; MIDFIELD 1.1, 0.35, 0.08, 0.12; DEFENSIVE 0.6, 0.18, 0.04, 0.06. So 450 minutes count for one third and a zero count never gives a zero rate.
  3. A metric is **weak** when its main-zone index is usable (6 to 10 matches, not negative) and at least 1.25. The trigger metric is the strongest weak metric. The market the trigger speaks to (SHOTS to shots, SHOTS_ON_TARGET to shots on target, GOALS to goalscorer, CHANCES_CREATED or CROSSES to assists) always reads the trigger metric, so the headline, the evidence and the estimate are about the same weakness. Every other market reads its first weak metric: shots on target from SHOTS_ON_TARGET, else SHOTS; goals from GOALS, else SHOTS_ON_TARGET, else SHOTS; assists from CHANCES_CREATED, else CROSSES. A market without a weak metric gets no estimate, even when its metric has data (an opponent that is average or strong there is not this skill's reason to bet).
  4. Shrink each index towards league average for small samples: `shrunk = 1 + (index - 1) * matches / (matches + 10)`.
  5. Zone multiplier: `mult = sum(share_z * shrunk_z) + (1 - sum(share_z)) * 1`, shares normalised when they add up to more than 1, zones without usable data count as 1.0, clamped to 0.6 to 1.6.
  6. A market whose `mult` is not above 1 (strong zones elsewhere cancel the weakness) gets no estimate. When that happens to the trigger's market, the skill abstains.
  7. `lambda = rate90 * expectedMinutes / 90 * mult` and `P(over line) = P(X >= floor(line) + 1)` with a Poisson distribution; yes/no markets use `P(X >= 1)`. Probabilities are kept within 0.0001 to 0.9999, so an estimate is never exactly 0 or 1 (log loss stays finite).
  8. Sensitivity on the market the trigger metric speaks to, using the trigger metric: minutes times 0.85 with half the zone effect, and minutes times 1.15 (max 90) with one and a half times the zone effect. `sensitivity = (high - low) / (2 * base)`, exposed as `model.assumption_sensitivity`.
- **Features (stable keys):** `opponent.zone`, `opponent.zone_weakness` (raw index of the trigger metric), `opponent.zone_metric`, `opponent.zone_matches`, `player.zone_share`, `player.zone_matches`, `role.match_position`, `role.certainty`, `lineup.status`, `history.role_group`, `history.role_minutes`, `history.role_appearances`, `history.shots_per90`, `history.shots_on_target_per90`, `history.goals_per90`, `history.assists_per90`, `model.history_weight`, `minutes.expected`, `minutes.certainty`, `opponent.zone_metric_<market>`, `opponent.zone_multiplier_<market>` and `opponent.lambda_<market>` for each estimated market (`shots`, `shots_on_target`, `goals`, `assists`), `model.assumption_sensitivity`.
- **Markets:** PLAYER_SHOTS (over 0.5, 1.5, 2.5), PLAYER_SHOTS_ON_TARGET (over 0.5, 1.5), ANYTIME_GOALSCORER (yes), PLAYER_ASSIST (yes). Tackles are in the design but not in v1.0.0 or v1.1.0: no zone metric in the input contract describes tackles, so the skill does not guess. They come back when such a metric exists.
- **Output:** standard SIGNAL. Its zone multiplier replaces the generic `context.multiplier` (team attack index and opponent defence weakness index are not read), so the two are never stacked. It does not emit `context.multiplier`.
- **Evidence, FACT versus INFERENCE:** the opponent's zone figure and the player's zone share are STATISTIC items with the provider source and observed time. The lineup is FACT only when official (role FACT only when the role is confirmed too; otherwise an INFERENCE about the role). An expected lineup is INFERENCE only. The tactical reading ("the weakness will give him more chances") is always INFERENCE.
- **Confidence and uncertainty:** zone data is STATISTIC; small samples lower SAMPLE_SIZE. The skill does not compute confidence itself; it exposes `opponent.zone_matches`, `role.certainty`, `lineup.status`, `minutes.certainty` and `model.assumption_sensitivity`.
- **Reasons to abstain:** fewer than 6 opponent matches behind the zone index; zone index over more than the last 10 matches; negative index; no zone data at all; no zone data for the player's main zone; player zone unknown (no usage, top share below 0.25, a tie at the top, or a share outside 0 to 1); main zone not at least 25% above average; the zone multiplier of the trigger's market not above 1 (he spends a lot of time where the opponent is strong); player statistics, zone weakness or zone usage older than 7 days or without a date; lineup or role older than 120 minutes; no lineup; role UNCERTAIN while the lineup is not official; goalkeeper; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 minutes in the role group of the match position; any input dated after `now` (checked over every time in the input with `input_observation_times`).
- **Known limits:** Poisson assumes steady, independent events. The shrinkage strengths (10 matches for the index, 900 minutes for own rates), the role-group priors, the 0.25 main zone share and the 0.6 to 1.6 clamp are starting values, not fitted on licensed data. Zone indices are taken as given by the provider.
- **Tests (implemented):** hand calculation (with the prior blend); trigger at exactly 1.25 and not at 1.24; each metric triggers and moves only its markets; mixed metrics (trigger metric drives its own market, a below-average preferred metric is ignored, markets without a weakness get no estimate, a second weak metric adds its markets); strong zones elsewhere cancelling the weakness; a short history pulled towards the prior and never 0 or 1; weakness outside the main zone; main zone choice; every abstain reason above; freshness edge at exactly 7 days; a newer entry supersedes an older stale one; future-dated zone weakness, zone usage, odds snapshot and lineup (leakage); probabilities in 0 to 1 with 4 decimal places, ordered across lines, rising with the index, the sample size, the zone share and expected minutes; multiplier cap; not stacked with the generic context; deterministic and independent of list order; FACT versus INFERENCE for confirmed, partly confirmed and expected lineups; no floats in or out; registry status and default toggle.
- **Evaluation plan:** backtest with and without the multiplier (the same player rates with `mult = 1`), Brier score and log loss per market, calibration buckets, closing-line value, sample sizes with Wilson intervals. Needs licensed zone data first.
- **Input fields:** `opponent.zoneWeakness` (index per zone and metric, with matches for the 6 match minimum), `zoneUsage` (the player's zones). It does not read `team.attackIndex` or `opponent.defenceWeaknessIndex`.
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.1.0: estimates only for markets whose own metric is weak, the trigger's market always reads the trigger metric (also for the sensitivity), markets with a zone multiplier not above 1 are dropped (abstain when that is the trigger's market), own rates blended with role-group priors, probabilities kept within 0.0001 to 0.9999.

### 10. Market lag (`market-lag`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/market_lag.py`. Tests: `backend/tests/core/strategies/test_market_lag.py`.

- **Purpose:** important confirmed news (the official lineup) is out, other bookmakers have changed a player's price, but one bookmaker still shows the old price. For a short while that old price may pay more than the market now thinks is fair.
- **Triggers:** the official lineup (status CONFIRMED) has a known publication time (the news time). For one bet (same market, line and selection, pre-match prices only), one bookmaker's price stayed exactly the same and OPEN for **more than 3 minutes** after the news, while comparable prices at the other bookmakers (same settlement rules, known on both sides) **dropped by more than 3% on average** (`mean(current / beforeNews - 1) < -0.03`; exactly 3% does not count) and none of them rose by 3% or more. Only a drop elsewhere counts: then the unchanged price is the generous one. A price whose settlement rules are missing is never compared with anything (a missing rules text is not the same rules, as in `providers/mapping.py`). A bookmaker that suspended the market after the news reacted, so it is not lagging. Other bookmakers that also kept the old price stay in the average, which makes the skill more careful.
- **Required fields and freshness:**
  - `team.lineup` with `status`, `publishedAtUtc` (news time, FACT) and `observedAtUtc`. News no older than **30 minutes** at decision time (later the market has had time to react).
  - `oddsSnapshots` from **two or more bookmakers**. For each price used: an OPEN price at or before the news, then snapshots **at most 60 seconds apart** up to the latest one, and the latest one **no older than 120 seconds** and OPEN. In-play prices are ignored.
  - Thresholds are in `ML_THRESHOLDS`: 3 minutes, 3% (the same as the default allowed odds movement in Settings), 60 seconds, 120 seconds, 30 minutes, 2 bookmakers.
- **Analysis steps:**
  1. Leakage check over every time in the input (`input_observation_times`), then the gates above.
  2. Group pre-match snapshots by market, line (normalised, so "0.50" equals "0.5") and selection, then by bookmaker. Build each bookmaker's price path: price before the news, current price, relative change, whether it stayed unchanged, minutes from the news to the latest snapshot.
  3. Find lagging bookmakers with the trigger rule.
  4. Estimate: the consensus fair probability, the mean margin-free probability of the comparable bookmakers that price both sides of the market now (fresh and OPEN, same known settlement rules on both sides). The lagging bookmaker is never one of them. The margin is removed with `fair_probabilities` and the user's method (`StrategyInput.devigMethod`, from Settings `picks.devigMethod`, SHIN by default; see "Margin removal" below). Without a complete market elsewhere there is no estimate. The engine then records the signal as an INSUFFICIENT_DATA strategy run with its headline and features, so it stays auditable; it never becomes a recommendation on its own.
- **Features (stable keys):** `lineup.status`, `market.minutes_since_news`, `market.lagging_bookmaker` (comma separated if several), `market.move_elsewhere` (most negative mean relative change, 4 dp), `market.lag_minutes` (longest unchanged time after the news), `market.lagging_selections`, `market.bookmakers_compared`, `market.has_fair_estimate`, `market.devig_method`.
- **Markets:** all player markets (ANYTIME_GOALSCORER, PLAYER_SHOTS, PLAYER_SHOTS_ON_TARGET, PLAYER_ASSIST, PLAYER_PASSES, PLAYER_TACKLES), any line and selection.
- **Output:** SIGNAL with a plain headline ("The official lineup is out and other bookmakers changed X's price, but Y has not moved yet."), estimates as above (4 dp strings).
- **Evidence, FACT versus INFERENCE:**
  - FACT: the official lineup was published at the news time, and whether it lists the player as a starter, a substitute or not at all (source: the lineup feed).
  - MARKET: the lagging bookmaker's unchanged price and how long after the news, and every other bookmaker's move (source: that bookmaker's prices and the data source).
  - STATISTIC: the consensus fair probability, when there is one.
  - INFERENCE: "the unchanged price has not caught up with the news yet" is our reading of the price history, not a fact. The price can change at any moment.
- **Confidence and uncertainty:** MARKET_STABILITY will be low by design (prices just moved); this is expected and shown to the user. The skill does not compute confidence itself.
- **Reasons to abstain:** any input dated after `now` or an invalid `now`; no lineup; lineup not official; news time unknown; news older than 30 minutes; no pre-match price history; only one bookmaker connected; snapshots too sparse, prices stale, no open price from before the news, or market suspended or closed (named whenever any price could not be checked, so an unverified price is never described as one that reacted); settlement rules unknown; no two bookmakers price the same bet; no bookmaker lagging among the prices we could check (every checked price reacted within 3 minutes, prices elsewhere did not drop by more than 3%, rose instead, disagree, or have different settlement rules).
- **Known limits:** the 3% and 3 minute thresholds are starting values, not fitted on licensed data. The skill cannot tell a slow bookmaker from one that disagrees on purpose. The value check still decides with the live price, which can move before a bet is placed.
- **Tests (implemented):** fires on a lagging price with the exact consensus formula; the estimate follows every margin removal method, and Shin shades the longshot below proportional; line markets and line normalisation; FACT, MARKET, STATISTIC and INFERENCE labels and sources; starter, substitute and unlisted wording; no estimate without a complete market; several lagging bookmakers; unique feature keys and no float values; float odds rejected; a bigger drop elsewhere gives a higher fair probability; determinism and snapshot order independence; every abstain reason, including the edges (exactly 3 minutes is not a lag, exactly 3% does not count, exactly 60 seconds apart is dense enough, news exactly 30 minutes old is usable); missing settlement rules on either side are never compared (trigger and estimate); a lagging bookmaker with sparse snapshots is named in the abstain reasons; leakage on prices, the lineup and other inputs; registry entry and default toggle.
- **Evaluation plan:** synthetic price path tests now; on licensed data, closing-line value is the main metric, with Brier score of the consensus estimate versus the lagging price.
- **Input fields:** `team.lineup.publishedAtUtc` (news time, FACT), `team.lineup.status`, `oddsSnapshots` from two or more bookmakers over time (`capturedAtUtc` for each price, `settlementRules`, `marketStatus`, `inPlay`).
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.0.1: missing settlement rules are never treated as the same rules; the trigger needs a drop of more than 3% (as specified), not exactly 3%; abstain reasons name prices that could not be checked instead of saying every price reacted. 1.1.0: the consensus removes the margin with the user's method (SHIN by default, before proportional), and `market.devig_method` records it.

### 11. Odds comparison (`odds-comparison`)

**Status:** IMPLEMENTED, v1.1.0. Code: `strategies/odds_comparison.py`. Tests: `backend/tests/core/strategies/test_odds_comparison.py`, parity cases `evaluateOddsComparison` in `backend/tests/parity/fixtures/strategies.json`. `evaluateOpportunity` also flags a better price elsewhere as a risk note.

- **Purpose:** the consensus outlier rule from the research report (section "Soft book vs sharp line", after Kaunitz, Zhong and Kreiner): treat the margin-free average of many bookmakers as the fair price and point out a bookmaker that pays clearly more than it. It only compares prices already in the input; it never fetches prices. With only the paper bookmaker there is one price, so it abstains. A soft bookmaker that is beaten this way often limits the account (see the report); this app is paper only.
- **Triggers:** at least two bookmakers price the same market, line, selection and settlement rules with fresh, open, pre-match prices; at least **3 other bookmakers** (not the ones with the best price) price both sides of that bet; and the best price beats their consensus fair price by **more than 3%** (`consensus * best_price - 1 > 0.03`).
- **Required fields and freshness:** `oddsSnapshots` with `capturedAtUtc` no older than **2 minutes** at decision time (exactly 2 minutes is still fresh), and a settlement rules text per quote. Thresholds are in `OC_THRESHOLDS` (`OddsComparisonThresholds`: `max_quote_age_minutes` 2, `min_bookmakers` 2, `min_consensus_bookmakers` 3, `outlier_margin` 0.03); `evaluate_odds_comparison_with(inp, thresholds)` runs the skill with other values for tests and research.
- **Analysis steps:**
  1. Leakage check: abstain if any time in the input (`input_observation_times`) is after `now`, or `now` is not a valid time.
  2. Abstain if there are no snapshots, or if DEMO and LIVE prices are mixed.
  3. Take the latest snapshot per bookmaker, market, line and selection as the offer now, whether it is pre-match or in play. A newer in-play snapshot replaces an older pre-match one, because the pre-match price is no longer on offer. Ties on capture time prefer the in-play snapshot, then the lower price (then a fixed order), so input order never matters.
  4. Leave out quotes that are in play, not OPEN, older than 2 minutes, or without settlement rules (we cannot check those are the same bet).
  5. Equivalence: two quotes are the same bet when market, selection, line (compared as numbers, so "1.5" equals "1.50") and the settlement rules text (whitespace normalised) all match. Different rules are never compared.
  6. If one bet has two or more comparable groups (each with at least 2 bookmakers) under different rules texts, we cannot tell which group to compare, so that bet is left out. Each bet gives at most one comparison, one set of feature keys and one estimate.
  7. For each bet priced by at least 2 bookmakers: best price (all bookmakers tied at the best price are named), lowest price, and the improvement `(best - lowest) / lowest` (`relative_odds_change`).
  8. Leave-one-out consensus: the bookmakers with the best price are the candidates and are left out, so a generous price never props up its own fair value. For every other bookmaker that prices both sides (YES and NO, or OVER and UNDER at the same line, same rules, both usable), remove the margin with `fair_probabilities` and the user's method (`StrategyInput.devigMethod`, SHIN by default). The consensus is the plain average, used only when at least 3 such bookmakers exist. Dispersion is the largest minus the smallest of their fair probabilities.
  9. Outlier rule: `edge = consensus * best_price - 1`. Only bets with `edge > 0.03` get a signal and an estimate (the consensus probability, 4 dp). If no bet passes, the skill abstains.
- **Features (stable keys):** `market.comparable_bets`, `market.outlier_bets`, `market.bookmakers_compared`, `market.quotes_left_out`, `market.devig_method`, and per outlier bet (suffix `MARKET:SELECTION` or `MARKET:SELECTION:LINE`, for example `market.best_price:PLAYER_SHOTS:OVER:1.5`): `market.best_price`, `market.best_bookmaker`, `market.lowest_price`, `market.price_improvement`, `market.bookmaker_count`, `market.consensus_probability`, `market.consensus_bookmakers`, `market.consensus_dispersion`, `market.edge_vs_consensus`.
- **Markets:** all player markets (goalscorer, shots, shots on target, assist, passes, tackles).
- **Output:** SIGNAL with one signal per outlier bet (headline such as "DemoBook Alpha pays 2.7 for X over 1.5 shots, clearly more than the other 3 bookmakers think is fair (4 bookmakers compared).") and an estimate equal to the leave-one-out consensus probability.
- **Evidence, FACT versus INFERENCE:** each bookmaker's price is MARKET evidence (source the bookmaker, time `capturedAtUtc`). That the quotes are the same bet is INFERENCE (our check of the rules text, not a bookmaker statement). The best price and improvement are MARKET evidence; the consensus, the margins, the method and the dispersion are STATISTIC, worked out by us and not a promise of any result. That the outlier is slow or generous is INFERENCE, with the warning that such prices move quickly and the other bookmakers can be wrong too. Prices are never shown as FACT.
- **Confidence and uncertainty:** settlement differences are a hard stop; never compare bets with different rules. A large dispersion means the other bookmakers disagree, so the consensus is less certain. The skill does not compute confidence itself.
- **Reasons to abstain:** no prices; only one bookmaker; settlement rules differ; the same bet priced in more than one comparable rules group; rules missing; quotes older than 2 minutes; market suspended or closed; in-play prices only (a newer in-play price also replaces that bookmaker's older pre-match price); no two bookmakers offer exactly the same bet; too few other bookmakers price both sides of the same bet (fewer than 3 besides the best price); the best price is not clearly above the fair price of the other bookmakers (3% or less); DEMO and LIVE prices mixed; any input dated after `now`; invalid decision time.
- **Known limits:** the consensus is an unweighted average and does not give a sharp bookmaker or an exchange more weight than a soft one. The 3 bookmaker and 3% values are starting values from the report, not fitted on licensed data. A generous price on one side makes that bookmaker's fair chance of the other side high, which can make an ordinary price on the other side look like an outlier (the value check still decides). Rules are matched as text, so two bookmakers with the same rules worded differently are not compared (safe, but conservative).
- **Tests (implemented):** the outlier fires with the exact leave-one-out consensus and edge; every player market; line and rules normalisation; tied best prices are all named and all left out of the consensus; several outlier bets in a stable order; latest snapshot wins; a newer in-play snapshot replaces the pre-match one; same-time duplicates; one comparison per bet when several rules groups exist; the candidate's own market never changes the consensus; every margin removal method, and Shin differs from proportional; dispersion; fewer than 3 other complete markets abstains, and the minimum is configurable; the outlier margin is strict and configurable; a best price not clearly above the consensus abstains; the other side under different rules is ignored; evidence kinds, sources and times; output validates; unique feature keys; every abstain reason; freshness limit; leakage; order independence; no float; registry status; parity fixtures for SHIN, PROPORTIONAL and POWER signals and three abstains.
- **Evaluation plan:** the report's benchmark: any model should beat this rule before we trust it. Measure closing-line value of the outlier price, Brier score of the consensus probability, and price improvement versus the default bookmaker. Its rows are left out of the market baseline comparison (`MARKET_DERIVED_SKILLS`), because its estimate is the market itself.
- **Input fields:** `oddsSnapshots` (latest per bookmaker, market, line and selection; `settlementRules` must match; `capturedAtUtc` no older than 2 minutes; both sides of a market at 3 or more other bookmakers), `devigMethod`. It ignores the player, role, lineup and history fields.
- **Change history:** 0.1.0 design. 1.0.0: first implementation. 1.0.1: a newer in-play snapshot replaces the bookmaker's older pre-match one; a bet with more than one comparable rules group is left out, so feature keys and estimates stay unique per bet. 1.1.0: the consensus outlier rule. Leave-one-out consensus (the best-price bookmakers are left out), at least 3 other complete markets, the user's margin removal method (SHIN by default), dispersion and edge features, and an estimate only when the best price beats the consensus by more than 3%; otherwise the skill abstains with a plain reason.

### 12. Goalkeeper change (`goalkeeper-change`)

**Status:** IMPLEMENTED, v1.0.0. Code: `strategies/goalkeeper_change.py`. Tests: `backend/tests/core/strategies/test_goalkeeper_change.py`, parity cases `evaluateGoalkeeperChange` in `backend/tests/parity/fixtures/strategies.json`. DEMO scenario: Harbour City's usual keeper is injured and the stand-in starts against Northbridge, so Northbridge's striker gets the tip.

- **Purpose:** "other stale information" from the research report: the opponent's usual goalkeeper is out and a stand-in starts. Prices built around the usual keeper may not have caught up. A stand-in may concede more of the shots on target he faces, so an attacker's shots on target turn into goals a little more often.
- **Triggers:** all of these:
  1. The opponent's lineup (`opponent.lineup`) is official (CONFIRMED). The keeper change is a FACT only on the official team sheet; an expected lineup never triggers.
  2. Exactly one keeper in `opponent.goalkeepers` is in its starting eleven, and he is not the usual starter.
  3. One keeper is marked the usual starter, he is not in the starting eleven, and he started at least **5** of the team's last 10 matches with a known lineup (at least 5 such matches).
  4. This player plays in an attacking role today (AM, SS, CF, ST, LW, RW).
- **Required fields and freshness:** `opponent.lineup` no older than **120 minutes**; both keeper profiles and the player statistics no older than **14 days**; the player's own lineup or role no older than 120 minutes; at least **450** minutes in the attacking role group; expected minutes at least **30** with certainty at least **0.5**.
- **Analysis steps:**
  1. Check every input time against `now` (`input_observation_times`), then the trigger, then the gates.
  2. Keeper rates, goals conceded per shot on target faced, pulled toward a league prior of **0.30** with **40** shots of prior: `usualRate = (conceded + 0.30 * 40) / (sotFaced + 40)`. The stand-in is pulled toward a slightly worse prior, `0.30 * 1.10`, because a keeper with almost no record is usually a backup for a reason.
  3. `factor = stand-inRate / usualRate`. Below **1.03** the stand-in is not clearly weaker and the skill abstains. Otherwise it is kept within 1 to **1.25** (the cap).
  4. The player's shots on target per 90 in the attacking role group, blended with a prior of 0.8: `w = minutes / (minutes + 900)`, `sot90 = w * own + (1 - w) * 0.8`. His conversion: `(goals + 0.30 * 10) / (shotsOnTarget + 10)`.
  5. `exposure = expectedMinutes / 90 * context` (team attack index times opponent defence weakness index, 0.6 to 1.6, 1.0 when unknown).
  6. `lambdaGoals = sot90 * exposure * conversion * factor`, `P(goal) = 1 - e^(-lambdaGoals)`, kept within 0.0001 to 0.9999.
  7. Sensitivity: minutes times 0.85 with half the keeper effect, and minutes times 1.15 (max 90) with one and a half times the effect (still capped), `model.assumption_sensitivity`.
- **Priors (illustrative starting values, not yet fitted on licensed data):** 0.30 goals per shot on target (40 shots of prior), stand-in uplift 1.10, minimum factor 1.03, cap 1.25, conversion prior 0.30 (10 shots), shots on target prior 0.8 per 90 (900 minutes). They must be re-fitted and validated on licensed history before LIVE use.
- **Features (stable keys):** `opponent.goalkeeper_change`, `opponent.goalkeeper_in_goal`, `opponent.goalkeeper_usual`, `opponent.goalkeeper_usual_starts_last_10`, `opponent.goalkeeper_backup_starts_last_10`, `opponent.goalkeeper_backup_sot_faced`, `opponent.goalkeeper_usual_sot_faced`, `opponent.goalkeeper_backup_goals_per_sot`, `opponent.goalkeeper_usual_goals_per_sot`, `opponent.goalkeeper_raw_factor`, `opponent.goalkeeper_factor`, `role.match_position`, `role.certainty`, `lineup.status`, `history.role_group`, `history.role_minutes`, `minutes.expected`, `minutes.certainty`, `context.multiplier`, `model.goalkeeper_history_weight`, `model.shots_on_target_per90`, `model.goals_per_shot_on_target`, `model.lambda_goals_usual_keeper`, `model.lambda_goals`, `model.goalkeeper_goal_uplift`, `model.assumption_sensitivity`.
- **Markets:** ANYTIME_GOALSCORER (yes) only. A keeper does not change how many shots an attacker takes or how many reach the target, only how many go in.
- **Output:** standard SIGNAL. Headline: "{Opponent} start their stand-in goalkeeper X instead of Y, so Z's shots on target may go in more often."
- **Evidence, FACT versus INFERENCE:** FACT: the official lineup names the stand-in in goal and leaves the usual keeper out (lineup source and time). STATISTIC: both keepers' starts in the last 10 known lineups, and goals conceded from shots on target faced. INFERENCE: the estimated goals per 100 shots on target against each keeper and the capped uplift ("our reading, with a cap, not a fact").
- **Confidence and uncertainty:** a stand-in usually has few shots faced, so his rate is mostly the prior; `opponent.goalkeeper_backup_sot_faced` and `model.assumption_sensitivity` show how much rests on data. The skill does not compute confidence itself.
- **Reasons to abstain:** any input dated after `now`; no opponent lineup; an expected (not official) opponent lineup; no keeper record for the keeper in goal; more than one keeper named in goal; the usual keeper starts; the usual keeper cannot be told apart; the usual keeper is in the starting eleven; fewer than 5 known recent lineups or fewer than 5 starts for the usual keeper; stale opponent lineup, keeper records, player statistics or own lineup; no dated player statistics; no lineup for his team; UNCERTAIN role; not an attacking role; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 minutes in the role group; the stand-in not clearly weaker (factor below 1.03).
- **Known limits:** goals per shot on target ignores shot quality (a keeper behind a leaky defence faces better chances); penalties are counted in both totals. Starts come from stored lineups only. A stand-in who is in fact as good as the usual keeper still gets the small backup prior until he has a record.
- **Tests (implemented):** fires on the official stand-in with the exact formula; cap; stand-in with no record shrunk to the backup prior; abstains when the stand-in is not clearly weaker; monotonic in the keeper effect and minutes; every abstain reason; FACT, STATISTIC and INFERENCE labels and sources; unique feature keys; output validates; leakage on the opponent lineup, keeper profiles and statistics; `now` is the reference time; registry, default toggle and specificity place; parity fixtures; DEMO seed tip; backtest fires and abstains on the synthetic league; live and backtest builders give the same profiles.
- **Evaluation plan:** on licensed history, matches where the usual keeper was missing: calibration of anytime goalscorer probabilities against attackers facing a stand-in, Brier score with and without the factor, closing-line value of the goalscorer price, sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** `opponent.lineup` (status, starters, source, observed at), `opponent.goalkeepers`, the player's history in the attacking role group, expected minutes, team and opponent indices, timestamps.
- **Change history:** 1.0.0: first implementation.

### Other stale information: what is in, what is out, and why

The research report lists four kinds of stale information besides role changes: goalkeeper changes, a team resting starters before a cup tie, weather that affects totals, and referee assignments for cards markets.

- **Goalkeeper changes:** implemented as `goalkeeper-change` (above).
- **Referee assignments:** the referee is stored (`referees`, `fixtures.referee_id` and `fixtures.referee_assigned_at`, read point in time) and used for **penalties** only, inside `penalty-responsibility` v1.1.0. **Card markets are out of scope:** the app has no card market type, no card events in the data model and no card settlement rules, and adding a market type touches the value check, settlement and the UI. That is a separate decision.
- **Rotation before cup ties (deferred):** the effect needs to know which starters are rested, and that is only known from the official lineup, at which point `expected-minutes-mismatch` and the lineup itself already carry it. Predicting rotation before the lineup needs fixture congestion and competition priority per club, which the DEMO data does not model and no licensed feed is connected for. Guessing it would be an INFERENCE with nothing to check it against.
- **Weather (deferred):** weather moves team totals, and the app only prices player props, not match totals. It would also need a weather data provider, which is not licensed or connected, and inventing weather data or a provider API is not allowed. It comes back if match totals are added.

### Margin removal (devig methods)

Market skills and the value check turn the prices of a complete market into fair probabilities with `betai.core.odds.fair_probabilities(odds, method)`. The method is the user's setting `picks.devigMethod` ("How we remove the bookmaker's margin" in Settings), SHIN by default. With `pi_i = 1 / O_i` and `S = sum(pi)`:

| Method | Rule | Note |
|---|---|---|
| PROPORTIONAL | `p_i = pi_i / S` | Same as `margin_adjusted_probabilities` (kept for the frozen parity fixtures). Spreads the margin evenly by price. |
| SHIN | `p_i = (sqrt(z^2 + 4 (1 - z) pi_i^2 / S) - z) / (2 (1 - z))`, `z` solved by bisection so the `p_i` add up to 1 | Models some insider money. With two outcomes it takes the same amount off each side. |
| POWER | `p_i = pi_i ^ k`, `k` solved by bisection so the `p_i` add up to 1 | |
| ODDS_RATIO | `p_i = pi_i / (c + pi_i - c pi_i)`, `c` solved by bisection | Every fair odds ratio is the same multiple of the bookmaker's. |

SHIN, POWER and ODDS_RATIO put more of the margin on the longshots, which matches the favourite-longshot bias in the report. All of them run in `Decimal` with a fixed cap of 200 bisection steps and a tolerance of `1e-24`; the result is divided by its sum so it adds up to exactly 1 before rounding to 4 dp. When the prices carry no margin (`S <= 1`) there is nothing to shade and every method returns the raw probabilities. Worked example (2.10 / 3.40 / 3.60): proportional 0.4543 / 0.2806 / 0.2650, Shin 0.4587 / 0.2787 / 0.2626, power 0.4602 / 0.2780 / 0.2618, odds ratio 0.4578 / 0.2790 / 0.2632. The engine records the method with each run (`market.devig_method`) and on the recommendation (`devigMethod`, next to `marginAdjustedProbability`).

## Combining skills

What the engine (`services/engine.py`) does today, per player:

1. Every enabled skill runs. Its inputs come from the database through `services/strategy_inputs.py`, point in time: only rows observed at or before the decision time are read, and a field with no data is left as None so the skill abstains.
2. **One estimate per bet, from the most specific skill.** When two or more skills estimate the same bet (market, normalised line, selection), the estimate of the most specific skill is the one checked against the price. The order is `SPECIFICITY_ORDER` in `core/strategies/registry.py`: penalty-responsibility, set-piece-responsibility, defender-to-attacker, advanced-full-back, position-mismatch, substitution-tactical-change, expected-minutes-mismatch, formation-change, goalkeeper-change, opponent-weakness, market-lag, odds-comparison. An official goalkeeper change (a named player on the team sheet) ranks before a zone weakness read from statistics. A narrow trigger (a named penalty taker) beats a broad one (the opponent's weak side), and the plain price comparison comes last. The other skills' estimates on that bet are stored as NO_BET strategy runs with a plain reason, so the same bet is never recommended twice. Estimates are not averaged yet (that needs calibration data).
3. **Evidence and features are merged.** A tip on a bet that several skills estimated lists every one of them in `strategies` (most specific first, each with its version). Each evidence item is prefixed with the skill name and version ("Defender to attacker v1.0.0: ..."), and an item two skills repeat word for word is shown once. Feature keys are merged once by key (the first skill's value wins), so correlated features are never counted twice. Confidence and the value check run once, on the kept estimate with the merged features. For a model-derived skill the kept estimate is blended with the fair market probability first (see "Blend of model and market").
4. **One cap per player across all skills.** At most `MAX_RECS_PER_PLAYER` (2) recommendations per player, strongest expected value first, whichever skill made them. The rest are stored as NO_BET.
5. **A signal without an estimate** (for example market-lag with no complete market elsewhere) never becomes a tip. It is stored as an INSUFFICIENT_DATA strategy run with no market, the signal headline and a plain reason as reasons, and the skill's features, so it stays auditable.

The in-play skill (substitution-tactical-change) is never run by the pre-match engine or the backtest, so it never fires in the DEMO app.

**In the backtest** (`betai.evaluation`, see `docs/EVALUATION.md`) every pre-match skill gets the same optional input fields as in the engine, built with the same rules by `evaluation/inputs.py` from a point-in-time view (nothing recorded, observed or captured after the decision time can be read, and every field's timestamps go through the leakage checks). Like the engine, the backtest blends a model-derived skill's estimate with the fair market probability (when both sides are priced at the chosen bookmaker) before the value check and the stake, and keeps the model's own probability on the record for scoring. The backtest does not combine skills: each skill's estimates are checked against the price on their own, so the report can show sample sizes and scores per skill. The synthetic league has cases where each pre-match skill fires and where it abstains. Those cases are planted by the generator, so a good number there proves nothing about real profit.

Planned for later (needs calibration data): combine the estimates of all skills on a bet (averaging after calibration) instead of keeping only the most specific one.
