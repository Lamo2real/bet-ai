import { Coins, FlaskConical, OctagonX, ShieldCheck } from 'lucide-react';
import Decimal from 'decimal.js';
import { parseDecimal } from '../../../lib/format';
import { ORCHARD_TITLE, kellyWords, money, roundDownText, validateMoney, validateWhole } from './format';
import { leaf, type Orchard } from './types';

const STAKE_METHOD_LABEL: Record<string, string> = {
  FIXED: 'Same amount every time',
  PERCENT_OF_BANKROLL: 'A share of my money',
  FRACTIONAL_KELLY: 'Kelly (sized by edge)',
};

/** The provider name GET /v1/accounts gives the practice wallet. */
const PAPER_WALLET_PROVIDER = 'Paper wallet';

export const moneyOrchard: Orchard = {
  id: 'money',
  number: 1,
  title: ORCHARD_TITLE.money,
  description: 'Paper or real money, bet size, limits and the emergency stop.',
  fruit: 'apple',
  accent: 'var(--orchard-apple)',
  summary: (s) =>
    `${s.money.globalStop ? 'Betting stopped' : s.money.mode === 'PAPER' ? 'Paper mode' : 'Real money'}, max ${money(s, s.money.limits.maxStakePerBet)} a bet`,
  trees: [
    {
      id: 'mode',
      title: 'Betting mode',
      description: 'Paper bets (practice, no real money) or real money.',
      icon: FlaskConical,
      summary: (s) => (s.money.mode === 'PAPER' ? 'Paper (practice)' : 'Real money'),
      branches: [
        {
          id: 'mode',
          title: 'Betting mode',
          leaves: [
            leaf<'PAPER' | 'LIVE'>({
              id: 'money-mode',
              path: 'money.mode',
              title: 'Betting mode',
              description: 'Paper (practice) or real money.',
              help: 'Every account starts in paper mode. Paper bets are tracked like real bets, so you can see how you would have done.',
              synonyms: ['paper', 'practice', 'live', 'real money', 'demo', 'simulation'],
              glossary: 'paperMode',
              control: { type: 'mode' },
              quietFruit: true,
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
          leaves: [
            leaf<string>({
              id: 'money-currency',
              path: 'money.currency',
              title: 'Currency',
              description: 'Which money your amounts and limits use.',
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
              // The server refuses a change while the practice wallet holds the currency now chosen,
              // so say so before anyone tries. A wallet in another currency can still be matched.
              disabledReason: (s, ctx) => {
                const wallet = ctx.accounts.find((a) => a.provider === PAPER_WALLET_PROVIDER);
                return wallet && wallet.currency === s.money.currency
                  ? `Your practice money is in ${wallet.currency}, so you cannot change the currency.`
                  : null;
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
              help: 'New accounts start with Kelly at a quarter: bets grow a little when the edge looks bigger, and your limits always cap them. "Same amount" is the simplest way.',
              synonyms: ['stake', 'bet size', 'money', 'amount', 'staking', 'how much'],
              glossary: 'stake',
              quietFruit: true,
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
              help: 'If it is higher than your "Biggest single bet" limit, the limit is used instead.',
              synonyms: ['stake', 'bet size', 'money', 'amount', 'fixed'],
              glossary: 'stake',
              control: { type: 'money' },
              visibleWhen: (s) => s.money.stake.method === 'FIXED',
              validate: (v) => validateMoney(v),
              fruit: (v, s) => {
                const d = parseDecimal(v);
                const cap = parseDecimal(s.money.limits.maxStakePerBet);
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
              help: '1% means 1 out of every 100. Small numbers are safer.',
              synonyms: ['stake', 'bet size', 'money', 'percent', 'bankroll'],
              glossary: 'stake',
              control: { type: 'decimal', min: '0.1', max: '100', suffix: '%', decimals: 2 },
              visibleWhen: (s) => s.money.stake.method === 'PERCENT_OF_BANKROLL',
              dangerTitle: 'Use a bigger share for each bet?',
              dangerConfirm: 'Yes, use this share',
              validate: (v) => {
                if (v.trim() === '') return 'Type a percent, for example 1.';
                const d = parseDecimal(v);
                if (!d) return 'That is not a number. Use digits and a dot, for example 1.5.';
                if (d.lt('0.1')) return 'The smallest share is 0.1%.';
                if (d.gt(100)) return 'You cannot use more than 100% of your money.';
                return null;
              },
              fruit: (v, s) => {
                const d = parseDecimal(v);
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
              help: 'Each bet is rounded down to a whole step, never up, so it never breaks a limit. If a bet would be smaller than one step, there is no bet.',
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
              help: 'This applies whatever the bet size method says. The smaller of this and "Biggest single bet" wins.',
              synonyms: ['stake', 'bet size', 'percent', 'bankroll', 'cap', 'share', 'maximum'],
              glossary: 'stake',
              control: { type: 'decimal', min: '0.1', max: '100', suffix: '%', decimals: 2 },
              dangerTitle: 'Allow bigger bets for your money?',
              dangerConfirm: 'Yes, raise the share',
              validate: (v) => {
                if (v.trim() === '') return 'Type a percent, for example 1.';
                const d = parseDecimal(v);
                if (!d) return 'That is not a number. Use digits and a dot, for example 1.5.';
                if (d.lt('0.1')) return 'The smallest share is 0.1%.';
                if (d.gt(100)) return 'A bet cannot use more than 100% of your money.';
                return null;
              },
              fruit: (v, s) => {
                const d = parseDecimal(v);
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
              help: 'It protects you from a bad run.',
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
          title: 'Bets per day',
          leaves: [
            leaf<number>({
              id: 'money-limits-maxBetsPerDay',
              path: 'money.limits.maxBetsPerDay',
              title: 'Bets per day',
              description: 'The most bets that can be placed in one day.',
              help: '0 means no bets at all.',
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
      summary: (s) => (s.money.globalStop ? 'On: betting stopped' : 'Off: betting allowed'),
      branches: [
        {
          id: 'stop',
          title: 'Stop betting',
          resettable: false,
          leaves: [
            leaf<boolean>({
              id: 'money-globalStop',
              path: 'money.globalStop',
              title: 'Stop betting',
              description: 'Blocks every new bet straight away.',
              help: 'Use it any time something feels wrong. Picks still arrive so you can read them.',
              synonyms: ['stop', 'pause', 'kill switch', 'emergency', 'panic', 'freeze'],
              glossary: 'globalStop',
              control: { type: 'stop' },
              dangerTitle: 'Allow betting again?',
              dangerConfirm: 'Yes, allow betting',
              fruit: (v) =>
                v
                  ? 'Betting is stopped. No bet can be placed, even if you press Accept.'
                  : 'Betting is allowed, but only inside your limits.',
              summary: (v) => (v ? 'On: stopped' : 'Off: allowed'),
            }),
          ],
        },
      ],
    },
  ],
};
