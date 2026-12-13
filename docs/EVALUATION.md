# Evaluation: backtests and paper trading (Stage 6)

How bet-ai measures whether a strategy skill is any good, without fooling itself. The code is the
package `backend/src/betai/evaluation/`, the tests are in `backend/tests/evaluation/`.

Nothing here is financial advice, and nothing here can place a bet. Evaluation only reads recorded
data and writes reports. Paper mode only: a backtest refuses to run with LIVE mode settings.

## 1. The rules in one place

1. **Point in time.** A decision may only use data that existed at the decision time. Anything else
   raises `LeakageError`.
2. **Same code as production.** The backtest runs the real strategy skills, the real confidence score
   (`compute_confidence`), the real `evaluate_opportunity` and the real stake sizing from
   `betai.core`. It does not re-implement them.
3. **Nothing is hidden.** NO_BET estimates, rejected recommendations, voids and losers all stay in the
   dataset. Skills that abstain are counted with their reasons.
4. **Honest samples.** Below the documented sample size the answer is "TOO EARLY TO TELL". No edge is
   ever claimed from a small sample.
5. **DEMO is not evidence.** Fictional data is labelled DEMO everywhere and every report built on it
   prints "DEMO DATA, NOT EVIDENCE OF AN EDGE".
6. **Decimals only.** Money, odds and probabilities are `Decimal` and print as strings. The only
   randomness (bootstrap, shuffles, the synthetic league) comes from a seeded `random.Random` and
   integer draws.

## 2. Package map

| Module | Role |
|---|---|
| `records.py` | Frozen records (fixture, lineup with formation, statistics, odds snapshot with settlement rules, match event, tactical observation). Every record carries the time it became known |
| `pit.py` | `HistoryStore` (abstract), `InMemoryHistoryStore`, `PointInTimeView`, `LeakageError` |
| `db_store.py` | `DbHistoryStore`: the same interface over `betai.db` (read only) |
| `inputs.py` | The optional strategy input fields (formation, squad, availability, set pieces, zones, role instructions, minutes history, prices), built point in time with the live engine's rules |
| `backtest.py` | The replay engine, the simulated user, immutable `DecisionRecord`s |
| `settlement.py` | Settlement from recorded results: void, push, half win, half loss |
| `splits.py` | Time-aware train, validation, test with a purge gap |
| `baselines.py` | Market, league base rate, no-bet, closing line, leave-one-out consensus; relative skill |
| `benchmarks.py` | Closing line and consensus benchmark tables per skill, the Kaunitz rule simulation |
| `calibrate.py` | Isotonic recalibration (pool adjacent violators in Decimal), fitted on VALIDATION, scored on TEST. Offline only |
| `blend_fit.py` | Weights of the Benter-style blend of model and market, fitted on VALIDATION by log loss, scored on TEST. Offline only |
| `walkforward.py` | Walk-forward folds (expanding or rolling) with a purge gap, per-fold metrics and a stability summary |
| `leakage.py` | Automated leakage checks |
| `stats.py` | Seeded bootstrap intervals (what `betai.core.metrics` does not have) |
| `report.py` | Metrics, breakdowns, verdicts, JSON and Markdown |
| `synthetic.py` | Seeded fictional league (all DEMO) |
| `paper.py` | The same report from recorded live paper trading in the database |
| `cli.py` | `python -m betai.evaluation` (`backtest` or `report`) |

Metric functions are reused from `betai.core.metrics`: `brier_score`, `log_loss`,
`calibration_buckets`, `roi`, `bet_yield`, `closing_line_value`, `wilson_interval`.

## 3. Method

### 3.1 Point-in-time access

`PointInTimeView(store, decision_time)` is the only door the backtest uses to read history. It returns
lineups published, statistics recorded, match events recorded, tactical observations (availability
news, role instructions) observed and odds snapshots captured at or before the decision time, plus the
finished fixtures that kicked off before it. Two layers protect it:

1. the store filters with `as_of` (lineups by `published_at`, statistics and match events by
   `recorded_at`, observations by `observed_at`, prices by `captured_at`);
2. the view re-checks every record the store returns and raises `LeakageError` if one is later than
   the decision time. A broken store that ignores `as_of` is caught here.

`LeakageError` is also raised when code asks for a read time after the decision time, asks the view
for a match result, asks it for closing odds, or when the history contains statistics of the very
match being predicted. Results and closing odds are reachable only through the store, and only by the
settlement step.

Statistics of a match are "known" from `recorded_at` (after the final whistle), not from kickoff.
Team strength indices are used only when they carry a timestamp. The database stores current values
without a timestamp, so the view hides them unless `allow_undated_team_indices` is switched on (see
the limits below).

### 3.2 The replay

Fixtures are processed in kickoff order, once each, including postponed and cancelled ones. For each
fixture the decision time is `kickoff - decision_lead` (default 30 minutes).

1. Open a point-in-time view and read the latest lineup per team (confirmed beats expected, but only
   if it was published by the decision time).
2. For every starter build a `StrategyInput` and run each IMPLEMENTED pre-match strategy skill the user
   switched on. An abstain is counted, with its reasons and per skill, and produces no record. The
   input carries the same optional fields the live engine fills (section 3.6), never in-play data.
   Each skill is scored on its own: unlike the engine, the backtest does not keep only the most
   specific skill's estimate per bet, so every skill gets its own sample.
3. For every market estimate of a signal, pick the best open price at the allowed bookmakers (latest
   snapshot per bookmaker), build `ConfidenceInputs`, call `compute_confidence`, then
   `evaluate_opportunity` with the user's Settings. The result is RECOMMEND, NO_BET, INSUFFICIENT_DATA
   or NO_PRICE.
4. The simulated user decides on every RECOMMEND, best expected value first:
   * rejects when the global stop is on, the daily bet limit or daily loss limit is reached, a bet on
     the same player in this match was already taken (switchable), or an optional `user_rejects` hook
     returns a reason;
   * otherwise stakes with `compute_stake` (user's method, maximum stake, free bankroll after open
     exposure) and rejects a zero stake;
   * accepts the rest.
5. Settle every decision from the recorded results (section 3.3). Accepted bets update the bankroll
   and exposure ledger three hours after kickoff.

### 3.3 Settlement rules

| Case | Result |
|---|---|
| Match postponed or cancelled | VOID, stake returned |
| Player did not play (no record or 0 minutes) | VOID, stake returned |
| Statistic needed is missing (for example passes) | VOID |
| OVER line L: stat above L | WON |
| OVER line L: stat below L | LOST |
| OVER whole line L: stat equal to L | VOID (push) |
| UNDER | mirror of OVER |
| Yes or no markets (goalscorer, assist) | stat of 1 or more means YES wins |
| Quarter line (1.25, 1.75): win on one half line, push on the other | HALF_WON |
| Quarter line: loss on one half line, push on the other | HALF_LOST |

Payout (stake `S`, odds `O`): WON `S*O`; LOST `0`; VOID `S`; HALF_WON `S/2*O + S/2`; HALF_LOST `S/2`.
Profit is payout minus stake.

Probability scoring uses only clean outcomes (WON is 1, LOST is 0). VOID and partial results are not
scored as probabilities but they still count in profit.

### 3.4 Immutable prediction records

Every estimate becomes a frozen `DecisionRecord`: strategy key and version, model version
(`poisson-blend/<skill>@<version>`), feature version (hash of the feature key set), inputs hash
(sha256 of the canonical JSON of the skill input and the price, independent of decimal storage
precision), decision timestamp, the timestamps of every input (one entry per input field, the
latest time in it: lineup, role, statistics, formation, formation history, squad, availability, set
pieces, zones, role instructions, minutes history, price snapshots, and the quote used), the
probability, the price, the
confidence, the expected value, the simulated user's action and reason, and the stake. What happened
afterwards lives in a separate `SettledDecision` that wraps the record. `EvaluationDataset.fingerprint()`
hashes all of it, so two runs with the same seed can be compared byte for byte.

### 3.5 Splits

`make_time_splits` orders fixtures by kickoff and cuts at kickoff-time boundaries: train (60 percent),
validation (20 percent), test (the rest). No shuffling, ever. After each cut a **purge gap** (default 7
days) is applied: fixtures inside the gap are labelled PURGED. They stay visible in the dataset but do
not count in the headline numbers, because rolling statistics make neighbouring matches dependent.

The skills use fixed priors and nothing is fitted in the replay, so the split protects future fitting
and gives the report a clean, later TEST period. The only fit today is the offline isotonic
recalibration (section 3.5.2): on VALIDATION rows only, scored on TEST rows. The headline
of a backtest report is the TEST split. Other splits are shown for comparison.

### 3.5.1 Walk-forward folds

`walkforward.make_walk_forward_folds` orders fixtures by kickoff. The first `initial_fraction`
(default 0.5) comes before the first test window; the rest is cut into `n_folds` (default 4) test
windows of about equal size. In each fold TEST is the window, VALIDATION is the block of the same
size just before it, TRAIN is everything before that (`expanding`) or a window of fixed length
(`rolling`), and the purge gap is applied after each boundary as in `make_time_splits`. Each fold is
a `SplitPlan` checked with `check_split_disjoint` (decisions relabelled with the fold's split). Any
finding stops the run with `LeakageError`, as in the main backtest, unless
`WalkForwardConfig.fail_on_leakage` is switched off; then the findings are printed in the report. Per fold the report shows the scored rows, Brier, log loss,
the model and closing line log loss on the same events, the log loss after the fold's own isotonic
map (fitted on its VALIDATION block), bets and yield. The stability section gives the mean, minimum
and maximum across folds and how many folds beat the closing line and the market. A model must beat
the closing line in every fold, not on average. CLI: `--walk-forward`, `--folds`, `--window`.

### 3.5.2 Isotonic recalibration (offline only)

`calibrate.fit_isotonic` fits a monotone map from model probability to observed frequency with the
pool adjacent violators algorithm, in Decimal: equal inputs share a block, a block whose mean is not
below the next one is merged with it, values between blocks are interpolated linearly and every value
is kept inside 0.005 to 0.995 so one surprise cannot give an infinite log loss. One map per skill
version, fitted on VALIDATION rows only (at least 30 scored rows), scored on TEST rows: the report
shows Brier and log loss before and after. The live engine never applies these maps; a map from a
small or synthetic sample would only move noise around.

### 3.5.3 Blend of model and market (offline only)

The live engine blends a model-derived skill's probability with the fair market probability,
`sigmoid(a * logit(model) + b * logit(market))`, with the illustrative weights of
`betai.core.blend.DEFAULT_BLEND` (`a = 0.3`, `b = 0.7`). `blend_fit.fit_blend` fits `a` and `b` on
VALIDATION rows only: scored rows (one side per two-way event) with a fair (margin-adjusted)
market probability (rows with only one side priced, `RAW_IMPLIED`, still hold the margin and are
left out),
leaving out odds-comparison and market-lag, whose estimate is the market. It searches a coarse grid
(0 to 1.4 in steps of 0.2) and then a finer one (steps of 0.05) around the best point by log loss,
all in Decimal; a tie keeps the larger market weight. With at least 50 rows the report shows the
fitted weights and the log loss of the fitted weights, the live weights, the market alone and the
model alone on VALIDATION and TEST. The fit reads the model's own probability (`probability`) and
the fair market probability of each record. The fitted weights are never applied live.

The backtest decides exactly like the live engine: for a model-derived skill with both sides of the
market priced at the chosen bookmaker, the value check and the stake use the blend with the live
weights (`BacktestConfig.blend`, default `DEFAULT_BLEND`), and the record keeps it as
`decision_probability`. Without the other side, and for odds-comparison and market-lag, the model
probability is used. Brier score, log loss and calibration always score the model's own
`probability`, so they measure the skill, not the market. `BacktestConfig(blend=None)` runs the old
unblended rule, for comparison only.

### 3.6 Optional strategy inputs (newer skills)

The ten pre-match skills read more than the player's history. `evaluation/inputs.py` builds every
optional field with the rules of `services/strategy_inputs.py` (the live engine), but only through the
point-in-time view:

| Field | Built from (all known at the decision time) | Main reader |
|---|---|---|
| `team.lineup`, `team.formation` | The lineup known at the decision time (CONFIRMED gives a CONFIRMED shape, EXPECTED an INFERRED one). Among several lineups of one team and fixture, CONFIRMED beats EXPECTED, then the latest published wins, then the id (`strategy_inputs.lineup_rank`, used by the engine, the database store and, for formation and minutes history, the past lineups) | expected-minutes-mismatch, formation-change, advanced-full-back, set pieces, market-lag |
| `team.formationHistory` | Lineups of the team's last 10 finished fixtures | formation-change |
| `team.availability` | Observations `AVAILABILITY_<STATUS>` for this fixture | penalty and set-piece responsibility, expected-minutes-mismatch |
| `roleInstructions` | Observations `INSTRUCTION_<FLAG>` for the player | advanced-full-back |
| `team.setPieceTakers`, `team.setPieceVolume` | PENALTY, CORNER and FREE_KICK events of the team's last 10 covered fixtures | penalty and set-piece responsibility |
| `opponent.zoneWeakness`, `zoneUsage` | SHOT events with a pitch zone (opponent's last 10 covered fixtures against the league average) | opponent-weakness |
| `minutesHistory` | Past lineups (started or on the bench) and the minutes in the statistics | expected-minutes-mismatch |
| `oddsSnapshots` | Every price for the player in this fixture captured by then, with settlement rules | odds-comparison, market-lag, expected-minutes-mismatch |
| `history` | Statistics recorded by then, now also crosses and key passes | every skill |

`live` (in-play state) is never built, and the price history has no in-play flag, so every
`oddsSnapshots` entry is built with `inPlay` false. Lists are sorted on stable keys, so the inputs and
their hash do not depend on the store (in memory or database). A parity test runs the engine's
builders and the backtest's builders on the same database and requires equal values, including the
lineup, its status and its formation for the match itself
(`tests/evaluation/test_backtest_strategy_inputs.py`).

## 4. Leakage rules and checks

A finding fails the run (`LeakageError`) unless `fail_on_leakage` is switched off.

| Check | Fails when |
|---|---|
| `check_inputs_predate_decision` | Any input timestamp is after the decision time (one per input field, so every optional field is covered), an input is in-play data (named `live.*`), or the decision is at or after kickoff |
| `check_odds_predate_decision` | The price used was captured after the decision, or the "closing" price predates the decision |
| `check_feature_allowlist` | A feature key is not on the pre-match allowlist (`role.`, `lineup.`, `history.`, `model.`, `minutes.`, `context.`, `setpiece.`, `formation.`, `opponent.`, `team.`, `player.`, `market.`, `change.`) or looks post-match (result, final, actual, outcome, closing, and so on). `live.` is not on the list |
| `check_split_disjoint` | Train, validation and test overlap, are out of order, are closer than the purge gap, or a record sits outside the period of its split label |
| `label_shuffle_check` | Information check, not a failure: Brier with real labels must beat the mean Brier over 20 seeded label shuffles. If it does not, the predictions do not depend on the outcomes at all |

The odds used for a decision always predate it. Closing odds are used only for closing line value,
and only if a later OPEN price from the same bookmaker and selection exists. The tests build
deliberately leaky stores and records and assert that each check catches them: a store that returns
match events, observations or statistics recorded after the decision time makes the view raise
`LeakageError` (the run fails), an honest store simply drops them, and the inputs of a fixture are
identical whether or not everything after its decision time is deleted from the store. As defence in
depth, `refuse_in_play` makes the run raise `LeakageError` if a built input carries in-play data (a
`live` state or an odds snapshot marked in-play); a test injects such an input and checks that the
run fails. Today's builders cannot produce one. An in-play price stored without a flag and with a
capture time before the decision cannot be told apart from a pre-match price, so the store must not
hold such rows.

## 5. Metric definitions

`n` is always shown next to every number. `p_i` is the model probability, `y_i` is 1 if the selection
won and 0 if it lost.

**One row per event.** A scored row is a decision with a probability and a clean win or loss. When a
skill gives an estimate for both sides of a two-way market (OVER and UNDER, YES and NO) for the same
player, line and match (odds-comparison does this for every market it reads), only the OVER or YES
side is scored (`baselines.scored`). The two outcomes are fully dependent, so scoring both would count
one event twice, make the bootstrap intervals too narrow and push the calibration table toward
symmetry. Both sides are still kept as decisions and can still be bet.

| Metric | Formula | Reading |
|---|---|---|
| Brier score | `mean((p_i - y_i)^2)` | Lower is better. 0.25 is guessing 50 percent every time |
| Log loss | `-mean(y ln p + (1-y) ln(1-p))`, `p` clipped to `[1e-15, 1-1e-15]` | Lower is better, punishes confident mistakes |
| Reliability curve | 10 buckets of `p`; per bucket the mean `p` and the share of `y = 1` | Points on the diagonal mean "when we say X, it happens X of the time" |
| Predicted vs actual | mean of `p` versus mean of `y`, overall and per bucket | Large gaps mean miscalibration |
| Yield | `sum(payout - stake) / sum(stake)` over settled bets | Profit per unit staked |
| ROI on bankroll | `profit / starting bankroll` | Profit relative to money put in |
| Hit rate | wins / clean results, with a Wilson 95 percent interval | Sample size aware win rate |
| Closing line value (CLV) | `taken odds / closing odds - 1` | Above 0 means we beat the final price. Needs a comparable closing price |
| Brier skill | `1 - Brier_model / Brier_baseline` | Above 0 beats the baseline |
| Log loss skill | `1 - LL_model / LL_baseline` | Same idea for log loss |

**Bootstrap intervals.** Yield, mean CLV and the paired Brier difference get a 95 percent percentile
bootstrap interval: resample the rows with replacement 1000 times with `random.Random(seed)`, take the
2.5th and 97.5th percentile (integer cut points). Same seed, same interval. The paired Brier difference
is the mean of `(p-y)^2 - (b-y)^2` per row, so an interval entirely below 0 favours the model.

**Breakdowns.** Market (with line), competition, bookmaker, strategy, confidence band (1 to 39, 40 to
59, 60 to 79, 80 to 100), period (decision month), and split. Every slice carries its own sample size
and its own verdict. Confidence is a trust score, not a probability, and is never plotted as one.

**CLV deciles and expected value by odds band.** Every recommendation in the headline slice at a flat
1 unit stake (not the simulated user's bets): sorted by CLV and cut into ten groups of equal size, and
grouped by odds band (1.01 to 1.49, 1.50 to 1.99, 2.00 to 2.99, 3.00 to 4.99, 5.00 and up). Each group
shows the count, mean CLV, mean expected value, flat yield with a bootstrap interval and the hit rate.
If value is real, higher CLV deciles should earn more. On DEMO data the section is marked NOT
VALIDATED: the groups only show that the code runs.

## 6. Baselines

The model must beat all of them out of sample.

1. **Market.** Implied probability from the margin-adjusted odds of the same bookmaker and selection
   at the decision time: `(1/O_i) / sum(1/O_j)` over the two-way market. Raw implied `1/O` when the
   market is incomplete.
2. **League base rate.** Share of past player appearances (statistics recorded before the decision)
   in the same position group (GK, DEF, MID, FWD) of the role he is deployed in that went over the
   line (or scored, or assisted). Laplace smoothed `(k+1)/(n+2)`, not used below 20 appearances.
3. **Always no bet.** Profit exactly 0. A strategy must beat zero with an interval that excludes zero.
4. **Closing line (`closing_market`).** The margin-free closing probability of the same selection at
   the same bookmaker: the last OPEN prices of BOTH sides captured between the decision time and
   kickoff, de-vigged with `(1/O_i) / sum(1/O_j)` (`SettledDecision.closing_probability`). None when
   either side has no such price (a one-sided price is never de-vigged). It is read only at settlement,
   never by a decision. **If the closing line has a lower log loss than the model on the same events,
   the model has no edge yet, whatever the profit says.** The report says so per skill at any sample
   size ("NO EDGE YET"); a model that scores better still needs 200 events and a Brier difference
   interval below zero before the verdict says it scored better. A lower log loss with a Brier
   interval wholly above zero is reported as MIXED (no edge shown). The baselines row, the headline,
   the "all skills" row and the walk-forward folds leave out skills whose estimate is the
   decision-time market itself (`odds-comparison`), since they only measure that market against the
   close; their own per skill row stays as a diagnostic.
5. **Consensus (the Kaunitz rule as a benchmark).** At decision time, the mean margin-free probability
   of every OTHER bookmaker that priced both sides, leaving out the bookmaker whose price was taken
   (`DecisionRecord.consensus_probability`, with `consensus_books`). None with fewer than
   `BacktestConfig.consensus_min_books` books (default 3, CLI `--consensus-min-books`). The report has
   a "beats consensus" column per skill (YES only with 200 events, lower log loss and a Brier
   difference interval below zero; NO when the consensus scores better; otherwise UNCLEAR or TOO EARLY
   TO TELL) and a flat 1 unit simulation of the rule itself: back a selection when its best price is
   above `1 / (consensus - 0.05)`, each event once. The research report calls this the "ML-free"
   model every model should beat. Skills whose estimate is the consensus itself are left out of the
   comparison. The consensus prices' capture time is an input timestamp, so the leakage checks
   cover it.

The synthetic league has only two bookmakers, so leaving one out leaves one. The sample report is
built with `--consensus-min-books 1` and says so in its header; that is a single other bookmaker, not
a real consensus.

Skills are compared on the rows where both the model and the baseline have a probability. The
market comparison leaves out skills whose estimate is the margin-free market consensus itself
(`MARKET_DERIVED_SKILLS`, today odds-comparison and market-lag): on those rows it would compare the market with
itself and say nothing about the skills.

## 7. Sample size and verdicts

| Verdict | Condition |
|---|---|
| `TOO EARLY TO TELL` | fewer than **300** settled bets (yield), or fewer than **200** scored predictions (skill). Also for any slice below the same thresholds |
| `INCONCLUSIVE` | enough rows, but the interval includes zero |
| Interval above zero | enough bets and the yield interval is above 0 (still not a guarantee) |
| Interval below zero | enough bets and the interval is below 0 |

The thresholds are `Thresholds(min_bets=300, min_predictions=200)` in `report.py`. They are
deliberately strict: with typical odds of 2 to 5 the spread of a single bet is far larger than a
realistic edge, so a few dozen bets say almost nothing. Change them only with a written reason.

## 8. How to read a report

1. Read the banner. DEMO means the numbers show that the pipeline runs and nothing else.
2. Read the headline verdict before any number. If it says TOO EARLY TO TELL, stop there.
3. Look at **probability quality** before profit. Brier and the reliability curve say whether the
   probabilities are honest. Profit in a small sample is mostly luck.
4. Check the **baselines** and **benchmarks**. A model that does not beat the market baseline has no
   edge over just trusting the bookmaker, whatever its yield. If the closing line has the lower log
   loss on the same events, the model has no edge yet. It should also beat the bookmaker consensus
   (the Kaunitz rule) and do so in every walk-forward fold.
5. Look at **CLV**. Consistently positive CLV is a better early signal than yield, but only where
   comparable closing prices exist, and it can be inflated by stale or soft prices.
6. Check the **coverage** section: how many estimates were NO_BET, how many were rejected, how many
   skill evaluations abstained and why. The **sample size per skill** table shows, for every skill,
   how often it ran, gave an estimate, abstained, met a price, became a tip, a bet and a settled bet.
   A skill with a handful of settled bets has told you nothing yet.
7. Treat the breakdowns as a map of where to look, never as findings. Slices are small and there are
   many of them (multiple comparisons).

## 9. Live paper trading evaluation

`paper.py` builds the same dataset from the database:

* every PAPER recommendation, whatever the user did with it (accepted, rejected, expired, still open),
  settled from recorded statistics so that rejected ones remain in the evaluation set;
* predictions from strategy runs that never became a recommendation (NO_BET, INSUFFICIENT_DATA,
  NO_PRICE);
* P&L only from accepted bets (stake from the recorded bet, result from the recorded settlement when
  there is one, otherwise settled with the rules above). Rejected recommendations have stake 0 and
  can never enter P&L;
* only `mode = PAPER` rows are read. A PAPER recommendation with a LIVE bet intent or bet raises
  `ModeMixError`. The report labels its P&L as "PAPER (simulated, never real money)".

## 10. Limits and honest-reporting rules

* **No licensed data yet.** The only dataset is synthetic. Its reports are labelled DEMO and prove
  only that the pipeline works. In the sample report the closing line value looks large because the
  generator makes prices drift toward the truth by construction. That is not a finding.
* **Synthetic data proves nothing about real profit.** The generator plants a scenario for every
  pre-match skill (section 12) and often lets one bookmaker lag behind the hidden truth, so skills that
  read those scenarios can look good by construction. Some scenarios have no hidden effect at all (a
  change of formation does not change the true rates), so a skill can also look bad by construction.
  Neither says anything about real matches.
* **Skills are scored separately.** The backtest does not combine skills per bet as the engine does.
  Within one fixture the simulated user looks at the decisions in a fixed order: recommendations
  first, then the highest expected value, then the record id (`_decide_and_settle`). The skill order
  plays no part. With one bet per player, the player's recommendation with the highest expected value
  gets the bet and the others are rejected (`ALREADY_BET_ON_PLAYER`). The daily bet limit is shared by
  every fixture on the same calendar day, so fixtures that kick off earlier use it up first and later
  ones see `DAILY_BET_LIMIT`. Per-skill bet counts depend on both rules; per-skill probability scores
  (Brier, calibration) do not.
* **Starters only.** Like the engine, the backtest only evaluates starters, so the expected-minutes
  LESS case (a usual starter on the bench) never runs.
* **No fitting.** The skills use fixed priors, so train and validation are not used to fit anything
  yet. Treat TEST as the honest slice and do not tune thresholds on it.
* **Model Brier in confidence.** The confidence score has a model calibration factor that needs a
  validated Brier score. The backtest passes none by default (factor stays at its neutral value).
  Feeding it a Brier measured on the same period would leak, so use an earlier period if you add it.
* **Database team indices are undated.** Current attack and defence indices are not point in time.
  They are hidden by default. Switching `allow_undated_team_indices` on for a database backtest
  makes those inputs future-dependent for old matches.
* **Closing price comparability.** CLV uses the same bookmaker and selection only, and ignores
  suspended prices. It is absent when no later price exists.
* **Simplified user model.** The simulated user accepts everything that passes the limits. Real users
  reject for reasons the model cannot see.
* **One bet per player per match** is the default policy, to avoid counting correlated bets as
  independent evidence. Correlation between players in the same match is still ignored in the
  bootstrap, so intervals are somewhat too narrow.
* **Bootstrap** assumes bets are independent and identically distributed. Treat intervals as optimistic.
* **Multiple comparisons.** Many breakdowns means some will look good by chance.

Rules for anyone writing about results: report `n`, report losers and rejected recommendations, never
quote a yield without its interval and verdict, never call a result an edge below the thresholds, and
never describe confidence as a probability or a result as a guarantee.

## 11. How to run

From `backend/`, with the virtual environment set up as `python -m venv .venv` then
`pip install -e ".[db,dev,evaluation]"`:

```powershell
python -m betai.evaluation backtest --dataset synthetic --seed 1 --out docs/reports/
```

Options: `--teams` (even, 4 to 16, default 12), `--seasons` (default 2), `--bankroll`, `--resamples`
(bootstrap, default 1000), `--name` (file name), `--consensus-min-books` (default 3), `--walk-forward`
with `--folds` (default 4) and `--window` (`expanding` or `rolling`). It writes `<name>.md` and
`<name>.json`. The sample report is built with
`backtest --dataset synthetic --seed 1 --walk-forward --consensus-min-books 1`.

```powershell
python -m betai.evaluation report
```

Without arguments this evaluates live paper trading from the configured database (`DATABASE_URL`, or
`STAGE=local`). `report --input path.json` re-renders a saved report as Markdown.

In code:

```python
from betai.evaluation.synthetic import generate, SyntheticConfig
from betai.evaluation.backtest import run_backtest, BacktestConfig
from betai.evaluation.report import build_report

store = generate(SyntheticConfig(seed=1))
result = run_backtest(store, BacktestConfig())
report = build_report(result.dataset, seed=1, headline_split="TEST")
print(report.to_markdown())
```

Over a database: `run_backtest(DbHistoryStore(session), BacktestConfig())`.

Tests: `pytest tests/evaluation` from `backend/`. A sample report generated with the command above is
in [reports/SAMPLE_BACKTEST_SYNTHETIC.md](reports/SAMPLE_BACKTEST_SYNTHETIC.md). It is DEMO data.

## 12. Synthetic scenarios and sample sizes per skill

The synthetic league (`synthetic.py`, all DEMO) contains, per team and match, seeded scenarios so
every pre-match skill has cases where it gives an estimate and cases where it abstains:

| Skill | Scenario in the synthetic league | Typical abstain cases there |
|---|---|---|
| defender-to-attacker | A defender is deployed up front; a bookmaker often still prices him as a defender | Everyone else; too little history |
| position-mismatch | The holding midfielder is named at centre-back | Same position group; the defender-to-attacker case |
| advanced-full-back | The right-back is told to push high and wide (sometimes listed in right midfield) | Told to stay back; lineup or instruction published too late |
| formation-change | The team leaves its usual 4-3-3 for another shape | Usual shape; fewer than 5 known shapes; job not changed enough; no slot for the position |
| expected-minutes-mismatch | A usual substitute starts; a bookmaker may still price substitute minutes | Expected lineup only; fewer than 5 past matches; prices already right |
| penalty-responsibility | The striker (usual taker) is out injured; the right winger took some penalties before. Each match has a fictional referee, assigned 3 days before kickoff, some lenient and some strict about penalties | Usual taker starts; no stand-in history; fewer than 10 matches of penalty data |
| set-piece-responsibility | The usual corner and free-kick taker is suspended | Usual taker starts; too few matches of set-piece data |
| opponent-weakness | Some teams concede many shots down one wing (hidden truth shaping shots and zones) | Opponent not weak where he plays; too few opponent matches |
| market-lag | The official lineup comes out 45 minutes before kickoff; one bookmaker moves within a minute, the other keeps its price | News older than 30 minutes; no price moved |
| odds-comparison | Both bookmakers have a fresh price one minute before the decision | Prices older than 2 minutes; players without prices |
| goalkeeper-change | Now and then a club's usual keeper is injured and the backup starts; goals per shot on target against him are a quarter higher, and one bookmaker sometimes still prices the usual keeper | Usual keeper starts; expected lineup only; non-attackers |

Sample sizes from the sample report (seed 1, 12 teams, 2 seasons, all splits). Runs are the starters a
skill looked at, estimates are runs that gave a probability, decisions are estimates checked against a
price, tips are decisions the value check recommended, bets are tips the simulated user accepted:

| Skill | Runs | Estimates | Abstained | Decisions | Tips | Bets |
|---|---|---|---|---|---|---|
| advanced-full-back | 5808 | 36 | 5772 | 183 | 55 | 2 |
| defender-to-attacker | 5808 | 65 | 5743 | 455 | 256 | 7 |
| expected-minutes-mismatch | 5808 | 129 | 5679 | 456 | 454 | 23 |
| formation-change | 5808 | 231 | 5577 | 1657 | 258 | 23 |
| goalkeeper-change | 5808 | 33 | 5775 | 33 | 24 | 4 |
| market-lag | 5808 | 110 | 5698 | 595 | 363 | 4 |
| odds-comparison | 5808 | 455 | 5353 | 700 | 408 | 56 |
| opponent-weakness | 5808 | 718 | 5090 | 3474 | 650 | 59 |
| penalty-responsibility | 5808 | 15 | 5793 | 45 | 38 | 1 |
| position-mismatch | 5808 | 15 | 5793 | 83 | 5 | 1 |
| set-piece-responsibility | 5808 | 114 | 5694 | 258 | 141 | 14 |

Settled bets per skill are in the single digits to a few dozen, far below the 300 needed to judge a
yield, so every skill's verdict is TOO EARLY TO TELL. That is the honest answer, and on synthetic
data it would stay the only meaningful one even with more bets.
