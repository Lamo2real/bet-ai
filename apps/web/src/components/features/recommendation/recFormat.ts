import Decimal from 'decimal.js';
import type { Money, Recommendation } from '../../../api/types';
import { formatKickoff } from '../../../lib/format';

/** "Sat 30 Nov, 15:00" in the user's time zone. */
export function formatClock(iso: string, timeZone: string): string {
  return formatKickoff(iso, timeZone).absolute;
}

/** stake x odds, as Money (decimal-safe). */
export function returnFor(stake: Money, odds: string): Money {
  try {
    return { amount: new Decimal(stake.amount).times(odds).toFixed(2, Decimal.ROUND_DOWN), currency: stake.currency };
  } catch {
    return { amount: '0.00', currency: stake.currency };
  }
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
