/**
 * Plain-language words for every code the API sends. One place, so every
 * screen says the same thing. Written for a 12-year-old.
 */
import type {
  BetIntentState,
  BetResult,
  Capability,
  CapabilityStatus,
  Certainty,
  ConfidenceFactorKey,
  ConnectionStatus,
  DevigMethod,
  EvidenceKind,
  FeedStatus,
  FixtureStatus,
  HealthStatus,
  LineupStatus,
  MarketType,
  Position,
  PositionGroup,
  RecommendationStatus,
} from '../../../api/types';
import type { StatusTone } from '../../ui/StatusChip';
import { findOrchard, findTree, treeHref, type OrchardId } from '../../settings/settingsTree';

export interface StatusInfo {
  label: string;
  tone: StatusTone;
  /** One sentence that says what this means for the user. */
  explain: string;
}

// ---------------------------------------------------------------------------
// Football
// ---------------------------------------------------------------------------

export const POSITION_NAME: Record<Position, string> = {
  GK: 'Goalkeeper',
  CB: 'Centre-back',
  LB: 'Left-back',
  RB: 'Right-back',
  LWB: 'Left wing-back',
  RWB: 'Right wing-back',
  DM: 'Defensive midfielder',
  CM: 'Central midfielder',
  AM: 'Attacking midfielder',
  LM: 'Left midfielder',
  RM: 'Right midfielder',
  LW: 'Left winger',
  RW: 'Right winger',
  SS: 'Second striker',
  CF: 'Centre-forward',
  ST: 'Striker',
};

export function positionGroup(p: Position): PositionGroup {
  if (p === 'GK') return 'GK';
  if (['CB', 'LB', 'RB', 'LWB', 'RWB'].includes(p)) return 'DEF';
  if (['DM', 'CM', 'AM', 'LM', 'RM'].includes(p)) return 'MID';
  return 'FWD';
}

const GROUP_NOUN: Record<PositionGroup, string> = {
  GK: 'Goalkeeper',
  DEF: 'Defender',
  MID: 'Midfielder',
  FWD: 'Attacker',
};

const GROUP_ROLE: Record<PositionGroup, string> = {
  GK: 'goalkeeper',
  DEF: 'defender',
  MID: 'midfielder',
  FWD: 'striker',
};

/**
 * "Defender playing as left winger". Null when the player stays in the same position.
 * Goalkeepers, defenders and midfielders are named by their part of the pitch. Attackers are named by
 * their real position, because "striker" is wrong for a winger.
 */
export function roleChangeText(usual: Position, today: Position): string | null {
  if (usual === today) return null;
  const a = positionGroup(usual);
  const b = positionGroup(today);
  const who = a === b ? POSITION_NAME[usual] : GROUP_NOUN[a];
  const as = b === 'FWD' || a === b ? POSITION_NAME[today].toLowerCase() : GROUP_ROLE[b];
  return `${who} playing as ${as}`;
}

/** Bigger change (other part of the pitch) = more interesting. */
export function isBigRoleChange(usual: Position, today: Position): boolean {
  return positionGroup(usual) !== positionGroup(today);
}

export const CERTAINTY_INFO: Record<Certainty, StatusInfo> = {
  CONFIRMED: { label: 'Confirmed', tone: 'positive', explain: 'The official team sheet says so.' },
  INFERRED: { label: 'Our guess', tone: 'warning', explain: 'We worked this out from clues. It is not official yet.' },
  UNCERTAIN: { label: 'Not sure', tone: 'negative', explain: 'The clues point both ways. Treat this with care.' },
};

export const FIXTURE_STATUS_INFO: Record<FixtureStatus, StatusInfo> = {
  SCHEDULED: { label: 'Not started', tone: 'neutral', explain: 'The match has not kicked off yet.' },
  LIVE: { label: 'Playing now', tone: 'info', explain: 'The match is being played right now.' },
  FINISHED: { label: 'Finished', tone: 'info', explain: 'The match is over.' },
  POSTPONED: { label: 'Postponed', tone: 'warning', explain: 'The match was moved to another day.' },
  CANCELLED: { label: 'Cancelled', tone: 'negative', explain: 'The match will not be played.' },
};

export const LINEUP_STATUS_INFO: Record<LineupStatus, StatusInfo> = {
  CONFIRMED: { label: 'Lineup confirmed', tone: 'positive', explain: 'The clubs have published who plays.' },
  EXPECTED: { label: 'Lineup expected', tone: 'warning', explain: 'Our best guess of who plays. Not official yet.' },
  UNKNOWN: { label: 'No lineup yet', tone: 'neutral', explain: 'Nobody knows who plays yet. Lineups usually come out about 1 hour before kick-off.' },
};

// ---------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------

export const MARKET_NAME: Record<MarketType, string> = {
  ANYTIME_GOALSCORER: 'Scores a goal',
  PLAYER_SHOTS: 'Shots',
  PLAYER_SHOTS_ON_TARGET: 'Shots on target',
  PLAYER_ASSIST: 'Gives an assist',
  PLAYER_PASSES: 'Passes',
  PLAYER_TACKLES: 'Tackles',
};

/** How the bookmaker's margin was removed (core DevigMethod), plain words first. */
export const DEVIG_METHOD_NAME: Record<DevigMethod, string> = {
  SHIN: 'Shin method',
  PROPORTIONAL: 'proportional method',
  POWER: 'power method',
  ODDS_RATIO: 'odds ratio method',
};

/**
 * Display names of the strategy skills, exactly as the backend registry spells them (GET /v1/meta
 * sends the same names; a test keeps the two in step). Used by the Picks filter and the card.
 */
export const STRATEGY_NAME: Readonly<Record<string, string>> = {
  'advanced-full-back': 'Advanced full-back',
  'defender-to-attacker': 'Defender to attacker',
  'expected-minutes-mismatch': 'Expected-minutes mismatch',
  'formation-change': 'Formation change',
  'goalkeeper-change': 'Goalkeeper change',
  'market-lag': 'Market lag',
  'odds-comparison': 'Odds comparison',
  'opponent-weakness': 'Opponent weakness',
  'penalty-responsibility': 'Penalty responsibility',
  'position-mismatch': 'Position mismatch',
  'set-piece-responsibility': 'Set-piece responsibility',
  'substitution-tactical-change': 'Substitution or tactical change',
};

/** The display name of a strategy key. A key this table does not know yet is shown as it is. */
export function strategyName(key: string): string {
  return STRATEGY_NAME[key] ?? key;
}

export const EVIDENCE_KIND: Record<EvidenceKind, { label: string; explain: string }> = {
  FACT: { label: 'Fact', explain: 'Something a source reported.' },
  INFERENCE: { label: 'Our guess', explain: 'Something we worked out. It could be wrong.' },
  STATISTIC: { label: 'Number', explain: 'A number from past matches.' },
  MARKET: { label: 'Price', explain: 'What the bookmakers are offering.' },
};

export const CONFIDENCE_FACTOR_NAME: Record<ConfidenceFactorKey, string> = {
  LINEUP_STATUS: 'Lineup is official',
  ROLE_CERTAINTY: 'Sure about the new role',
  DATA_FRESHNESS: 'Data is fresh',
  STATS_QUALITY: 'Good player stats',
  MINUTES_CERTAINTY: 'Will play enough minutes',
  SAMPLE_SIZE: 'Enough past matches',
  MODEL_CALIBRATION: 'Model was right before',
  MARKET_STABILITY: 'Price is steady',
  MODEL_AGREEMENT: 'Models agree',
  ASSUMPTION_SENSITIVITY: 'Holds up if we are a bit wrong',
};

export const RECOMMENDATION_STATUS_INFO: Record<RecommendationStatus, StatusInfo> = {
  AWAITING_USER: { label: 'Waiting for you', tone: 'neutral', explain: 'Accept it or skip it before it runs out of time.' },
  ACCEPTED: { label: 'Accepted', tone: 'positive', explain: 'You accepted this pick.' },
  REJECTED: { label: 'Skipped', tone: 'neutral', explain: 'You chose not to bet on this pick.' },
  EXPIRED: { label: 'Ran out of time', tone: 'neutral', explain: 'Time ran out before a decision.' },
  INVALIDATED: { label: 'No longer valid', tone: 'warning', explain: 'Something changed (for example the lineup), so this pick was withdrawn.' },
};

export const REJECT_REASONS = [
  { value: 'PRICE_TOO_LOW', label: 'Price too low' },
  { value: 'DO_NOT_TRUST_LINEUP', label: "Don't trust the lineup" },
  { value: 'TOO_RISKY', label: 'Too risky' },
  { value: 'ALREADY_BET', label: 'Already bet on it' },
  { value: 'OTHER', label: 'Other reason' },
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number]['value'];

/** When new picks usually show up. Said once per screen that needs it. */
export const PICKS_TIMING = 'Picks usually appear about 1 hour before kick-off, when lineups come out.';

// ---------------------------------------------------------------------------
// Bets
// ---------------------------------------------------------------------------

/**
 * The one way the app words SUBMISSION_UNKNOWN (the bookmaker's answer was unclear). WHY one constant:
 * this is the state that blocks a second bet, so the card, the accept sheet, My bets and the activity
 * log must all say the same thing, and never suggest the bet can simply be tried again.
 */
export const UNSURE_TEXT = {
  label: 'Not sure yet',
  explain: "We don't know yet if the bet went through. You can't place it again until we know.",
} as const;

export const BET_STATE_INFO: Record<BetIntentState, StatusInfo> = {
  CREATED: { label: 'Created', tone: 'neutral', explain: 'The bet was just made in the app.' },
  AWAITING_USER: { label: 'Needs your OK again', tone: 'warning', explain: 'Something changed, so we need you to accept it again.' },
  ACCEPTED_BY_USER: { label: 'Accepted', tone: 'info', explain: 'You accepted. We are about to check the price.' },
  REVALIDATING: { label: 'Checking price', tone: 'info', explain: 'We are checking the price and your limits again.' },
  SUBMISSION_PENDING: { label: 'Sending', tone: 'info', explain: 'The bet is being sent. Waiting for an answer.' },
  BOOKMAKER_ACCEPTED: { label: 'Placed', tone: 'positive', explain: 'The bet is placed. Waiting for the match to finish.' },
  BOOKMAKER_REJECTED: { label: 'Refused', tone: 'negative', explain: 'The bookmaker said no. No money was used.' },
  SUBMISSION_UNKNOWN: { label: UNSURE_TEXT.label, tone: 'warning', explain: UNSURE_TEXT.explain },
  FAILED: { label: 'Not placed', tone: 'negative', explain: 'The bet was stopped before it was placed. No money was used.' },
  SETTLED: { label: 'Finished', tone: 'info', explain: 'The match is over and the bet has a result.' },
  VOIDED: { label: 'Cancelled', tone: 'neutral', explain: 'The bet was cancelled and the stake given back.' },
};

export const BET_RESULT_INFO: Record<BetResult, StatusInfo> = {
  WON: { label: 'Won', tone: 'positive', explain: 'The bet won.' },
  LOST: { label: 'Lost', tone: 'negative', explain: 'The bet lost. The stake is gone.' },
  VOID: { label: 'Void', tone: 'neutral', explain: 'The bet did not count. The stake was given back.' },
  HALF_WON: { label: 'Half won', tone: 'positive', explain: 'Half of the bet won, half got the stake back.' },
  HALF_LOST: { label: 'Half lost', tone: 'negative', explain: 'Half of the bet lost, half got the stake back.' },
};

// ---------------------------------------------------------------------------
// Accounts and health
// ---------------------------------------------------------------------------

export const CAPABILITY_NAME: Record<Capability, { label: string; explain: string }> = {
  ODDS_FEED: { label: 'Read odds', explain: 'Can we read the prices?' },
  PLAYER_PROPS: { label: 'Player bets', explain: 'Does it offer bets on single players?' },
  BALANCE: { label: 'Read balance', explain: 'Can we see how much money is in the account?' },
  BET_HISTORY: { label: 'Read bet history', explain: 'Can we see past bets?' },
  BET_PLACEMENT: { label: 'Place bets', explain: 'Can a bet be sent to it after you click Accept?' },
  STATUS_RECONCILIATION: { label: 'Check bet status', explain: 'Can we ask if a bet went through?' },
};

// Indexed by a plain string where capability rows are built by hand (CapabilityList), so the type stays
// open; `satisfies` still makes the compiler check that every CapabilityStatus has its words.
export const CAPABILITY_STATUS_INFO: Readonly<Record<string, StatusInfo>> = {
  SUPPORTED: { label: 'Supported', tone: 'positive', explain: 'This works.' },
  NOT_SUPPORTED: { label: 'Not supported', tone: 'negative', explain: 'This bookmaker does not offer it.' },
  PARTNER_ONLY: { label: 'Partner only', tone: 'warning', explain: 'Only for approved business partners.' },
  UNVERIFIED: { label: 'Unverified', tone: 'neutral', explain: 'Not tested yet. We will not rely on it until it is.' },
  PENDING_CREDENTIALS: { label: 'Not set up yet', tone: 'info', explain: 'Not linked, so this is not available. Paper mode does not use it.' },
} satisfies Record<CapabilityStatus, StatusInfo>;

export const CONNECTION_INFO: Record<ConnectionStatus, StatusInfo> = {
  CONNECTED: { label: 'Connected', tone: 'positive', explain: 'The account is linked and working.' },
  DISCONNECTED: { label: 'Not connected', tone: 'neutral', explain: 'The account is not linked.' },
  ERROR: { label: 'Problem', tone: 'negative', explain: 'The link is broken. Check the account details.' },
  PENDING_CREDENTIALS: { label: 'Not set up yet', tone: 'info', explain: 'Not linked. Paper mode does not use it.' },
  DEMO: { label: 'Demo account', tone: 'neutral', explain: 'Demo account. Nothing to connect.' },
};

export const FEED_STATUS_INFO: Record<FeedStatus, StatusInfo> = {
  OK: { label: 'Working', tone: 'positive', explain: 'Data is arriving as it should.' },
  DEGRADED: { label: 'Slow', tone: 'warning', explain: 'Data is late or partly missing.' },
  DOWN: { label: 'Down', tone: 'negative', explain: 'No data is arriving.' },
  NOT_CONFIGURED: { label: 'Not set up', tone: 'neutral', explain: 'This data source is not connected yet.' },
};

export const HEALTH_STATUS_INFO: Record<HealthStatus, StatusInfo> = {
  OK: { label: 'All good', tone: 'positive', explain: 'Everything is working.' },
  DEGRADED: { label: 'Some problems', tone: 'warning', explain: 'Most things work, but some parts are slow or missing.' },
  DOWN: { label: 'Not working', tone: 'negative', explain: 'An important part is not working.' },
};

// ---------------------------------------------------------------------------
// Blocked bets: which setting caused it
// ---------------------------------------------------------------------------

export interface SettingLink {
  /** Path shown to the user, built from the settings tree: "Settings > Money & Safety > Limits". */
  label: string;
  /** The topic page, with a #leaf- hash so the setting is highlighted when it opens. */
  to: string;
}

interface SettingPlace {
  orchard: OrchardId;
  tree: string;
  leaf: string;
}

/**
 * The setting leaf behind each BLOCKED code (core risk and revalidation codes). Market codes (paused,
 * closed) and PROVIDER_DAILY_LOSS_CAP are not settings, so they have none. LOW_VALUE_FOR_STRATEGY has
 * none either: the bar is the strategy's own built-in minimum, which no setting changes.
 */
export const BLOCK_CODE_SETTING: Readonly<Record<string, SettingPlace>> = {
  GLOBAL_STOP: { orchard: 'money', tree: 'stop', leaf: 'money-globalStop' },
  INVALID_STAKE: { orchard: 'money', tree: 'stake', leaf: 'money-stake-method' },
  CURRENCY_MISMATCH: { orchard: 'money', tree: 'mode', leaf: 'money-currency' },
  MAX_STAKE: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxStakePerBet' },
  MAX_STAKE_BANKROLL: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxStakePercentOfBankroll' },
  MAX_EXPOSURE: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxOpenExposure' },
  DAILY_LOSS: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxDailyLoss' },
  MAX_BETS_PER_DAY: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxBetsPerDay' },
  LOW_CONFIDENCE: { orchard: 'picks', tree: 'quality', leaf: 'picks-minConfidence' },
  LOW_VALUE: { orchard: 'picks', tree: 'quality', leaf: 'picks-minExpectedValue' },
  LOW_VALUE_FOR_ODDS: { orchard: 'picks', tree: 'quality', leaf: 'picks-oddsBands-shortUpTo' },
  ODDS_TOO_LONG: { orchard: 'picks', tree: 'quality', leaf: 'picks-maxOdds' },
  SMALL_EDGE_OVER_FAIR: { orchard: 'picks', tree: 'quality', leaf: 'picks-minEdgeOverFair' },
  TOO_OLD: { orchard: 'picks', tree: 'prices', leaf: 'picks-maxRecommendationAgeMinutes' },
  BOOKMAKER_NOT_ALLOWED: { orchard: 'picks', tree: 'bookmakers', leaf: 'picks-bookmakers' },
  COMPETITION_NOT_ALLOWED: { orchard: 'picks', tree: 'competitions', leaf: 'picks-competitions' },
  MARKET_NOT_ALLOWED: { orchard: 'picks', tree: 'markets', leaf: 'picks-markets' },
};

/** Orchard and tree titles, or null while the app constants (which the settings tree needs) still load. */
function treeTitles(place: SettingPlace): { orchard: string; tree: string } | null {
  try {
    const orchard = findOrchard(place.orchard);
    const tree = findTree(place.orchard, place.tree);
    return orchard && tree ? { orchard: orchard.title, tree: tree.title } : null;
  } catch {
    return null;
  }
}

/** The setting that caused a BLOCKED code, as a link into the settings tree, or null when no setting did. */
export function settingForBlockCode(code: string): SettingLink | null {
  const place = BLOCK_CODE_SETTING[code];
  if (!place) return null;
  const titles = treeTitles(place);
  return {
    label: titles ? `Settings > ${titles.orchard} > ${titles.tree}` : 'Settings',
    to: `${treeHref(place.orchard, place.tree)}#leaf-${encodeURIComponent(place.leaf)}`,
  };
}
