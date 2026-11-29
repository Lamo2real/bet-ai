/**
 * Risk checks run before any bet is submitted (paper or live).
 * The first failing rule wins. Messages are written so a 12-year-old
 * understands why the bet was stopped.
 *
 * Allowed lists:
 * - `picks.markets`: only listed markets are allowed (an empty list allows none).
 * - `picks.bookmakers` and `picks.competitions`: an EMPTY list means "all
 *   allowed"; a non-empty list allows only the names in it.
 */
import { type DecimalInput, dec, fmtStake } from './decimal.js';
import type { MarketType, Money, Settings } from './schemas.js';

export type RiskCode =
  | 'GLOBAL_STOP'
  | 'INVALID_STAKE'
  | 'CURRENCY_MISMATCH'
  | 'MAX_STAKE'
  | 'MAX_EXPOSURE'
  | 'DAILY_LOSS'
  | 'MAX_BETS_PER_DAY'
  | 'LOW_CONFIDENCE'
  | 'LOW_VALUE'
  | 'TOO_OLD'
  | 'BOOKMAKER_NOT_ALLOWED'
  | 'COMPETITION_NOT_ALLOWED'
  | 'MARKET_NOT_ALLOWED';

export type RiskResult = { ok: true } | { ok: false; code: RiskCode; message: string };

export interface RiskInput {
  settings: Settings;
  stake: Money;
  /** Money already riding on open bets. */
  openExposure: Money;
  /** Money lost today so far, as a positive number ("0.00" if none). */
  todaysLoss: Money;
  betsToday: number;
  confidence: number;
  expectedValue: DecimalInput;
  recommendationCreatedAt: string;
  now: string;
  bookmaker: string;
  competition: string;
  market: MarketType;
}

const fail = (code: RiskCode, message: string): RiskResult => ({ ok: false, code, message });

export function checkRisk(input: RiskInput): RiskResult {
  const { settings: s } = input;
  const cur = s.money.currency;
  const money = (x: DecimalInput): string => `${cur} ${fmtStake(dec(x))}`;

  if (s.money.globalStop) {
    return fail('GLOBAL_STOP', 'Betting is paused because the STOP BETTING switch is on.');
  }
  for (const m of [input.stake, input.openExposure, input.todaysLoss]) {
    if (m.currency !== cur) {
      return fail('CURRENCY_MISMATCH', `This uses ${m.currency}, but your account is set to ${cur}. We stopped it to be safe.`);
    }
  }
  const stake = dec(input.stake.amount, 'stake');
  if (stake.lte(0)) return fail('INVALID_STAKE', 'The stake is zero, so there is nothing to bet.');

  const maxStake = dec(s.money.limits.maxStakePerBet);
  if (stake.gt(maxStake)) {
    return fail('MAX_STAKE', `This bet (${money(stake)}) is bigger than your limit for one bet (${money(maxStake)}).`);
  }
  const maxExposure = dec(s.money.limits.maxOpenExposure);
  const exposureAfter = dec(input.openExposure.amount).plus(stake);
  if (exposureAfter.gt(maxExposure)) {
    return fail(
      'MAX_EXPOSURE',
      `You already have ${money(input.openExposure.amount)} on open bets. Adding this would go over your limit of ${money(maxExposure)}.`,
    );
  }
  const maxLoss = dec(s.money.limits.maxDailyLoss);
  const loss = dec(input.todaysLoss.amount);
  if (loss.plus(stake).gt(maxLoss)) {
    return fail(
      'DAILY_LOSS',
      `You lost ${money(loss)} today. If this bet loses too, you would pass your daily loss limit of ${money(maxLoss)}.`,
    );
  }
  if (input.betsToday >= s.money.limits.maxBetsPerDay) {
    return fail('MAX_BETS_PER_DAY', `You already made ${input.betsToday} bets today. Your limit is ${s.money.limits.maxBetsPerDay}.`);
  }
  if (input.confidence < s.picks.minConfidence) {
    return fail(
      'LOW_CONFIDENCE',
      `We only trust this analysis ${input.confidence} out of 100. You asked for at least ${s.picks.minConfidence}.`,
    );
  }
  const ev = dec(input.expectedValue, 'expected value');
  const minEv = dec(s.picks.minExpectedValue);
  if (ev.lt(minEv)) {
    return fail(
      'LOW_VALUE',
      `The price is not good enough. Expected value is ${ev.mul(100).toDecimalPlaces(1).toString()}%, you asked for at least ${minEv.mul(100).toDecimalPlaces(1).toString()}%.`,
    );
  }
  const ageMinutes = (Date.parse(input.now) - Date.parse(input.recommendationCreatedAt)) / 60000;
  if (!Number.isFinite(ageMinutes) || ageMinutes > s.picks.maxRecommendationAgeMinutes) {
    return fail('TOO_OLD', `This tip is too old. Tips expire after ${s.picks.maxRecommendationAgeMinutes} minutes because things change fast.`);
  }
  if (s.picks.bookmakers.length > 0 && !s.picks.bookmakers.includes(input.bookmaker)) {
    return fail('BOOKMAKER_NOT_ALLOWED', `${input.bookmaker} is not on your list of allowed bookmakers.`);
  }
  if (s.picks.competitions.length > 0 && !s.picks.competitions.includes(input.competition)) {
    return fail('COMPETITION_NOT_ALLOWED', `${input.competition} is not on your list of allowed competitions.`);
  }
  if (!s.picks.markets.includes(input.market)) {
    return fail('MARKET_NOT_ALLOWED', 'You switched off this type of bet in Settings.');
  }
  return { ok: true };
}
