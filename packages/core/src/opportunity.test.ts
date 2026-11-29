import { describe, expect, it } from 'vitest';
import { type OpportunityInput, evaluateOpportunity } from './opportunity.js';
import { type ConfidenceResult } from './confidence.js';
import { defaultSettings, mergeSettings } from './settings.js';
import { demoQuote } from './testing/fixtures.js';

const conf = (score: number, weakKey = false): ConfidenceResult => ({
  insufficient: false,
  score,
  factors: weakKey ? [{ key: 'MODEL_CALIBRATION', score: 40, weight: 0.1, note: 'Not tested yet.' }] : [],
});

const input = (over: Partial<OpportunityInput> = {}): OpportunityInput => ({
  estimate: { market: 'PLAYER_SHOTS_ON_TARGET', line: '0.5', selection: 'OVER', probability: '0.28' },
  quote: demoQuote(),
  comparableQuotes: [],
  confidence: conf(80),
  settings: defaultSettings(),
  ...over,
});

describe('evaluateOpportunity', () => {
  it('recommends the brief example', () => {
    const r = evaluateOpportunity(input());
    expect(r.kind).toBe('RECOMMEND');
    if (r.kind !== 'RECOMMEND') return;
    expect(r.impliedProbability).toBe('0.2000');
    expect(r.expectedValue).toBe('0.4000');
    expect(r.marginAdjustedProbability).toBeNull();
    expect(r.reasons[0]).toContain('28 in 100');
    expect(r.risks[0]).toContain('DEMO');
  });

  it('computes margin-adjusted probability only with a complete market', () => {
    const r = evaluateOpportunity(input({ completeMarketOdds: { odds: ['5.00', '1.18'], selectionIndex: 0 } }));
    expect(r.kind).toBe('RECOMMEND');
    if (r.kind === 'RECOMMEND') expect(r.marginAdjustedProbability).toBe('0.1909');
  });

  it('NO_BET when EV is below the minimum, even with a role change and high confidence', () => {
    const r = evaluateOpportunity(input({ estimate: { market: 'PLAYER_SHOTS_ON_TARGET', line: '0.5', selection: 'OVER', probability: '0.205' }, confidence: conf(99) }));
    expect(r.kind).toBe('NO_BET');
    if (r.kind === 'NO_BET') expect(r.reasons[0]).toContain('not good enough');
  });

  it('NO_BET when confidence is below the minimum', () => {
    expect(evaluateOpportunity(input({ confidence: conf(55) })).kind).toBe('NO_BET');
  });

  it('INSUFFICIENT_DATA when confidence gates fail or the estimate is invalid', () => {
    const gated = evaluateOpportunity(input({ confidence: { insufficient: true, reasons: ['There is no price for this bet right now.'] } }));
    expect(gated).toEqual({ kind: 'INSUFFICIENT_DATA', reasons: ['There is no price for this bet right now.'] });
    const bad = evaluateOpportunity(input({ estimate: { market: 'PLAYER_SHOTS', line: '0.5', selection: 'OVER', probability: '1.5' } }));
    expect(bad.kind).toBe('INSUFFICIENT_DATA');
  });

  it('NO_BET when the market is suspended or switched off', () => {
    expect(evaluateOpportunity(input({ quote: demoQuote({ marketStatus: 'SUSPENDED' }) })).kind).toBe('NO_BET');
    const s = mergeSettings(defaultSettings(), { picks: { markets: ['ANYTIME_GOALSCORER'] } });
    expect(evaluateOpportunity(input({ settings: s })).kind).toBe('NO_BET');
  });

  it('flags a better price elsewhere and weak confidence factors as risks', () => {
    const r = evaluateOpportunity(
      input({ comparableQuotes: [demoQuote({ bookmaker: 'DemoBook Beta', odds: '5.40' })], confidence: conf(80, true) }),
    );
    if (r.kind !== 'RECOMMEND') throw new Error('expected RECOMMEND');
    expect(r.risks.some((x) => x.includes('DemoBook Beta'))).toBe(true);
    expect(r.risks.some((x) => x.startsWith('Weak point'))).toBe(true);
  });
});
