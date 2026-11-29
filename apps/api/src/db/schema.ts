/**
 * PostgreSQL schema (Drizzle pg-core). Documented in docs/DATA_MODEL.md.
 *
 * Rules used everywhere:
 * - Ids are text UUID strings created by the app. Provider ids never become
 *   our ids; they live in provider_identifier_mappings.
 * - Odds and probabilities: numeric(18,8). Money: numeric(28,8) with an
 *   explicit currency column on the same row. Values come back as strings.
 * - Every timestamp is timestamptz and stored in UTC.
 * - data_source ('DEMO' | 'LIVE') on data tables, mode ('PAPER' | 'LIVE') on bet tables.
 * - odds_snapshots, model_predictions, recommendation_evidence and audit_events
 *   are immutable: a trigger (custom migration) rejects UPDATE and DELETE.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Column helpers
// ---------------------------------------------------------------------------

const id = () => text('id').primaryKey();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();
const odds = (name: string) => numeric(name, { precision: 18, scale: 8 });
const prob = (name: string) => numeric(name, { precision: 18, scale: 8 });
const money = (name: string) => numeric(name, { precision: 28, scale: 8 });
const currency = () => text('currency').notNull();
const dataSource = () => text('data_source').$type<'DEMO' | 'LIVE'>().notNull();
const mode = () => text('mode').$type<'PAPER' | 'LIVE'>().notNull();

const dataSourceCheck = (table: string, col: AnyPgColumn) => check(`${table}_data_source_chk`, sql`${col} in ('DEMO','LIVE')`);
const modeCheck = (table: string, col: AnyPgColumn) => check(`${table}_mode_chk`, sql`${col} in ('PAPER','LIVE')`);

// ---------------------------------------------------------------------------
// Users and settings
// ---------------------------------------------------------------------------

export const users = pgTable('users', {
  id: id(),
  displayName: text('display_name').notNull(),
  /** Cognito "sub" (or "local-user" in dev auth). */
  authSubject: text('auth_subject').notNull().unique(),
  email: text('email'),
  createdAt: createdAt(),
});

/** One row per user. `settings` is validated with the core Settings schema before every write. */
export const userSettings = pgTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id),
  settings: jsonb('settings').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** History of risk limit values (written when Money & Safety limits change). */
export const riskLimits = pgTable(
  'risk_limits',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    limitKey: text('limit_key').notNull(),
    value: numeric('value', { precision: 28, scale: 8 }).notNull(),
    currency: text('currency'),
    effectiveFrom: ts('effective_from').notNull().defaultNow(),
  },
  (t) => [index('risk_limits_user_key_idx').on(t.userId, t.limitKey, t.effectiveFrom)],
);

// ---------------------------------------------------------------------------
// Providers and identifiers
// ---------------------------------------------------------------------------

/** Data providers and bookmakers (DEMO ones are fictional). */
export const dataProviders = pgTable(
  'data_providers',
  {
    id: id(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    kind: text('kind').$type<'FOOTBALL_DATA' | 'ODDS_FEED' | 'BOOKMAKER' | 'PAPER'>().notNull(),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [dataSourceCheck('data_providers', t.dataSource)],
);

export const providerIdentifierMappings = pgTable(
  'provider_identifier_mappings',
  {
    id: id(),
    providerId: text('provider_id')
      .notNull()
      .references(() => dataProviders.id),
    entityType: text('entity_type').notNull(),
    internalId: text('internal_id').notNull(),
    externalId: text('external_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pim_provider_entity_external_uq').on(t.providerId, t.entityType, t.externalId),
    index('pim_internal_idx').on(t.entityType, t.internalId),
  ],
);

// ---------------------------------------------------------------------------
// Football domain
// ---------------------------------------------------------------------------

export const competitions = pgTable(
  'competitions',
  {
    id: id(),
    name: text('name').notNull(),
    country: text('country'),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [dataSourceCheck('competitions', t.dataSource)],
);

export const seasons = pgTable(
  'seasons',
  {
    id: id(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id),
    name: text('name').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    dataSource: dataSource(),
  },
  (t) => [dataSourceCheck('seasons', t.dataSource), index('seasons_competition_idx').on(t.competitionId)],
);

export const teams = pgTable(
  'teams',
  {
    id: id(),
    name: text('name').notNull(),
    shortName: text('short_name'),
    /** Attacking strength, 1.0 = league average. */
    attackIndex: numeric('attack_index', { precision: 10, scale: 4 }),
    /** Defensive leakiness, 1.0 = league average, above 1 concedes more. */
    defenceWeaknessIndex: numeric('defence_weakness_index', { precision: 10, scale: 4 }),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [dataSourceCheck('teams', t.dataSource)],
);

export const players = pgTable(
  'players',
  {
    id: id(),
    name: text('name').notNull(),
    teamId: text('team_id').references(() => teams.id),
    usualPosition: text('usual_position').notNull(),
    dateOfBirth: date('date_of_birth', { mode: 'string' }),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [dataSourceCheck('players', t.dataSource), index('players_team_idx').on(t.teamId)],
);

export const playerPositionHistory = pgTable(
  'player_position_history',
  {
    id: id(),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    position: text('position').notNull(),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }),
    source: text('source').notNull(),
    dataSource: dataSource(),
  },
  (t) => [dataSourceCheck('player_position_history', t.dataSource), index('pph_player_idx').on(t.playerId)],
);

export const fixtures = pgTable(
  'fixtures',
  {
    id: id(),
    competitionId: text('competition_id')
      .notNull()
      .references(() => competitions.id),
    seasonId: text('season_id').references(() => seasons.id),
    homeTeamId: text('home_team_id')
      .notNull()
      .references(() => teams.id),
    awayTeamId: text('away_team_id')
      .notNull()
      .references(() => teams.id),
    kickoffAt: ts('kickoff_at').notNull(),
    status: text('status').$type<'SCHEDULED' | 'LIVE' | 'FINISHED' | 'POSTPONED' | 'CANCELLED'>().notNull(),
    homeGoals: integer('home_goals'),
    awayGoals: integer('away_goals'),
    dataSource: dataSource(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    dataSourceCheck('fixtures', t.dataSource),
    check('fixtures_status_chk', sql`${t.status} in ('SCHEDULED','LIVE','FINISHED','POSTPONED','CANCELLED')`),
    index('fixtures_kickoff_idx').on(t.kickoffAt),
    index('fixtures_status_kickoff_idx').on(t.status, t.kickoffAt),
  ],
);

export const lineups = pgTable(
  'lineups',
  {
    id: id(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id),
    status: text('status').$type<'CONFIRMED' | 'EXPECTED'>().notNull(),
    formation: text('formation'),
    publishedAt: ts('published_at').notNull(),
    source: text('source').notNull(),
    dataSource: dataSource(),
  },
  (t) => [
    dataSourceCheck('lineups', t.dataSource),
    check('lineups_status_chk', sql`${t.status} in ('CONFIRMED','EXPECTED')`),
    uniqueIndex('lineups_fixture_team_status_uq').on(t.fixtureId, t.teamId, t.status),
  ],
);

export const lineupPlayers = pgTable(
  'lineup_players',
  {
    id: id(),
    lineupId: text('lineup_id')
      .notNull()
      .references(() => lineups.id),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    position: text('position').notNull(),
    roleDescription: text('role_description').notNull(),
    certainty: text('certainty').$type<'CONFIRMED' | 'INFERRED' | 'UNCERTAIN'>().notNull(),
    isStarter: boolean('is_starter').notNull(),
    expectedMinutes: integer('expected_minutes'),
    /** 0 to 1, how sure we are about the expected minutes. */
    minutesCertainty: numeric('minutes_certainty', { precision: 5, scale: 4 }),
  },
  (t) => [uniqueIndex('lineup_players_lineup_player_uq').on(t.lineupId, t.playerId)],
);

export const tacticalObservations = pgTable(
  'tactical_observations',
  {
    id: id(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id').references(() => players.id),
    teamId: text('team_id').references(() => teams.id),
    kind: text('kind').notNull(),
    description: text('description').notNull(),
    certainty: text('certainty').$type<'CONFIRMED' | 'INFERRED' | 'UNCERTAIN'>().notNull(),
    source: text('source').notNull(),
    observedAt: ts('observed_at').notNull(),
    dataSource: dataSource(),
  },
  (t) => [dataSourceCheck('tactical_observations', t.dataSource), index('tactical_obs_fixture_idx').on(t.fixtureId)],
);

export const matchEvents = pgTable(
  'match_events',
  {
    id: id(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id').references(() => players.id),
    teamId: text('team_id').references(() => teams.id),
    minute: integer('minute').notNull(),
    eventType: text('event_type').notNull(),
    detail: text('detail'),
    dataSource: dataSource(),
  },
  (t) => [dataSourceCheck('match_events', t.dataSource), index('match_events_fixture_idx').on(t.fixtureId)],
);

export const playerMatchStatistics = pgTable(
  'player_match_statistics',
  {
    id: id(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id),
    positionPlayed: text('position_played').notNull(),
    minutes: integer('minutes').notNull(),
    shots: integer('shots').notNull(),
    shotsOnTarget: integer('shots_on_target').notNull(),
    goals: integer('goals').notNull(),
    assists: integer('assists').notNull(),
    passes: integer('passes'),
    tackles: integer('tackles'),
    recordedAt: ts('recorded_at').notNull(),
    dataSource: dataSource(),
  },
  (t) => [
    dataSourceCheck('player_match_statistics', t.dataSource),
    uniqueIndex('pms_fixture_player_uq').on(t.fixtureId, t.playerId),
    index('pms_player_idx').on(t.playerId),
  ],
);

// ---------------------------------------------------------------------------
// Bookmaker accounts
// ---------------------------------------------------------------------------

export const bookmakerAccounts = pgTable(
  'bookmaker_accounts',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    providerId: text('provider_id')
      .notNull()
      .references(() => dataProviders.id),
    displayName: text('display_name').notNull(),
    connection: text('connection').$type<'CONNECTED' | 'DISCONNECTED' | 'ERROR' | 'PENDING_CREDENTIALS' | 'DEMO'>().notNull(),
    mode: mode(),
    currency: currency(),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [
    dataSourceCheck('bookmaker_accounts', t.dataSource),
    modeCheck('bookmaker_accounts', t.mode),
    uniqueIndex('bookmaker_accounts_user_provider_mode_uq').on(t.userId, t.providerId, t.mode),
  ],
);

/** What each provider can do (verified from official docs only). */
export const bookmakerCapabilities = pgTable(
  'bookmaker_capabilities',
  {
    id: id(),
    providerId: text('provider_id')
      .notNull()
      .references(() => dataProviders.id),
    capability: text('capability').notNull(),
    status: text('status').$type<'SUPPORTED' | 'NOT_SUPPORTED' | 'PARTNER_ONLY' | 'UNVERIFIED' | 'PENDING_CREDENTIALS'>().notNull(),
    notes: text('notes'),
    verifiedAt: ts('verified_at'),
  },
  (t) => [uniqueIndex('bookmaker_capabilities_provider_cap_uq').on(t.providerId, t.capability)],
);

export const accountBalanceSnapshots = pgTable(
  'account_balance_snapshots',
  {
    id: id(),
    accountId: text('account_id')
      .notNull()
      .references(() => bookmakerAccounts.id),
    balance: money('balance').notNull(),
    available: money('available').notNull(),
    openExposure: money('open_exposure').notNull(),
    currency: currency(),
    capturedAt: ts('captured_at').notNull(),
    reason: text('reason').notNull(),
    dataSource: dataSource(),
  },
  (t) => [dataSourceCheck('account_balance_snapshots', t.dataSource), index('abs_account_time_idx').on(t.accountId, t.capturedAt)],
);

// ---------------------------------------------------------------------------
// Markets and odds
// ---------------------------------------------------------------------------

/** One market at one bookmaker, e.g. "Tom Ashby over 0.5 shots on target" at DemoBook Alpha. */
export const markets = pgTable(
  'markets',
  {
    id: id(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id').references(() => players.id),
    bookmakerProviderId: text('bookmaker_provider_id')
      .notNull()
      .references(() => dataProviders.id),
    marketType: text('market_type').notNull(),
    line: numeric('line', { precision: 10, scale: 2 }),
    settlementRules: text('settlement_rules').notNull(),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [
    dataSourceCheck('markets', t.dataSource),
    index('markets_fixture_player_idx').on(t.fixtureId, t.playerId),
    unique('markets_identity_uq').on(t.fixtureId, t.playerId, t.bookmakerProviderId, t.marketType, t.line).nullsNotDistinct(),
  ],
);

export const marketSelections = pgTable(
  'market_selections',
  {
    id: id(),
    marketId: text('market_id')
      .notNull()
      .references(() => markets.id),
    selection: text('selection').$type<'YES' | 'NO' | 'OVER' | 'UNDER'>().notNull(),
    label: text('label').notNull(),
  },
  (t) => [uniqueIndex('market_selections_market_selection_uq').on(t.marketId, t.selection)],
);

/** IMMUTABLE: every price we ever saw. Never updated or deleted (trigger). */
export const oddsSnapshots = pgTable(
  'odds_snapshots',
  {
    id: id(),
    marketSelectionId: text('market_selection_id')
      .notNull()
      .references(() => marketSelections.id),
    odds: odds('odds').notNull(),
    marketStatus: text('market_status').$type<'OPEN' | 'SUSPENDED' | 'CLOSED'>().notNull(),
    capturedAt: ts('captured_at').notNull(),
    dataSource: dataSource(),
    createdAt: createdAt(),
  },
  (t) => [
    dataSourceCheck('odds_snapshots', t.dataSource),
    check('odds_snapshots_odds_chk', sql`${t.odds} > 1`),
    index('odds_snapshots_selection_time_idx').on(t.marketSelectionId, t.capturedAt),
  ],
);

// ---------------------------------------------------------------------------
// Strategies and models
// ---------------------------------------------------------------------------

export const strategyDefinitions = pgTable(
  'strategy_definitions',
  {
    key: text('key').notNull(),
    version: text('version').notNull(),
    name: text('name').notNull(),
    plainDescription: text('plain_description').notNull(),
    status: text('status').$type<'IMPLEMENTED' | 'DESIGNED'>().notNull(),
    relevantMarkets: jsonb('relevant_markets').$type<string[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.key, t.version] })],
);

/**
 * One row per evaluation: a skill that abstained, or one market estimate and
 * what the engine decided (RECOMMENDED, NO_BET, INSUFFICIENT_DATA, NO_PRICE).
 */
export const strategyRuns = pgTable(
  'strategy_runs',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    strategyKey: text('strategy_key').notNull(),
    strategyVersion: text('strategy_version').notNull(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    outcome: text('outcome').$type<'ABSTAIN' | 'RECOMMENDED' | 'NO_BET' | 'INSUFFICIENT_DATA' | 'NO_PRICE'>().notNull(),
    marketType: text('market_type'),
    line: numeric('line', { precision: 10, scale: 2 }),
    selection: text('selection'),
    reasons: jsonb('reasons').$type<string[]>().notNull(),
    features: jsonb('features').$type<{ key: string; value: string | number | boolean }[]>().notNull(),
    ranAt: ts('ran_at').notNull(),
    dataSource: dataSource(),
  },
  (t) => [
    dataSourceCheck('strategy_runs', t.dataSource),
    check('strategy_runs_outcome_chk', sql`${t.outcome} in ('ABSTAIN','RECOMMENDED','NO_BET','INSUFFICIENT_DATA','NO_PRICE')`),
    index('strategy_runs_strategy_idx').on(t.strategyKey, t.ranAt),
    index('strategy_runs_fixture_idx').on(t.fixtureId),
  ],
);

export const modelVersions = pgTable('model_versions', {
  id: id(),
  version: text('version').notNull().unique(),
  description: text('description').notNull(),
  status: text('status').$type<'EXPERIMENTAL' | 'VALIDATED' | 'RETIRED'>().notNull(),
  createdAt: createdAt(),
});

/** IMMUTABLE: every probability the model produced, at the time it produced it. */
export const modelPredictions = pgTable(
  'model_predictions',
  {
    id: id(),
    modelVersionId: text('model_version_id')
      .notNull()
      .references(() => modelVersions.id),
    strategyRunId: text('strategy_run_id').references(() => strategyRuns.id),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    marketType: text('market_type').notNull(),
    line: numeric('line', { precision: 10, scale: 2 }),
    selection: text('selection').notNull(),
    probability: prob('probability').notNull(),
    predictedAt: ts('predicted_at').notNull(),
    dataSource: dataSource(),
  },
  (t) => [
    dataSourceCheck('model_predictions', t.dataSource),
    check('model_predictions_probability_chk', sql`${t.probability} >= 0 and ${t.probability} <= 1`),
    index('model_predictions_fixture_player_idx').on(t.fixtureId, t.playerId),
  ],
);

// ---------------------------------------------------------------------------
// Recommendations and decisions
// ---------------------------------------------------------------------------

export const recommendations = pgTable(
  'recommendations',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** Stored status. EXPIRED is derived at read time from expires_at. */
    status: text('status').$type<'AWAITING_USER' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'INVALIDATED'>().notNull(),
    mode: mode(),
    dataSource: dataSource(),
    fixtureId: text('fixture_id')
      .notNull()
      .references(() => fixtures.id),
    playerId: text('player_id')
      .notNull()
      .references(() => players.id),
    marketSelectionId: text('market_selection_id')
      .notNull()
      .references(() => marketSelections.id),
    /** The exact price the recommendation was built on. */
    oddsSnapshotId: text('odds_snapshot_id')
      .notNull()
      .references(() => oddsSnapshots.id),
    modelPredictionId: text('model_prediction_id')
      .notNull()
      .references(() => modelPredictions.id),
    strategyRunId: text('strategy_run_id')
      .notNull()
      .references(() => strategyRuns.id),
    modelVersion: text('model_version').notNull(),
    /** Snapshot of the match role used (MatchRole). */
    matchRole: jsonb('match_role').notNull(),
    tacticalHeadline: text('tactical_headline').notNull(),
    /** Snapshot of other bookmakers' prices at creation (OddsQuote[]). */
    comparablePrices: jsonb('comparable_prices').notNull(),
    estimatedProbability: prob('estimated_probability').notNull(),
    impliedProbability: prob('implied_probability').notNull(),
    marginAdjustedProbability: prob('margin_adjusted_probability'),
    expectedValue: numeric('expected_value', { precision: 18, scale: 8 }).notNull(),
    confidence: integer('confidence').notNull(),
    confidenceFactors: jsonb('confidence_factors').notNull(),
    proposedStake: money('proposed_stake').notNull(),
    potentialReturn: money('potential_return').notNull(),
    currency: currency(),
    reasons: jsonb('reasons').$type<string[]>().notNull(),
    risks: jsonb('risks').$type<string[]>().notNull(),
    strategies: jsonb('strategies').$type<{ key: string; version: string }[]>().notNull(),
    lineupAt: ts('lineup_at'),
    statsAt: ts('stats_at'),
    oddsCheckedAt: ts('odds_checked_at').notNull(),
    createdAt: ts('created_at').notNull(),
    expiresAt: ts('expires_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    dataSourceCheck('recommendations', t.dataSource),
    modeCheck('recommendations', t.mode),
    check('recommendations_status_chk', sql`${t.status} in ('AWAITING_USER','ACCEPTED','REJECTED','EXPIRED','INVALIDATED')`),
    check('recommendations_confidence_chk', sql`${t.confidence} between 1 and 100`),
    index('recommendations_user_status_idx').on(t.userId, t.status, t.createdAt),
    index('recommendations_fixture_idx').on(t.fixtureId),
  ],
);

/** IMMUTABLE: the evidence shown with a recommendation. */
export const recommendationEvidence = pgTable(
  'recommendation_evidence',
  {
    id: id(),
    recommendationId: text('recommendation_id')
      .notNull()
      .references(() => recommendations.id),
    position: integer('position').notNull(),
    kind: text('kind').$type<'FACT' | 'INFERENCE' | 'STATISTIC' | 'MARKET'>().notNull(),
    text: text('text').notNull(),
    source: text('source').notNull(),
    observedAt: ts('observed_at').notNull(),
  },
  (t) => [uniqueIndex('recommendation_evidence_rec_pos_uq').on(t.recommendationId, t.position)],
);

/** The user's decision. At most one per recommendation (UNIQUE). */
export const recommendationDecisions = pgTable(
  'recommendation_decisions',
  {
    id: id(),
    recommendationId: text('recommendation_id')
      .notNull()
      .unique('recommendation_decisions_recommendation_uq')
      .references(() => recommendations.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    decision: text('decision').$type<'ACCEPT' | 'REJECT'>().notNull(),
    reason: text('reason'),
    note: text('note'),
    seenOdds: odds('seen_odds'),
    decidedAt: ts('decided_at').notNull(),
  },
  (t) => [check('recommendation_decisions_decision_chk', sql`${t.decision} in ('ACCEPT','REJECT')`)],
);

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export const betIntents = pgTable(
  'bet_intents',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    recommendationId: text('recommendation_id')
      .notNull()
      .references(() => recommendations.id),
    /** Client-generated UUID. UNIQUE: the same key can never create a second intent. */
    idempotencyKey: text('idempotency_key').notNull().unique('bet_intents_idempotency_key_uq'),
    mode: mode(),
    state: text('state').notNull(),
    bookmakerProviderId: text('bookmaker_provider_id')
      .notNull()
      .references(() => dataProviders.id),
    accountId: text('account_id')
      .notNull()
      .references(() => bookmakerAccounts.id),
    requestedOdds: odds('requested_odds').notNull(),
    acceptedOdds: odds('accepted_odds'),
    stake: money('stake').notNull(),
    potentialReturn: money('potential_return').notNull(),
    currency: currency(),
    platformReference: text('platform_reference'),
    stateReason: text('state_reason'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    modeCheck('bet_intents', t.mode),
    check(
      'bet_intents_state_chk',
      sql`${t.state} in ('CREATED','AWAITING_USER','ACCEPTED_BY_USER','REVALIDATING','SUBMISSION_PENDING','BOOKMAKER_ACCEPTED','BOOKMAKER_REJECTED','SUBMISSION_UNKNOWN','FAILED','SETTLED','VOIDED')`,
    ),
    // At most one live (not failed or rejected) intent per recommendation: no duplicate bets.
    uniqueIndex('bet_intents_one_active_per_recommendation_uq')
      .on(t.recommendationId)
      .where(sql`state NOT IN ('FAILED','BOOKMAKER_REJECTED')`),
    index('bet_intents_user_state_idx').on(t.userId, t.state, t.createdAt),
  ],
);

/** A bet the bookmaker (or the paper adapter) confirmed. One per intent. */
export const bets = pgTable(
  'bets',
  {
    id: id(),
    betIntentId: text('bet_intent_id')
      .notNull()
      .unique('bets_bet_intent_uq')
      .references(() => betIntents.id),
    accountId: text('account_id')
      .notNull()
      .references(() => bookmakerAccounts.id),
    mode: mode(),
    platformReference: text('platform_reference').notNull(),
    acceptedOdds: odds('accepted_odds').notNull(),
    stake: money('stake').notNull(),
    potentialReturn: money('potential_return').notNull(),
    currency: currency(),
    status: text('status').$type<'OPEN' | 'SETTLED' | 'VOIDED'>().notNull(),
    placedAt: ts('placed_at').notNull(),
    rawResponse: jsonb('raw_response'),
  },
  (t) => [modeCheck('bets', t.mode), uniqueIndex('bets_account_reference_uq').on(t.accountId, t.platformReference)],
);

/** Every state change of a bet intent (append-only by convention). */
export const betStatusEvents = pgTable(
  'bet_status_events',
  {
    id: id(),
    betIntentId: text('bet_intent_id')
      .notNull()
      .references(() => betIntents.id),
    seq: integer('seq').notNull(),
    fromState: text('from_state'),
    toState: text('to_state').notNull(),
    reason: text('reason'),
    actor: text('actor').notNull(),
    at: ts('at').notNull(),
  },
  (t) => [uniqueIndex('bet_status_events_intent_seq_uq').on(t.betIntentId, t.seq)],
);

export const settlements = pgTable(
  'settlements',
  {
    id: id(),
    betId: text('bet_id')
      .notNull()
      .unique('settlements_bet_uq')
      .references(() => bets.id),
    result: text('result').$type<'WON' | 'LOST' | 'VOID' | 'HALF_WON' | 'HALF_LOST'>().notNull(),
    payout: money('payout').notNull(),
    profit: money('profit').notNull(),
    currency: currency(),
    source: text('source').notNull(),
    settledAt: ts('settled_at').notNull(),
  },
  (t) => [index('settlements_settled_at_idx').on(t.settledAt)],
);

// ---------------------------------------------------------------------------
// Notifications and audit
// ---------------------------------------------------------------------------

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    link: text('link'),
    createdAt: ts('created_at').notNull(),
    readAt: ts('read_at'),
  },
  (t) => [index('notifications_user_created_idx').on(t.userId, t.createdAt)],
);

/** APPEND-ONLY: who did what, when. UPDATE and DELETE are rejected by a trigger. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    userId: text('user_id').references(() => users.id),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    detail: text('detail').notNull(),
    data: jsonb('data'),
    at: ts('at').notNull(),
  },
  (t) => [index('audit_events_at_idx').on(t.at), index('audit_events_entity_idx').on(t.entityType, t.entityId)],
);
