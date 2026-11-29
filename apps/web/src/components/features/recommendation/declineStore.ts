/**
 * DON'T BET with undo.
 *
 * Clicking DON'T BET hides the pick straight away, but the reject request is
 * only sent after the undo window (5 s). The pending list lives outside React
 * so it survives the card unmounting (filters, navigation) and the Undo
 * button in the toast keeps working.
 */
import { useSyncExternalStore } from 'react';
import type { RejectReason } from '../common/labels';

export const UNDO_WINDOW_MS = 5000;

export interface PendingDecline {
  id: string;
  /** When the request will be sent (epoch ms). */
  sendAt: number;
  reason?: RejectReason;
  /** True once the request went out (undo no longer possible). */
  sent: boolean;
}

type Sender = (id: string, reason: RejectReason | undefined) => void;

const pending = new Map<string, PendingDecline>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const senders = new Map<string, Sender>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, PendingDecline> = new Map();

function emit() {
  snapshot = new Map(pending);
  listeners.forEach((l) => l());
}

function fire(id: string) {
  const item = pending.get(id);
  const send = senders.get(id);
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (!item || item.sent || !send) return;
  pending.set(id, { ...item, sent: true });
  senders.delete(id);
  emit();
  send(id, item.reason);
}

/** Start the undo window. `send` is called once when it ends (unless undone). */
export function scheduleDecline(id: string, send: Sender, windowMs = UNDO_WINDOW_MS): void {
  clearTimeout(timers.get(id));
  senders.set(id, send);
  pending.set(id, { id, sendAt: Date.now() + windowMs, sent: false });
  timers.set(
    id,
    setTimeout(() => fire(id), windowMs),
  );
  emit();
}

/** Undo: true when it was still in time. */
export function undoDecline(id: string): boolean {
  const item = pending.get(id);
  if (!item || item.sent) return false;
  clearTimeout(timers.get(id));
  timers.delete(id);
  senders.delete(id);
  pending.delete(id);
  emit();
  return true;
}

/** Optional reason chip. Sent together with the decline when the window ends. */
export function setDeclineReason(id: string, reason: RejectReason | undefined): void {
  const item = pending.get(id);
  if (!item || item.sent) return;
  pending.set(id, { ...item, reason });
  emit();
}

/** Send now (used when the user picks a reason and says "Send"). */
export function sendDeclineNow(id: string): void {
  fire(id);
}

/** The server confirmed (or refused): forget it so the list shows the real state. */
export function clearDecline(id: string): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  senders.delete(id);
  if (pending.delete(id)) emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function usePendingDeclines(): ReadonlyMap<string, PendingDecline> {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

export function usePendingDecline(id: string): PendingDecline | undefined {
  return usePendingDeclines().get(id);
}

/** Test helper. */
export function resetDeclines(): void {
  timers.forEach((t) => clearTimeout(t));
  timers.clear();
  senders.clear();
  pending.clear();
  emit();
}
