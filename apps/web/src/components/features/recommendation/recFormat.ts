import Decimal from 'decimal.js';
import type { Money, Recommendation } from '../../../api/types';
import { formatKickoff } from '../../../lib/format';

/** "Sat 30 Nov, 15:00" in the user's time zone. */
export function formatClock(iso: string, timeZone: string): string {
  return formatKickoff(iso, timeZone).absolute;
}

/**
 * stake x odds, as Money (decimal-safe). Rounded half to even to the cent, like the backend
 * (core/odds.py potential_return and fmt_money), so the figure you confirm is the one stored.
 */
export function returnFor(stake: Money, odds: string): Money {
  try {
    return { amount: new Decimal(stake.amount).times(odds).toFixed(2, Decimal.ROUND_HALF_EVEN), currency: stake.currency };
  } catch {
    return { amount: '0.00', currency: stake.currency };
  }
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
 * terms it is worked out with {@link returnFor}.
 */
export function returnForTerms(rec: Pick<Recommendation, 'proposedStake' | 'quote' | 'potentialReturn'>, stake: Money, odds: string): Money {
  const priced =
    stake.currency === rec.proposedStake.currency &&
    sameDecimal(stake.amount, rec.proposedStake.amount) &&
    sameDecimal(odds, rec.quote.odds) &&
    rec.potentialReturn.currency === stake.currency;
  return priced ? rec.potentialReturn : returnFor(stake, odds);
}

/** 0 to 100 for bar widths (display only, never used for money). */
export function probabilityPercent(p: string | null | undefined): number {
  if (!p) return 0;
  try {
    return new Decimal(p).times(100).toNumber();
  } catch {
    return 0;
  }
}

export function matchTitle(rec: Pick<Recommendation, 'fixture'>): string {
  return `${rec.fixture.homeTeam} vs ${rec.fixture.awayTeam}`;
}

/** "Jon Demo: Over 0.5 shots on target" */
export function betTitle(rec: Pick<Recommendation, 'player' | 'market'>): string {
  return `${rec.player.name}: ${rec.market.label}`;
}
