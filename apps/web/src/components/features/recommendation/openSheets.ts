/**
 * Which picks have their ACCEPT BET sheet open right now. The picks list reads this so a background
 * refetch never takes away a card (and with it the sheet, possibly mid-send) while the sheet is open:
 * the card stays where it is until the sheet closes (pages/picks/heldList.ts). The sheet cannot close
 * while a bet is being sent, so "open" covers every step that is not idle.
 */
import { useSyncExternalStore } from 'react';

const open = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

function emit() {
  snapshot = new Set(open.keys());
  listeners.forEach((l) => l());
}

/** Mark the sheet of `id` as open. Counted, so two hosts of one pick never release each other. */
export function holdSheet(id: string): void {
  open.set(id, (open.get(id) ?? 0) + 1);
  emit();
}

export function releaseSheet(id: string): void {
  const n = open.get(id);
  if (n === undefined) return;
  if (n <= 1) open.delete(id);
  else open.set(id, n - 1);
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Ids of picks whose sheet is open. A new Set only when it changes. */
export function useOpenSheets(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

/** Test helper. */
export function resetOpenSheets(): void {
  open.clear();
  emit();
}
