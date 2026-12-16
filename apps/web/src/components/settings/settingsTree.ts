/**
 * The Settings FIELD, described as data.
 *
 *   Field  ->  4 Orchards (categories, each with a number, fruit and colour)
 *          ->  Trees     (topics, one screen each: /settings/:orchardId/:treeId)
 *          ->  Branches  (groups inside a topic, one glass section each)
 *          ->  Leaves    (one setting each, bound to a path in core Settings)
 *          ->  Fruit     (a live, plain sentence saying what the value means)
 *
 * Everything the Settings screens show comes from this file. Help text is
 * written for a 12-year-old. Danger rules come from core SAFE_LIMIT_WARNINGS
 * (see dangerFor in editor.tsx) plus the `extraDanger` rules defined here.
 */
import {
  Bell,
  Bot,
  BellRing,
  Clock,
  Coins,
  FlaskConical,
  Globe,
  Image,
  Layers,
  Link2,
  ListFilter,
  OctagonX,
  Scale,
  ShieldCheck,
  Sparkles,
  Target,
  Timer,
  Trophy,
  Type,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import Decimal from 'decimal.js';
import { getMeta } from '../../api/meta';
import { aiModelName } from '../../lib/aiModels';
import type { BookmakerAccount, MarketType, Settings, StrategySkillMeta } from '../../api/types';
import type { GlossaryKey } from '../../lib/glossary';
import { formatMoney } from '../../lib/format';
import { MARKET_NAME } from '../features/common/labels';
import { PRESETS, type PresetKey } from '../background/presets';
import type { Fruit } from './FruitIcon';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type OrchardId = 'money' | 'picks' | 'alerts' | 'appearance';

/** Things a leaf may need besides Settings (for locks and option lists). */
export interface LeafContext {
  accounts: BookmakerAccount[];
  /** False while the account list is loading or failed to load. */
  accountsLoaded: boolean;
  /** Competition names we know about (from monitored matches and saved settings). */
  competitions: string[];
  /** True only when a real bookmaker is connected and can place bets. */
  liveUnlocked: boolean;
}

export interface ChoiceOption {
  /** null stands for "off" on a nullable setting (for example no rounding step). */
  value: string | number | null;
  label: string;
  /** Second line under the label. */
  hint?: string;
}

export type ControlSpec =
  | { type: 'switch'; onText?: string; offText?: string }
  | { type: 'segmented'; options: ChoiceOption[] }
  /** Paper vs Real money cards, Real money locked until a real bookmaker works. */
  | { type: 'mode' }
  /**
   * Range slider. `store: 'int'` saves the number; `store: 'fraction'` saves a
   * decimal string equal to slider value / 100 ("5" on the slider -> "0.05").
   */
  | { type: 'slider'; min: number; max: number; step: number; store: 'int' | 'fraction'; format: (n: number) => string }
  | { type: 'money' }
  | { type: 'number'; min: number; max: number; suffix?: string }
  /**
   * Decimal string typed by the user, with a unit after it ("1.00" %). `optional`: an empty box
   * saves null (for example "no limit").
   */
  | { type: 'decimal'; min: string; max: string; suffix: string; decimals: number; optional?: boolean; placeholder?: string }
  | { type: 'select'; options: ChoiceOption[] }
  /** Pick several. emptyMeansAll: no chip chosen = everything allowed. */
  | { type: 'chips'; source: 'markets' | 'competitions' | 'bookmakers'; emptyMeansAll: boolean }
  | { type: 'timezone' }
  /** Background gallery and "use my own picture". */
  | { type: 'image' }
  /** The big STOP BETTING switch (POST /v1/stop). */
  | { type: 'stop' }
  /** AI analyst model: Off plus radio cards grouped by provider, from GET /v1/meta aiModels. */
  | { type: 'ai-model' }
  | { type: 'text'; inputMode: 'email' | 'text'; placeholder: string };

export interface DangerPrompt {
  title: string;
  message: string;
  confirmLabel: string;
}

/**
 * One setting. Methods (not arrow properties) so a Leaf<number> is accepted
 * where a Leaf is expected.
 */
export interface Leaf<V = unknown> {
  id: string;
  /** Dotted path into core Settings, e.g. "money.limits.maxStakePerBet". */
  path: string;
  title: string;
  /** One line. Shown under the title in lists and search. */
  description: string;
  /** Written for a 12-year-old. Shown under the title. */
  help: string;
  /** Extra words people may search with ("bet size", "money"). */
  synonyms?: string[];
  glossary?: GlossaryKey;
  control: ControlSpec;
  /** The fruit: what the current value means, in a plain sentence. */
  fruit(value: V, s: Settings): string;
  /** Short value for rows and the confirm dialog ("EUR 10.00"). */
  summary(value: V, s: Settings): string;
  /** Plain problem with a typed value, or null when it is fine. */
  validate?(value: V, s: Settings): string | null;
  /** Hide the leaf unless this is true (e.g. only the chosen stake method). */
  visibleWhen?(s: Settings): boolean;
  /** Reason the leaf cannot be changed right now, or null. */
  disabledReason?(s: Settings, ctx: LeafContext): string | null;
  /** Danger rules on top of core SAFE_LIMIT_WARNINGS. */
  extraDanger?(next: Settings, prev: Settings): DangerPrompt | null;
  /** Title and button for the confirm dialog when a core warning fires. */
  dangerTitle?: string;
  dangerConfirm?: string;
  /** Apply instantly while dragging or choosing (appearance). */
  preview?: boolean;
}

export interface Branch {
  id: string;
  title: string;
  description: string;
  leaves: Leaf[];
  /** Built-in panel shown above the leaves (e.g. the connected accounts list). */
  widget?: 'connected-accounts' | 'glass-sample';
  /** False hides "Reset this branch to safe values". */
  resettable?: boolean;
  /** Words on the reset button, when "Reset ... to safe values" reads oddly for this branch. */
  resetLabel?: string;
}

export interface Tree {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  branches: Branch[];
  /** Current value in a few words, for the phone list rows. */
  summary(s: Settings, ctx: LeafContext): string;
}

export interface Orchard {
  id: OrchardId;
  number: 1 | 2 | 3 | 4;
  title: string;
  description: string;
  fruit: Fruit;
  /** CSS colour token for the fruit tile. Never the only signal. */
  accent: string;
  trees: Tree[];
  summary(s: Settings, ctx: LeafContext): string;
}

const leaf = <V>(l: Leaf<V>): Leaf => l as unknown as Leaf;

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const money = (s: Settings, amount: string) => formatMoney({ amount, currency: s.money.currency });

function safeDec(v: string): Decimal | null {
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/** "0.05" -> "5%", "0.025" -> "2.5%". */
export function fractionToPercentText(v: string): string {
  const d = safeDec(v);
  if (!d) return v;
  return `${d.times(100).toDecimalPlaces(2).toString()}%`;
}

/** Slider position for a stored fraction: "0.05" -> 5. */
export function fractionToSlider(v: string): number {
  const d = safeDec(v);
  return d ? d.times(100).toNumber() : 0;
}

/** Stored fraction for a slider position: 5 -> "0.05", 2.5 -> "0.025". */
export function sliderToFraction(n: number): string {
  return new Decimal(String(n)).dividedBy(100).toString();
}

/** "8.47" in steps of "5.00" -> "EUR 5.00". Rounds DOWN, like the server. */
function roundDownText(s: Settings, amount: string, step: string): string {
  const a = safeDec(amount);
  const st = safeDec(step);
  if (!a || !st || st.lte(0)) return money(s, amount);
  return money(s, a.dividedBy(st).floor().times(st).toFixed(2, Decimal.ROUND_DOWN));
}

/** Plain check for a typed decimal between min and max (inclusive). */
function validateDecimalRange(value: string, min: string, max: string, example: string): string | null {
  if (value.trim() === '') return `Type a number, for example ${example}.`;
  const d = safeDec(value);
  if (!d) return `That is not a number. Use digits and a dot, for example ${example}.`;
  if (d.lt(min)) return `The smallest you can choose is ${min}.`;
  if (d.gt(max)) return `The biggest you can choose is ${max}.`;
  return null;
}

/** "1.50" -> "1.5". */
function plainNumber(v: string): string {
  const d = safeDec(v);
  return d ? d.toString() : v;
}

/** Required edge for the minimum EV times a band multiplier, as percent text. */
function bandEdgeText(s: Settings, multiplier: string): string {
  const min = safeDec(s.picks.minExpectedValue);
  const m = safeDec(multiplier);
  if (!min || !m) return fractionToPercentText(s.picks.minExpectedValue);
  return fractionToPercentText(min.gt(0) ? min.times(m).toString() : min.toString());
}

function validateMoney(value: string): string | null {
  if (value.trim() === '') return 'Type an amount, for example 10.00.';
  const d = safeDec(value);
  if (!d) return 'That is not a number. Use digits and a dot, for example 10.00.';
  if (d.lte(0)) return 'The amount must be more than 0.';
  if (d.gt(1_000_000)) return 'That is more than we allow. Pick an amount under 1,000,000.';
  return null;
}

function validateWhole(min: number, max: number) {
  return (value: number): string | null => {
    if (!Number.isFinite(value)) return 'Type a whole number.';
    if (!Number.isInteger(value)) return 'Use a whole number, no decimals.';
    if (value < min) return `The smallest you can choose is ${min}.`;
    if (value > max) return `The biggest you can choose is ${max}.`;
    return null;
  };
}

function kellyWords(v: string): string {
  const d = safeDec(v);
  if (!d) return v;
  if (d.eq('0.25')) return 'a quarter';
  if (d.eq('0.5')) return 'half';
  if (d.eq('1')) return 'the full amount';
  if (d.eq('0.1')) return 'a tenth';
  return `${d.times(100).toDecimalPlaces(0).toString()}%`;
}

const list = (items: string[], max = 3) =>
  items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`;

function timeIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date());
  } catch {
    return '';
  }
}

export function timeZoneCity(tz: string): string {
  const last = tz.split('/').pop() ?? tz;
  return last.replace(/_/g, ' ');
}

// ---------------------------------------------------------------------------
// Orchard 1: Money & Safety
// ---------------------------------------------------------------------------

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

const STAKE_METHOD_LABEL: Record<string, string> = {
  FIXED: 'Same amount every time',
  PERCENT_OF_BANKROLL: 'A share of my money',
  FRACTIONAL_KELLY: 'Kelly (sized by edge)',
};

const moneyOrchard: Orchard = {
  id: 'money',
  number: 1,
  title: 'Money & Safety',
  description: 'Practice or real money, how much to bet, your limits and the emergency stop.',
  fruit: 'apple',
  accent: 'var(--orchard-apple)',
  summary: (s) =>
    `${s.money.globalStop ? 'Betting stopped' : s.money.mode === 'PAPER' ? 'Practice mode' : 'Real money'}, max ${money(s, s.money.limits.maxStakePerBet)} a bet`,
  trees: [
    {
      id: 'mode',
      title: 'Betting mode',
      description: 'Practice with pretend money, or bet for real.',
      icon: FlaskConical,
      summary: (s) => (s.money.mode === 'PAPER' ? 'Paper (practice)' : 'Real money'),
      branches: [
        {
          id: 'mode',
          title: 'Practice or real',
          description: 'Every account starts in practice mode. Nothing real can happen there.',
          leaves: [
            leaf<'PAPER' | 'LIVE'>({
              id: 'money-mode',
              path: 'money.mode',
              title: 'Betting mode',
              description: 'Paper (practice) or real money.',
              help: 'Paper bets are pretend. They are tracked like real bets so you can see how you would have done, but no money moves.',
              synonyms: ['paper', 'practice', 'live', 'real money', 'demo', 'simulation'],
              glossary: 'paperMode',
              control: { type: 'mode' },
              dangerTitle: 'Switch to real money?',
              dangerConfirm: 'Yes, use real money',
              fruit: (v) =>
                v === 'PAPER'
                  ? 'Practice only. No real money can move, whatever you click.'
                  : 'Real money. Bets you accept are sent to your bookmaker.',
              summary: (v) => (v === 'PAPER' ? 'Paper (practice)' : 'Real money'),
            }),
          ],
        },
        {
          id: 'currency',
          title: 'Currency',
          description: 'The money your amounts are counted in.',
          leaves: [
            leaf<string>({
              id: 'money-currency',
              path: 'money.currency',
              title: 'Currency',
              description: 'Which money your amounts and limits use.',
              help: 'All your amounts and limits use this currency. A bet is only allowed when your bookmaker account uses the same one.',
              synonyms: ['euro', 'eur', 'sek', 'kronor', 'dollar', 'pound', 'money'],
              control: {
                type: 'select',
                options: [
                  { value: 'EUR', label: 'EUR (euro)' },
                  { value: 'SEK', label: 'SEK (Swedish krona)' },
                  { value: 'NOK', label: 'NOK (Norwegian krone)' },
                  { value: 'DKK', label: 'DKK (Danish krone)' },
                  { value: 'GBP', label: 'GBP (British pound)' },
                  { value: 'USD', label: 'USD (US dollar)' },
                ],
              },
              extraDanger: (next, prev) =>
                next.money.currency !== prev.money.currency
                  ? {
                      title: `Count your money in ${next.money.currency}?`,
                      message: `Your amounts stay as numbers but will mean ${next.money.currency} instead of ${prev.money.currency}. Bets are blocked when a bookmaker account uses a different currency.`,
                      confirmLabel: `Yes, use ${next.money.currency}`,
                    }
                  : null,
              fruit: (v) => `Your money is counted in ${v}. Bookmaker accounts must use ${v} too.`,
              summary: (v) => v,
            }),
          ],
        },
      ],
    },
    {
      id: 'stake',
      title: 'How much to bet',
      description: 'How the size of each bet is worked out.',
      icon: Coins,
      summary: (s) => {
        const st = s.money.stake;
        if (st.method === 'FIXED') return `${money(s, st.fixedAmount)} each bet`;
        if (st.method === 'PERCENT_OF_BANKROLL') return `${st.percentOfBankroll}% of my money`;
        return `Kelly, ${kellyWords(st.kellyFraction)}`;
      },
      branches: [
        {
          id: 'method',
          title: 'Bet size',
          description: 'Pick a way, then set its amount. Your limits always win.',
          leaves: [
            leaf<string>({
              id: 'money-stake-method',
              path: 'money.stake.method',
              title: 'How to size each bet',
              description: 'Same amount, a share of your money, or Kelly.',
              help: 'This decides how big each bet is. New accounts start with Kelly at a quarter: bets grow a little when the edge looks bigger, and your limits always cap them. "Same amount" is the simplest way.',
              synonyms: ['stake', 'bet size', 'money', 'amount', 'staking', 'how much'],
              glossary: 'stake',
              control: {
                type: 'segmented',
                options: [
                  { value: 'FIXED', label: 'Same amount' },
                  { value: 'PERCENT_OF_BANKROLL', label: 'Share of money' },
                  { value: 'FRACTIONAL_KELLY', label: 'Kelly' },
                ],
              },
              fruit: (v) =>
                v === 'FIXED'
                  ? 'Every bet uses the same amount of money.'
                  : v === 'PERCENT_OF_BANKROLL'
                    ? 'Each bet uses a small share of the money in your account, so bets shrink after losses.'
                    : 'Bets are bigger when our estimated edge is bigger, and smaller when it is small.',
              summary: (v) => STAKE_METHOD_LABEL[v] ?? v,
            }),
            leaf<string>({
              id: 'money-stake-fixedAmount',
              path: 'money.stake.fixedAmount',
              title: 'Amount per bet',
              description: 'The money put on each bet.',
              help: 'Each bet uses this much money. If it is higher than your "Biggest single bet" limit, the limit is used instead.',
              synonyms: ['stake', 'bet size', 'money', 'amount', 'fixed'],
              glossary: 'stake',
              control: { type: 'money' },
              visibleWhen: (s) => s.money.stake.method === 'FIXED',
              validate: (v) => validateMoney(v),
              fruit: (v, s) => {
                const d = safeDec(v);
                const cap = safeDec(s.money.limits.maxStakePerBet);
                if (d && cap && d.gt(cap))
                  return `Each bet would be ${money(s, v)}, but your limit cuts it to ${money(s, s.money.limits.maxStakePerBet)}.`;
                return `Each bet will be ${money(s, v)}.`;
              },
              summary: (v, s) => money(s, v),
            }),
            leaf<string>({
              id: 'money-stake-percentOfBankroll',
              path: 'money.stake.percentOfBankroll',
              title: 'Share of my money',
              description: 'Percent of your account used for each bet.',
              help: 'Each bet uses this percent of the money in your account. 1% means 1 out of every 100. Small numbers are safer.',
              synonyms: ['stake', 'bet size', 'money', 'percent', 'bankroll'],
              glossary: 'stake',
              control: { type: 'decimal', min: '0.1', max: '100', suffix: '%', decimals: 2 },
              visibleWhen: (s) => s.money.stake.method === 'PERCENT_OF_BANKROLL',
              dangerTitle: 'Use a bigger share for each bet?',
              dangerConfirm: 'Yes, use this share',
              validate: (v) => {
                if (v.trim() === '') return 'Type a percent, for example 1.';
                const d = safeDec(v);
                if (!d) return 'That is not a number. Use digits and a dot, for example 1.5.';
                if (d.lt('0.1')) return 'The smallest share is 0.1%.';
                if (d.gt(100)) return 'You cannot use more than 100% of your money.';
                return null;
              },
              fruit: (v, s) => {
                const d = safeDec(v);
                const example = d ? d.times(500).dividedBy(100).toFixed(2, Decimal.ROUND_DOWN) : '0.00';
                return `Each bet uses ${v}% of your money. For example, with ${money(s, '500.00')} that is ${money(s, example)}.`;
              },
              summary: (v) => `${v}%`,
            }),
            leaf<string>({
              id: 'money-stake-kellyFraction',
              path: 'money.stake.kellyFraction',
              title: 'Kelly fraction',
              description: 'How much of the Kelly amount to use.',
              help: 'Kelly is a formula that bets more when the edge looks bigger. Our chances are estimates, and full Kelly bets too much when they are a bit off, so a quarter to a half is the usual choice. A quarter is the default.',
              synonyms: ['stake', 'bet size', 'kelly', 'fraction'],
              glossary: 'kelly',
              control: { type: 'slider', min: 5, max: 100, step: 5, store: 'fraction', format: (n) => `${n}%` },
              visibleWhen: (s) => s.money.stake.method === 'FRACTIONAL_KELLY',
              dangerTitle: 'Use more than half Kelly?',
              dangerConfirm: 'Yes, use this amount',
              fruit: (v) => `Bets use ${kellyWords(v)} of the Kelly amount. Smaller is calmer.`,
              summary: (v) => kellyWords(v),
            }),
            leaf<string | null>({
              id: 'money-stake-roundTo',
              path: 'money.stake.roundTo',
              title: 'Round bets down',
              description: 'Make each bet a round number, like 5 or 10.',
              help: 'Each bet is rounded DOWN to a whole step, never up, so it never breaks a limit. If a bet would be smaller than one step, there is no bet.',
              synonyms: ['round', 'rounding', 'whole', 'stake', 'bet size', 'step'],
              glossary: 'stake',
              control: {
                type: 'segmented',
                options: [
                  { value: null, label: 'Off' },
                  { value: '1.00', label: 'To 1' },
                  { value: '5.00', label: 'To 5' },
                  { value: '10.00', label: 'To 10' },
                ],
              },
              fruit: (v, s) =>
                v === null
                  ? 'Bets keep their cents, for example 8.47.'
                  : `Bets are rounded down to steps of ${money(s, v)}. For example ${money(s, '8.47')} becomes ${roundDownText(s, '8.47', v)}.`,
              summary: (v, s) => (v === null ? 'Off' : `Steps of ${money(s, v)}`),
            }),
          ],
        },
      ],
    },
    {
      id: 'limits',
      title: 'Limits',
      description: 'Hard caps that no bet can break.',
      icon: ShieldCheck,
      summary: (s) => `Max ${money(s, s.money.limits.maxStakePerBet)} a bet, ${s.money.limits.maxBetsPerDay} a day`,
      branches: [
        {
          id: 'money-limits',
          title: 'Money limits',
          description: 'If a bet would break one of these, it is blocked.',
          leaves: [
            leaf<string>({
              id: 'money-limits-maxStakePerBet',
              path: 'money.limits.maxStakePerBet',
              title: 'Biggest single bet',
              description: 'No single bet can be bigger than this.',
              help: 'The most money one bet can use. Even if a pick looks great, it can never go above this.',
              synonyms: ['stake', 'bet size', 'money', 'max bet', 'maximum', 'cap'],
              glossary: 'stake',
              control: { type: 'money' },
              dangerTitle: 'Allow bigger bets?',
              dangerConfirm: 'Yes, raise the limit',
              validate: (v) => validateMoney(v),
              fruit: (v, s) => `Your biggest single bet can be ${money(s, v)}.`,
              summary: (v, s) => money(s, v),
            }),
            leaf<string>({
              id: 'money-limits-maxStakePercentOfBankroll',
              path: 'money.limits.maxStakePercentOfBankroll',
              title: 'Biggest bet as a share of my money',
              description: 'No single bet can use more than this share of your money.',
              help: 'Whatever the bet size method says, one bet never uses more than this percent of the money in your practice wallet. 1% means at most 1 out of every 100. The smaller of this and "Biggest single bet" wins.',
              synonyms: ['stake', 'bet size', 'percent', 'bankroll', 'cap', 'share', 'maximum'],
              glossary: 'stake',
              control: { type: 'decimal', min: '0.1', max: '100', suffix: '%', decimals: 2 },
              dangerTitle: 'Allow bigger bets for your money?',
              dangerConfirm: 'Yes, raise the share',
              validate: (v) => {
                if (v.trim() === '') return 'Type a percent, for example 1.';
                const d = safeDec(v);
                if (!d) return 'That is not a number. Use digits and a dot, for example 1.5.';
                if (d.lt('0.1')) return 'The smallest share is 0.1%.';
                if (d.gt(100)) return 'A bet cannot use more than 100% of your money.';
                return null;
              },
              fruit: (v, s) => {
                const d = safeDec(v);
                const example = d ? d.times(500).dividedBy(100).toFixed(2, Decimal.ROUND_DOWN) : '0.00';
                return `One bet can use at most ${v}% of your money. For example, with ${money(s, '500.00')} that is ${money(s, example)}.`;
              },
              summary: (v) => `${v}%`,
            }),
            leaf<string>({
              id: 'money-limits-maxOpenExposure',
              path: 'money.limits.maxOpenExposure',
              title: 'Money in unfinished bets',
              description: 'The most money riding on bets that have not finished.',
              help: 'Add up all bets that are still waiting for a result. That total can never go above this number.',
              synonyms: ['exposure', 'open bets', 'money', 'risk', 'total'],
              glossary: 'exposure',
              control: { type: 'money' },
              dangerTitle: 'Allow more money in unfinished bets?',
              dangerConfirm: 'Yes, raise the limit',
              validate: (v) => validateMoney(v),
              fruit: (v, s) => `At most ${money(s, v)} can be riding on unfinished bets at the same time.`,
              summary: (v, s) => money(s, v),
            }),
            leaf<string>({
              id: 'money-limits-maxDailyLoss',
              path: 'money.limits.maxDailyLoss',
              title: 'Most I can lose in a day',
              description: 'New bets stop for the day after this loss.',
              help: 'If you lose this much in one day, no new bets can be placed until the next day. It protects you from a bad run.',
              synonyms: ['loss', 'lose', 'money', 'stop loss', 'daily'],
              control: { type: 'money' },
              dangerTitle: 'Allow bigger daily losses?',
              dangerConfirm: 'Yes, raise the limit',
              validate: (v) => validateMoney(v),
              fruit: (v, s) => `If you lose ${money(s, v)} in one day, new bets are blocked until tomorrow.`,
              summary: (v, s) => money(s, v),
            }),
          ],
        },
        {
          id: 'count-limits',
          title: 'How often',
          description: 'A cap on how many bets can be placed.',
          leaves: [
            leaf<number>({
              id: 'money-limits-maxBetsPerDay',
              path: 'money.limits.maxBetsPerDay',
              title: 'Bets per day',
              description: 'The most bets that can be placed in one day.',
              help: 'Once you reach this number, no more bets can be placed until tomorrow. 0 means no bets at all.',
              synonyms: ['bets a day', 'count', 'how many', 'number of bets'],
              control: { type: 'number', min: 0, max: 100, suffix: 'bets' },
              dangerTitle: 'Allow more bets a day?',
              dangerConfirm: 'Yes, raise the limit',
              validate: validateWhole(0, 100),
              fruit: (v) => (v === 0 ? 'No bets at all: you set the daily number to 0.' : `Up to ${v} ${v === 1 ? 'bet' : 'bets'} a day.`),
              summary: (v) => `${v} a day`,
            }),
          ],
        },
      ],
    },
    {
      id: 'stop',
      title: 'Emergency stop',
      description: 'One big switch that blocks every new bet.',
      icon: OctagonX,
      summary: (s) => (s.money.globalStop ? 'ON: betting stopped' : 'Off: betting allowed'),
      branches: [
        {
          id: 'stop',
          title: 'Stop betting',
          description: 'Use it any time something feels wrong. Picks still arrive so you can read them.',
          resettable: false,
          leaves: [
            leaf<boolean>({
              id: 'money-globalStop',
              path: 'money.globalStop',
              title: 'STOP BETTING',
              description: 'Blocks every new bet straight away.',
              help: 'When this is on, nothing can be placed, not even if you press Accept. Turn it off only when you are ready again.',
              synonyms: ['stop', 'pause', 'kill switch', 'emergency', 'panic', 'freeze'],
              glossary: 'globalStop',
              control: { type: 'stop' },
              dangerTitle: 'Allow betting again?',
              dangerConfirm: 'Yes, allow betting',
              fruit: (v) =>
                v
                  ? 'Betting is STOPPED. No bet can be placed, even if you press Accept.'
                  : 'Betting is allowed, but only inside your limits.',
              summary: (v) => (v ? 'On: stopped' : 'Off: allowed'),
            }),
          ],
        },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Orchard 2: Picks & Strategy
// ---------------------------------------------------------------------------

function buildStrategyLeaves(strategies: readonly StrategySkillMeta[]): Leaf[] {
  return strategies.map((meta) =>
  leaf<boolean>({
    id: `picks-strategies-${meta.key}`,
    path: `picks.strategies.${meta.key}`,
    title: meta.name,
    description: meta.status === 'IMPLEMENTED' ? meta.plainDescription : `Coming later. ${meta.plainDescription}`,
    help: meta.plainDescription,
    synonyms: ['strategy', 'idea', 'skill', 'tactic', meta.key.replace(/-/g, ' ')],
    control: { type: 'switch' },
    disabledReason: () => (meta.status === 'IMPLEMENTED' ? null : 'Coming later. This idea is planned but not built yet.'),
    extraDanger: (next) => {
      const anyOn = strategies.some((m) => m.status === 'IMPLEMENTED' && next.picks.strategies[m.key] === true);
      return anyOn
        ? null
        : {
            title: 'Turn off every strategy?',
            message: 'With no strategy switched on, the AI cannot find any picks. Your inbox will stay empty until you turn one back on.',
            confirmLabel: 'Yes, turn it off',
          };
    },
    fruit: (v) =>
      meta.status !== 'IMPLEMENTED'
        ? 'Coming later. It is planned but not built yet, so it cannot make picks.'
        : v
          ? 'On: this idea can create picks for you.'
          : 'Off: this idea will not create any picks.',
    summary: (v) => (meta.status !== 'IMPLEMENTED' ? 'Coming later' : v ? 'On' : 'Off'),
  }),
  );
}

function buildPicksOrchard(strategies: readonly StrategySkillMeta[]): Orchard {
  const strategyLeaves = buildStrategyLeaves(strategies);
  return {
  id: 'picks',
  number: 2,
  title: 'Picks & Strategy',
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
          description: 'Picks below these levels never reach your inbox.',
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
                `Only picks with an estimated edge of at least +${fractionToPercentText(v)} (about ${new Decimal(1).plus(safeDec(v) ?? 0).toFixed(2)} back per 1 ${s.money.currency}, on average).`,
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
                const points = safeDec(v)?.times(100).toString() ?? v;
                return safeDec(v)?.isZero()
                  ? 'Our estimate only has to be above the fair chance, by any amount.'
                  : `Our estimate must be at least ${points} ${points === '1' ? 'point' : 'points'} above the fair chance (for example 30% fair needs ${safeDec(v) ? new Decimal(30).plus(safeDec(v)!.times(100)).toString() : '30'}% or more).`;
              },
              summary: (v) => `${safeDec(v)?.times(100).toString() ?? v} points or more`,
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
              help: 'Odds of 10.00 mean the bookmaker thinks it happens about 1 time in 10. The longer the odds, the harder they are to price well. Leave the box empty to allow any odds.',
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
                return safeDec(v)!.gte(safeDec(s.picks.oddsBands.midUpTo) ?? 0) ? `This must be below where middle odds end (${s.picks.oddsBands.midUpTo}).` : null;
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
                return safeDec(v)!.lte(safeDec(s.picks.oddsBands.shortUpTo) ?? 0) ? `This must be above where short odds end (${s.picks.oddsBands.shortUpTo}).` : null;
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
                safeDec(v)?.isZero()
                  ? 'Any drop in the odds stops the bet and asks you again.'
                  : `If the odds drop more than ${fractionToPercentText(v)} before your bet goes in, we stop and ask you again.`,
              summary: (v) => `Up to ${fractionToPercentText(v)}`,
            }),
            leaf<number>({
              id: 'picks-maxRecommendationAgeMinutes',
              path: 'picks.maxRecommendationAgeMinutes',
              title: 'Pick expires after',
              description: 'Old picks are removed because prices change.',
              help: 'A pick is only good for a short time. After this many minutes it expires and you cannot accept it any more.',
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
          title: 'Leagues and cups',
          description: 'Choose none to allow every competition.',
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
          description: 'A market is one kind of bet, like "scores a goal".',
          leaves: [
            leaf<string[]>({
              id: 'picks-markets',
              path: 'picks.markets',
              title: 'Bet types',
              description: 'The kinds of player bets you want picks for.',
              help: 'Turn off the kinds of bets you do not like. If you turn them all off, you will get no picks.',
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
          title: 'Allowed bookmakers',
          description: 'Choose none to allow every connected bookmaker.',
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
        const on = strategies.filter((m) => m.status === 'IMPLEMENTED' && s.picks.strategies[m.key]).length;
        return `${on} on`;
      },
      branches: [
        {
          id: 'ready',
          title: 'Ready now',
          description: 'These ideas are built and can create picks.',
          leaves: strategyLeaves.filter((l) => strategies.find((m) => l.path.endsWith(m.key))?.status === 'IMPLEMENTED'),
        },
        {
          id: 'later',
          title: 'Coming later',
          description: 'Planned ideas. You can see them, but they cannot be switched on yet.',
          resettable: false,
          leaves: strategyLeaves.filter((l) => strategies.find((m) => l.path.endsWith(m.key))?.status !== 'IMPLEMENTED'),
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
          title: 'Your AI model',
          description: 'Choose one. You can change it any time.',
          resetLabel: 'Turn the AI analyst off',
          leaves: [
            leaf<string | null>({
              id: 'picks-aiModel',
              path: 'picks.aiModel',
              title: 'AI model',
              description: 'The model that answers when you press "Ask the AI" on a pick.',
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

// ---------------------------------------------------------------------------
// Orchard 3: Accounts & Alerts
// ---------------------------------------------------------------------------

const NOT_BUILT = 'Not set up yet: sending is not built, so nothing is sent today. Your choice is saved for later.';

type TriggerKey = keyof Settings['alerts']['triggers'];
const TRIGGERS: { key: TriggerKey; title: string; about: string }[] = [
  { key: 'newRecommendation', title: 'A new pick arrives', about: 'a new pick is waiting for you' },
  { key: 'lineupChange', title: 'A lineup changes', about: 'a team changes its starting players' },
  { key: 'oddsMoved', title: 'The odds move', about: 'the price of a pick changes a lot' },
  { key: 'marketSuspended', title: 'A bet is paused', about: 'a bookmaker pauses a bet you care about' },
  { key: 'betResult', title: 'A bet finishes', about: 'one of your bets wins, loses or is cancelled' },
  { key: 'feedFailure', title: 'Data stops coming', about: 'a data source stops working' },
  { key: 'riskLimit', title: 'A limit is reached', about: 'one of your limits blocks a bet' },
];

const alertsOrchard: Orchard = {
  id: 'alerts',
  number: 3,
  title: 'Accounts & Alerts',
  description: 'Your bookmaker accounts, and when and where we tell you things.',
  fruit: 'orange',
  accent: 'var(--orchard-orange)',
  summary: (_s, ctx) =>
    ctx.accountsLoaded
      ? `${ctx.accounts.length} ${ctx.accounts.length === 1 ? 'account' : 'accounts'}, alerts in the app`
      : 'Alerts in the app',
  trees: [
    {
      id: 'accounts',
      title: 'Connected accounts',
      description: 'The bookmaker accounts linked to this app.',
      icon: Link2,
      summary: (_s, ctx) => (!ctx.accountsLoaded ? 'See the list' : ctx.accounts.length === 0 ? 'None yet' : `${ctx.accounts.length} linked`),
      branches: [
        {
          id: 'accounts',
          title: 'Your bookmakers',
          description: 'Read only here. Add or fix accounts on the Accounts page.',
          widget: 'connected-accounts',
          resettable: false,
          leaves: [],
        },
      ],
    },
    {
      id: 'channels',
      title: 'Where to alert me',
      description: 'In the app, by email, push or Telegram.',
      icon: Bell,
      summary: (s) => {
        const extra = [
          s.alerts.channels.email.enabled ? 'email' : null,
          s.alerts.channels.push.enabled ? 'push' : null,
          s.alerts.channels.telegram.enabled ? 'Telegram' : null,
        ].filter(Boolean);
        return extra.length ? `App + ${extra.join(', ')}` : 'In the app only';
      },
      branches: [
        {
          id: 'email',
          title: 'Email',
          description: 'Get alerts in your inbox.',
          leaves: [
            leaf<boolean>({
              id: 'alerts-channels-email-enabled',
              path: 'alerts.channels.email.enabled',
              title: 'Email alerts',
              description: 'Send alerts to your email.',
              help: 'Alerts always show in the app. This would also send them by email.',
              synonyms: ['email', 'mail', 'notification', 'alert'],
              control: { type: 'switch' },
              fruit: (v, s) =>
                v
                  ? s.alerts.channels.email.address
                    ? `Alerts would go to ${s.alerts.channels.email.address}. ${NOT_BUILT}`
                    : `Add an email address below. ${NOT_BUILT}`
                  : 'Off. Alerts show in the app only.',
              summary: (v) => (v ? 'On (not set up yet)' : 'Off'),
            }),
            leaf<string | null>({
              id: 'alerts-channels-email-address',
              path: 'alerts.channels.email.address',
              title: 'Email address',
              description: 'Where email alerts would go.',
              help: 'Type the email address that should get your alerts. We only use it for alerts.',
              synonyms: ['email', 'mail', 'address'],
              control: { type: 'text', inputMode: 'email', placeholder: 'you@example.com' },
              visibleWhen: (s) => s.alerts.channels.email.enabled,
              validate: (v) => {
                if (!v) return null;
                return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'That does not look like an email address. It needs an @ and a dot, like you@example.com.';
              },
              fruit: (v) => (v ? `Email alerts would go to ${v}.` : 'No email address yet.'),
              summary: (v) => v ?? 'Not set',
            }),
          ],
        },
        {
          id: 'push',
          title: 'Phone push',
          description: 'A pop-up on your phone.',
          leaves: [
            leaf<boolean>({
              id: 'alerts-channels-push-enabled',
              path: 'alerts.channels.push.enabled',
              title: 'Push alerts',
              description: 'A pop-up message on your phone.',
              help: 'Push alerts pop up on your phone even when the app is closed.',
              synonyms: ['push', 'phone', 'mobile', 'notification', 'alert'],
              control: { type: 'switch' },
              fruit: (v) => (v ? NOT_BUILT : 'Off. Alerts show in the app only.'),
              summary: (v) => (v ? 'On (not set up yet)' : 'Off'),
            }),
          ],
        },
        {
          id: 'telegram',
          title: 'Telegram',
          description: 'A message in the Telegram chat app.',
          leaves: [
            leaf<boolean>({
              id: 'alerts-channels-telegram-enabled',
              path: 'alerts.channels.telegram.enabled',
              title: 'Telegram alerts',
              description: 'Send alerts to a Telegram chat.',
              help: 'Telegram is a chat app. This would send your alerts there as messages.',
              synonyms: ['telegram', 'chat', 'message', 'notification', 'alert'],
              control: { type: 'switch' },
              fruit: (v) => (v ? NOT_BUILT : 'Off. Alerts show in the app only.'),
              summary: (v) => (v ? 'On (not set up yet)' : 'Off'),
            }),
            leaf<string | null>({
              id: 'alerts-channels-telegram-chatId',
              path: 'alerts.channels.telegram.chatId',
              title: 'Telegram chat ID',
              description: 'The number of the chat to send to.',
              help: 'Every Telegram chat has an ID number. Type the ID of the chat that should get your alerts.',
              synonyms: ['telegram', 'chat id'],
              control: { type: 'text', inputMode: 'text', placeholder: 'For example 123456789' },
              visibleWhen: (s) => s.alerts.channels.telegram.enabled,
              validate: (v) => (!v || /^-?\d{3,20}$/.test(v) ? null : 'A chat ID is only digits (it may start with a minus), for example 123456789.'),
              fruit: (v) => (v ? `Telegram alerts would go to chat ${v}.` : 'No chat ID yet.'),
              summary: (v) => v ?? 'Not set',
            }),
          ],
        },
      ],
    },
    {
      id: 'triggers',
      title: 'What to alert me about',
      description: 'Which events send you an alert.',
      icon: BellRing,
      summary: (s) => `${Object.values(s.alerts.triggers).filter(Boolean).length} of ${TRIGGERS.length} events`,
      branches: [
        {
          id: 'triggers',
          title: 'Tell me when',
          description: 'Switch off what you do not care about.',
          leaves: TRIGGERS.map((t) =>
            leaf<boolean>({
              id: `alerts-triggers-${t.key}`,
              path: `alerts.triggers.${t.key}`,
              title: t.title,
              description: `Alert me when ${t.about}.`,
              help: `You get an alert when ${t.about}.`,
              synonyms: ['alert', 'notification', 'notify', 'trigger', 'event'],
              control: { type: 'switch' },
              fruit: (v) => (v ? `You will be told when ${t.about}.` : `You will not be told when ${t.about}.`),
              summary: (v) => (v ? 'On' : 'Off'),
            }),
          ),
        },
      ],
    },
    {
      id: 'threshold',
      title: 'Alert threshold',
      description: 'Only alert me about strong picks.',
      icon: Zap,
      summary: (s) => `Confidence ${s.alerts.minConfidenceToNotify}+`,
      branches: [
        {
          id: 'threshold',
          title: 'Strong picks only',
          description: 'Weaker picks still show in the app, quietly.',
          leaves: [
            leaf<number>({
              id: 'alerts-minConfidenceToNotify',
              path: 'alerts.minConfidenceToNotify',
              title: 'Lowest confidence for an alert',
              description: 'Picks below this do not send an alert.',
              help: 'Confidence is how much we trust our estimate, from 1 to 100. Picks below this number still appear in the app, they just do not ping you.',
              synonyms: ['alert', 'confidence', 'threshold', 'notify'],
              glossary: 'confidence',
              control: { type: 'slider', min: 1, max: 100, step: 1, store: 'int', format: (n) => `${n} of 100` },
              fruit: (v) => `You get an alert only for picks with confidence ${v} or more.`,
              summary: (v) => `${v} or more`,
            }),
          ],
        },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Orchard 4: Look & Feel
// ---------------------------------------------------------------------------

const GLASS_WORDS: Record<string, string> = {
  FULL: 'Navigation and sheets bend the background like real glass. Lists stay frosted so scrolling stays smooth. (Chrome and Edge. Other browsers show the Lite look.)',
  LITE: 'Panels are frosted: the background behind them is softly blurred.',
  OFF: 'Panels are solid. Fastest, and easiest to read.',
};

const MOTION_WORDS: Record<string, string> = {
  SYSTEM: 'Animations follow your device setting.',
  REDUCED: 'Fades instead of movement. Nothing slides or repeats.',
  FULL: 'Short, gentle animations are on.',
};

export function backgroundName(v: string): string {
  if (v === 'CUSTOM') return 'Your own picture';
  if (v === 'COLOR') return 'Your own colours';
  return PRESETS[v as PresetKey]?.name ?? v;
}

const appearanceOrchard: Orchard = {
  id: 'appearance',
  number: 4,
  title: 'Look & Feel',
  description: 'Background, glass effect, time zone, text size and motion.',
  fruit: 'lemon',
  accent: 'var(--orchard-lemon)',
  summary: (s) => `${backgroundName(s.appearance.background)}, text ${s.appearance.textScale}%`,
  trees: [
    {
      id: 'background',
      title: 'Background',
      description: 'The picture behind the app.',
      icon: Image,
      summary: (s) => backgroundName(s.appearance.background),
      branches: [
        {
          id: 'picture',
          title: 'Picture',
          description: 'Pick a built-in backdrop or use your own photo.',
          leaves: [
            leaf<string>({
              id: 'appearance-background',
              path: 'appearance.background',
              title: 'Background picture',
              description: 'Five built-in backdrops, your own photo, or your own colours.',
              help: 'Choose what shows behind the glass panels. Your own picture stays on this device and is never uploaded.',
              synonyms: ['wallpaper', 'backdrop', 'theme', 'photo', 'image', 'picture'],
              control: { type: 'image' },
              preview: true,
              fruit: (v) =>
                v === 'CUSTOM'
                  ? 'Your own picture shows behind everything. It stays on this device.'
                  : v === 'COLOR'
                    ? 'Your own colours show behind everything. They stay on this device.'
                    : `${backgroundName(v)} shows behind everything.`,
              summary: (v) => backgroundName(v),
            }),
            leaf<number>({
              id: 'appearance-backgroundDim',
              path: 'appearance.backgroundDim',
              title: 'Darken the background',
              description: 'Makes text easier to read on busy pictures.',
              help: 'Lays a dark layer over the background. More darkening makes text easier to read.',
              synonyms: ['dim', 'dark', 'brightness', 'contrast', 'readability'],
              control: { type: 'slider', min: 0, max: 80, step: 5, store: 'int', format: (n) => `${n}%` },
              preview: true,
              fruit: (v) => (v === 0 ? 'The background is shown at full brightness.' : `The background is ${v}% darker, so text is easier to read.`),
              summary: (v) => `${v}% darker`,
            }),
          ],
        },
      ],
    },
    {
      id: 'glass',
      title: 'Glass effect',
      description: 'How the see-through panels look.',
      icon: Layers,
      summary: (s) => ({ FULL: 'Full', LITE: 'Lite', OFF: 'Off' })[s.appearance.glass],
      branches: [
        {
          id: 'glass',
          title: 'Panels',
          description: 'Full looks best. Off is fastest on older devices.',
          widget: 'glass-sample',
          leaves: [
            leaf<string>({
              id: 'appearance-glass',
              path: 'appearance.glass',
              title: 'Glass effect',
              description: 'Real glass, frosted, or solid panels.',
              help: 'Full bends the background like a thick glass lens, on navigation and on sheets once they open. Lite only blurs it. Off uses solid panels.',
              synonyms: ['glass', 'blur', 'transparency', 'effect', 'performance'],
              control: {
                type: 'segmented',
                options: [
                  { value: 'FULL', label: 'Full' },
                  { value: 'LITE', label: 'Lite' },
                  { value: 'OFF', label: 'Off' },
                ],
              },
              preview: true,
              fruit: (v) => GLASS_WORDS[v] ?? v,
              summary: (v) => ({ FULL: 'Full', LITE: 'Lite', OFF: 'Off' })[v] ?? v,
            }),
          ],
        },
      ],
    },
    {
      id: 'time',
      title: 'Time and language',
      description: 'Which clock kick-off times use.',
      icon: Globe,
      summary: (s) => timeZoneCity(s.appearance.timeZone),
      branches: [
        {
          id: 'time',
          title: 'Time zone',
          description: 'All times in the app use this clock. The app is in English.',
          leaves: [
            leaf<string>({
              id: 'appearance-timeZone',
              path: 'appearance.timeZone',
              title: 'Time zone',
              description: 'The clock used for kick-off times.',
              help: 'Kick-off times and bet times are shown in this time zone. Search for your city.',
              synonyms: ['time', 'clock', 'timezone', 'zone', 'city', 'language', 'stockholm'],
              control: { type: 'timezone' },
              preview: true,
              fruit: (v) => {
                const now = timeIn(v);
                return `Times show in ${timeZoneCity(v)} time${now ? `. It is ${now} there now` : ''}.`;
              },
              summary: (v) => timeZoneCity(v),
            }),
          ],
        },
      ],
    },
    {
      id: 'text',
      title: 'Text size',
      description: 'Make all words bigger.',
      icon: Type,
      summary: (s) => `${s.appearance.textScale}%`,
      branches: [
        {
          id: 'text',
          title: 'Size',
          description: 'Everything in the app grows with it.',
          leaves: [
            leaf<number>({
              id: 'appearance-textScale',
              path: 'appearance.textScale',
              title: 'Text size',
              description: 'Normal, bigger or biggest.',
              help: 'Makes every word and button in the app bigger. Good for small screens or tired eyes.',
              synonyms: ['font', 'text', 'size', 'zoom', 'bigger', 'readability'],
              control: {
                type: 'segmented',
                options: [
                  { value: 100, label: 'Normal' },
                  { value: 115, label: 'Bigger' },
                  { value: 130, label: 'Biggest' },
                ],
              },
              preview: true,
              fruit: (v) => (v === 100 ? 'Text is at normal size (100%).' : `Text is ${v}% of normal size.`),
              summary: (v) => `${v}%`,
            }),
          ],
        },
      ],
    },
    {
      id: 'motion',
      title: 'Motion',
      description: 'Choose how much the screen moves.',
      icon: Clock,
      summary: (s) => ({ SYSTEM: 'Like my device', REDUCED: 'Reduced', FULL: 'Full' })[s.appearance.motion],
      branches: [
        {
          id: 'motion',
          title: 'Animations',
          description: 'Some people feel unwell with moving screens. Reduce them here.',
          leaves: [
            leaf<string>({
              id: 'appearance-motion',
              path: 'appearance.motion',
              title: 'Motion',
              description: 'Follow my device, reduce, or full.',
              help: '"Like my device" uses the setting on your phone or computer. "Reduced" fades instead of movement: nothing slides or draws itself in.',
              synonyms: ['animation', 'motion', 'movement', 'reduce motion', 'accessibility'],
              control: {
                type: 'segmented',
                options: [
                  { value: 'SYSTEM', label: 'Like my device' },
                  { value: 'REDUCED', label: 'Reduced' },
                  { value: 'FULL', label: 'Full' },
                ],
              },
              preview: true,
              fruit: (v) => MOTION_WORDS[v] ?? v,
              summary: (v) => ({ SYSTEM: 'Like my device', REDUCED: 'Reduced', FULL: 'Full' })[v] ?? v,
            }),
          ],
        },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// The field and lookups
// ---------------------------------------------------------------------------

const fieldCache = new WeakMap<object, readonly Orchard[]>();

/**
 * The four orchards. The Strategies topic is built from the registry that GET /v1/meta sent, so
 * this needs the app constants to be loaded (the Settings page waits for them).
 */
export function getSettingsField(): readonly Orchard[] {
  const meta = getMeta();
  let field = fieldCache.get(meta);
  if (!field) {
    field = [moneyOrchard, buildPicksOrchard(meta.strategies), alertsOrchard, appearanceOrchard];
    fieldCache.set(meta, field);
  }
  return field;
}

export interface LeafLocation {
  orchard: Orchard;
  tree: Tree;
  branch: Branch;
  leaf: Leaf;
}

export function allLeaves(): LeafLocation[] {
  const out: LeafLocation[] = [];
  for (const orchard of getSettingsField())
    for (const tree of orchard.trees)
      for (const branch of tree.branches) for (const l of branch.leaves) out.push({ orchard, tree, branch, leaf: l });
  return out;
}

export function findOrchard(id: string | undefined): Orchard | undefined {
  return getSettingsField().find((o) => o.id === id);
}

export function findTree(orchardId: string | undefined, treeId: string | undefined): Tree | undefined {
  return findOrchard(orchardId)?.trees.find((t) => t.id === treeId);
}

export function findLeaf(id: string): LeafLocation | undefined {
  return allLeaves().find((l) => l.leaf.id === id);
}

/** True only when a real (not demo) bookmaker is connected and can place bets. */
export function isLiveUnlocked(accounts: BookmakerAccount[]): boolean {
  return accounts.some(
    (a) =>
      a.dataSource === 'LIVE' &&
      a.connection === 'CONNECTED' &&
      a.capabilities.some((c) => c.capability === 'BET_PLACEMENT' && c.status === 'SUPPORTED'),
  );
}

export function treeHref(orchardId: string, treeId?: string): string {
  return treeId ? `/settings/${orchardId}/${treeId}` : `/settings/${orchardId}`;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchHit extends LeafLocation {
  score: number;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Find leaves by name, description or synonyms. Every word of the query must
 * appear somewhere; title and synonym hits rank first.
 */
export function searchLeaves(query: string, limit = 8): SearchHit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const words = q.split(' ');
  const hits: SearchHit[] = [];
  for (const loc of allLeaves()) {
    const title = norm(loc.leaf.title);
    const syn = norm((loc.leaf.synonyms ?? []).join(' | '));
    const desc = norm(`${loc.leaf.description} ${loc.leaf.help}`);
    const where = norm(`${loc.tree.title} ${loc.branch.title} ${loc.orchard.title}`);
    const hay = `${title} ${syn} ${desc} ${where}`;
    if (!words.every((w) => hay.includes(w))) continue;
    let score = 0;
    if (title.includes(q)) score += 10;
    if (syn.includes(q)) score += 8;
    if (title.startsWith(q)) score += 3;
    for (const w of words) {
      if (title.includes(w)) score += 3;
      if (syn.includes(w)) score += 2;
      if (where.includes(w)) score += 1;
      if (desc.includes(w)) score += 1;
    }
    hits.push({ ...loc, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
