/**
 * Revalidation at the moment the user clicks ACCEPT BET.
 *
 * - BLOCKED: the bet cannot go ahead at all (tip expired, no price, market
 *   suspended or closed, market gone).
 * - NEEDS_REAPPROVAL: the bet could go ahead, but the terms the user saw have
 *   changed (odds dropped more than the allowed tolerance, or the line,
 *   selection, settlement rules, player or bookmaker changed). Nothing is
 *   submitted; the user must look again.
 * - OK: go ahead. Odds going UP is fine: we accept the better price and record it.
 */
import { D, type DecimalInput, dec, fmt4, oddsDec } from './decimal.js';
import type { MarketSpec, OddsQuote, Recommendation, Settings } from './schemas.js';

export type RevalidationCode =
  | 'EXPIRED'
  | 'NO_PRICE'
  | 'MARKET_SUSPENDED'
  | 'MARKET_CLOSED'
  | 'MARKET_GONE'
  | 'ODDS_DROPPED'
  | 'LINE_CHANGED'
  | 'SELECTION_CHANGED'
  | 'SETTLEMENT_CHANGED'
  | 'PLAYER_CHANGED'
  | 'BOOKMAKER_CHANGED'
  | 'MARKET_TYPE_CHANGED';

export type RevalidationResult =
  | {
      status: 'OK';
      /** Odds the bet will be placed at (current price). */
      acceptedOdds: string;
      /** Relative change from the odds the user saw, 4 dp. */
      oddsChange: string;
      notes: string[];
    }
  | { status: 'NEEDS_REAPPROVAL'; code: RevalidationCode; reason: string; newOdds: string | null }
  | { status: 'BLOCKED'; code: RevalidationCode; reason: string };

export interface RevalidateInput {
  recommendation: Recommendation;
  /** Latest price for the same selection; null if none could be fetched. */
  currentQuote: OddsQuote | null;
  /** Latest market terms; null if the market no longer exists. */
  currentMarket: MarketSpec | null;
  /** Player the current market refers to; defaults to the recommendation's player. */
  currentPlayerId?: string;
  settings: Settings;
  now: string;
  /** Odds the user saw when clicking ACCEPT BET. */
  seenOdds: DecimalInput;
}

const normaliseLine = (line: string | null): string | null => (line === null ? null : new D(line).toString());

export function revalidate(input: RevalidateInput): RevalidationResult {
  const { recommendation: rec, currentQuote: q, currentMarket: m, settings, now } = input;
  const nowMs = Date.parse(now);
  const ageMinutes = (nowMs - Date.parse(rec.createdAtUtc)) / 60000;

  if (!Number.isFinite(nowMs) || nowMs >= Date.parse(rec.expiresAtUtc) || ageMinutes > settings.picks.maxRecommendationAgeMinutes) {
    return { status: 'BLOCKED', code: 'EXPIRED', reason: 'This tip has expired. Things may have changed, so we do not bet on it.' };
  }
  if (!q) {
    return { status: 'BLOCKED', code: 'NO_PRICE', reason: 'We could not get a fresh price from the bookmaker, so nothing was placed.' };
  }
  if (q.marketStatus === 'SUSPENDED') {
    return { status: 'BLOCKED', code: 'MARKET_SUSPENDED', reason: 'The bookmaker has paused this bet for now. Try again later.' };
  }
  if (q.marketStatus === 'CLOSED') {
    return { status: 'BLOCKED', code: 'MARKET_CLOSED', reason: 'The bookmaker has closed this bet. It can no longer be placed.' };
  }
  if (!m) {
    return { status: 'BLOCKED', code: 'MARKET_GONE', reason: 'This bet is no longer offered by the bookmaker.' };
  }

  const reapprove = (code: RevalidationCode, reason: string): RevalidationResult => ({
    status: 'NEEDS_REAPPROVAL',
    code,
    reason,
    newOdds: q.odds,
  });

  if (q.bookmaker !== rec.quote.bookmaker) {
    return reapprove('BOOKMAKER_CHANGED', `The price now comes from ${q.bookmaker} instead of ${rec.quote.bookmaker}. Please check again.`);
  }
  if ((input.currentPlayerId ?? rec.player.id) !== rec.player.id) {
    return reapprove('PLAYER_CHANGED', 'The bet now refers to a different player. Please check again.');
  }
  if (m.type !== rec.market.type) {
    return reapprove('MARKET_TYPE_CHANGED', 'The type of bet has changed. Please check again.');
  }
  if (normaliseLine(m.line) !== normaliseLine(rec.market.line)) {
    return reapprove('LINE_CHANGED', `The line moved from ${rec.market.line ?? 'none'} to ${m.line ?? 'none'}. Please check again.`);
  }
  if (m.selection !== rec.market.selection) {
    return reapprove('SELECTION_CHANGED', `The pick changed from ${rec.market.selection} to ${m.selection}. Please check again.`);
  }
  if (m.settlementRules.trim() !== rec.market.settlementRules.trim()) {
    return reapprove('SETTLEMENT_CHANGED', 'The rules for how this bet is paid out have changed. Please read them again.');
  }

  const seen = oddsDec(input.seenOdds, 'seen odds');
  const current = oddsDec(q.odds, 'current odds');
  const change = current.minus(seen).div(seen);
  const tolerance = dec(settings.picks.maxOddsMovement, 'max odds movement');
  if (change.lt(tolerance.neg())) {
    return reapprove(
      'ODDS_DROPPED',
      `The odds dropped from ${seen.toFixed(2)} to ${current.toFixed(2)}. That is more than your allowed ${tolerance.mul(100).toDecimalPlaces(1).toString()}% drop, so please check again.`,
    );
  }
  const notes: string[] = [];
  if (change.gt(0)) notes.push(`Good news: the odds went up from ${seen.toFixed(2)} to ${current.toFixed(2)}. We take the better price.`);
  else if (change.lt(0)) notes.push(`The odds dipped slightly from ${seen.toFixed(2)} to ${current.toFixed(2)}, which is within your limit.`);
  return { status: 'OK', acceptedOdds: q.odds, oddsChange: fmt4(change), notes };
}
