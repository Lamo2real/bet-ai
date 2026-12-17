import raw from './releases.json';

/**
 * Release notes shown after an update (whatsnew/WhatsNewProvider.tsx).
 *
 * HOW TO ADD ONE: put a new object at the TOP of releases.json, in plain words, for a person who has
 * never used the app: what is new, what got better, what was removed or fixed. `path` and `anchor`
 * (optional) let the "Go to ..." button open the page and light up the element that has `data-whatsnew="<anchor>"`.
 * Every change to what a person sees or can do needs an entry in the same branch.
 */
export type ChangeKind = 'new' | 'improved' | 'removed' | 'fixed';

export interface Change {
  id: string;
  kind: ChangeKind;
  /** One short line. */
  title: string;
  /** What it means for the person, in plain words. */
  plain: string;
  /** Page that holds the thing (for the "Go to ..." button and the walk-through). */
  path?: string;
  /** Value of `data-whatsnew` on the element to light up. */
  anchor?: string;
}

export interface Release {
  id: string;
  date: string;
  title: string;
  changes: Change[];
}

export const KIND_LABEL: Record<ChangeKind, string> = {
  new: 'New',
  improved: 'Better',
  removed: 'Removed',
  fixed: 'Fixed',
};

/** Newest first. */
export const RELEASES: Release[] = raw as Release[];

/**
 * The releases a person has not seen yet. `seenId` is the newest release they saw: null means a first
 * visit (nothing to show, they have no earlier version to compare with). An id that is not in the list
 * any more shows the newest release only.
 */
export function unseenReleases(releases: readonly Release[], seenId: string | null): Release[] {
  if (seenId === null || releases.length === 0) return [];
  const at = releases.findIndex((r) => r.id === seenId);
  if (at === -1) return releases.slice(0, 1);
  return releases.slice(0, at);
}

/** Changes that can be shown on a page (they have a path and an anchor). */
export function showable(changes: readonly Change[]): Change[] {
  return changes.filter((c) => c.path && c.anchor);
}
