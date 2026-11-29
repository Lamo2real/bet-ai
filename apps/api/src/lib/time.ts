/** Time helpers. Everything is stored in UTC; "today" uses the user's time zone. */

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export const iso = (d: Date): string => d.toISOString();
export const isoOrNull = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** UTC instant of local midnight (start of "today") in the given IANA time zone. */
export function startOfLocalDay(now: Date, timeZone: string): Date {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const parts = (d: Date): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const p of new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(d)) {
      if (p.type !== 'literal') out[p.type] = Number(p.value);
    }
    return out;
  };
  const offsetMs = (d: Date): number => {
    const p = parts(d);
    const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
    return asUtc - Math.floor(d.getTime() / 1000) * 1000;
  };
  const p = parts(now);
  const localMidnightAsUtc = Date.UTC(p.year!, p.month! - 1, p.day!, 0, 0, 0);
  // Two passes handle days where the offset changes (daylight saving).
  let guess = localMidnightAsUtc - offsetMs(now);
  guess = localMidnightAsUtc - offsetMs(new Date(guess));
  return new Date(guess);
}
