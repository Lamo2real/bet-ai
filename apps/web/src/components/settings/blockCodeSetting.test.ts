import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setMeta } from '../../api/meta';
import { META_FIXTURE } from '../../test/metaFixture';
import { BLOCK_CODE_SETTING, settingForBlockCode } from './blockCodeSetting';
import { findLeaf, treeHref } from './settingsTree';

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
