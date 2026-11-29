import { describe, expect, it } from 'vitest';
import { ATTACKING_ROLE_PRIORS, DTA_THRESHOLDS, defenderToAttacker, defenderToAttackerTriggers } from './defenderToAttacker.js';
import { poissonAtLeast, poissonPmf, overLineThreshold } from './poisson.js';
import { STRATEGY_REGISTRY, defaultStrategyToggles, getStrategySkill } from './registry.js';
import { Evidence, MarketType, Probability, Selection } from '../schemas.js';
import { demoStrategyInput } from '../testing/fixtures.js';
import { D } from '../decimal.js';

const run = (over: Parameters<typeof demoStrategyInput>[0] = {}) => defenderToAttacker.evaluate(demoStrategyInput(over));

describe('poisson helpers', () => {
  it('known values', () => {
    expect(poissonPmf('1', 0).toDecimalPlaces(6).toString()).toBe('0.367879');
    expect(poissonAtLeast('1', 1).toDecimalPlaces(6).toString()).toBe('0.632121');
    expect(poissonAtLeast('2', 2).toDecimalPlaces(6).toString()).toBe('0.593994');
    expect(poissonAtLeast('0', 1).toString()).toBe('0');
    expect(poissonAtLeast('3', 0).toString()).toBe('1');
    expect(overLineThreshold('0.5')).toBe(1);
    expect(overLineThreshold('2.5')).toBe(3);
  });
});

describe('defender-to-attacker v1.0.0', () => {
  it('triggers for a centre-back starting as striker and outputs valid estimates', () => {
    const r = run();
    expect(r.kind).toBe('SIGNAL');
    if (r.kind !== 'SIGNAL') return;
    expect(r.signals[0]?.key).toBe('defender-to-attacker');
    expect(r.estimates.map((e) => `${e.market}:${e.line}`)).toEqual([
      'PLAYER_SHOTS:0.5',
      'PLAYER_SHOTS:1.5',
      'PLAYER_SHOTS:2.5',
      'PLAYER_SHOTS_ON_TARGET:0.5',
      'PLAYER_SHOTS_ON_TARGET:1.5',
      'ANYTIME_GOALSCORER:null',
      'PLAYER_ASSIST:null',
    ]);
    for (const e of r.estimates) {
      expect(() => Probability.parse(e.probability)).not.toThrow();
      expect(() => MarketType.parse(e.market)).not.toThrow();
      expect(() => Selection.parse(e.selection)).not.toThrow();
      expect(e.probability).toMatch(/^\d\.\d{4}$/);
    }
    for (const ev of r.evidence) expect(() => Evidence.parse(ev)).not.toThrow();
    const keys = r.features.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('probabilities are ordered sensibly', () => {
    const r = run();
    if (r.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    const p = (m: string, line: string | null) => new D(r.estimates.find((e) => e.market === m && e.line === line)!.probability);
    expect(p('PLAYER_SHOTS', '0.5').gt(p('PLAYER_SHOTS', '1.5'))).toBe(true);
    expect(p('PLAYER_SHOTS', '1.5').gt(p('PLAYER_SHOTS', '2.5'))).toBe(true);
    expect(p('PLAYER_SHOTS', '0.5').gte(p('PLAYER_SHOTS_ON_TARGET', '0.5'))).toBe(true);
    expect(p('PLAYER_SHOTS_ON_TARGET', '0.5').gt(p('ANYTIME_GOALSCORER', null))).toBe(true);
  });

  it('matches the documented formula for shots over 0.5', () => {
    const r = run();
    if (r.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    // attacking minutes 270, weight 270 / 1170; history 7 shots in 270 min = 2.3333 per 90
    const w = new D(270).div(1170);
    const prior = new D(ATTACKING_ROLE_PRIORS.ST.shots).mul(DTA_THRESHOLDS.defenderVolumeAdjustment);
    const rate = w.mul(new D(7).div(270).mul(90)).plus(new D(1).minus(w).mul(prior));
    const lambda = rate.mul(80).div(90);
    const expected = new D(1).minus(D.exp(lambda.neg())).toDecimalPlaces(4).toFixed(4);
    expect(r.estimates[0]?.probability).toBe(expected);
  });

  it('more expected minutes means higher probabilities', () => {
    const a = run({ expectedMinutes: { minutes: 45, certainty: 0.8 } });
    const b = run({ expectedMinutes: { minutes: 90, certainty: 0.8 } });
    if (a.kind !== 'SIGNAL' || b.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    expect(new D(b.estimates[0]!.probability).gt(a.estimates[0]!.probability)).toBe(true);
  });

  it('confirmed lineup and role: position stated as FACT, tactics as INFERENCE', () => {
    const r = run();
    if (r.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    const facts = r.evidence.filter((e) => e.kind === 'FACT');
    const inferences = r.evidence.filter((e) => e.kind === 'INFERENCE');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.text).toContain('official lineup lists');
    expect(facts[0]?.source).toBe('DEMO lineup feed');
    expect(inferences.some((e) => e.text.includes('not a confirmed fact'))).toBe(true);
  });

  it('confirmed lineup but inferred role: only the selection is a FACT, the position is INFERENCE', () => {
    const base = demoStrategyInput();
    const r = run({ matchRole: { ...base.matchRole, certainty: 'INFERRED' } });
    if (r.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    const facts = r.evidence.filter((e) => e.kind === 'FACT');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.text).toContain('is in the official starting lineup');
    expect(facts[0]?.text).not.toContain('striker');
    expect(r.evidence.some((e) => e.kind === 'INFERENCE' && e.text.includes('shape of the lineup'))).toBe(true);
  });

  it('expected lineup: no FACT about the lineup at all', () => {
    const base = demoStrategyInput();
    const r = run({ lineupStatus: 'EXPECTED', matchRole: { ...base.matchRole, certainty: 'INFERRED' } });
    if (r.kind !== 'SIGNAL') throw new Error('expected SIGNAL');
    expect(r.evidence.filter((e) => e.kind === 'FACT')).toHaveLength(0);
    expect(r.evidence.some((e) => e.kind === 'INFERENCE' && e.text.includes('not official yet'))).toBe(true);
  });

  it('does not trigger for a defender staying in defence or a natural striker', () => {
    const base = demoStrategyInput();
    expect(run({ matchRole: { ...base.matchRole, position: 'CB' } }).kind).toBe('ABSTAIN');
    expect(run({ player: { ...base.player, usualPosition: 'ST' } }).kind).toBe('ABSTAIN');
    expect(run({ matchRole: { ...base.matchRole, position: 'CM' } }).kind).toBe('ABSTAIN');
    expect(defenderToAttackerTriggers(demoStrategyInput({ player: { ...base.player, usualPosition: 'RWB' }, matchRole: { ...base.matchRole, position: 'RW' } }))).toBe(true);
  });

  it('abstains on stale lineup', () => {
    const r = run({ now: '2026-11-29T20:00:00Z' });
    expect(r.kind).toBe('ABSTAIN');
    if (r.kind === 'ABSTAIN') expect(r.reasons.join(' ')).toContain('lineup information is too old');
  });

  it('abstains on stale or missing stats', () => {
    expect(run({ timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: '2026-11-01T00:00:00Z' } }).kind).toBe('ABSTAIN');
    expect(run({ timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: null } }).kind).toBe('ABSTAIN');
  });

  it('abstains when minutes are too uncertain or too few', () => {
    expect(run({ expectedMinutes: { minutes: 80, certainty: 0.3 } }).kind).toBe('ABSTAIN');
    expect(run({ expectedMinutes: { minutes: 20, certainty: 0.9 } }).kind).toBe('ABSTAIN');
  });

  it('abstains when the role is UNCERTAIN and the lineup is not confirmed', () => {
    const base = demoStrategyInput();
    expect(run({ lineupStatus: 'EXPECTED', matchRole: { ...base.matchRole, certainty: 'UNCERTAIN' } }).kind).toBe('ABSTAIN');
    expect(run({ lineupStatus: 'UNKNOWN', matchRole: { ...base.matchRole, certainty: 'INFERRED' } }).kind).toBe('ABSTAIN');
  });

  it('abstains on insufficient history', () => {
    const r = run({ history: { DEFENSIVE: { appearances: 3, minutes: 270, shots: 2, shotsOnTarget: 1, goals: 0, assists: 0 } } });
    expect(r.kind).toBe('ABSTAIN');
    if (r.kind === 'ABSTAIN') expect(r.reasons.join(' ')).toContain('Not enough past playing time');
  });

  it('abstains when data is dated after the decision time (no leakage)', () => {
    const r = run({ timestamps: { lineupAtUtc: '2026-11-29T18:30:00Z', statsAtUtc: '2026-11-28T06:00:00Z' } });
    expect(r.kind).toBe('ABSTAIN');
  });

  it('works without any attacking history (prior only)', () => {
    const r = run({ history: { DEFENSIVE: { appearances: 60, minutes: 5200, shots: 52, shotsOnTarget: 18, goals: 6, assists: 2 } } });
    expect(r.kind).toBe('SIGNAL');
    if (r.kind === 'SIGNAL') expect(r.features.find((f) => f.key === 'model.history_weight')?.value).toBe('0.0000');
  });
});

describe('strategy registry', () => {
  it('lists all 11 skills from the brief, only defender-to-attacker implemented', () => {
    expect(STRATEGY_REGISTRY).toHaveLength(11);
    expect(new Set(STRATEGY_REGISTRY.map((s) => s.key)).size).toBe(11);
    expect(STRATEGY_REGISTRY.filter((s) => s.status === 'IMPLEMENTED').map((s) => s.key)).toEqual(['defender-to-attacker']);
    expect(getStrategySkill('defender-to-attacker')).toBe(defenderToAttacker);
    expect(getStrategySkill('market-lag')).toBeUndefined();
    expect(defaultStrategyToggles()['defender-to-attacker']).toBe(true);
    for (const s of STRATEGY_REGISTRY) {
      expect(s.plainDescription.length).toBeGreaterThan(10);
      expect(s.plainDescription).not.toMatch(/[–—]|--/);
      expect(s.relevantMarkets.length).toBeGreaterThan(0);
    }
  });
});
