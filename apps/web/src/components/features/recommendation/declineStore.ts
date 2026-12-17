/**
 * DON'T BET with undo.
 *
 * Clicking DON'T BET hides the pick straight away, but the reject request is
 * only sent after the undo window (10 s, PRD AC-77). The pending list lives
 * outside React so it survives the card unmounting (filters, navigation) and
 * the Undo button in the toast keeps working.
 *
 * Leaving the page (reload, close, tab hidden) sends every pending skip at once
 * with a keepalive request, so a skip is never silently lost. Undo is gone then.
 * The server keeps the first answer for a pick, so a reason can only be chosen
 * while the skip is still pending.
 */
import { useSyncExternalStore } from 'react';
import type { RejectReason } from '../common/labels';

export const UNDO_WINDOW_MS = 10_000;

export interface PendingDecline {
  id: string;
  /** When the request will be sent (epoch ms). */
  sendAt: number;
  reason?: RejectReason;
  /** True once the request went out (undo no longer possible). */
  sent: boolean;
}

export interface SendOptions {
  /** True when the page is going away: the request must survive it. */
  keepalive: boolean;
}

type Sender = (id: string, reason: RejectReason | undefined, options: SendOptions) => void;

const pending = new Map<string, PendingDecline>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const senders = new Map<string, Sender>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyMap<string, PendingDecline> = new Map();

function emit() {
  snapshot = new Map(pending);
  listeners.forEach((l) => l());
}

function fire(id: string, keepalive = false) {
  const item = pending.get(id);
  const send = senders.get(id);
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (!item || item.sent || !send) return;
  pending.set(id, { ...item, sent: true });
  senders.delete(id);
  emit();
  send(id, item.reason, { keepalive });
}

/** Send everything that is still waiting, now. Used when the page is about to go away. */
export function flushDeclines(): void {
  for (const id of [...pending.keys()]) fire(id, true);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushDeclines);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDeclines();
  });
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

/** True when the skip for `id` was sent (its undo window is over). False when nothing is pending. */
export function isDeclineSent(id: string): boolean {
  return pending.get(id)?.sent === true;
}

/** True while any skip is still in its undo window (not sent yet). */
export function hasUnsentDeclines(): boolean {
  for (const item of pending.values()) if (!item.sent) return true;
  return false;
}

/**
 * Read only: when the undo window of a pending skip ends (epoch ms), or undefined when there is none
 * or it was already sent. Used by the toast and the time-left line; it never moves the deadline.
 */
export function getDeclineDeadline(id: string): number | undefined {
  const item = pending.get(id);
  return item && !item.sent ? item.sendAt : undefined;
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
