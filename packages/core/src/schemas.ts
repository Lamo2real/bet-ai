/**
 * Shared domain contract for bet-ai.
 *
 * Every value that crosses the API boundary is defined here with zod so the
 * API validates it and the web app gets the same TypeScript types.
 *
 * Conventions:
 * - Money, odds and probabilities travel as decimal STRINGS ("10.00", "5.00",
 *   "0.2800") and are computed with decimal.js. Never use JS floats for money.
 * - Timestamps are ISO-8601 UTC strings. The UI renders them in the user's
 *   configured time zone (default Europe/Stockholm).
 * - `dataSource` says where a record came from. DEMO data must always be shown
 *   with a visible DEMO badge and must never be presented as a real quote.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Positive decimal string with up to 8 fractional digits, e.g. "10.00". */
export const DecimalString = z
  .string()
  .regex(/^-?\d+(\.\d{1,8})?$/, 'Must be a decimal number written as text, e.g. "10.00"');
export type DecimalString = z.infer<typeof DecimalString>;

/** Decimal odds strictly greater than 1.0, e.g. "5.00". */
export const DecimalOdds = DecimalString.refine((v) => Number(v) > 1, 'Decimal odds must be greater than 1.00');

/** Probability between 0 and 1 inclusive, e.g. "0.2800". */
export const Probability = DecimalString.refine((v) => Number(v) >= 0 && Number(v) <= 1, 'Probability must be between 0 and 1');

export const IsoUtc = z.string().datetime({ offset: true });

export const CurrencyCode = z
  .string()
  .regex(/^[A-Z0-9]{3,6}$/, 'Currency codes are 3 to 6 capital letters or digits, e.g. EUR, USDT');

export const Money = z.object({
  amount: DecimalString,
  currency: CurrencyCode,
});
export type Money = z.infer<typeof Money>;

export const DataSource = z.enum(['DEMO', 'LIVE']);
export type DataSource = z.infer<typeof DataSource>;

/** PAPER = simulated bet, never sent to a bookmaker. LIVE = real money. */
export const ExecutionMode = z.enum(['PAPER', 'LIVE']);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

// ---------------------------------------------------------------------------
// Football domain
// ---------------------------------------------------------------------------

export const PositionGroup = z.enum(['GK', 'DEF', 'MID', 'FWD']);
export type PositionGroup = z.infer<typeof PositionGroup>;

/** Fine-grained positions. Providers vary; map provider values onto these. */
export const Position = z.enum([
  'GK',
  'CB', 'LB', 'RB', 'LWB', 'RWB',
  'DM', 'CM', 'AM', 'LM', 'RM',
  'LW', 'RW', 'SS', 'CF', 'ST',
]);
export type Position = z.infer<typeof Position>;

/** How sure we are about a lineup or role fact. */
export const Certainty = z.enum(['CONFIRMED', 'INFERRED', 'UNCERTAIN']);
export type Certainty = z.infer<typeof Certainty>;

export const FixtureSummary = z.object({
  id: z.string(),
  competition: z.string(),
  homeTeam: z.string(),
  awayTeam: z.string(),
  kickoffUtc: IsoUtc,
  status: z.enum(['SCHEDULED', 'LIVE', 'FINISHED', 'POSTPONED', 'CANCELLED']),
});
export type FixtureSummary = z.infer<typeof FixtureSummary>;

export const PlayerSummary = z.object({
  id: z.string(),
  name: z.string(),
  team: z.string(),
  usualPosition: Position,
});
export type PlayerSummary = z.infer<typeof PlayerSummary>;

export const MatchRole = z.object({
  position: Position,
  roleDescription: z.string(),
  certainty: Certainty,
  source: z.string(),
  observedAtUtc: IsoUtc,
});
export type MatchRole = z.infer<typeof MatchRole>;

// ---------------------------------------------------------------------------
// Markets and odds
// ---------------------------------------------------------------------------

export const MarketType = z.enum([
  'ANYTIME_GOALSCORER',
  'PLAYER_SHOTS',
  'PLAYER_SHOTS_ON_TARGET',
  'PLAYER_ASSIST',
  'PLAYER_PASSES',
  'PLAYER_TACKLES',
]);
export type MarketType = z.infer<typeof MarketType>;

export const Selection = z.enum(['YES', 'NO', 'OVER', 'UNDER']);
export type Selection = z.infer<typeof Selection>;

export const MarketSpec = z.object({
  type: MarketType,
  /** Line for over/under markets ("0.5", "1.5"); null for yes/no markets. */
  line: DecimalString.nullable(),
  selection: Selection,
  /** Human readable, e.g. "Over 0.5 shots on target". */
  label: z.string(),
  settlementRules: z.string(),
});
export type MarketSpec = z.infer<typeof MarketSpec>;

export const OddsQuote = z.object({
  bookmaker: z.string(),
  odds: DecimalOdds,
  capturedAtUtc: IsoUtc,
  marketStatus: z.enum(['OPEN', 'SUSPENDED', 'CLOSED']),
  dataSource: DataSource,
});
export type OddsQuote = z.infer<typeof OddsQuote>;

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

export const RecommendationStatus = z.enum([
  'AWAITING_USER',
  'ACCEPTED',
  'REJECTED',
  'EXPIRED',
  'INVALIDATED',
]);
export type RecommendationStatus = z.infer<typeof RecommendationStatus>;

export const ConfidenceFactorKey = z.enum([
  'LINEUP_STATUS',
  'ROLE_CERTAINTY',
  'DATA_FRESHNESS',
  'STATS_QUALITY',
  'MINUTES_CERTAINTY',
  'SAMPLE_SIZE',
  'MODEL_CALIBRATION',
  'MARKET_STABILITY',
  'MODEL_AGREEMENT',
  'ASSUMPTION_SENSITIVITY',
]);
export type ConfidenceFactorKey = z.infer<typeof ConfidenceFactorKey>;

export const ConfidenceFactor = z.object({
  key: ConfidenceFactorKey,
  /** 0 to 100 for this factor. */
  score: z.number().int().min(0).max(100),
  /** Weight in the overall score, 0 to 1; weights sum to 1. */
  weight: z.number().min(0).max(1),
  note: z.string(),
});
export type ConfidenceFactor = z.infer<typeof ConfidenceFactor>;

export const StrategyRef = z.object({
  key: z.string(),
  version: z.string(),
});

export const Evidence = z.object({
  kind: z.enum(['FACT', 'INFERENCE', 'STATISTIC', 'MARKET']),
  text: z.string(),
  source: z.string(),
  observedAtUtc: IsoUtc,
});
export type Evidence = z.infer<typeof Evidence>;

export const Recommendation = z.object({
  id: z.string(),
  status: RecommendationStatus,
  mode: ExecutionMode,
  dataSource: DataSource,
  createdAtUtc: IsoUtc,
  expiresAtUtc: IsoUtc,
  fixture: FixtureSummary,
  player: PlayerSummary,
  matchRole: MatchRole,
  tacticalChange: z.object({
    headline: z.string(),
    evidence: z.array(Evidence),
  }),
  market: MarketSpec,
  quote: OddsQuote,
  comparablePrices: z.array(OddsQuote),
  estimatedProbability: Probability,
  impliedProbability: Probability,
  /** Only when the complete comparable market is available. */
  marginAdjustedProbability: Probability.nullable(),
  /** Expected net return per unit staked, e.g. "0.4000" = +40%. */
  expectedValue: DecimalString,
  confidence: z.number().int().min(1).max(100),
  confidenceFactors: z.array(ConfidenceFactor),
  proposedStake: Money,
  potentialReturn: Money,
  reasons: z.array(z.string()),
  risks: z.array(z.string()),
  strategies: z.array(StrategyRef),
  freshness: z.object({
    lineupAtUtc: IsoUtc.nullable(),
    statsAtUtc: IsoUtc.nullable(),
    oddsCheckedAtUtc: IsoUtc,
  }),
  modelVersion: z.string(),
});
export type Recommendation = z.infer<typeof Recommendation>;

export const RecommendationFilter = z.object({
  status: RecommendationStatus.optional(),
  competition: z.string().optional(),
  bookmaker: z.string().optional(),
  strategy: z.string().optional(),
  market: MarketType.optional(),
  minConfidence: z.coerce.number().int().min(1).max(100).optional(),
});
export type RecommendationFilter = z.infer<typeof RecommendationFilter>;

// ---------------------------------------------------------------------------
// Decisions and bet intents
// ---------------------------------------------------------------------------

export const AcceptRecommendationRequest = z.object({
  /** Client-generated UUID. Re-sending the same key never creates a second bet. */
  idempotencyKey: z.string().uuid(),
  /** Odds the user saw when clicking ACCEPT BET. */
  seenOdds: DecimalOdds,
  /** Stake the user saw. Final stake is recalculated server-side under limits. */
  seenStake: Money,
});
export type AcceptRecommendationRequest = z.infer<typeof AcceptRecommendationRequest>;

export const RejectRecommendationRequest = z.object({
  reason: z
    .enum(['PRICE_TOO_LOW', 'DO_NOT_TRUST_LINEUP', 'TOO_RISKY', 'ALREADY_BET', 'OTHER'])
    .optional(),
  note: z.string().max(500).optional(),
});
export type RejectRecommendationRequest = z.infer<typeof RejectRecommendationRequest>;

/** Explicit execution state machine from the project brief (section 12). */
export const BetIntentState = z.enum([
  'CREATED',
  'AWAITING_USER',
  'ACCEPTED_BY_USER',
  'REVALIDATING',
  'SUBMISSION_PENDING',
  'BOOKMAKER_ACCEPTED',
  'BOOKMAKER_REJECTED',
  'SUBMISSION_UNKNOWN',
  'FAILED',
  'SETTLED',
  'VOIDED',
]);
export type BetIntentState = z.infer<typeof BetIntentState>;

export const BetResult = z.enum(['WON', 'LOST', 'VOID', 'HALF_WON', 'HALF_LOST']);
export type BetResult = z.infer<typeof BetResult>;

export const BetIntent = z.object({
  id: z.string(),
  recommendationId: z.string(),
  idempotencyKey: z.string(),
  mode: ExecutionMode,
  state: BetIntentState,
  bookmaker: z.string(),
  requestedOdds: DecimalOdds,
  acceptedOdds: DecimalOdds.nullable(),
  stake: Money,
  potentialReturn: Money,
  platformReference: z.string().nullable(),
  result: BetResult.nullable(),
  payout: Money.nullable(),
  /** Short plain-language reason for the current state (e.g. why it needs re-approval). */
  stateReason: z.string().nullable(),
  createdAtUtc: IsoUtc,
  updatedAtUtc: IsoUtc,
  history: z.array(
    z.object({
      from: BetIntentState.nullable(),
      to: BetIntentState,
      atUtc: IsoUtc,
      reason: z.string().nullable(),
    }),
  ),
});
export type BetIntent = z.infer<typeof BetIntent>;

/** Result of ACCEPT BET. `NEEDS_REAPPROVAL` = terms moved; nothing was submitted. */
export const AcceptOutcome = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('SUBMITTED'), betIntent: BetIntent }),
  z.object({
    outcome: z.literal('NEEDS_REAPPROVAL'),
    reason: z.string(),
    newOdds: DecimalOdds.nullable(),
    newStake: Money.nullable(),
  }),
  z.object({ outcome: z.literal('BLOCKED'), reason: z.string(), code: z.string() }),
]);
export type AcceptOutcome = z.infer<typeof AcceptOutcome>;

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export const Capability = z.enum([
  'ODDS_FEED',
  'PLAYER_PROPS',
  'BALANCE',
  'BET_HISTORY',
  'BET_PLACEMENT',
  'STATUS_RECONCILIATION',
]);
export type Capability = z.infer<typeof Capability>;

export const CapabilityStatus = z.enum(['SUPPORTED', 'NOT_SUPPORTED', 'PARTNER_ONLY', 'UNVERIFIED', 'PENDING_CREDENTIALS']);

export const BookmakerAccount = z.object({
  id: z.string(),
  provider: z.string(),
  displayName: z.string(),
  connection: z.enum(['CONNECTED', 'DISCONNECTED', 'ERROR', 'PENDING_CREDENTIALS', 'DEMO']),
  currency: CurrencyCode,
  balance: Money.nullable(),
  availableBalance: Money.nullable(),
  openExposure: Money.nullable(),
  balanceAtUtc: IsoUtc.nullable(),
  capabilities: z.array(z.object({ capability: Capability, status: CapabilityStatus })),
  dataSource: DataSource,
});
export type BookmakerAccount = z.infer<typeof BookmakerAccount>;

// ---------------------------------------------------------------------------
// Overview, performance, health, notifications
// ---------------------------------------------------------------------------

export const Overview = z.object({
  mode: ExecutionMode,
  dataSource: DataSource,
  bankroll: Money,
  openExposure: Money,
  openBets: z.number().int(),
  settledBets: z.number().int(),
  profitLoss: Money,
  /** ROI on settled stakes as a decimal string, e.g. "0.0520" = +5.2%. */
  roi: DecimalString.nullable(),
  awaitingRecommendations: z.number().int(),
  globalStop: z.boolean(),
  feeds: z.array(z.object({ name: z.string(), status: z.enum(['OK', 'DEGRADED', 'DOWN', 'NOT_CONFIGURED']), lastUpdateUtc: IsoUtc.nullable() })),
});
export type Overview = z.infer<typeof Overview>;

export const StrategyPerformance = z.object({
  strategyKey: z.string(),
  strategyName: z.string(),
  recommendations: z.number().int(),
  accepted: z.number().int(),
  settled: z.number().int(),
  wins: z.number().int(),
  roi: DecimalString.nullable(),
  brierScore: DecimalString.nullable(),
  avgClosingLineValue: DecimalString.nullable(),
  /** Below this sample size the UI shows "too early to tell". */
  sampleSizeWarning: z.boolean(),
});
export type StrategyPerformance = z.infer<typeof StrategyPerformance>;

export const Notification = z.object({
  id: z.string(),
  kind: z.enum([
    'NEW_RECOMMENDATION',
    'LINEUP_CHANGE',
    'ODDS_MOVED',
    'MARKET_SUSPENDED',
    'BET_ACCEPTED',
    'BET_REJECTED',
    'BET_FAILED',
    'FEED_FAILURE',
    'RISK_LIMIT',
  ]),
  title: z.string(),
  body: z.string(),
  createdAtUtc: IsoUtc,
  read: z.boolean(),
  link: z.string().nullable(),
});
export type Notification = z.infer<typeof Notification>;

export const HealthReport = z.object({
  status: z.enum(['OK', 'DEGRADED', 'DOWN']),
  version: z.string(),
  modelVersion: z.string(),
  database: z.enum(['OK', 'DOWN']),
  feeds: Overview.shape.feeds,
  integrations: z.array(z.object({ provider: z.string(), capabilities: BookmakerAccount.shape.capabilities })),
  recentAuditEvents: z.array(z.object({ atUtc: IsoUtc, actor: z.string(), action: z.string(), detail: z.string() })),
});
export type HealthReport = z.infer<typeof HealthReport>;

// ---------------------------------------------------------------------------
// Settings (organised as orchards → trees → branches → leaves in the UI)
// ---------------------------------------------------------------------------

export const StakeMethod = z.enum(['FIXED', 'PERCENT_OF_BANKROLL', 'FRACTIONAL_KELLY']);

export const BackgroundPreset = z.enum(['STRIPES', 'CITY', 'SILK', 'EMBER', 'CODE', 'CUSTOM']);
export type BackgroundPreset = z.infer<typeof BackgroundPreset>;

export const Settings = z.object({
  /** Orchard 1: Money & Safety */
  money: z.object({
    mode: ExecutionMode,
    currency: CurrencyCode,
    stake: z.object({
      method: StakeMethod,
      fixedAmount: DecimalString,
      percentOfBankroll: DecimalString,
      kellyFraction: DecimalString,
    }),
    limits: z.object({
      maxStakePerBet: DecimalString,
      maxOpenExposure: DecimalString,
      maxDailyLoss: DecimalString,
      maxBetsPerDay: z.number().int().min(0).max(100),
    }),
    globalStop: z.boolean(),
  }),
  /** Orchard 2: Picks & Strategy */
  picks: z.object({
    minConfidence: z.number().int().min(1).max(100),
    /** Minimum expected value as a decimal fraction, "0.05" = +5%. */
    minExpectedValue: DecimalString,
    /** Max relative odds drop accepted at revalidation, "0.03" = 3%. */
    maxOddsMovement: DecimalString,
    maxRecommendationAgeMinutes: z.number().int().min(1).max(1440),
    competitions: z.array(z.string()),
    markets: z.array(MarketType),
    bookmakers: z.array(z.string()),
    strategies: z.record(z.string(), z.boolean()),
  }),
  /** Orchard 3: Accounts & Alerts (account connections live on their own endpoint) */
  alerts: z.object({
    inApp: z.literal(true),
    minConfidenceToNotify: z.number().int().min(1).max(100),
    channels: z.object({
      email: z.object({ enabled: z.boolean(), address: z.string().email().nullable() }),
      push: z.object({ enabled: z.boolean() }),
      telegram: z.object({ enabled: z.boolean(), chatId: z.string().nullable() }),
    }),
    triggers: z.object({
      newRecommendation: z.boolean(),
      lineupChange: z.boolean(),
      oddsMoved: z.boolean(),
      marketSuspended: z.boolean(),
      betResult: z.boolean(),
      feedFailure: z.boolean(),
      riskLimit: z.boolean(),
    }),
  }),
  /** Orchard 4: Look & Feel */
  appearance: z.object({
    background: BackgroundPreset,
    /** 0 to 80: how much to darken the background behind the app. */
    backgroundDim: z.number().int().min(0).max(80),
    glass: z.enum(['FULL', 'LITE', 'OFF']),
    timeZone: z.string(),
    textScale: z.union([z.literal(100), z.literal(115), z.literal(130)]),
    motion: z.enum(['SYSTEM', 'REDUCED', 'FULL']),
    oddsFormat: z.literal('DECIMAL'),
  }),
});
export type Settings = z.infer<typeof Settings>;

/** Partial update; deep-merged server-side and re-validated as a whole. */
export const SettingsPatch = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** All API errors use this shape. `message` is written for a non-expert. */
export const ApiError = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;
