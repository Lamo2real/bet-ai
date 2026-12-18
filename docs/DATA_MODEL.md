# Data model

Status: **implemented in Python** (ADR 0013). Source of truth: `backend/src/betai/db/models.py` (SQLAlchemy 2.0). Migrations: `backend/alembic/versions` (`0001_initial_schema.py` creates every table and the immutability triggers; `0002_strategy_inputs.py` adds the optional columns the strategy skills read: `player_match_statistics.crosses` and `key_passes`, `match_events.zone` and `recorded_at`, and an index on `match_events (team_id, event_type)`; `0003_bet_closing_lines.py` adds `bet_closing_lines`, the closing line value of each settled bet; `0004_devig_method.py` adds `recommendations.devig_method`; `0005_player_xg.py` adds `player_match_statistics.xg` and `npxg`, numeric(10,4), nullable, with a check that both are zero or more; `0006_referees.py` adds `referees` and the nullable `fixtures.referee_id` and `fixtures.referee_assigned_at`, both set or both empty, with an index on `fixtures.referee_id`; `0007_benter_blend.py` adds `recommendations.model_probability` (backfilled from `estimated_probability`, then NOT NULL), `market_probability`, `blended_probability` and `blend_version`, with the check `recommendations_blend_chk`; `0008_recommendation_stake_explanation.py` adds `recommendations.stake_explanation` and `stake_capped_by`, with the check `recommendations_stake_capped_by_chk`; `0009_submit_claim.py` adds the nullable `bet_intents.submit_claimed_at`, backfilled with `created_at` for existing rows, ADR 0018; `0010_user_role_status.py` adds `users.role`, `users.status` and the last sign-in time for multitenancy and the administrator, ADR 0019; `0011_ingestion_tables.py` adds `ingestion_provenance`, `ingestion_feed_health` and `ingestion_dead_letters`, each only when it is missing, because older ingestion Lambdas created them outside Alembic; `0012_ai_analyst.py` adds `ai_limits`, `ai_usage_daily` and `ai_analyses` for the AI analyst, ADR 0020). 43 tables in all. `users.display_name` is the person's name as the owner typed it (Cognito attribute `name`; the first sign-in of a person added before names existed used the sign-in id, and the sync replaces that with the email or the name). The row for an invited person is created by the administrator's sync before their first sign-in, with `last_seen_at` empty until they sign in. No schema change was needed.

The ER diagram below is generated from the SQLAlchemy metadata, so it matches the models exactly. Types are PostgreSQL types: `numeric_18_8` is `numeric(18,8)`.

## In plain words

The database keeps five kinds of things:

1. **Football facts**: competitions, clubs, players, matches, lineups and match statistics.
2. **Prices**: which bets each bookmaker offers and every price we ever saw.
3. **Thinking**: what each strategy skill concluded and the probability the model produced.
4. **Tips and decisions**: the recommendations shown to you, the evidence behind them, and whether you said ACCEPT BET or DON'T BET.
5. **Bets and money**: bet intents and their state history, placed bets, results, wallet balances, notifications and the audit trail.

Some records can never be changed after they are written (prices, model predictions, evidence and the audit trail). That way we can always prove what we knew at the moment we made a decision.

## Global rules

| Rule | Detail |
|---|---|
| Ids | `text` holding a UUID created by the app. Our ids never come from a provider. Provider ids live in `provider_identifier_mappings`. Exceptions: `user_settings` uses `user_id` as its key, `strategy_definitions` uses `(key, version)`. |
| Odds and probabilities | `numeric(18,8)`. Python `decimal.Decimal` (SQLAlchemy `Numeric(asdecimal=True)`), strings in the API. Never floats, and never compared as floats. |
| Money | `numeric(28,8)` with an explicit `currency` column on the same row (`EUR`, `USDT`, ...). A currency code is 3 to 6 uppercase letters or digits, or a play-money code `PLAY_` plus three uppercase letters (`PLAY_EUR`, Cloudbet test funds). The paper practice wallet currency (`settings.money.currency`) accepts normal codes only, never `PLAY_` codes. The API rounds money to 2 decimals (stakes always rounded down). |
| Lines | `numeric(10,2)` (for example `0.50`, `1.50`); `null` for yes/no markets. |
| Time | Every timestamp is `timestamptz` and stored in UTC. The API sends ISO-8601 UTC strings. The UI shows the user's time zone (default `Europe/Stockholm`). "Today" for daily limits starts at local midnight in that time zone. Calendar dates without a time (season dates, date of birth) are `date`. |
| Data source | `data_source` is `'DEMO'` or `'LIVE'` (check constraint) on every table that holds provider data. DEMO rows are made up and must show a DEMO badge. |
| Mode | `mode` is `'PAPER'` or `'LIVE'` (check constraint) on bet tables and recommendations. PAPER never touches a bookmaker. |
| Deletes | Foreign keys have no cascades. History is never silently removed. |


## How the services use the tables (P3b)

- **Seed completion marker.** The DEMO seed ends with an `audit_events` row `DEMO_SEED_COMPLETED` whose `entity_id` is the id of the `paper` provider. A DEMO world without that marker (the process died midway) counts as not seeded and is rebuilt. A reset truncates the football, price, tip and bet tables and keeps users, settings, risk limit history and the audit trail.
- **One lock per user for bets.** The execution service takes `pg_advisory_xact_lock` on the user and a shared row lock on `user_settings` while it checks limits and moves an intent to `SUBMISSION_PENDING`. This is what makes the exposure limit and STOP BETTING race-free; no schema change is needed. Reading the settings under that lock never commits, not even when it has to create the default row, because a commit would end both locks early.
- **Audit per state change.** Every bet intent state change writes one `bet_status_events` row (sequence 0 to n without gaps) and one `audit_events` row `BET_<STATE>`; creation also writes `BET_INTENT_CREATED` with the terms hash. A bookmaker answer that arrives after reconciliation already moved the intent to a final state writes `BET_LATE_ANSWER` (answer type and kept state only) and changes nothing else. If that late answer is an acceptance and the kept state is FAILED or BOOKMAKER_REJECTED, it writes `BET_LATE_ACCEPT_CONFLICT` instead, and while that row exists no new intent can be accepted for the same recommendation (checked by the execution service, no schema change). Reconciliation sets `bet_intents.updated_at` when an intent stays SUBMISSION_UNKNOWN after a check, so the job's oldest-first order means least recently checked first. A queue message that must not do anything (the intent already moved on, or its submit claim is taken) writes `BET_QUEUE_MESSAGE_IGNORED` (code and kept state only). A FAILED transition made before any adapter call carries `{"code", "sent": false}` in its audit data.
- **Submit claim** (`bet_intents.submit_claimed_at`, ADR 0018). Set once, under the per-user lock, only while it is NULL and the intent is SUBMISSION_PENDING, and committed before any adapter call. NULL means no adapter was ever asked to place the bet; only then may SUBMISSION_PENDING move to FAILED (the one who takes the claim closes it). In process it is set in the same commit as SUBMISSION_PENDING; with the execution queue the worker sets it.
- **Balance snapshots** of the paper wallet are strictly ordered by `captured_at` (a later snapshot is moved forward by one millisecond when two changes share the same clock reading), so "latest" is always well defined.

## Entity relationship diagram

```mermaid
erDiagram
    account_balance_snapshots {
        text id PK
        text account_id FK
        numeric_28_8 balance
        numeric_28_8 available
        numeric_28_8 open_exposure
        text currency
        timestamptz captured_at
        text reason
        text data_source
    }
    audit_events {
        text id PK
        text user_id FK
        text actor
        text action
        text entity_type
        text entity_id
        text detail
        jsonb data
        timestamptz at
    }
    bet_closing_lines {
        text id PK
        text bet_id FK,UK
        numeric_18_8 opening_odds
        numeric_18_8 closing_odds
        timestamptz closing_captured_at
        numeric_18_8 clv
        numeric_18_8 fair_clv
        numeric_18_8 margin_at_close
        boolean failed
        timestamptz created_at
    }
    bet_intents {
        text id PK
        text user_id FK
        text recommendation_id FK
        text idempotency_key UK
        text mode
        text state
        text bookmaker_provider_id FK
        text account_id FK
        numeric_18_8 requested_odds
        numeric_18_8 accepted_odds
        numeric_28_8 stake
        numeric_28_8 potential_return
        text currency
        text platform_reference
        text state_reason
        timestamptz created_at
        timestamptz updated_at
        timestamptz submit_claimed_at
    }
    bet_status_events {
        text id PK
        text bet_intent_id FK
        integer seq
        text from_state
        text to_state
        text reason
        text actor
        timestamptz at
    }
    bets {
        text id PK
        text bet_intent_id FK,UK
        text account_id FK
        text mode
        text platform_reference
        numeric_18_8 accepted_odds
        numeric_28_8 stake
        numeric_28_8 potential_return
        text currency
        text status
        timestamptz placed_at
        jsonb raw_response
    }
    bookmaker_accounts {
        text id PK
        text user_id FK
        text provider_id FK
        text display_name
        text connection
        text mode
        text currency
        text data_source
        timestamptz created_at
    }
    bookmaker_capabilities {
        text id PK
        text provider_id FK
        text capability
        text status
        text notes
        timestamptz verified_at
    }
    competitions {
        text id PK
        text name
        text country
        text data_source
        timestamptz created_at
    }
    data_providers {
        text id PK
        text key UK
        text name
        text kind
        text data_source
        timestamptz created_at
    }
    fixtures {
        text id PK
        text competition_id FK
        text season_id FK
        text home_team_id FK
        text away_team_id FK
        timestamptz kickoff_at
        text status
        integer home_goals
        integer away_goals
        text referee_id FK
        timestamptz referee_assigned_at
        text data_source
        timestamptz created_at
        timestamptz updated_at
    }
    referees {
        text id PK
        text name
        text data_source
        timestamptz created_at
    }
    lineup_players {
        text id PK
        text lineup_id FK
        text player_id FK
        text position
        text role_description
        text certainty
        boolean is_starter
        integer expected_minutes
        numeric_5_4 minutes_certainty
    }
    lineups {
        text id PK
        text fixture_id FK
        text team_id FK
        text status
        text formation
        timestamptz published_at
        text source
        text data_source
    }
    market_selections {
        text id PK
        text market_id FK
        text selection
        text label
    }
    markets {
        text id PK
        text fixture_id FK
        text player_id FK
        text bookmaker_provider_id FK
        text market_type
        numeric_10_2 line
        text settlement_rules
        text data_source
        timestamptz created_at
    }
    match_events {
        text id PK
        text fixture_id FK
        text player_id FK
        text team_id FK
        integer minute
        text event_type
        text detail
        text zone
        timestamptz recorded_at
        text data_source
    }
    model_predictions {
        text id PK
        text model_version_id FK
        text strategy_run_id FK
        text fixture_id FK
        text player_id FK
        text market_type
        numeric_10_2 line
        text selection
        numeric_18_8 probability
        timestamptz predicted_at
        text data_source
    }
    model_versions {
        text id PK
        text version UK
        text description
        text status
        timestamptz created_at
    }
    notifications {
        text id PK
        text user_id FK
        text kind
        text title
        text body
        text link
        timestamptz created_at
        timestamptz read_at
    }
    odds_snapshots {
        text id PK
        text market_selection_id FK
        numeric_18_8 odds
        text market_status
        timestamptz captured_at
        text data_source
        timestamptz created_at
    }
    player_match_statistics {
        text id PK
        text fixture_id FK
        text player_id FK
        text team_id FK
        text position_played
        integer minutes
        integer shots
        integer shots_on_target
        integer goals
        integer assists
        integer passes
        integer tackles
        integer crosses
        integer key_passes
        numeric xg
        numeric npxg
        timestamptz recorded_at
        text data_source
    }
    player_position_history {
        text id PK
        text player_id FK
        text position
        date from_date
        date to_date
        text source
        text data_source
    }
    players {
        text id PK
        text name
        text team_id FK
        text usual_position
        date date_of_birth
        text data_source
        timestamptz created_at
    }
    provider_identifier_mappings {
        text id PK
        text provider_id FK
        text entity_type
        text internal_id
        text external_id
        timestamptz created_at
    }
    recommendation_decisions {
        text id PK
        text recommendation_id FK,UK
        text user_id FK
        text decision
        text reason
        text note
        numeric_18_8 seen_odds
        timestamptz decided_at
    }
    recommendation_evidence {
        text id PK
        text recommendation_id FK
        integer position
        text kind
        text text
        text source
        timestamptz observed_at
    }
    recommendations {
        text id PK
        text user_id FK
        text status
        text mode
        text data_source
        text fixture_id FK
        text player_id FK
        text market_selection_id FK
        text odds_snapshot_id FK
        text model_prediction_id FK
        text strategy_run_id FK
        text model_version
        jsonb match_role
        text tactical_headline
        jsonb comparable_prices
        numeric_18_8 estimated_probability
        numeric_18_8 model_probability
        numeric_18_8 market_probability
        numeric_18_8 blended_probability
        text blend_version
        numeric_18_8 implied_probability
        numeric_18_8 margin_adjusted_probability
        text devig_method
        numeric_18_8 expected_value
        integer confidence
        jsonb confidence_factors
        numeric_28_8 proposed_stake
        text stake_explanation
        text stake_capped_by
        numeric_28_8 potential_return
        text currency
        jsonb reasons
        jsonb risks
        jsonb strategies
        timestamptz lineup_at
        timestamptz stats_at
        timestamptz odds_checked_at
        timestamptz created_at
        timestamptz expires_at
        timestamptz updated_at
    }
    risk_limits {
        text id PK
        text user_id FK
        text limit_key
        numeric_28_8 value
        text currency
        timestamptz effective_from
    }
    seasons {
        text id PK
        text competition_id FK
        text name
        date start_date
        date end_date
        text data_source
    }
    settlements {
        text id PK
        text bet_id FK,UK
        text result
        numeric_28_8 payout
        numeric_28_8 profit
        text currency
        text source
        timestamptz settled_at
    }
    strategy_definitions {
        text key PK
        text version PK
        text name
        text plain_description
        text status
        jsonb relevant_markets
        timestamptz created_at
    }
    strategy_runs {
        text id PK
        text user_id FK
        text strategy_key
        text strategy_version
        text fixture_id FK
        text player_id FK
        text outcome
        text market_type
        numeric_10_2 line
        text selection
        jsonb reasons
        jsonb features
        timestamptz ran_at
        text data_source
    }
    tactical_observations {
        text id PK
        text fixture_id FK
        text player_id FK
        text team_id FK
        text kind
        text description
        text certainty
        text source
        timestamptz observed_at
        text data_source
    }
    teams {
        text id PK
        text name
        text short_name
        numeric_10_4 attack_index
        numeric_10_4 defence_weakness_index
        text data_source
        timestamptz created_at
    }
    user_settings {
        text user_id PK,FK
        jsonb settings
        timestamptz updated_at
    }
    users {
        text id PK
        text display_name
        text auth_subject UK
        text email
        text role "USER or ADMIN, a mirror of the Cognito group"
        text status "ACTIVE, DISABLED or REMOVED"
        timestamptz last_seen_at
        timestamptz created_at
    }
    bookmaker_accounts ||--o{ account_balance_snapshots : "account_id"
    users ||--o{ audit_events : "user_id"
    bookmaker_accounts ||--o{ bet_intents : "account_id"
    data_providers ||--o{ bet_intents : "bookmaker_provider_id"
    recommendations ||--o{ bet_intents : "recommendation_id"
    users ||--o{ bet_intents : "user_id"
    bets ||--o{ bet_closing_lines : "bet_id"
    bet_intents ||--o{ bet_status_events : "bet_intent_id"
    bookmaker_accounts ||--o{ bets : "account_id"
    bet_intents ||--o{ bets : "bet_intent_id"
    data_providers ||--o{ bookmaker_accounts : "provider_id"
    users ||--o{ bookmaker_accounts : "user_id"
    data_providers ||--o{ bookmaker_capabilities : "provider_id"
    teams ||--o{ fixtures : "away_team_id"
    competitions ||--o{ fixtures : "competition_id"
    teams ||--o{ fixtures : "home_team_id"
    seasons ||--o{ fixtures : "season_id"
    referees ||--o{ fixtures : "referee_id"
    lineups ||--o{ lineup_players : "lineup_id"
    players ||--o{ lineup_players : "player_id"
    fixtures ||--o{ lineups : "fixture_id"
    teams ||--o{ lineups : "team_id"
    markets ||--o{ market_selections : "market_id"
    data_providers ||--o{ markets : "bookmaker_provider_id"
    fixtures ||--o{ markets : "fixture_id"
    players ||--o{ markets : "player_id"
    fixtures ||--o{ match_events : "fixture_id"
    players ||--o{ match_events : "player_id"
    teams ||--o{ match_events : "team_id"
    fixtures ||--o{ model_predictions : "fixture_id"
    model_versions ||--o{ model_predictions : "model_version_id"
    players ||--o{ model_predictions : "player_id"
    strategy_runs ||--o{ model_predictions : "strategy_run_id"
    users ||--o{ notifications : "user_id"
    market_selections ||--o{ odds_snapshots : "market_selection_id"
    fixtures ||--o{ player_match_statistics : "fixture_id"
    players ||--o{ player_match_statistics : "player_id"
    teams ||--o{ player_match_statistics : "team_id"
    players ||--o{ player_position_history : "player_id"
    teams ||--o{ players : "team_id"
    data_providers ||--o{ provider_identifier_mappings : "provider_id"
    recommendations ||--o{ recommendation_decisions : "recommendation_id"
    users ||--o{ recommendation_decisions : "user_id"
    recommendations ||--o{ recommendation_evidence : "recommendation_id"
    fixtures ||--o{ recommendations : "fixture_id"
    market_selections ||--o{ recommendations : "market_selection_id"
    model_predictions ||--o{ recommendations : "model_prediction_id"
    odds_snapshots ||--o{ recommendations : "odds_snapshot_id"
    players ||--o{ recommendations : "player_id"
    strategy_runs ||--o{ recommendations : "strategy_run_id"
    users ||--o{ recommendations : "user_id"
    users ||--o{ risk_limits : "user_id"
    competitions ||--o{ seasons : "competition_id"
    bets ||--o{ settlements : "bet_id"
    fixtures ||--o{ strategy_runs : "fixture_id"
    players ||--o{ strategy_runs : "player_id"
    users ||--o{ strategy_runs : "user_id"
    fixtures ||--o{ tactical_observations : "fixture_id"
    players ||--o{ tactical_observations : "player_id"
    teams ||--o{ tactical_observations : "team_id"
    users ||--o{ user_settings : "user_id"
```

## Tables

### Users and settings

| Table | What it holds |
|---|---|
| `users` | One row per person. `auth_subject` is the Cognito `sub` (or `local-user` in dev sign-in) and is unique. |
| `user_settings` | One row per user. `settings` is jsonb and is validated with the core `Settings` schema on every read and write. A field added later with a default (such as `picks.devigMethod`, SHIN, or the value gates `picks.minEdgeOverFair` "0.02", `picks.oddsBands` and `picks.maxOdds` null, or the staking fields `money.stake.roundTo` null and `money.limits.maxStakePercentOfBankroll` "1.00") is filled in when an older document is read, so no migration is needed. If stored settings ever fail validation, the API falls back to safe defaults with STOP BETTING switched on. |
| `risk_limits` | History of the Money & Safety limits (`maxStakePerBet`, `maxOpenExposure`, `maxDailyLoss`, `maxBetsPerDay`, `maxStakePercentOfBankroll`). A row is added whenever a limit changes, so we can see which limits were in force at any moment. `currency` is empty for `maxBetsPerDay` (a count) and `maxStakePercentOfBankroll` (a percentage). |

### Providers and identifiers

| Table | What it holds |
|---|---|
| `data_providers` | Football data providers, odds feeds, bookmakers and the paper wallet provider. `kind` is `FOOTBALL_DATA`, `ODDS_FEED`, `BOOKMAKER` or `PAPER`. DEMO providers are fictional ("DemoBook Alpha", "DemoBook Beta"). |
| `provider_identifier_mappings` | Maps a provider's own id (`external_id`) to our id (`internal_id`) for an `entity_type` (`team`, `player`, ...). Unique per `(provider_id, entity_type, external_id)`. |

### Football

| Table | What it holds |
|---|---|
| `competitions`, `seasons` | Leagues and cups, and their seasons. |
| `teams` | Clubs, with an attacking strength index and a defensive weakness index (1.0 = league average). |
| `players` | Players with their usual position (core `Position`). |
| `player_position_history` | Positions a player has been registered in over time. |
| `fixtures` | Matches. `status` is `SCHEDULED`, `LIVE`, `FINISHED`, `POSTPONED` or `CANCELLED` (check constraint). Goals are filled when finished. `referee_id` and `referee_assigned_at` (when the assignment was published, used point in time so a referee is never known before then) are both NULL until a referee is assigned. |
| `referees` | Match officials (fictional DEMO names in the seed). Read only for the penalty rate in `penalty-responsibility`; there are no card events or card markets. |
| `lineups` | Lineups per match and team. `status` is `CONFIRMED` (official) or `EXPECTED`. Unique per `(fixture, team, status)`. No row means the lineup is UNKNOWN. |
| `lineup_players` | Who is in a lineup, where (`position`), the role in words, how sure we are (`certainty`: `CONFIRMED`, `INFERRED`, `UNCERTAIN`), expected minutes and how sure we are about them. Unique per `(lineup, player)`. |
| `tactical_observations` | Notes about tactics, for example a role change, with source and certainty. Kinds the engine reads: `AVAILABILITY_<STATUS>` (for example `AVAILABILITY_INJURED`, a player's availability) and `INSTRUCTION_<FLAG>` (for example `INSTRUCTION_OVERLAPPING`, a role instruction). Only rows with `observed_at` at or before the decision time are read. |
| `match_events` | Events by minute: `GOAL`, `SHOT` (detail `ON_TARGET` or `OFF_TARGET`), `PENALTY` (detail `SCORED` or `NOT_SCORED`), `CORNER` and `FREE_KICK`. Optional `zone` (LEFT_WING, LEFT_HALF_SPACE, CENTRE, RIGHT_HALF_SPACE, RIGHT_WING; check constraint) and `recorded_at` (when the event became known). The engine reads only events with `recorded_at` at or before the decision time, for set-piece takers, opponent zone weakness and player zone usage. |
| `player_match_statistics` | One row per player per finished match: minutes, shots, shots on target, goals, assists, passes, tackles, crosses and key passes (optional), expected goals `xg` and non-penalty expected goals `npxg` (optional numeric, NULL = not supplied; the DEMO seed fills fictional values), the position actually played and when the numbers were recorded (`recorded_at`, used to prevent data leakage). Unique per `(fixture, player)`. |

### Markets and odds

| Table | What it holds |
|---|---|
| `markets` | One bet type for one player in one match at one bookmaker, with its line and settlement rules. Unique per `(fixture, player, bookmaker, market_type, line)` with NULLs treated as equal. |
| `market_selections` | The sides of a market (`YES`/`NO` or `OVER`/`UNDER`). Unique per `(market, selection)`. A market is "complete" when every side is priced; only then is a margin-adjusted probability computed. |
| `odds_snapshots` | **Immutable.** Every price ever seen, with market status (`OPEN`, `SUSPENDED`, `CLOSED`) and capture time. Odds must be greater than 1 (check constraint). The closing price used for closing line value is the last `OPEN` snapshot captured after the bet was placed and at or before kick-off (`betai.services.closing.closing_snapshot`, the same rule in the performance page, the paper evaluation and `bet_closing_lines`). The performance page reads `bet_closing_lines` first (raw CLV, fair CLV, margin) for its evidence figures and only works out raw CLV itself for a bet without a row. |

### Strategies and models

| Table | What it holds |
|---|---|
| `strategy_definitions` | The strategy skill registry (key, version, status `IMPLEMENTED` or `DESIGNED`). |
| `strategy_runs` | Every evaluation: a skill that abstained (`ABSTAIN`), or one market estimate and what the engine decided: `RECOMMENDED`, `NO_BET`, `INSUFFICIENT_DATA` or `NO_PRICE`. Reasons and features are stored, so "no bet" decisions are visible too. |
| `model_versions` | Versions of the probability model (`EXPERIMENTAL`, `VALIDATED`, `RETIRED`). |
| `model_predictions` | **Immutable.** Every probability the model produced, at the time it produced it (between 0 and 1, check constraint). Used for Brier score and calibration. |

### Recommendations and decisions

| Table | What it holds |
|---|---|
| `recommendations` | A tip shown to the user, with the exact price (`odds_snapshot_id`), prediction and strategy run it was built on, all probabilities (with `devig_method`, the margin removal method behind `margin_adjusted_probability`: `PROPORTIONAL`, `SHIN`, `POWER` or `ODDS_RATIO`, NULL when there is none or for rows from before migration 0004; `estimated_probability` is the decision probability, `model_probability` the skill's own estimate, `market_probability` and `blended_probability` the fair market probability and the Benter-style blend (`betai.core.blend`) with its `blend_version`, NULL when no blend was made; the check `recommendations_blend_chk` keeps `estimated_probability` equal to the blend when there is one and to the model probability otherwise, so ACCEPT BET re-checks with the same number), expected value, confidence and its factors, proposed stake, how the stake was sized (`stake_explanation`, one short line, and `stake_capped_by`: `MAX_STAKE_PER_BET`, `BANKROLL_PERCENT`, `AVAILABLE_BALANCE` or NULL; both NULL on tips made before migration 0008), reasons, risks and freshness times. Stored `status` is `AWAITING_USER`, `ACCEPTED`, `REJECTED`, `EXPIRED` or `INVALIDATED`; the API reports `EXPIRED` for an unanswered tip whose `expires_at` has passed. `ACCEPTED` is set only when the bookmaker (or the paper adapter) accepted the bet. |
| `recommendation_evidence` | **Immutable.** The evidence lines shown with a tip, in order, each marked `FACT`, `INFERENCE`, `STATISTIC` or `MARKET`. |
| `recommendation_decisions` | The user's decision: `ACCEPT` (with the odds the user saw) or `REJECT` (with an optional reason and note). **At most one per recommendation** (unique). |

### Execution and money

| Table | What it holds |
|---|---|
| `bet_intents` | One attempt to bet on a tip, created only by an authenticated ACCEPT BET click. Holds the state from the bet state machine (check constraint lists all 11 states), requested and accepted odds, stake, potential return, the bookmaker reference and the submit claim time (`submit_claimed_at`). |
| `bet_status_events` | Every state change of an intent, numbered by `seq` (unique per intent), with reason and actor. Rebuilds the full history shown in the app. |
| `bets` | A bet the bookmaker (or the paper adapter) confirmed. One per intent (unique), and unique per `(account, platform_reference)`. `status` is `OPEN`, `SETTLED` or `VOIDED`. |
| `settlements` | The result of a bet (`WON`, `LOST`, `VOID`, `HALF_WON`, `HALF_LOST`), payout and profit. One per bet (unique). Only settled bets count in profit and loss. Rejected tips never do. |
| `bet_closing_lines` | Closing line value of a bet, written when it settles (settled bets from before the table existed are backfilled at the next settlement run). One per bet (unique). Opening odds (first `OPEN` price at or before kick-off), closing odds and when that price was captured, `clv` = accepted odds / closing odds - 1, `fair_clv` = accepted odds x fair closing probability - 1 (the closing prices of every selection of the same market with the margin removed proportionally) and `margin_at_close` (sum of 1 / closing odds - 1). Every number is NULL when unknown (no price after the bet, or another selection of the market had no closing price captured within 5 minutes of the bet side's closing price, so the margin and fair CLV would mix prices that never stood together), never zero. `failed` is true when working it out raised an error (logged): the row has no numbers and is not retried on later settlement runs. Shown on My bets as `openingOdds`, `closingOdds`, `clv`, `fairClv`, `marginAtClose` and `closingLineStatus` (`PENDING` no row yet, `RECORDED`, `FAILED`) of `BetIntentView`. |
| `bookmaker_accounts` | The user's accounts (the paper wallet, and bookmaker accounts once connected). Unique per `(user, provider, mode)`. |
| `bookmaker_capabilities` | What each provider can do (`ODDS_FEED`, `PLAYER_PROPS`, `BALANCE`, `BET_HISTORY`, `BET_PLACEMENT`, `STATUS_RECONCILIATION`) and the verified status. Unique per `(provider, capability)`. |
| `account_balance_snapshots` | Balance, available money and open exposure over time. The paper wallet starts with an `OPENING_BALANCE` row and gets a new row after every bet change and settlement. |
| `notifications` | In-app notifications. Never contain secrets or account details. |
| `audit_events` | **Append-only.** Who did what and when: settings changes, STOP BETTING, every ACCEPT BET attempt (including blocked ones, with the odds the user saw and the idempotency key), adapter responses, settlements and DEMO data resets. |

### Ingestion

| Table | What it holds |
|---|---|
| `ingestion_provenance` | One row per ingested observation (`fixture`, `lineup`, `player_stat`, `odds_snapshot`): provider key, our id and the provider's id, the provider and capture timestamps, latency and the stale flag. `content_key` is unique, which makes re-ingestion idempotent. No foreign keys, so a row outlives what it points at. |
| `ingestion_feed_health` | One row per feed: last attempt, success and error, records in the last success, and `freshness_status` (`FRESH`, `STALE` or `NEVER`). |
| `ingestion_dead_letters` | Provider payloads that failed validation: reason, the payload hash and a reference to the raw archive. |


### AI analyst (ADR 0020, migration 0012)

| Table | What it holds |
|---|---|
| `ai_limits` | One row (id 1): asks per person per day (default 20) and in total per month (default 300), changed by the administrator (audit `AI_LIMITS_CHANGED`). |
| `ai_usage_daily` | Asks and tokens per person, UTC day and model (primary key `user_id, day_utc, model_id`). The monthly cap sums it. |
| `ai_analyses` | One read or answer about a pick: kind (`READ`, `QUESTION`), provider, model, status (`PENDING`, `DONE`, `NO_KEY`, `REFUSED`, `FAILED`), error code, the checked result (JSONB: facts with the cited key, label, the fact sheet's own value and the model's note, inferences, answer; rows written before the value was added read it as empty), the model that served it, token counts and whether it counted against the cap. The question itself is never stored. Kept until the person is removed (no automatic purge yet). |

## Immutability

The first migration adds a `BEFORE UPDATE OR DELETE` row trigger (function `bet_ai_reject_mutation`) on `odds_snapshots`, `model_predictions`, `recommendation_evidence` and `audit_events`. It raises an `insufficient_privilege` error, so these rows can be added but never changed or removed, whether the change comes from SQL or from the ORM. This is covered by `backend/tests/db/test_constraints.py`.

`bet_status_events` is append-only by convention (the code only inserts).

The only way DEMO rows are removed is the local DEMO reset, which uses `TRUNCATE` (it does not fire row triggers) and never touches `users`, `user_settings`, `risk_limits` or `audit_events`. It refuses to run in AWS.

## Idempotency and duplicate protection

| Constraint | Why |
|---|---|
| `bet_intents.idempotency_key` UNIQUE (`bet_intents_idempotency_key_uq`) | The web app sends a new UUID with every ACCEPT BET click. Sending the same key again returns the same intent and never creates a second bet. |
| Partial unique index `bet_intents_one_active_per_recommendation_uq` on `bet_intents(recommendation_id) WHERE state NOT IN ('FAILED','BOOKMAKER_REJECTED')` | At most one active intent per recommendation. Even if two requests race past the code checks, the database refuses the second one. `SUBMISSION_UNKNOWN` stays active and keeps blocking. |
| `recommendation_decisions.recommendation_id` UNIQUE | One decision per tip. |
| `bets.bet_intent_id` UNIQUE and `bets(account_id, platform_reference)` UNIQUE | One placed bet per intent, and a bookmaker reference can only be recorded once per account. |
| `settlements.bet_id` UNIQUE | A bet is settled once. |
| `bet_closing_lines.bet_id` UNIQUE | One closing line record per bet; writing it again returns the existing row. |
| `bet_status_events(bet_intent_id, seq)` UNIQUE | No gaps or duplicates in the state history. |

The ACCEPT BET flow stores the intent as `SUBMISSION_PENDING` in one transaction **before** calling the adapter, and stores the adapter's answer in a second transaction. A crash can therefore never hide a bet. An unclear answer becomes `SUBMISSION_UNKNOWN`, which blocks any new submission for that tip until it is reconciled.

## Local and AWS databases

- Local and tests: a real PostgreSQL 16 started from the `pixeltable-pgserver` pip package, data in `backend/.data/postgres`, no Docker and no admin rights (ADR 0014). `python backend/scripts/dev_db.py start|stop|reset|url`. `STAGE=local` starts it automatically unless `DATABASE_URL` is set.
- AWS: Aurora Serverless v2 PostgreSQL, IAM authentication (`DB_HOST DB_NAME DB_USER DB_REGION`), SSL required. The same migrations apply to both, run by `betai.db.migrate.migrate()`.
- After changing `models.py`: `STAGE=local alembic -c backend/alembic.ini revision --autogenerate -m "what changed"`, review the file, and add raw SQL for anything Alembic cannot express (triggers).
- Time zone rules: see "Global rules". Python code must pass timezone-aware datetimes; naive ones are rejected by review, and `timestamptz` returns aware datetimes.
