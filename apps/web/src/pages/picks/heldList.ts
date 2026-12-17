/**
 * The picks list never changes under the person reading it.
 *
 * - A new pick that arrives with a background refetch is held back, behind a quiet "2 new picks, show
 *   them" pill, instead of being inserted above the card in view.
 * - A pick that runs out of time stays where it is (the card shows it ran out) until the next manual
 *   refresh, even when the server has already dropped it from the list.
 * - A pick whose ACCEPT BET sheet is open stays where it is until the sheet closes, whatever the server
 *   says, so a refetch can never take the sheet (or the answer of a bet being sent) away.
 * - Anything else the server dropped (accepted, skipped and sent, closed) leaves at once, as before.
 *
 * A new filter, or the first answer, shows the server's list as it is. Pure functions, for tests.
 */
import type { Recommendation } from '../../api/types';

export interface HeldList {
  /** The filter the list belongs to. A new key starts over. */
  key: string;
  /** What is on screen, in screen order. */
  shown: Recommendation[];
  /** New picks waiting behind the pill, in server order. */
  held: Recommendation[];
  /** Ids that ran out of time and were cleared by a manual refresh: they stay away. */
  cleared: string[];
}

export function hasRunOut(rec: Pick<Recommendation, 'expiresAtUtc'>, nowMs: number): boolean {
  const t = new Date(rec.expiresAtUtc).getTime();
  return Number.isFinite(t) && t <= nowMs;
}

/** Fold the server's latest list into what is on screen. */
export function reconcileHeld(
  prev: HeldList | null,
  key: string,
  data: Recommendation[],
  nowMs: number,
  pinned: ReadonlySet<string> = new Set(),
): HeldList {
  if (!prev || prev.key !== key) return { key, shown: data, held: [], cleared: [] };
  const cleared = new Set(prev.cleared);
  const incoming = data.filter((r) => !cleared.has(r.id));
  // Nothing on screen to disturb: show what came.
  if (prev.shown.length === 0) return { key, shown: incoming, held: [], cleared: prev.cleared };
  const byId = new Map(incoming.map((r) => [r.id, r]));
  const shown: Recommendation[] = [];
  for (const r of prev.shown) {
    const fresh = byId.get(r.id);
    if (fresh) shown.push(fresh);
    else if (hasRunOut(r, nowMs)) shown.push(r); // ran out: stays in place until a manual refresh
    else if (pinned.has(r.id)) shown.push(r); // its accept sheet is open: stays until the sheet closes
  }
  const onScreen = new Set(shown.map((r) => r.id));
  const held = incoming.filter((r) => !onScreen.has(r.id));
  return { key, shown, held, cleared: prev.cleared };
}

/**
 * Manual refresh: picks that ran out of time leave, held picks come in (in server order).
 * Returns the new state and the ids that arrived, for their entrance.
 */
export function commitHeld(state: HeldList, data: Recommendation[], nowMs: number): { next: HeldList; arrived: string[] } {
  const leaving = state.shown.filter((r) => hasRunOut(r, nowMs)).map((r) => r.id);
  const cleared = Array.from(new Set([...state.cleared, ...leaving]));
  const gone = new Set(cleared);
  const before = new Set(state.shown.map((r) => r.id));
  const shown = data.filter((r) => !gone.has(r.id));
  const arrived = shown.filter((r) => !before.has(r.id)).map((r) => r.id);
  return { next: { key: state.key, shown, held: [], cleared }, arrived };
}

/** "1 new pick, show them" / "3 new picks, show them". */
export function heldPillLabel(newCount: number, ranOutCount: number): string | null {
  if (newCount > 0) return `${newCount} new ${newCount === 1 ? 'pick' : 'picks'}, show ${newCount === 1 ? 'it' : 'them'}`;
  if (ranOutCount > 0) return `Clear ${ranOutCount === 1 ? 'the pick that' : `${ranOutCount} picks that`} ran out of time`;
  return null;
}

/** Entrance of arrived picks: an 8 px rise with 40 ms between them, the first 5 only. */
export const ARRIVAL_CAP = 5;
export function arrivalIndex(arrived: readonly string[], id: string): number | null {
  const i = arrived.indexOf(id);
  return i >= 0 && i < ARRIVAL_CAP ? i : null;
}

/**
 * The picks of one match together, the matches in the order their first pick comes in the list (and the
 * picks of a match in list order), so the match line is said once above them instead of on every card.
 */
export function groupByMatch(recs: readonly Recommendation[]): { rec: Recommendation; firstOfMatch: boolean }[] {
  const byMatch = new Map<string, Recommendation[]>();
  for (const r of recs) {
    const list = byMatch.get(r.fixture.id);
    if (list) list.push(r);
    else byMatch.set(r.fixture.id, [r]);
  }
  return [...byMatch.values()].flatMap((list) => list.map((rec, i) => ({ rec, firstOfMatch: i === 0 })));
}
