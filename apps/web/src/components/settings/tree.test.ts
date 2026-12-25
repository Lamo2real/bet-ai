import { beforeAll, describe, expect, it } from 'vitest';
import { setMeta } from '../../api/meta';
import type { BookmakerAccount, Settings } from '../../api/types';
import { META_FIXTURE } from '../../test/metaFixture';
import { getAt, hasPath, patchFor, patchForMany, setAt } from './paths';
import { allLeaves, fractionToSlider, getSettingsField, searchLeaves, sliderToFraction } from './tree';
import { branchDefaults, dangerFor } from './editor';

const DEFAULT_SETTINGS: Settings = META_FIXTURE.defaultSettings;
const S = DEFAULT_SETTINGS;

beforeAll(() => setMeta(META_FIXTURE));

/** Every leaf path in a Settings object ("money.limits.maxStakePerBet", ...). */
function leafPaths(obj: unknown, prefix = ''): string[] {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return [prefix];
  return Object.entries(obj).flatMap(([k, v]) => leafPaths(v, prefix ? `${prefix}.${k}` : k));
}

describe('settings tree structure', () => {
  it('has the four orchards in order, numbered, each with its own fruit', () => {
    expect(getSettingsField().map((o) => [o.number, o.id, o.title, o.fruit])).toEqual([
      [1, 'money', 'Money and safety', 'apple'],
      [2, 'picks', 'Picks and strategy', 'pear'],
      [3, 'alerts', 'Accounts and alerts', 'orange'],
      [4, 'appearance', 'Look and feel', 'lemon'],
    ]);
    expect(getSettingsField().map((o) => o.id)).toEqual([...META_FIXTURE.settingsSections]);
  });

  it('every orchard has trees, every tree has branches, and ids are unique', () => {
    const treeKeys = new Set<string>();
    for (const o of getSettingsField()) {
      expect(o.trees.length).toBeGreaterThan(0);
      for (const t of o.trees) {
        expect(t.branches.length).toBeGreaterThan(0);
        expect(t.description.length).toBeGreaterThan(5);
        const key = `${o.id}/${t.id}`;
        expect(treeKeys.has(key)).toBe(false);
        treeKeys.add(key);
      }
    }
    const ids = allLeaves().map((l) => l.leaf.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every leaf path exists in the default settings from GET /v1/meta', () => {
    for (const { leaf } of allLeaves()) {
      expect(hasPath(DEFAULT_SETTINGS, leaf.path), `${leaf.id} -> ${leaf.path}`).toBe(true);
    }
  });

  it('every leaf has a description and a fruit sentence for its default value, and help only when it says more', () => {
    for (const { leaf } of allLeaves()) {
      const v = getAt(DEFAULT_SETTINGS, leaf.path);
      if (leaf.help !== undefined) {
        expect(leaf.help.length, leaf.id).toBeGreaterThan(15);
      }
      expect(leaf.description.length, leaf.id).toBeGreaterThan(5);
      const fruit = leaf.fruit(v, S);
      expect(typeof fruit).toBe('string');
      expect(fruit.length, leaf.id).toBeGreaterThan(5);
      expect(leaf.summary(v, S).length, leaf.id).toBeGreaterThan(0);
      // The default value is valid.
      expect(leaf.validate?.(v, S) ?? null, leaf.id).toBeNull();
    }
  });

  it('every user-facing setting in core is reachable from some leaf', () => {
    const bound = new Set(allLeaves().map((l) => l.leaf.path));
    // Fixed values the user cannot change: alerts in the app are always on, odds are always decimal.
    // The email address and Telegram chat are for channels that are not built yet (shown locked).
    const fixed = new Set(['alerts.inApp', 'appearance.oddsFormat', 'alerts.channels.email.address', 'alerts.channels.telegram.chatId']);
    const missing = leafPaths(DEFAULT_SETTINGS).filter((p) => !fixed.has(p) && !bound.has(p));
    expect(missing).toEqual([]);
  });

  it('no text uses em dashes, en dashes or double hyphens', () => {
    const texts = allLeaves().flatMap(({ leaf }) => {
      const v = getAt(DEFAULT_SETTINGS, leaf.path);
      return [leaf.title, leaf.description, leaf.help ?? '', leaf.fruit(v, S), leaf.summary(v, S)];
    });
    const tree = getSettingsField().flatMap((o) => [o.title, o.description, ...o.trees.flatMap((t) => [t.title, t.description, ...t.branches.flatMap((b) => [b.title, b.description ?? ''])])]);
    for (const t of [...texts, ...tree]) expect(t).not.toMatch(/—|–|--/);
  });

  it('shows only the leaf for the chosen stake method', () => {
    const stakeLeaves = allLeaves().filter((l) => l.tree.id === 'stake').map((l) => l.leaf);
    const visible = (s: Settings) => stakeLeaves.filter((l) => l.visibleWhen?.(s) ?? true).map((l) => l.id);
    // New settings start with quarter Kelly. The rounding step shows for every method.
    expect(S.money.stake.method).toBe('FRACTIONAL_KELLY');
    expect(visible(S)).toEqual(['money-stake-method', 'money-stake-kellyFraction', 'money-stake-roundTo']);
    expect(visible(setAt(S, 'money.stake.method', 'FIXED'))).toEqual(['money-stake-method', 'money-stake-fixedAmount', 'money-stake-roundTo']);
    expect(visible(setAt(S, 'money.stake.method', 'PERCENT_OF_BANKROLL'))).toEqual([
      'money-stake-method',
      'money-stake-percentOfBankroll',
      'money-stake-roundTo',
    ]);
  });

  it('explains the rounding step in plain words and never rounds up', () => {
    const round = allLeaves().find((l) => l.leaf.id === 'money-stake-roundTo')!.leaf;
    expect(round.fruit(null, S)).toBe('Bets keep their cents, for example 8.47.');
    expect(round.fruit('5.00', S)).toBe('Bets are rounded down to steps of EUR 5.00. For example EUR 8.47 becomes EUR 5.00.');
    expect(round.fruit('1.00', S)).toContain('becomes EUR 8.00');
    expect(round.summary(null, S)).toBe('Off');
    expect(round.summary('10.00', S)).toBe('Steps of EUR 10.00');
    expect(round.control.type === 'segmented' && round.control.options.map((o) => o.value)).toEqual([null, '1.00', '5.00', '10.00']);
  });

  it('explains the per-bet share of the bankroll and validates it', () => {
    const cap = allLeaves().find((l) => l.leaf.id === 'money-limits-maxStakePercentOfBankroll')!.leaf;
    expect(cap.fruit('1.00', S)).toBe('One bet can use at most 1.00% of your money. For example, with EUR 500.00 that is EUR 5.00.');
    expect(cap.validate?.('0', S)).toBe('The smallest share is 0.1%.');
    expect(cap.validate?.('101', S)).toBe('A bet cannot use more than 100% of your money.');
    expect(cap.validate?.('abc', S)).toMatch(/not a number/);
    expect(cap.validate?.('2.5', S)).toBeNull();
  });

  it('fruit says the result in plain words', () => {
    const max = allLeaves().find((l) => l.leaf.id === 'money-limits-maxStakePerBet')!.leaf;
    expect(max.fruit('10.00', S)).toBe('Your biggest single bet can be EUR 10.00.');
  });
});

describe('search', () => {
  it('finds stake settings for "bet size"', () => {
    const ids = searchLeaves('bet size').map((h) => h.leaf.id);
    expect(ids).toContain('money-stake-fixedAmount');
    expect(ids).toContain('money-limits-maxStakePerBet');
  });

  it.each(['stake', 'money', 'background', 'stop', 'time zone'])('finds something for "%s"', (q) => {
    expect(searchLeaves(q).length).toBeGreaterThan(0);
  });

  it('finds the click sounds, which are kept on this device', () => {
    for (const q of ['sound', 'mute']) expect(searchLeaves(q)[0]?.leaf.id).toBe('appearance-sounds');
  });

  it('returns nothing for one letter or nonsense', () => {
    expect(searchLeaves('b')).toEqual([]);
    expect(searchLeaves('zzqqxx')).toEqual([]);
  });
});

describe('danger rules', () => {
  const leafById = (id: string) => allLeaves().find((l) => l.leaf.id === id)!.leaf;

  it('asks before raising the biggest bet above the safe level', () => {
    const leaf = leafById('money-limits-maxStakePerBet');
    expect(dangerFor(leaf, '40.00', S)).toBeNull();
    const p = dangerFor(leaf, '100.00', S);
    expect(p?.title).toBe('Allow bigger bets?');
    expect(p?.message).toContain('EUR 100.00');
  });

  it('asks before letting one bet use more than 5% of the money', () => {
    const leaf = leafById('money-limits-maxStakePercentOfBankroll');
    expect(dangerFor(leaf, '5', S)).toBeNull();
    const p = dangerFor(leaf, '6', S);
    expect(p?.title).toBe('Allow bigger bets for your money?');
    expect(p?.message).toBe('One bet could use up to 6% of your money. A few losses in a row would hurt. Are you sure?');
  });

  it('asks before turning STOP BETTING off, not before turning it on', () => {
    const leaf = leafById('money-globalStop');
    expect(dangerFor(leaf, true, S)).toBeNull();
    const stopped = setAt(S, 'money.globalStop', true);
    expect(dangerFor(leaf, false, stopped)?.confirmLabel).toBe('Yes, allow betting');
  });

  it('asks before turning off every market', () => {
    const leaf = leafById('picks-markets');
    expect(dangerFor(leaf, ['PLAYER_SHOTS'], S)).toBeNull();
    expect(dangerFor(leaf, [], S)?.title).toBe('Turn off every bet type?');
  });

  it('asks before turning off the last working strategy', () => {
    const implemented = META_FIXTURE.strategies.filter((m) => m.status === 'IMPLEMENTED').map((m) => m.key);
    expect(implemented.length).toBeGreaterThan(1);
    const leaf = leafById('picks-strategies-defender-to-attacker');
    // Another working strategy is still on: no prompt.
    expect(dangerFor(leaf, false, S)).toBeNull();
    // Every other working strategy already off: turning this one off asks first.
    const othersOff = implemented
      .filter((k) => k !== 'defender-to-attacker')
      .reduce<Settings>((acc, k) => setAt(acc, `picks.strategies.${k}`, false), S);
    expect(dangerFor(leaf, false, othersOff)?.title).toBe('Turn off every strategy?');
  });

  it('alert channels that are not built are shown locked as "coming later", with no address fields', () => {
    const ctx = { accounts: [], accountsLoaded: true, competitions: [], liveUnlocked: false };
    const channels = allLeaves().filter((l) => l.tree.id === 'channels');
    expect(channels.map((l) => l.leaf.title)).toEqual(['Email alerts', 'Push alerts', 'Telegram alerts']);
    for (const { leaf, branch } of channels) {
      expect(branch.title).toBe('Coming later');
      expect(leaf.disabledReason?.(S, ctx)).toMatch(/^Coming later\./);
    }
  });

  it('a branch with one leaf has the same name as the leaf and no description of its own', () => {
    // Ready now and Coming later group strategies or channels: they keep their group name.
    for (const { branch, leaf } of allLeaves()) {
      if (branch.leaves.length !== 1 || branch.id === 'ready' || branch.id === 'later') continue;
      expect(branch.title, branch.id).toBe(leaf.title);
      expect(branch.description, branch.id).toBeUndefined();
    }
  });

  it('designed strategies are visible but locked as "coming later"', () => {
    const designed = allLeaves().filter((l) => l.tree.id === 'strategies' && l.branch.id === 'later');
    expect(designed.length).toBeGreaterThan(0);
    for (const { leaf } of designed) expect(leaf.disabledReason?.(S, { accounts: [], accountsLoaded: true, competitions: [], liveUnlocked: false })).toMatch(/Coming later/);
  });

  it('a branch reset never touches STOP BETTING', () => {
    const stopBranch = getSettingsField()[0]!.trees.find((t) => t.id === 'stop')!.branches[0]!;
    expect(branchDefaults(stopBranch)).toEqual([]);
    const limits = getSettingsField()[0]!.trees.find((t) => t.id === 'limits')!.branches[0]!;
    expect(branchDefaults(limits)).toEqual([
      ['money.limits.maxStakePerBet', '10.00'],
      ['money.limits.maxStakePercentOfBankroll', '1.00'],
      ['money.limits.maxOpenExposure', '50.00'],
      ['money.limits.maxDailyLoss', '25.00'],
    ]);
  });
});

describe('margin removal method', () => {
  it('is a picks leaf with every core method, Shin first and the default', () => {
    const found = allLeaves().find((l) => l.leaf.path === 'picks.devigMethod');
    expect(found).toBeDefined();
    const leaf = found!.leaf;
    expect(leaf.title).toBe("How we remove the bookmaker's margin");
    expect(leaf.control.type).toBe('select');
    const options = leaf.control.type === 'select' ? leaf.control.options.map((o) => o.value) : [];
    expect(options).toEqual(['SHIN', 'PROPORTIONAL', 'POWER', 'ODDS_RATIO']);
    expect(S.picks.devigMethod).toBe('SHIN');
    expect(leaf.summary('SHIN', S)).toBe('Shin (default)');
    for (const v of options) expect(leaf.fruit(v, S)).toMatch(/margin/);
    expect(searchLeaves('devig').some((l) => l.leaf.id === 'picks-devigMethod')).toBe(true);
  });
});

describe('value gates', () => {
  const leafAt = (path: string) => {
    const found = allLeaves().find((l) => l.leaf.path === path);
    expect(found, path).toBeDefined();
    return found!.leaf;
  };
  const withPicks = (picks: Partial<Settings['picks']>): Settings => ({ ...S, picks: { ...S.picks, ...picks } });

  it('has leaves for the lead over the fair price, the odds cap and every odds band value', () => {
    for (const path of [
      'picks.minEdgeOverFair',
      'picks.maxOdds',
      'picks.oddsBands.shortUpTo',
      'picks.oddsBands.midUpTo',
      'picks.oddsBands.shortMultiplier',
      'picks.oddsBands.midMultiplier',
      'picks.oddsBands.longMultiplier',
    ]) {
      leafAt(path);
    }
    expect(S.picks.minEdgeOverFair).toBe('0.02');
    expect(S.picks.maxOdds).toBeNull();
  });

  it('the lead over the fair price is a slider in points', () => {
    const leaf = leafAt('picks.minEdgeOverFair');
    expect(leaf.summary('0.02', S)).toBe('2 points or more');
    expect(leaf.fruit('0.02', S)).toContain('32%');
    expect(leaf.fruit('0', S)).toMatch(/any amount/);
    const prompt = dangerFor(leaf, '0.005', S);
    expect(prompt?.message).toMatch(/fair price/);
  });

  it('an empty odds cap means no limit', () => {
    const leaf = leafAt('picks.maxOdds');
    expect(leaf.control.type === 'decimal' && leaf.control.optional).toBe(true);
    expect(leaf.summary(null, S)).toBe('No limit');
    expect(leaf.validate?.(null, S)).toBeNull();
    expect(leaf.validate?.('8.00', S)).toBeNull();
    expect(leaf.validate?.('1.00', S)).toMatch(/smallest/);
    expect(leaf.fruit('8.00', S)).toBe('We never suggest odds above 8.00.');
  });

  it('band edges stay in order and multipliers stay between 1 and 10', () => {
    expect(leafAt('picks.oddsBands.shortUpTo').validate?.('6.00', S)).toMatch(/below where middle odds end/);
    expect(leafAt('picks.oddsBands.midUpTo').validate?.('3.00', S)).toMatch(/above where short odds end/);
    expect(leafAt('picks.oddsBands.midUpTo').validate?.('7.00', S)).toBeNull();
    const mult = leafAt('picks.oddsBands.longMultiplier');
    expect(mult.validate?.('0.5', S)).toMatch(/smallest/);
    expect(mult.validate?.('11', S)).toMatch(/biggest/);
    expect(mult.summary('2.00', S)).toBe('2 times');
  });

  it('fruit shows the edge each band needs, with decimals only', () => {
    expect(leafAt('picks.oddsBands.longMultiplier').fruit('2.00', S)).toBe('These odds need 2 times your smallest edge: 10% or more.');
    expect(leafAt('picks.oddsBands.midUpTo').fruit('6.00', withPicks({ minExpectedValue: '0.04' }))).toBe(
      'Odds above 3.00 and up to 6.00 need 6% or more. Above 6.00 need 8% or more.',
    );
  });
});

describe('paths and decimals', () => {
  it('builds nested patches and keeps hyphenated keys', () => {
    expect(patchFor('picks.strategies.defender-to-attacker', false)).toEqual({ picks: { strategies: { 'defender-to-attacker': false } } });
    expect(patchForMany([['money.limits.maxStakePerBet', '5.00'], ['money.limits.maxBetsPerDay', 3]])).toEqual({
      money: { limits: { maxStakePerBet: '5.00', maxBetsPerDay: 3 } },
    });
    expect(patchFor('__proto__.x', 1)).toEqual({});
  });

  it('converts slider percents to decimal strings without floats', () => {
    expect(sliderToFraction(5)).toBe('0.05');
    expect(sliderToFraction(2.5)).toBe('0.025');
    expect(sliderToFraction(0)).toBe('0');
    expect(fractionToSlider('0.03')).toBe(3);
  });
});

describe('switches with nothing behind them', () => {
  const ctx = { accounts: [], accountsLoaded: true, competitions: [], liveUnlocked: false };
  const at = (id: string) => allLeaves().find((l) => l.leaf.id === id)!;

  it('the in-play strategy is coming later, locked and not counted', () => {
    const { leaf, branch } = at('picks-strategies-substitution-tactical-change');
    expect(branch.title).toBe('Coming later');
    expect(leaf.disabledReason?.(S, ctx)).toBe('Coming later. It needs live match data, which we do not have yet.');
    // Even a saved "on" does not count, and does not stop the last working one from asking first.
    const saved = setAt(S, 'picks.strategies.substitution-tactical-change', true);
    const tree = getSettingsField()[1]!.trees.find((t) => t.id === 'strategies')!;
    expect(tree.summary(saved, ctx)).toBe(tree.summary(S, ctx));
    const onlyOne = META_FIXTURE.strategies
      .filter((m) => m.key !== 'defender-to-attacker' && m.key !== 'substitution-tactical-change')
      .reduce<Settings>((acc, m) => setAt(acc, `picks.strategies.${m.key}`, false), saved);
    expect(dangerFor(at('picks-strategies-defender-to-attacker').leaf, false, onlyOne)?.title).toBe('Turn off every strategy?');
  });

  it('the currency is locked while the practice wallet uses it', () => {
    const { leaf } = at('money-currency');
    const wallet = (currency: string) => ({ ...ctx, accounts: [{ provider: 'Paper wallet', currency } as BookmakerAccount] });
    expect(leaf.disabledReason?.(S, wallet('EUR'))).toBe('Your practice money is in EUR, so you cannot change the currency.');
    // Another currency is chosen than the wallet's: changing back must stay possible.
    expect(leaf.disabledReason?.(S, wallet('SEK'))).toBeNull();
    expect(leaf.disabledReason?.(S, ctx)).toBeNull();
    expect(leaf.disabledReason?.(S, { ...ctx, accounts: [{ provider: 'Demo book', currency: 'EUR' } as BookmakerAccount] })).toBeNull();
  });

  it('alerts that nothing sends are coming later, and the rest say what is always told', () => {
    for (const key of ['marketSuspended', 'feedFailure']) {
      const { leaf, branch } = at(`alerts-triggers-${key}`);
      expect(branch.title).toBe('Coming later');
      expect(leaf.disabledReason?.(S, ctx)).toMatch(/^Coming later\./);
    }
    const { leaf, branch } = at('alerts-triggers-betResult');
    expect(leaf.disabledReason?.(S, ctx) ?? null).toBeNull();
    expect(branch.description).toContain('You are always told when a bet fails and about Stop betting.');
    const tree = getSettingsField()[2]!.trees.find((t) => t.id === 'triggers')!;
    expect(tree.summary(S, ctx)).toMatch(/of 5 events$/);
  });
});
