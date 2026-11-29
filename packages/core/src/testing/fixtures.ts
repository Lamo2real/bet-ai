/**
 * Test fixtures. All names are FICTIONAL and every record is DEMO data.
 * Excluded from the published build (see tsconfig.json).
 */
import type { BetIntent, OddsQuote, Recommendation } from '../schemas.js';
import type { StrategyInput } from '../strategies/types.js';

export const NOW = '2026-11-29T18:00:00Z';

export const demoQuote = (over: Partial<OddsQuote> = {}): OddsQuote => ({
  bookmaker: 'DemoBook Alpha',
  odds: '5.00',
  capturedAtUtc: '2026-11-29T17:58:00Z',
  marketStatus: 'OPEN',
  dataSource: 'DEMO',
  ...over,
});

export const demoRecommendation = (over: Partial<Recommendation> = {}): Recommendation => ({
  id: 'rec-demo-1',
  status: 'AWAITING_USER',
  mode: 'PAPER',
  dataSource: 'DEMO',
  createdAtUtc: '2026-11-29T17:50:00Z',
  expiresAtUtc: '2026-11-29T18:20:00Z',
  fixture: {
    id: 'fx-demo-1',
    competition: 'Demo Premier League',
    homeTeam: 'Northbridge FC',
    awayTeam: 'Eastvale Rovers',
    kickoffUtc: '2026-11-29T19:00:00Z',
    status: 'SCHEDULED',
  },
  player: { id: 'pl-demo-1', name: 'Tom Ashby', team: 'Northbridge FC', usualPosition: 'CB' },
  matchRole: {
    position: 'ST',
    roleDescription: 'Lone striker',
    certainty: 'CONFIRMED',
    source: 'DEMO lineup feed',
    observedAtUtc: '2026-11-29T17:45:00Z',
  },
  tacticalChange: { headline: 'Centre-back starts as striker', evidence: [] },
  market: {
    type: 'PLAYER_SHOTS_ON_TARGET',
    line: '0.5',
    selection: 'OVER',
    label: 'Over 0.5 shots on target',
    settlementRules: 'Player must start. Extra time not included.',
  },
  quote: demoQuote(),
  comparablePrices: [],
  estimatedProbability: '0.2800',
  impliedProbability: '0.2000',
  marginAdjustedProbability: null,
  expectedValue: '0.4000',
  confidence: 72,
  confidenceFactors: [],
  proposedStake: { amount: '5.00', currency: 'EUR' },
  potentialReturn: { amount: '25.00', currency: 'EUR' },
  reasons: [],
  risks: [],
  strategies: [{ key: 'defender-to-attacker', version: '1.0.0' }],
  freshness: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: '2026-11-28T06:00:00Z', oddsCheckedAtUtc: '2026-11-29T17:58:00Z' },
  modelVersion: 'demo-0.1.0',
  ...over,
});

export const demoIntent = (over: Partial<BetIntent> = {}): BetIntent => ({
  id: 'bi-demo-1',
  recommendationId: 'rec-demo-1',
  idempotencyKey: '7f1c2a4e-1111-4222-8333-444455556666',
  mode: 'PAPER',
  state: 'CREATED',
  bookmaker: 'DemoBook Alpha',
  requestedOdds: '5.00',
  acceptedOdds: null,
  stake: { amount: '5.00', currency: 'EUR' },
  potentialReturn: { amount: '25.00', currency: 'EUR' },
  platformReference: null,
  result: null,
  payout: null,
  stateReason: null,
  createdAtUtc: NOW,
  updatedAtUtc: NOW,
  history: [{ from: null, to: 'CREATED', atUtc: NOW, reason: null }],
  ...over,
});

export const demoStrategyInput = (over: Partial<StrategyInput> = {}): StrategyInput => ({
  fixture: demoRecommendation().fixture,
  player: { id: 'pl-demo-1', name: 'Tom Ashby', team: 'Northbridge FC', usualPosition: 'CB' },
  matchRole: {
    position: 'ST',
    roleDescription: 'Lone striker',
    certainty: 'CONFIRMED',
    source: 'DEMO lineup feed',
    observedAtUtc: '2026-11-29T17:45:00Z',
  },
  lineupStatus: 'CONFIRMED',
  history: {
    DEFENSIVE: { appearances: 60, minutes: 5200, shots: 52, shotsOnTarget: 18, goals: 6, assists: 2 },
    ATTACKING: { appearances: 4, minutes: 270, shots: 7, shotsOnTarget: 3, goals: 1, assists: 0 },
  },
  expectedMinutes: { minutes: 80, certainty: 0.8 },
  team: { name: 'Northbridge FC', attackIndex: 1 },
  opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: 1 },
  timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: '2026-11-28T06:00:00Z' },
  now: NOW,
  ...over,
});
