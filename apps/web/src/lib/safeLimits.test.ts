import { describe, expect, it } from 'vitest';
import type { Settings } from '../api/types';
import { META_FIXTURE } from '../test/metaFixture';
import { settingsWarnings } from './safeLimits';

const base: Settings = META_FIXTURE.defaultSettings;
const rules = META_FIXTURE.safeLimitRules;

function withMoney(patch: Partial<Settings['money']>): Settings {
  return { ...base, money: { ...base.money, ...patch } };
}

describe('settingsWarnings', () => {
  it('is quiet for the safe defaults', () => {
    expect(settingsWarnings(rules, base, base)).toEqual([]);
    expect(settingsWarnings(rules, base)).toEqual([]);
  });

  it('warns when a limit crosses its threshold, with the server message filled in', () => {
    const next = withMoney({ limits: { ...base.money.limits, maxStakePerBet: '100.00' } });
    expect(settingsWarnings(rules, next, base)).toEqual([
      {
        path: 'money.limits.maxStakePerBet',
        message: 'Your biggest single bet would be EUR 100.00. That is a lot. Are you sure?',
      },
    ]);
  });

  it('does not warn at the threshold itself', () => {
    const next = withMoney({ limits: { ...base.money.limits, maxStakePerBet: '50.00' } });
    expect(settingsWarnings(rules, next, base)).toEqual([]);
  });

  it('warns for lower-is-risky values', () => {
    const next: Settings = { ...base, picks: { ...base.picks, minConfidence: 30 } };
    expect(settingsWarnings(rules, next, base).map((w) => w.path)).toEqual(['picks.minConfidence']);
  });

  it('only applies a stake rule while that stake method is chosen', () => {
    const high = { ...base.money.stake, percentOfBankroll: '9.00' };
    expect(settingsWarnings(rules, withMoney({ stake: { ...high, method: 'FIXED' } }), base)).toEqual([]);
    const warned = settingsWarnings(rules, withMoney({ stake: { ...high, method: 'PERCENT_OF_BANKROLL' } }), base);
    expect(warned.map((w) => w.path)).toEqual(['money.stake.percentOfBankroll']);
  });

  it('warns when STOP BETTING is switched off, but not when it is switched on', () => {
    const stopped = withMoney({ globalStop: true });
    expect(settingsWarnings(rules, base, stopped).map((w) => w.path)).toEqual(['money.globalStop']);
    expect(settingsWarnings(rules, stopped, base)).toEqual([]);
  });

  it('does not repeat a warning for a value that was already risky', () => {
    const risky = withMoney({ limits: { ...base.money.limits, maxStakePerBet: '100.00' } });
    const riskier = withMoney({ limits: { ...base.money.limits, maxStakePerBet: '200.00' } });
    expect(settingsWarnings(rules, riskier, risky)).toEqual([]);
  });
});
