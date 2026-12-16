import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setMeta } from '../../../api/meta';
import { META_FIXTURE } from '../../../test/metaFixture';
import { findLeaf, treeHref } from '../../settings/settingsTree';
import { BLOCK_CODE_SETTING, POSITION_NAME, STRATEGY_NAME, isBigRoleChange, roleChangeText, settingForBlockCode } from './labels';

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

describe('settingForBlockCode', () => {
  beforeAll(() => setMeta(META_FIXTURE));
  afterAll(() => setMeta(null));

  it('links every code to a real setting, named and routed by the settings tree', () => {
    for (const [code, place] of Object.entries(BLOCK_CODE_SETTING)) {
      const loc = findLeaf(place.leaf);
      expect(loc, `${code}: no leaf ${place.leaf}`).toBeDefined();
      expect(loc!.orchard.id, code).toBe(place.orchard);
      expect(loc!.tree.id, code).toBe(place.tree);
      const link = settingForBlockCode(code)!;
      expect(link.to, code).toBe(`${treeHref(place.orchard, place.tree)}#leaf-${place.leaf}`);
      expect(link.label, code).toBe(`Settings > ${loc!.orchard.title} > ${loc!.tree.title}`);
    }
  });

  it('sends each gate to the page that holds its setting', () => {
    expect(settingForBlockCode('GLOBAL_STOP')).toEqual({
      label: 'Settings > Money & Safety > Emergency stop',
      to: '/settings/money/stop#leaf-money-globalStop',
    });
    expect(settingForBlockCode('TOO_OLD')?.to).toBe('/settings/picks/prices#leaf-picks-maxRecommendationAgeMinutes');
    expect(settingForBlockCode('BOOKMAKER_NOT_ALLOWED')?.to).toBe('/settings/picks/bookmakers#leaf-picks-bookmakers');
    for (const code of ['LOW_VALUE', 'LOW_VALUE_FOR_ODDS', 'ODDS_TOO_LONG', 'SMALL_EDGE_OVER_FAIR']) {
      expect(settingForBlockCode(code)?.to, code).toMatch(/^\/settings\/picks\/quality#leaf-/);
    }
  });

  it('gives no settings link for a strategy floor or a market state, which no setting changes', () => {
    expect(settingForBlockCode('LOW_VALUE_FOR_STRATEGY')).toBeNull();
    expect(settingForBlockCode('MARKET_SUSPENDED')).toBeNull();
  });

  it('still links, with a plain label, before the app constants have loaded', () => {
    setMeta(null);
    expect(settingForBlockCode('MAX_STAKE')).toEqual({ label: 'Settings', to: '/settings/money/limits#leaf-money-limits-maxStakePerBet' });
    setMeta(META_FIXTURE);
  });
});

describe('strategyName', () => {
  it('spells every registered strategy exactly as the backend registry does', () => {
    expect(META_FIXTURE.strategies.length).toBeGreaterThan(0);
    for (const s of META_FIXTURE.strategies) expect(STRATEGY_NAME[s.key], s.key).toBe(s.name);
  });
});
