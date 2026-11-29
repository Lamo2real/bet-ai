import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SAFE_LIMIT_WARNINGS, defaultSettings, mergeSettings, resetSection, settingsWarnings } from './settings.js';
import { MarketType, Settings } from './schemas.js';
import { STRATEGY_REGISTRY } from './strategies/registry.js';

describe('settings', () => {
  it('defaults are valid and safe', () => {
    const s = Settings.parse(DEFAULT_SETTINGS);
    expect(s.money.mode).toBe('PAPER');
    expect(s.money.currency).toBe('EUR');
    expect(s.money.stake).toMatchObject({ method: 'FIXED', fixedAmount: '5.00' });
    expect(s.money.limits).toEqual({ maxStakePerBet: '10.00', maxOpenExposure: '50.00', maxDailyLoss: '25.00', maxBetsPerDay: 5 });
    expect(s.money.globalStop).toBe(false);
    expect(s.picks).toMatchObject({ minConfidence: 60, minExpectedValue: '0.05', maxOddsMovement: '0.03', maxRecommendationAgeMinutes: 30 });
    expect(s.picks.markets).toEqual([...MarketType.options]);
    expect(s.alerts.inApp).toBe(true);
    expect(s.appearance).toEqual({
      background: 'STRIPES',
      backgroundDim: 30,
      glass: 'FULL',
      timeZone: 'Europe/Stockholm',
      textScale: 100,
      motion: 'SYSTEM',
      oddsFormat: 'DECIMAL',
    });
    expect(Object.keys(s.picks.strategies)).toHaveLength(STRATEGY_REGISTRY.length);
    expect(s.picks.strategies['defender-to-attacker']).toBe(true);
    expect(s.picks.strategies['market-lag']).toBe(false);
    expect(settingsWarnings(s)).toEqual([]);
  });

  it('DEFAULT_SETTINGS is frozen', () => {
    expect(Object.isFrozen(DEFAULT_SETTINGS.money.limits)).toBe(true);
  });

  it('mergeSettings deep merges and validates', () => {
    const s = mergeSettings(defaultSettings(), { money: { limits: { maxStakePerBet: '20.00' } }, appearance: { glass: 'LITE' } });
    expect(s.money.limits.maxStakePerBet).toBe('20.00');
    expect(s.money.limits.maxDailyLoss).toBe('25.00');
    expect(s.appearance.glass).toBe('LITE');
  });

  it('mergeSettings replaces arrays instead of merging them', () => {
    const s = mergeSettings(defaultSettings(), { picks: { markets: ['PLAYER_SHOTS'] } });
    expect(s.picks.markets).toEqual(['PLAYER_SHOTS']);
  });

  it('mergeSettings rejects invalid results and does not change the input', () => {
    const current = defaultSettings();
    expect(() => mergeSettings(current, { picks: { minConfidence: 500 } })).toThrow();
    expect(() => mergeSettings(current, { money: { mode: 'YOLO' } })).toThrow();
    expect(current.picks.minConfidence).toBe(60);
  });

  it('mergeSettings ignores prototype pollution keys', () => {
    const s = mergeSettings(defaultSettings(), JSON.parse('{"__proto__": {"polluted": true}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Settings.parse(s)).toBeTruthy();
  });

  it('resetSection restores one section only', () => {
    const changed = mergeSettings(defaultSettings(), { picks: { minConfidence: 90 }, appearance: { glass: 'OFF' } });
    const r = resetSection(changed, 'picks');
    expect(r.picks.minConfidence).toBe(60);
    expect(r.appearance.glass).toBe('OFF');
  });

  it('resetting money never turns STOP BETTING off', () => {
    const stopped = mergeSettings(defaultSettings(), { money: { globalStop: true, limits: { maxStakePerBet: '99.00' } } });
    const r = resetSection(stopped, 'money');
    expect(r.money.globalStop).toBe(true);
    expect(r.money.limits.maxStakePerBet).toBe('10.00');
  });

  it('warns on risky changes', () => {
    const current = defaultSettings();
    const next = mergeSettings(current, { money: { limits: { maxStakePerBet: '75.00' }, mode: 'LIVE' } });
    const paths = settingsWarnings(next, current).map((w) => w.path);
    expect(paths).toContain('money.limits.maxStakePerBet');
    expect(paths).toContain('money.mode');
    expect(settingsWarnings(mergeSettings(current, { money: { limits: { maxStakePerBet: '50.00' } } }), current)).toEqual([]);
  });

  it('warns when STOP BETTING is switched off', () => {
    const stopped = mergeSettings(defaultSettings(), { money: { globalStop: true } });
    const resumed = mergeSettings(stopped, { money: { globalStop: false } });
    expect(settingsWarnings(resumed, stopped).map((w) => w.path)).toEqual(['money.globalStop']);
  });

  it('every warning has a path and a plain message without dashes', () => {
    const risky = mergeSettings(defaultSettings(), {
      money: { mode: 'LIVE', limits: { maxStakePerBet: '60', maxOpenExposure: '300', maxDailyLoss: '200', maxBetsPerDay: 30 } },
    });
    for (const w of SAFE_LIMIT_WARNINGS) expect(w.message(risky)).not.toMatch(/[–—]|--/);
  });
});
