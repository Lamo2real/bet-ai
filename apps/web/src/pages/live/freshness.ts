const MINUTE = 60_000;

/**
 * How long lineup news stays fresh. Mirrors the defaults in backend/src/betai/ingestion/freshness.py:
 * within 1 hour of kick-off a lineup older than 15 minutes is stale, before that 6 hours.
 * Display only: the backend decides what a strategy may use.
 */
export const LINEUP_FRESH_NEAR_KICKOFF_MS = 15 * MINUTE;
export const LINEUP_NEAR_WINDOW_MS = 60 * MINUTE;
export const LINEUP_FRESH_DEFAULT_MS = 6 * 60 * MINUTE;

export interface Freshness {
  /** Share of the fresh window used up, 0 to 1, in whole minutes (the line moves once a minute). */
  used: number;
  expired: boolean;
  windowMs: number;
  /**
   * False once the match has kicked off, or when it is live, finished, postponed or cancelled. A lineup
   * does not go stale during or after a match, so there is no hairline and never an Expired state.
   */
  tracked: boolean;
}

export function lineupFreshness(updatedIso: string, kickoffIso: string, nowMs: number, status = 'SCHEDULED'): Freshness {
  const updated = Date.parse(updatedIso);
  const kickoff = Date.parse(kickoffIso);
  if (status !== 'SCHEDULED' || nowMs >= kickoff) {
    return { used: 0, expired: false, windowMs: LINEUP_FRESH_NEAR_KICKOFF_MS, tracked: false };
  }
  const nearKickoff = kickoff - nowMs <= LINEUP_NEAR_WINDOW_MS;
  const windowMs = nearKickoff ? LINEUP_FRESH_NEAR_KICKOFF_MS : LINEUP_FRESH_DEFAULT_MS;
  // Whole minutes only, so the hairline steps once a minute and never twitches every second.
  const ageMs = Math.max(0, Math.floor((nowMs - updated) / MINUTE) * MINUTE);
  const expired = ageMs >= windowMs;
  return { used: expired ? 1 : ageMs / windowMs, expired, windowMs, tracked: true };
}
