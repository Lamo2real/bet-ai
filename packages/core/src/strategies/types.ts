/**
 * Strategy skill contract. Skills are pure: they read a StrategyInput and
 * return a StrategyResult. They never perform I/O and never place bets.
 */
import type { Evidence, FixtureSummary, MarketType, MatchRole, PlayerSummary, Selection } from '../schemas.js';
import type { LineupStatus } from '../confidence.js';

/** Role groups used to split a player's history. */
export type RoleGroup = 'GOALKEEPER' | 'DEFENSIVE' | 'MIDFIELD' | 'ATTACKING';

/** Totals for the matches a player played in one role group. Per-90 rates are derived. */
export interface RoleHistory {
  appearances: number;
  minutes: number;
  shots: number;
  shotsOnTarget: number;
  goals: number;
  assists: number;
}

export interface StrategyInput {
  fixture: FixtureSummary;
  player: PlayerSummary;
  /** Role in this match (position, certainty, source, time observed). */
  matchRole: MatchRole;
  /** Is the player's place in the lineup official, expected, or unknown? */
  lineupStatus: LineupStatus;
  /** Player history split by role group (totals, not rates). Missing group = no history there. */
  history: Partial<Record<RoleGroup, RoleHistory>>;
  /** Expected minutes and how sure we are, certainty 0 to 1. */
  expectedMinutes: { minutes: number; certainty: number };
  team: {
    name: string;
    /** Team attacking strength, 1.0 = league average. null if unknown. */
    attackIndex: number | null;
  };
  opponent: {
    name: string;
    /** How leaky the opponent's defence is, 1.0 = league average, above 1 = concedes more. null if unknown. */
    defenceWeaknessIndex: number | null;
  };
  timestamps: {
    lineupAtUtc: string | null;
    statsAtUtc: string | null;
  };
  /** "Now" for freshness checks, ISO UTC. Passed in so skills stay pure. */
  now: string;
}

export interface StrategySignal {
  key: string;
  headline: string;
}

export interface StrategyFeature {
  /** Stable key. When combining skills, each feature key is counted once. */
  key: string;
  value: string | number | boolean;
}

export interface MarketEstimate {
  market: MarketType;
  line: string | null;
  selection: Selection;
  /** Estimated probability, decimal string with 4 dp. */
  probability: string;
}

export type StrategyResult =
  | { kind: 'ABSTAIN'; reasons: string[] }
  | {
      kind: 'SIGNAL';
      signals: StrategySignal[];
      evidence: Evidence[];
      features: StrategyFeature[];
      estimates: MarketEstimate[];
    };

export interface StrategySkill {
  key: string;
  version: string;
  name: string;
  /** Technical description. */
  description: string;
  /** One or two sentences a 12-year-old understands. */
  plainDescription: string;
  relevantMarkets: MarketType[];
  evaluate(input: StrategyInput): StrategyResult;
}

export type StrategyStatus = 'IMPLEMENTED' | 'DESIGNED';

export interface StrategySkillMeta {
  key: string;
  name: string;
  plainDescription: string;
  status: StrategyStatus;
  version: string;
  relevantMarkets: MarketType[];
}

