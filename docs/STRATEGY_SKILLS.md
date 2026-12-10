# Strategy skills

Status: **implemented** skills: defender-to-attacker v1.0.0 and opponent-weakness v1.1.0. The rest are **designed**. Code lives in `backend/src/betai/core/strategies/`. The list of skills and their status is in `backend/src/betai/core/strategies/registry.py`.

## What is a strategy skill? (plain version)

A strategy skill is a small, separate "detective". Each one looks for one kind of situation where a bookmaker might have priced a player bet wrongly. For example: a player who normally defends is picked to play as a striker.

A skill can only do two things:

1. Say **"I abstain"** (nothing to see here, or not enough good data), with the reasons.
2. Say **"I see a signal"**, with the evidence, the numbers it used, and its own estimate of how likely each bet is to win.

A skill **never** places bets, never talks to bookmakers, never fetches data and never reads the clock. It gets everything it needs in one input object and returns one answer. That makes every skill easy to test.

A signal is **not** a recommendation. The value check (`evaluateOpportunity`) compares the skill's estimate with the actual price. If the price is not good enough, there is no bet, however interesting the tactical story is. A role change alone is never a reason to bet.

### Words used in this document

| Word | Meaning |
|---|---|
| Decimal odds | What you get back per 1 unit staked if you win, stake included. Odds 5.00 means 1 becomes 5. |
| Implied probability | What the price "thinks": 1 divided by the odds. Odds 5.00 means 20 in 100. |
| Estimated probability | What our model thinks the real chance is. |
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
| `team.formation` | `FormationObservation` | Shape for this match (`"4-3-3"`), certainty (CONFIRMED = announced, FACT; INFERRED = read from the lineup, INFERENCE), source, observed at. |
| `team.formationHistory` | `FormationRecord[]` | Shape in past matches: fixture id, kickoff, formation, source, observed at. The usual formation is derived from it. |
| `team.lineup` | `TeamLineup` | Matchday squad: status, starter ids, substitute ids, source, `publishedAtUtc` (news time) and `observedAtUtc`. |
| `team.availability` | `PlayerAvailability[]` | Injury or suspension news per player: AVAILABLE, DOUBTFUL, INJURED, SUSPENDED or UNKNOWN, with certainty, source, observed at. |
| `team.setPieceTakers` | `SetPieceTakerRecord[]` | Per player and kind (PENALTY, CORNER, FREE_KICK): taken, scored, assists, window (matches, start, end), last taken at, source, observed at. |
| `team.setPieceOrders` | `SetPieceTakerOrder[]` | Ranked taker ids per kind. CONFIRMED = official club statement (FACT), INFERRED = from history (INFERENCE). |
| `team.setPieceVolume` | `TeamSetPieceVolume` | Team totals over a window: matches, minutes, penalties, corners and free kicks won. |
| `opponent.zoneWeakness` | `ZoneWeakness[]` | Per zone and metric (SHOTS, SHOTS_ON_TARGET, GOALS, CHANCES_CREATED, CROSSES): weakness index (1.0 = league average) and the number of matches behind it. |
| `zoneUsage` | `ZoneUsage[]` | Share (0 to 1) of the player's actions per zone, with matches. |
| `roleInstructions` | `RoleInstruction[]` | Tactical flags for this match: OVERLAPPING, INVERTED, ONLY_WIDE_PLAYER_ON_SIDE, STAYS_BACK, with certainty, source, observed at. |
| `minutesHistory` | `MatchMinutes[]` | Minutes per past match: fixture id, kickoff, started, minutes. |
| `oddsSnapshots` | `OddsSnapshot[]` | Prices over time: bookmaker, market, line, selection, odds, market status, settlement rules, in play, data source, captured at. The latest per bookmaker, market, line and selection is the current offer; older ones form the price path. Market-implied numbers (such as implied minutes) are derived by the skill. |
| `live` | `LiveMatchState` | In play only: match minute, feed delay in seconds, events (SUBSTITUTION, POSITION_CHANGE, FORMATION_CHANGE, RED_CARD, GOAL with minute, team, players, new position or formation, occurred at, observed at). |

Pitch zones (LEFT_WING, LEFT_HALF_SPACE, CENTRE, RIGHT_HALF_SPACE, RIGHT_WING) are named from the attacking player's point of view: a right winger attacks RIGHT_WING, which is the opponent's left side. `StrategyInput` is internal and is not part of the HTTP API.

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
3. EV below `minExpectedValue` (default 0.05) or confidence below `minConfidence` (default 60): **NO_BET**.
4. Otherwise **RECOMMEND**, with plain reasons and risks (DEMO data warning, better price elsewhere, weak confidence factors, "an estimate, not a guarantee").

EV is an estimate. It does not include fees, currency conversion, or void and push rules beyond what the market's settlement rules say. The recommendation card lists the settlement rules.

## Skill specifications

Every skill below follows the same template: purpose, triggers, required fields and freshness, analysis steps and features, markets, output, confidence and uncertainty, reasons to abstain, tests and evaluation plan, version and change history, status.

---

### 1. Position mismatch (`position-mismatch`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** detect a player picked in a different position group from his usual one (any direction), because his responsibilities and statistics change with the role.
- **Triggers:** usual position group differs from match position group (GK, DEF, MID, FWD), for example DM playing CB, or a winger playing full-back.
- **Required fields and freshness:** usual position, match role with certainty and source, lineup status, history by role group. Lineup no older than 120 minutes, stats no older than 14 days.
- **Analysis steps and features:** map positions to groups; compute per 90 rates in the new role group from the player's history blended with a positional prior for the new role (same shrinkage method as defender-to-attacker); features `role.usual_group`, `role.match_position`, `role.position_change`, `model.*_per90`.
- **Markets:** shots, shots on target, goalscorer, assist, passes, tackles (direction decides which ones move).
- **Output:** standard SIGNAL with estimates for markets whose rate changes by more than 15%.
- **Confidence and uncertainty:** role certainty and lineup status dominate; sensitivity computed by nudging minutes and priors.
- **Reasons to abstain:** role UNCERTAIN with unconfirmed lineup, stale data, fewer than 450 career minutes, change within the same group (for example CB to LB), data dated after `now`.
- **Tests and evaluation:** trigger matrix over all position pairs; abstain cases; historical evaluation of rate prediction error in new roles versus a "same as usual role" baseline.
- **Implementation note:** defender-to-attacker is the highest-value special case of this skill and already shares its position helpers (`strategies/positions.py`). The general version will reuse its blending code.
- **Input fields:** existing fields (usual position, match role, lineup status, history by role group, timestamps). For passes and tackles markets: `history[group].passes` and `history[group].tackles`.
- **Change history:** 0.1.0 design.

### 2. Defender to attacker (`defender-to-attacker`)

**Status:** IMPLEMENTED, v1.0.0. Code: `strategies/defender_to_attacker.py`. Tests: `backend/tests/core/test_strategies.py`.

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
  4. Expected count `lambda = rate90 * expectedMinutes / 90 * context`, where `context = teamAttackIndex * opponentDefenceWeaknessIndex`, clamped to 0.6 to 1.6 (1.0 when unknown).
  5. `P(over line) = P(X >= floor(line) + 1)` with a Poisson distribution. Goals: `lambdaGoals = lambdaShots * c`, `P(goal) = 1 - e^(-lambdaGoals)`. Assist: `1 - e^(-lambdaAssists)`.
  6. Sensitivity: recompute P(goal) with minutes times 0.85 and priors times 0.8, and with minutes times 1.15 (max 90) and priors times 1.2. `sensitivity = (high - low) / (2 * base)`. Feed this into ASSUMPTION_SENSITIVITY.
- **Positional priors per 90 (illustrative starting values, not yet fitted on licensed data):**

  | Position | Shots | Shots on target | Assists | Goals per shot |
  |---|---|---|---|---|
  | ST | 2.6 | 0.95 | 0.10 | 0.13 |
  | CF | 2.5 | 0.90 | 0.11 | 0.13 |
  | SS | 2.1 | 0.75 | 0.15 | 0.12 |
  | LW, RW | 1.9 | 0.65 | 0.17 | 0.10 |
  | AM | 1.7 | 0.60 | 0.20 | 0.09 |

  These numbers must be re-fitted and validated on licensed historical data (Stage 4) before LIVE use.
- **Features (stable keys):** `role.usual_group`, `role.match_position`, `role.position_change`, `role.certainty`, `lineup.status`, `history.total_minutes`, `history.total_appearances`, `history.attacking_minutes`, `model.history_weight`, `model.shots_per90`, `model.shots_on_target_per90`, `model.assists_per90`, `model.conversion`, `minutes.expected`, `minutes.certainty`, `context.multiplier`, `model.lambda_shots`, `model.lambda_goals`, `model.assumption_sensitivity`.
- **Markets:** PLAYER_SHOTS (over 0.5, 1.5, 2.5), PLAYER_SHOTS_ON_TARGET (over 0.5, 1.5), ANYTIME_GOALSCORER (yes), PLAYER_ASSIST (yes).
- **Evidence, FACT versus INFERENCE:**
  - Official lineup with confirmed position: FACT "The official lineup lists X as striker (ST)".
  - Official lineup, position not stated directly: FACT "X is in the official starting lineup" plus INFERENCE "From the shape of the lineup we think he will play as striker".
  - Expected lineup: INFERENCE only ("not official yet"). Never a FACT.
  - Always: INFERENCE that the attacking role means more shots (our tactical reading), and STATISTIC items for usual role and estimated rates.
- **Confidence and uncertainty:** the skill does not compute confidence itself. It exposes `minutes.certainty`, `role.certainty`, `lineup.status`, `history.total_appearances` and `model.assumption_sensitivity` for the confidence engine.
- **Reasons to abstain:** not a defender in an attacking role; lineup or role older than 120 minutes; stats missing or older than 14 days; no lineup at all; role UNCERTAIN while the lineup is not official; minutes certainty below 0.5; fewer than 30 expected minutes; fewer than 450 career minutes in the history; any input dated after `now`.
- **Known limits:** Poisson assumes shots happen independently at a steady rate. Real shot counts are a bit more spread out than Poisson, so high lines may be slightly underestimated. Shots on target is modelled with its own rate rather than as a share of shots.
- **Tests (implemented):** trigger positive case (CB to ST); non-trigger cases (CB stays CB, natural striker, CB to CM); RWB to RW triggers; formula check against a hand calculation; monotonic in minutes; ordering of lines; FACT versus INFERENCE for confirmed, partly confirmed and expected lineups; abstain on stale lineup, stale and missing stats, uncertain or few minutes, uncertain role, unknown lineup, short history, future-dated data; output validates against the pydantic models; unique feature keys.
- **Evaluation plan:** time-aware backtest on licensed history: Brier score and log loss per market versus two baselines (the player's own usual-role rates, and the margin-adjusted market price); calibration buckets; closing-line value; report sample sizes with Wilson intervals. Do not claim an edge below 200 settled paper bets.
- **Input fields:** only the original fields. It ignores the optional fields added for the designed skills.
- **Change history:** 1.0.0 (Stage 3 foundation): first implementation.

### 3. Advanced full-back (`advanced-full-back`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** a full-back is told to play much higher than usual (as a wing-back or inverted into midfield), increasing crosses, key passes and shots.
- **Triggers:** usual LB or RB, match role LWB, RWB, LM, RM, or a formation where the full-back is the only wide player on his side.
- **Required fields and freshness:** match role and formation, lineup status, history by role group including crosses and key passes (`RoleHistory.crosses` and `keyPasses`, optional), lineup no older than 120 minutes.
- **Analysis steps and features:** blend player rates in advanced roles with a wing-back prior; features `role.advanced_full_back`, `model.assists_per90`, `model.passes_per90`.
- **Markets:** assists, shots, passes.
- **Output:** standard SIGNAL.
- **Confidence and uncertainty:** formation inference is usually INFERENCE, so expect lower ROLE_CERTAINTY.
- **Reasons to abstain:** formation unknown, role UNCERTAIN with unconfirmed lineup, no cross and key pass data, stale data.
- **Tests and evaluation:** trigger cases per formation; backtest assist rate error versus usual-role baseline.
- **Input fields:** `history[group].crosses`, `history[group].keyPasses`, `team.formation`, `roleInstructions` (OVERLAPPING, INVERTED, ONLY_WIDE_PLAYER_ON_SIDE, STAYS_BACK), optionally `team.lineup` to see who else is wide.
- **Change history:** 0.1.0 design.

### 4. Formation change (`formation-change`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** the team switches shape (for example 4-3-3 to 3-5-2), changing several players' jobs at once.
- **Triggers:** confirmed or expected formation differs from the team's most common formation in its last 5 matches.
- **Required fields and freshness:** formation history per team (last 10 matches), current formation with source and certainty, lineup no older than 120 minutes.
- **Analysis steps and features:** map each player's slot in the new shape; estimate rate changes per player with role priors; features `team.formation_change`, `team.formation_from`, `team.formation_to`.
- **Markets:** shots, passes, tackles, assists.
- **Output:** one SIGNAL per affected player.
- **Confidence and uncertainty:** formations announced by providers are FACT; slot assignments are INFERENCE.
- **Reasons to abstain:** formation history shorter than 5 matches, formation source unknown, stale lineup.
- **Tests and evaluation:** slot mapping tests for common formations; backtest per-player rate error.
- **Input fields:** `team.formation` (now, with certainty and source), `team.formationHistory` (usual shape from the last 5 to 10 matches), `team.lineup`; `history[group].passes` and `.tackles` for those markets.
- **Change history:** 0.1.0 design.

### 5. Penalty responsibility (`penalty-responsibility`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** the usual penalty taker is absent, so someone else is likely to take penalties, raising his goal chances.
- **Triggers:** the player who took the team's most recent penalties is not in the lineup, and this player is next in the team's taker history or was announced as taker.
- **Required fields and freshness:** team penalty taker history (last 2 seasons), lineup, team penalties won per 90 (for the chance of a penalty at all), lineup no older than 120 minutes.
- **Analysis steps and features:** `P(penalty awarded) * P(he takes it) * P(scores)` added to his open-play goal rate; features `setpiece.penalty_taker_change`, `setpiece.penalty_take_share`.
- **Markets:** anytime goalscorer, shots on target.
- **Output:** standard SIGNAL.
- **Confidence and uncertainty:** an official club statement is FACT; taker order from history is INFERENCE and must be labelled as such.
- **Reasons to abstain:** no taker history, two or more equally likely candidates, usual taker status unknown.
- **Tests and evaluation:** FACT versus INFERENCE labelling; backtest goal probability calibration for stand-in takers.
- **Input fields:** `team.lineup` (is the usual taker in it), `team.availability`, `team.setPieceTakers` with kind PENALTY (taken, scored, last taken at), `team.setPieceOrders` with kind PENALTY (CONFIRMED order is FACT, INFERRED is INFERENCE), `team.setPieceVolume.penaltiesWon` and `.minutes` for the chance of a penalty.
- **Change history:** 0.1.0 design.

### 6. Set-piece responsibility (`set-piece-responsibility`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** someone new takes corners and free kicks, raising his assist and shot chances.
- **Triggers:** usual corner or free-kick taker absent; player has set-piece history or is the likely replacement.
- **Required fields and freshness:** set-piece taker counts per team (last 10 matches), lineup.
- **Analysis steps and features:** expected set pieces per match times assist rate per set piece; features `setpiece.corner_taker_change`, `setpiece.freekick_taker_change`.
- **Markets:** assists, shots, shots on target.
- **Output:** standard SIGNAL.
- **Confidence and uncertainty:** taker assignment is INFERENCE unless announced.
- **Reasons to abstain:** no set-piece data, taker shared among several players, stale lineup.
- **Tests and evaluation:** trigger cases; backtest assist calibration.
- **Input fields:** `team.lineup`, `team.availability`, `team.setPieceTakers` and `team.setPieceOrders` with kinds CORNER and FREE_KICK (taken, assists, scored), `team.setPieceVolume.cornersWon` and `.freeKicksWon`.
- **Change history:** 0.1.0 design.

### 7. Expected-minutes mismatch (`expected-minutes-mismatch`)

**Status:** DESIGNED, v0.1.0.

- **Purpose:** the player will likely play much more (or less) than the market seems to assume, for example a usual substitute who starts.
- **Triggers:** confirmed start for a player whose average minutes in the last 5 matches are under 45, or a confirmed bench spot for a usual starter (affects UNDER markets).
- **Required fields and freshness:** confirmed lineup (FACT only), minutes history, lineup no older than 60 minutes.
- **Analysis steps and features:** rescale per 90 rates by new expected minutes; estimate the minutes the market price implies by inverting the Poisson model; features `minutes.expected`, `minutes.market_implied`, `minutes.gap`.
- **Markets:** shots, shots on target, passes, tackles, goalscorer.
- **Output:** standard SIGNAL.
- **Confidence and uncertainty:** depends on confirmed lineup; never fires on expected lineups.
- **Reasons to abstain:** lineup not confirmed, minutes certainty below 0.6, injury news unclear.
- **Tests and evaluation:** inversion accuracy tests; backtest versus market.
- **Input fields:** `team.lineup` (must be CONFIRMED, starter or substitute ids), `minutesHistory` (last 5 matches), `team.availability` (injury news unclear means abstain), `oddsSnapshots` (to invert the price into market-implied minutes).
- **Change history:** 0.1.0 design.

### 8. Substitution or tactical change (`substitution-tactical-change`)

**Status:** DESIGNED, v0.1.0. Needs live in-play data with low latency; not before Stage 8.

- **Purpose:** during a match, a substitution or tactical switch changes a player's role and creates an in-play opportunity.
- **Triggers:** live event feed reports a substitution or position change affecting the player.
- **Required fields and freshness:** live events with under 10 seconds delay, live odds with timestamps, remaining minutes.
- **Analysis steps and features:** same rate method as position mismatch, scaled by remaining minutes; features `live.role_change`, `live.minutes_remaining`.
- **Markets:** shots, shots on target, goalscorer (in-play).
- **Output:** standard SIGNAL with a short expiry.
- **Confidence and uncertainty:** latency is a hard gate; any delay above the threshold means abstain.
- **Reasons to abstain:** no live feed, delay too high, market suspended, bookmaker does not offer in-play props.
- **Tests and evaluation:** latency gate tests; replay of recorded live data.
- **Input fields:** `live` (match minute, `feedDelaySeconds` for the latency gate, events with `occurredAtUtc` and `observedAtUtc`), `oddsSnapshots` with `inPlay` true and `marketStatus` (SUSPENDED means abstain).
- **Change history:** 0.1.0 design.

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

**Status:** DESIGNED, v0.1.0.

- **Purpose:** important confirmed news (such as the official lineup) is out, but a bookmaker's price has not moved yet.
- **Triggers:** confirmed lineup published, and the player's price at one bookmaker is unchanged for more than 3 minutes while comparable prices elsewhere moved by more than the tolerance.
- **Required fields and freshness:** lineup publication time (FACT), odds snapshots per bookmaker with timestamps every minute or faster.
- **Analysis steps and features:** compare price paths before and after the news; features `market.minutes_since_news`, `market.lagging_bookmaker`, `market.move_elsewhere`.
- **Markets:** all player markets.
- **Output:** SIGNAL with MARKET evidence; estimates come from other skills or the consensus fair price.
- **Confidence and uncertainty:** MARKET_STABILITY will be low by design; this is expected and shown to the user.
- **Reasons to abstain:** snapshots too sparse, news time unknown, only one bookmaker connected.
- **Tests and evaluation:** synthetic price path tests; closing-line value is the main evaluation metric.
- **Input fields:** `team.lineup.publishedAtUtc` (news time, FACT), `oddsSnapshots` from two or more bookmakers over time (`capturedAtUtc` for each price).
- **Change history:** 0.1.0 design.

### 11. Odds comparison (`odds-comparison`)

**Status:** DESIGNED, v0.1.0. Partly available already: `evaluateOpportunity` flags a better price elsewhere as a risk note.

- **Purpose:** find the best price for the exact same bet across connected bookmakers.
- **Triggers:** at least two bookmakers price the same market, line, selection and settlement rules.
- **Required fields and freshness:** quotes with timestamps no older than 2 minutes, settlement rules text per bookmaker.
- **Analysis steps and features:** equivalence check (same line, selection, settlement); best price; consensus fair probability from margin-adjusted complete markets; features `market.best_price`, `market.consensus_probability`.
- **Markets:** all player markets.
- **Output:** SIGNAL with MARKET evidence and the best bookmaker; can supply a consensus probability estimate.
- **Confidence and uncertainty:** settlement differences are a hard stop; never compare bets with different rules.
- **Reasons to abstain:** only one bookmaker, rules differ, quotes stale.
- **Tests and evaluation:** equivalence tests; measure price improvement versus the default bookmaker.
- **Input fields:** `oddsSnapshots` (latest per bookmaker, market, line and selection; `settlementRules` must match; `capturedAtUtc` no older than 2 minutes; both sides of a market for margin removal).
- **Change history:** 0.1.0 design.

## Combining skills

When several skills fire on the same bet, the recommendation service (Stage 4) will:

1. Keep every skill's evidence, labelled with the skill key and version.
2. Merge features by key, counting each key once.
3. Combine estimates conservatively (initially: use the estimate of the skill with the most specific trigger; averaging comes after calibration data exists).
4. Run confidence and the value check once on the combined result.
