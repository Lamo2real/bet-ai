import { describe, expect, it } from 'vitest';
import { META_FIXTURE } from '../../../test/metaFixture';
import { POSITION_NAME, STRATEGY_NAME, isBigRoleChange, roleChangeText } from './labels';

const KEYS = META_FIXTURE.positions.map((p) => p.key);

describe('roleChangeText', () => {
  it('has a name for every position the API lists', () => {
    expect(KEYS.length).toBeGreaterThanOrEqual(16);
    for (const k of KEYS) expect(POSITION_NAME[k], k).toBeTruthy();
  });

  it('says nothing when the position is the same', () => {
    for (const k of KEYS) expect(roleChangeText(k, k)).toBeNull();
  });

  it('names the real position for every pair, never a wrong "striker"', () => {
    for (const from of KEYS) {
      for (const to of KEYS) {
        if (from === to) continue;
        const text = roleChangeText(from, to)!;
        expect(text, `${from} to ${to}`).toMatch(/ playing as /);
        const target = text.split(' playing as ')[1]!;
        const group = META_FIXTURE.positions.find((p) => p.key === to)!.group;
        if (group === 'FWD') expect(target, `${from} to ${to}`).toBe(POSITION_NAME[to].toLowerCase());
        else expect(target.length, `${from} to ${to}`).toBeGreaterThan(0);
        if (to !== 'ST') expect(target, `${from} to ${to}`).not.toBe('striker');
      }
    }
  });

  it('left-back playing left winger is a defender playing as a left winger', () => {
    expect(roleChangeText('LB', 'LW')).toBe('Defender playing as left winger');
    expect(roleChangeText('CB', 'ST')).toBe('Defender playing as striker');
    expect(roleChangeText('CM', 'RW')).toBe('Midfielder playing as right winger');
    expect(roleChangeText('RB', 'CB')).toBe('Right-back playing as centre-back');
    expect(roleChangeText('ST', 'CM')).toBe('Attacker playing as midfielder');
    expect(roleChangeText('LW', 'ST')).toBe('Left winger playing as striker');
  });

  it('a big change means another part of the pitch', () => {
    expect(isBigRoleChange('LB', 'LW')).toBe(true);
    expect(isBigRoleChange('LW', 'ST')).toBe(false);
  });
});

describe('strategyName', () => {
  it('spells every registered strategy exactly as the backend registry does', () => {
    expect(META_FIXTURE.strategies.length).toBeGreaterThan(0);
    for (const s of META_FIXTURE.strategies) expect(STRATEGY_NAME[s.key], s.key).toBe(s.name);
  });
});
