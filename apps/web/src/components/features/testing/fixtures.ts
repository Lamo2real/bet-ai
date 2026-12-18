/**
 * Test fixtures. FICTIONAL clubs, players and bookmakers, always DEMO.
 * Used only by tests; never imported by the app.
 */
import type { BetView, Overview, Recommendation } from '../../../api/types';

const iso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

export function demoRecommendation(over: Partial<Recommendation> = {}): Recommendation {
  return {
    id: 'rec-demo-1',
    status: 'AWAITING_USER',
    mode: 'PAPER',
    dataSource: 'DEMO',
    createdAtUtc: iso(-10),
    expiresAtUtc: iso(30),
    fixture: {
      id: 'fx-demo-1',
      competition: 'Demo League',
      homeTeam: 'Northbridge FC',
      awayTeam: 'Eastport United',
      kickoffUtc: iso(75),
      status: 'SCHEDULED',
    },
    player: { id: 'pl-demo-1', name: 'Alex Demoson', team: 'Northbridge FC', usualPosition: 'CB' },
    matchRole: {
      position: 'ST',
      roleDescription: 'Listed up front next to the striker.',
      certainty: 'INFERRED',
      source: 'DemoFeed lineups',
      observedAtUtc: iso(-5),
    },
    tacticalChange: {
      headline: 'Centre-back moved up front because two strikers are injured.',
      evidence: [
        { kind: 'FACT', text: 'Two Northbridge strikers are out injured.', source: 'DemoFeed news', observedAtUtc: iso(-60) },
        { kind: 'INFERENCE', text: 'He trained with the attackers this week.', source: 'Edgeline model', observedAtUtc: iso(-30) },
      ],
    },
    market: {
      type: 'PLAYER_SHOTS_ON_TARGET',
      line: '0.5',
      selection: 'OVER',
      label: 'Over 0.5 shots on target',
      settlementRules: 'Counts shots on target in normal time only.',
    },
    quote: { bookmaker: 'DemoBook Alpha', odds: '5.00', capturedAtUtc: iso(-2), marketStatus: 'OPEN', dataSource: 'DEMO' },
    comparablePrices: [
      { bookmaker: 'DemoBook Beta', odds: '4.50', capturedAtUtc: iso(-3), marketStatus: 'OPEN', dataSource: 'DEMO' },
    ],
    estimatedProbability: '0.2800',
    modelProbability: '0.2800',
    marketProbability: null,
    blendedProbability: null,
    blendVersion: null,
    impliedProbability: '0.2000',
    marginAdjustedProbability: null,
    expectedValue: '0.4000',
    confidence: 91,
    confidenceFactors: [
      { key: 'LINEUP_STATUS', score: 70, weight: 0.2, note: 'Lineup expected, not official yet.' },
      { key: 'DATA_FRESHNESS', score: 95, weight: 0.1, note: 'Data is a few minutes old.' },
    ],
    proposedStake: { amount: '5.00', currency: 'EUR' },
    potentialReturn: { amount: '25.00', currency: 'EUR' },
    reasons: ['He shoots more when he plays further forward.'],
    risks: ['He may be moved back if Northbridge go ahead.'],
    strategies: [{ key: 'defender-to-attacker', version: '1.0.0' }],
    freshness: { lineupAtUtc: iso(-5), statsAtUtc: iso(-120), oddsCheckedAtUtc: iso(-2) },
    modelVersion: 'demo-model-0.1',
    ...over,
  };
}

export function demoBet(over: Partial<BetView> = {}): BetView {
  return {
    id: 'bet-demo-1',
    recommendationId: 'rec-demo-1',
    idempotencyKey: '7d0f7a49-0d5c-4a5e-9f43-3d6a1b9d2c11',
    mode: 'PAPER',
    state: 'BOOKMAKER_ACCEPTED',
    bookmaker: 'DemoBook Alpha',
    requestedOdds: '5.00',
    acceptedOdds: '5.00',
    stake: { amount: '5.00', currency: 'EUR' },
    potentialReturn: { amount: '25.00', currency: 'EUR' },
    platformReference: 'PAPER-0001',
    result: null,
    payout: null,
    stateReason: null,
    createdAtUtc: iso(-1),
    updatedAtUtc: iso(-1),
    history: [
      { from: null, to: 'ACCEPTED_BY_USER', atUtc: iso(-1), reason: null },
      { from: 'ACCEPTED_BY_USER', to: 'BOOKMAKER_ACCEPTED', atUtc: iso(-1), reason: 'Paper bet recorded.' },
    ],
    openingOdds: null,
    closingOdds: null,
    clv: null,
    fairClv: null,
    marginAtClose: null,
    closingLineStatus: 'PENDING',
    ...over,
  };
}

export function demoOverview(over: Partial<Overview> = {}): Overview {
  return {
    mode: 'PAPER',
    dataSource: 'DEMO',
    bankroll: { amount: '1000.00', currency: 'EUR' },
    openExposure: { amount: '0.00', currency: 'EUR' },
    openBets: 0,
    settledBets: 0,
    profitLoss: { amount: '0.00', currency: 'EUR' },
    roi: null,
    awaitingRecommendations: 3,
    globalStop: false,
    feeds: [{ name: 'DemoFeed lineups', status: 'OK', lastUpdateUtc: iso(-5) }],
    ...over,
  };
}
