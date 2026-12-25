import { Bot, ListFilter, Scale, Sparkles, Target, Timer, Trophy } from 'lucide-react';
import Decimal from 'decimal.js';
import { getMeta } from '../../../api/meta';
import type { MarketType, StrategySkillMeta } from '../../../api/types';
import { aiModelName } from '../../../lib/aiModels';
import { parseDecimal } from '../../../lib/format';
import { MARKET_NAME } from '../../features/common/labels';
import { ORCHARD_TITLE, bandEdgeText, fractionToPercentText, list, plainNumber, validateDecimalRange, validateWhole } from './format';
import { leaf, type ChoiceOption, type Leaf, type Orchard } from './types';

/** Margin removal methods (core DevigMethod), plain name first. */
export const DEVIG_METHOD_LABEL: Record<string, string> = {
  SHIN: 'Shin (default)',
  PROPORTIONAL: 'Proportional (simplest)',
  POWER: 'Power',
  ODDS_RATIO: 'Odds ratio',
};

const DEVIG_METHOD_OPTIONS: ChoiceOption[] = ['SHIN', 'PROPORTIONAL', 'POWER', 'ODDS_RATIO'].map((value) => ({
  value,
  label: DEVIG_METHOD_LABEL[value] ?? value,
}));

const DEVIG_METHOD_FRUIT: Record<string, string> = {
  SHIN: 'We take more of the margin off unlikely results, where bookmakers tend to hide more of it.',
  PROPORTIONAL: 'We take the same share of the margin off every price.',
  POWER: 'We take more of the margin off unlikely results, with the power formula (often a little more than Shin).',
  ODDS_RATIO: 'We take more of the margin off unlikely results, with the odds ratio formula (often a little less than Shin).',
};

/**
 * Strategies that cannot make picks today, with why. Designed ones are not built. A built one that
 * the server leaves off in its safe defaults is an in-play idea: the engine skips it until there is
 * live match data.
 */
function lockedReasons(strategies: readonly StrategySkillMeta[]): Map<string, string> {
  const defaults = getMeta().defaultSettings.picks.strategies;
  const locked = new Map<string, string>();
  for (const m of strategies) {
    if (m.status !== 'IMPLEMENTED') locked.set(m.key, 'This idea is planned but not built yet.');
    else if (defaults[m.key] === false) locked.set(m.key, 'It needs live match data, which we do not have yet.');
  }
  return locked;
}

function buildStrategyLeaves(strategies: readonly StrategySkillMeta[], locked: ReadonlyMap<string, string>): Leaf[] {
  return strategies.map((meta) =>
  leaf<boolean>({
    id: `picks-strategies-${meta.key}`,
    path: `picks.strategies.${meta.key}`,
    title: meta.name,
    description: locked.has(meta.key) ? `Coming later. ${meta.plainDescription}` : meta.plainDescription,
    help: meta.plainDescription,
    synonyms: ['strategy', 'idea', 'skill', 'tactic', meta.key.replace(/-/g, ' ')],
    control: { type: 'switch' },
    quietFruit: true,
    disabledReason: () => (locked.has(meta.key) ? `Coming later. ${locked.get(meta.key)}` : null),
    extraDanger: (next) => {
      const anyOn = strategies.some((m) => !locked.has(m.key) && next.picks.strategies[m.key] === true);
      return anyOn
        ? null
        : {
            title: 'Turn off every strategy?',
            message: 'With no strategy switched on, the AI cannot find any picks until you turn one back on.',
            confirmLabel: 'Yes, turn it off',
          };
    },
    fruit: (v) =>
      locked.has(meta.key)
        ? `Coming later. ${locked.get(meta.key)} So it cannot make picks.`
        : v
          ? 'On: this idea can create picks for you.'
          : 'Off: this idea will not create any picks.',
    summary: (v) => (locked.has(meta.key) ? 'Coming later' : v ? 'On' : 'Off'),
  }),
  );
}

export function buildPicksOrchard(strategies: readonly StrategySkillMeta[]): Orchard {
  const locked = lockedReasons(strategies);
  const strategyLeaves = buildStrategyLeaves(strategies, locked);
  const isLocked = (l: Leaf) => locked.has(l.path.slice('picks.strategies.'.length));
  return {
  id: 'picks',
  number: 2,
  title: ORCHARD_TITLE.picks,
  description: 'Which picks you want to see: quality, prices, competitions, bet types and ideas.',
  fruit: 'pear',
  accent: 'var(--orchard-pear)',
  summary: (s) => `Confidence ${s.picks.minConfidence}+, at least ${fractionToPercentText(s.picks.minExpectedValue)} better than the bookmaker's price`,
  trees: [
    {
      id: 'quality',
      title: 'Quality filters',
      description: 'Hide picks that are not good enough.',
      icon: ListFilter,
      summary: (s) => `Confidence ${s.picks.minConfidence}+, at least ${fractionToPercentText(s.picks.minExpectedValue)} better than the bookmaker's price`,
      branches: [
        {
          id: 'quality',
          title: 'Only show good picks',
          description: 'Picks below these levels are never shown.',
          leaves: [
            leaf<number>({
              id: 'picks-minConfidence',
              path: 'picks.minConfidence',
              title: 'Lowest confidence',
              description: 'How much we must trust a pick before you see it.',
              help: 'Confidence is how much we trust our own estimate, from 1 to 100. It is NOT the chance of winning. Higher means fewer, more careful picks.',
              synonyms: ['confidence', 'trust', 'quality', 'filter', 'minimum'],
              glossary: 'confidence',
              control: { type: 'slider', min: 1, max: 100, step: 1, store: 'int', format: (n) => `${n} of 100` },
              dangerTitle: 'Show picks we barely trust?',
              dangerConfirm: 'Yes, show them',
              fruit: (v) => `You only see picks we trust at least ${v} out of 100.`,
              summary: (v) => `${v} or more`,
            }),
            leaf<string>({
              id: 'picks-minExpectedValue',
              path: 'picks.minExpectedValue',
              title: 'Smallest edge',
              description: 'How much better than the bookmaker a pick must look.',
              help: 'Edge (expected value) is what you would win on average per bet if you made the same bet many times. +5% means about 1.05 back for every 1, on average. It is an estimate.',
              synonyms: ['value', 'ev', 'expected value', 'edge', 'profit', 'quality'],
              glossary: 'expectedValue',
              control: { type: 'slider', min: 0, max: 30, step: 1, store: 'fraction', format: (n) => `+${n}%` },
              dangerTitle: 'Show picks with a tiny edge?',
              dangerConfirm: 'Yes, show them',
              fruit: (v, s) =>
                `Only picks with an estimated edge of at least +${fractionToPercentText(v)} (about ${new Decimal(1).plus(parseDecimal(v) ?? 0).toFixed(2)} back per 1 ${s.money.currency}, on average).`,
              summary: (v) => `+${fractionToPercentText(v)} or more`,
            }),
            leaf<string>({
              id: 'picks-devigMethod',
              path: 'picks.devigMethod',
              title: "How we remove the bookmaker's margin",
              description: 'The way we turn odds into a fair chance before we compare prices.',
              help: "Every bookmaker builds a fee (the margin) into its odds, so the chances add up to more than 100%. To find the fair chance we take that fee out. Bookmakers tend to hide more of their fee in unlikely results (long shots), so Shin, our default, takes more off those. Proportional takes the same share off every price. Changing this changes our fair chances a little, never the bookmaker's odds.",
              synonyms: ['margin', 'devig', 'vig', 'overround', 'fair price', 'fair odds', 'shin', 'power', 'odds ratio', 'proportional'],
              glossary: 'margin',
              control: {
                type: 'select',
                options: DEVIG_METHOD_OPTIONS,
              },
              fruit: (v) => DEVIG_METHOD_FRUIT[v] ?? `We use the ${v} method.`,
              summary: (v) => DEVIG_METHOD_LABEL[v] ?? v,
            }),
            leaf<string>({
              id: 'picks-minEdgeOverFair',
              path: 'picks.minEdgeOverFair',
              title: 'Lead over the fair price',
              description: 'How much more likely than the fair price our estimate must say.',
              help: "When we can see every result of a market, we take the bookmaker's margin out to get a fair chance. Our own estimate must be at least this many points higher, or we skip the pick. Example: fair chance 30%, ours must be at least 32% with 2 points. This only works when the whole market is known.",
              synonyms: ['edge', 'fair', 'fair price', 'margin', 'lead', 'beat the market', 'points'],
              glossary: 'margin',
              control: { type: 'slider', min: 0, max: 10, step: 0.5, store: 'fraction', format: (n) => `${n} ${n === 1 ? 'point' : 'points'}` },
              dangerTitle: 'Show picks that barely beat the fair price?',
              dangerConfirm: 'Yes, show them',
              fruit: (v) => {
                const points = parseDecimal(v)?.times(100).toString() ?? v;
                return parseDecimal(v)?.isZero()
                  ? 'Our estimate only has to be above the fair chance, by any amount.'
                  : `Our estimate must be at least ${points} ${points === '1' ? 'point' : 'points'} above the fair chance (for example 30% fair needs ${parseDecimal(v) ? new Decimal(30).plus(parseDecimal(v)!.times(100)).toString() : '30'}% or more).`;
              },
              summary: (v) => `${parseDecimal(v)?.times(100).toString() ?? v} points or more`,
            }),
          ],
        },
        {
          id: 'longOdds',
          title: 'Longer odds need a bigger edge',
          description: 'Long shots win rarely, so a small mistake costs more. We ask for more on them.',
          leaves: [
            leaf<string | null>({
              id: 'picks-maxOdds',
              path: 'picks.maxOdds',
              title: 'Longest odds',
              description: 'Never suggest bets with odds above this. Leave empty for no limit.',
              help: 'Odds of 10.00 mean the bookmaker thinks it happens about 1 time in 10. The longer the odds, the harder they are to price well.',
              synonyms: ['odds', 'long shot', 'longshot', 'cap', 'limit', 'maximum', 'max odds'],
              glossary: 'odds',
              control: { type: 'decimal', min: '1.01', max: '1000', suffix: '', decimals: 2, optional: true, placeholder: 'No limit' },
              validate: (v) => (v === null ? null : validateDecimalRange(v, '1.01', '1000', '8.00')),
              fruit: (v) => (v === null ? 'Any odds can be suggested.' : `We never suggest odds above ${v}.`),
              summary: (v) => (v === null ? 'No limit' : `Up to ${v}`),
            }),
            leaf<string>({
              id: 'picks-oddsBands-shortUpTo',
              path: 'picks.oddsBands.shortUpTo',
              title: 'Short odds go up to',
              description: 'Odds up to this are short odds.',
              help: 'Short odds are likely results. They use the first multiplier below, usually 1, so your smallest edge applies as it is.',
              synonyms: ['odds', 'band', 'short', 'favourite', 'favorite'],
              glossary: 'odds',
              control: { type: 'decimal', min: '1.01', max: '1000', suffix: '', decimals: 2 },
              validate: (v, s) => {
                const range = validateDecimalRange(v, '1.01', '1000', '3.00');
                if (range) return range;
                return parseDecimal(v)!.gte(parseDecimal(s.picks.oddsBands.midUpTo) ?? 0) ? `This must be below where middle odds end (${s.picks.oddsBands.midUpTo}).` : null;
              },
              fruit: (v, s) => `Odds up to ${v} need an edge of ${bandEdgeText(s, s.picks.oddsBands.shortMultiplier)} or more.`,
              summary: (v) => `Up to ${v}`,
            }),
            leaf<string>({
              id: 'picks-oddsBands-midUpTo',
              path: 'picks.oddsBands.midUpTo',
              title: 'Middle odds go up to',
              description: 'Odds above short odds and up to this are middle odds. Anything longer is long odds.',
              help: 'Middle odds win less often than short odds, so we ask for a bit more edge on them. Anything above this counts as long odds.',
              synonyms: ['odds', 'band', 'middle', 'long', 'long shot'],
              glossary: 'odds',
              control: { type: 'decimal', min: '1.01', max: '1000', suffix: '', decimals: 2 },
              validate: (v, s) => {
                const range = validateDecimalRange(v, '1.01', '1000', '6.00');
                if (range) return range;
                return parseDecimal(v)!.lte(parseDecimal(s.picks.oddsBands.shortUpTo) ?? 0) ? `This must be above where short odds end (${s.picks.oddsBands.shortUpTo}).` : null;
              },
              fruit: (v, s) => `Odds above ${s.picks.oddsBands.shortUpTo} and up to ${v} need ${bandEdgeText(s, s.picks.oddsBands.midMultiplier)} or more. Above ${v} need ${bandEdgeText(s, s.picks.oddsBands.longMultiplier)} or more.`,
              summary: (v) => `Up to ${v}`,
            }),
            ...(
              [
                ['shortMultiplier', 'Short odds multiplier', 'How many times your smallest edge short odds need.', '1.00'],
                ['midMultiplier', 'Middle odds multiplier', 'How many times your smallest edge middle odds need.', '1.50'],
                ['longMultiplier', 'Long odds multiplier', 'How many times your smallest edge long odds need.', '2.00'],
              ] as const
            ).map(([key, title, description, example]) =>
              leaf<string>({
                id: `picks-oddsBands-${key}`,
                path: `picks.oddsBands.${key}`,
                title,
                description,
                help: 'Your smallest edge is multiplied by this number for these odds. 1 keeps it as it is, 2 doubles it. It can only raise the bar, never lower it.',
                synonyms: ['multiplier', 'odds', 'band', 'edge', 'expected value', 'long shot'],
                glossary: 'expectedValue',
                control: { type: 'decimal', min: '1', max: '10', suffix: '×', decimals: 2 },
                validate: (v) => validateDecimalRange(v, '1', '10', example),
                fruit: (v, s) => `These odds need ${plainNumber(v)} times your smallest edge: ${bandEdgeText(s, v)} or more.`,
                summary: (v) => `${plainNumber(v)} times`,
              }),
            ),
          ],
        },
      ],
    },
    {
      id: 'prices',
      title: 'Price changes',
      description: 'What happens when odds move or a pick gets old.',
      icon: Timer,
      summary: (s) => `Odds drop up to ${fractionToPercentText(s.picks.maxOddsMovement)}, ${s.picks.maxRecommendationAgeMinutes} min`,
      branches: [
        {
          id: 'prices',
          title: 'Fresh prices only',
          description: 'Prices change fast before a match. These keep bets honest.',
          leaves: [
            leaf<string>({
              id: 'picks-maxOddsMovement',
              path: 'picks.maxOddsMovement',
              title: 'Biggest odds drop allowed',
              description: 'How much worse the price may get before we ask you again.',
              help: 'Right before your bet goes in, we check the price again. If the odds dropped more than this, we stop and show you the new price.',
              synonyms: ['odds', 'price', 'movement', 'slippage', 'drop'],
              glossary: 'odds',
              control: { type: 'slider', min: 0, max: 20, step: 0.5, store: 'fraction', format: (n) => `${n}%` },
              dangerTitle: 'Accept bigger price drops?',
              dangerConfirm: 'Yes, accept them',
              fruit: (v) =>
                parseDecimal(v)?.isZero()
                  ? 'Any drop in the odds stops the bet and asks you again.'
                  : `If the odds drop more than ${fractionToPercentText(v)} before your bet goes in, we stop and ask you again.`,
              summary: (v) => `Up to ${fractionToPercentText(v)}`,
            }),
            leaf<number>({
              id: 'picks-maxRecommendationAgeMinutes',
              path: 'picks.maxRecommendationAgeMinutes',
              title: 'Pick expires after',
              description: 'Old picks are removed because prices change.',
              help: 'After this you cannot accept the pick any more.',
              synonyms: ['age', 'expiry', 'expire', 'old', 'minutes', 'time'],
              glossary: 'recommendationExpiry',
              control: { type: 'number', min: 1, max: 1440, suffix: 'minutes' },
              validate: validateWhole(1, 1440),
              fruit: (v) => `Picks older than ${v} ${v === 1 ? 'minute' : 'minutes'} expire, because prices change.`,
              summary: (v) => `${v} min`,
            }),
          ],
        },
      ],
    },
    {
      id: 'competitions',
      title: 'Competitions',
      description: 'Which leagues and cups to look at.',
      icon: Trophy,
      summary: (s) => (s.picks.competitions.length === 0 ? 'All competitions' : `${s.picks.competitions.length} chosen`),
      branches: [
        {
          id: 'competitions',
          title: 'Competitions',
          leaves: [
            leaf<string[]>({
              id: 'picks-competitions',
              path: 'picks.competitions',
              title: 'Competitions',
              description: 'Only picks from these competitions.',
              help: 'Tap a competition to allow only that one. Tap "All competitions" to allow every one again.',
              synonyms: ['league', 'cup', 'tournament', 'competition'],
              control: { type: 'chips', source: 'competitions', emptyMeansAll: true },
              fruit: (v) => (v.length === 0 ? 'All competitions are allowed.' : `Only picks from ${list(v)}.`),
              summary: (v) => (v.length === 0 ? 'All' : `${v.length} chosen`),
            }),
          ],
        },
      ],
    },
    {
      id: 'markets',
      title: 'Markets',
      description: 'Which kinds of player bets you want.',
      icon: Target,
      summary: (s) => `${s.picks.markets.length} of ${getMeta().markets.length} bet types`,
      branches: [
        {
          id: 'markets',
          title: 'Bet types',
          leaves: [
            leaf<string[]>({
              id: 'picks-markets',
              path: 'picks.markets',
              title: 'Bet types',
              description: 'The kinds of player bets you want picks for.',
              help: 'A market is one kind of bet, like "scores a goal". If you turn them all off, you will get no picks.',
              synonyms: ['market', 'bet type', 'shots', 'goals', 'assists', 'passes', 'tackles', 'props'],
              control: { type: 'chips', source: 'markets', emptyMeansAll: false },
              extraDanger: (next) =>
                next.picks.markets.length === 0
                  ? {
                      title: 'Turn off every bet type?',
                      message: 'With no bet type chosen, you will get no picks at all until you turn one back on.',
                      confirmLabel: 'Yes, turn them all off',
                    }
                  : null,
              fruit: (v) =>
                v.length === 0
                  ? 'No bet types are on, so no picks will come.'
                  : v.length === getMeta().markets.length
                    ? 'Every bet type is on.'
                    : `Picks only for: ${list(v.map((m) => MARKET_NAME[m as MarketType] ?? m), 6)}.`,
              summary: (v) => `${v.length} of ${getMeta().markets.length}`,
            }),
          ],
        },
      ],
    },
    {
      id: 'bookmakers',
      title: 'Bookmakers',
      description: 'Which bookmakers picks may use.',
      icon: Scale,
      summary: (s) => (s.picks.bookmakers.length === 0 ? 'All bookmakers' : `${s.picks.bookmakers.length} chosen`),
      branches: [
        {
          id: 'bookmakers',
          title: 'Bookmakers',
          leaves: [
            leaf<string[]>({
              id: 'picks-bookmakers',
              path: 'picks.bookmakers',
              title: 'Bookmakers',
              description: 'Only picks priced at these bookmakers.',
              help: 'A bookmaker is the company that takes the bet. Tap one to allow only that one. "All bookmakers" allows every one.',
              synonyms: ['bookie', 'bookmaker', 'sportsbook', 'site'],
              control: { type: 'chips', source: 'bookmakers', emptyMeansAll: true },
              fruit: (v) => (v.length === 0 ? 'Every connected bookmaker is allowed.' : `Only picks priced at ${list(v)}.`),
              summary: (v) => (v.length === 0 ? 'All' : `${v.length} chosen`),
            }),
          ],
        },
      ],
    },
    {
      id: 'strategies',
      title: 'Strategies',
      description: 'The football ideas the AI uses to find picks.',
      icon: Sparkles,
      summary: (s) => {
        const on = strategies.filter((m) => !locked.has(m.key) && s.picks.strategies[m.key]).length;
        return `${on} on`;
      },
      branches: [
        {
          id: 'ready',
          title: 'Ready now',
          description: 'These ideas are built and can create picks.',
          leaves: strategyLeaves.filter((l) => !isLocked(l)),
        },
        {
          id: 'later',
          title: 'Coming later',
          description: 'Ideas for later. You can see them, but they cannot be switched on yet.',
          resettable: false,
          leaves: strategyLeaves.filter(isLocked),
        },
      ],
    },
    {
      id: 'ai',
      title: 'AI analyst',
      description: 'Which AI model writes a plain-words read of a pick when you ask for one.',
      icon: Bot,
      summary: (s) => (s.picks.aiModel ? aiModelName(s.picks.aiModel) : 'Off'),
      branches: [
        {
          id: 'model',
          title: 'AI model',
          resetLabel: 'Turn the AI analyst off',
          leaves: [
            leaf<string | null>({
              id: 'picks-aiModel',
              path: 'picks.aiModel',
              title: 'AI model',
              description: 'The model that answers when you press "Ask the AI" on a pick. You can change it any time.',
              help: 'On a pick you can ask an AI model to explain it in plain words and answer a question. The AI only sees the pick (teams, odds, our numbers and reasons), never your money or your account. It can be wrong and it is not financial advice. It never places or changes a bet. Off means nobody is asked.',
              synonyms: ['ai', 'model', 'claude', 'gpt', 'openai', 'anthropic', 'fable', 'opus', 'sonnet', 'haiku', 'astra', 'sol', 'terra', 'luna', 'analyst', 'chat'],
              control: { type: 'ai-model' },
              fruit: (v) =>
                v
                  ? `When you ask, ${aiModelName(v)} writes a short read of the pick. It cannot place bets.`
                  : 'Off: no AI model is asked about your picks.',
              summary: (v) => (v ? aiModelName(v) : 'Off'),
            }),
          ],
        },
      ],
    },
  ],
  };
}
