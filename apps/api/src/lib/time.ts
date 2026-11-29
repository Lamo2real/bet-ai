/** Time helpers. All stored times are UTC (timestamptz); local days use the user's IANA time zone. */
export const systemClock = (): Date => new Date();

export const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();

export const isoOrNull = (d: Date | string | null | undefined): string | null => (d == null ? null : iso(d));

/** Offset in ms of `timeZone` from UTC at the given instant. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant at which the local calendar day containing `now` began in `timeZone`. Falls back to UTC for an unknown zone. */
export function startOfLocalDay(now: Date, timeZone: string): Date {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const local = new Date(now.getTime() + zoneOffsetMs(now, tz));
  const localMidnightAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // Convert local midnight back to a real instant (use the offset at that instant to handle DST).
  const guess = new Date(localMidnightAsUtc - zoneOffsetMs(now, tz));
  return new Date(localMidnightAsUtc - zoneOffsetMs(guess, tz));
}
