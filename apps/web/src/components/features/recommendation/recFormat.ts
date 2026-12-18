import Decimal from 'decimal.js';
import type { Money, Recommendation } from '../../../api/types';
import { formatKickoff, formatProbabilityPlain } from '../../../lib/format';
import { RECOMMENDATION_STATUS_INFO, UNSURE_TEXT } from '../common/labels';

/** "Sat 30 Nov, 15:00" in the user's time zone. */
export function formatClock(iso: string, timeZone: string): string {
  return formatKickoff(iso, timeZone).absolute;
}

/**
 * stake x odds, as Money, or null when either is not a number. Rounded to the cent with
 * ROUND_HALF_EVEN, the rule the backend uses for every amount it shows (core/decimals.py fmt_money), so
 * a figure worked out here for new terms matches the one the server sends for the same bet. Only for
 * terms the server has not priced: for the pick as offered, show rec.potentialReturn.
 */
export function returnFor(stake: Money, odds: string): Money | null {
  let amount: Decimal;
  try {
    amount = new Decimal(stake.amount).times(new Decimal(odds));
  } catch {
    return null;
  }
  if (!amount.isFinite()) return null;
  return { amount: amount.toFixed(2, Decimal.ROUND_HALF_EVEN), currency: stake.currency };
}

/** A chance, one way everywhere on a pick: "47% (about 5 in 10)", "14% (about 1 in 7)". */
export function formatChance(p: string | null | undefined): string {
  const plain = formatProbabilityPlain(p);
  const comma = plain.indexOf(', ');
  return comma === -1 ? plain : `${plain.slice(0, comma)} (${plain.slice(comma + 2)})`;
}

/** Decimal string equality (never as numbers). False when either side is not a number. */
function sameDecimal(a: string, b: string): boolean {
  try {
    return new Decimal(a).equals(b);
  } catch {
    return false;
  }
}

/**
 * What the bet pays back if it wins. When the stake and odds are the ones the API priced the pick at,
 * this is the API's own `potentialReturn` (the same figure as on the card and in My bets); for other
 * terms it is worked out with {@link returnFor}, and null when a figure is not a number.
 */
export function returnForTerms(
  rec: Pick<Recommendation, 'proposedStake' | 'quote' | 'potentialReturn'>,
  stake: Money,
  odds: string,
): Money | null {
  const priced =
    stake.currency === rec.proposedStake.currency &&
    sameDecimal(stake.amount, rec.proposedStake.amount) &&
    sameDecimal(odds, rec.quote.odds) &&
    rec.potentialReturn.currency === stake.currency;
  return priced ? rec.potentialReturn : returnFor(stake, odds);
}

export function matchTitle(rec: Pick<Recommendation, 'fixture'>): string {
  return `${rec.fixture.homeTeam} vs ${rec.fixture.awayTeam}`;
}

/** "Jon Demo: Over 0.5 shots on target" */
export function betTitle(rec: Pick<Recommendation, 'player' | 'market'>): string {
  return `${rec.player.name}: ${rec.market.label}`;
}

export type AcceptBlockKind = 'status' | 'unsure' | 'sending' | 'stopped' | 'paused' | 'closed';

export interface AcceptBlock {
  kind: AcceptBlockKind;
  /** Plain words. 'stopped' gets a settings link next to it from the card. */
  text: string;
}

export interface AcceptBlockInput {
  status: Recommendation['status'];
  /** The deadline has passed. */
  expired: boolean;
  /** The last ACCEPT BET had an unclear answer (SUBMISSION_UNKNOWN). */
  lockedUnknown: boolean;
  /** The last ACCEPT BET is still being sent. */
  lockedSending: boolean;
  globalStop: boolean;
  marketStatus: Recommendation['quote']['marketStatus'];
}

/**
 * Why ACCEPT BET cannot be pressed, in plain words, or null when it can. The first reason wins.
 *
 * Null for a waiting pick that ran out of time (and has no unclear answer): the card replaces the whole
 * decision area with its "Ran out of time" note then, so no block line is shown, and the button is not
 * drawn at all. An unclear answer outranks the deadline, because it is the one thing that must stay
 * visible: the bet may exist.
 */
export function acceptBlockReason(input: AcceptBlockInput): AcceptBlock | null {
  const { status, expired, lockedUnknown, lockedSending, globalStop, marketStatus } = input;
  if (status !== 'AWAITING_USER') {
    const info = RECOMMENDATION_STATUS_INFO[status];
    return { kind: 'status', text: `${info.label}. ${info.explain}` };
  }
  if (lockedUnknown) return { kind: 'unsure', text: UNSURE_TEXT.explain };
  if (expired) return null;
  if (lockedSending) return { kind: 'sending', text: 'Your bet is being sent. You will see the answer in My bets in a moment.' };
  if (globalStop) return { kind: 'stopped', text: 'Stop betting is on, so nothing can be placed.' };
  if (marketStatus === 'SUSPENDED') return { kind: 'paused', text: 'The bookmaker has paused this bet for now. Try again in a moment.' };
  if (marketStatus !== 'OPEN') return { kind: 'closed', text: 'The bookmaker has closed this bet.' };
  return null;
}
