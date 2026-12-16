/**
 * "The server is waking up" (AWS dev: the database pauses after 5 idle minutes to save money, and
 * the first calls after a pause are slow or answer 503 DATABASE_WAKING).
 *
 * - {@link fetchWhileWaking} repeats a GET with backoff for up to {@link WAKE_RETRY_WINDOW_MS}
 *   while the answer says the server is waking. Anything that is not a GET (ACCEPT BET, DON'T BET,
 *   settings writes) is sent exactly once, always.
 * - A tiny store says whether any GET is waiting right now, for the calm notice in the app
 *   (`useServerWaking`, shown by `ServerWakingNotice`).
 */
import { useSyncExternalStore } from 'react';

export const WAKE_RETRY_WINDOW_MS = 45_000;
/** A network failure that took this long was a timeout (a refused connection fails at once). */
export const SLOW_NETWORK_FAILURE_MS = 8_000;
const MIN_DELAY_MS = 1_000;
const MAX_DELAY_MS = 8_000;

export const WAKING_TITLE = 'Waking up the server.';
export const WAKING_DESCRIPTION = 'This takes about 15 seconds. The page loads by itself when it is ready.';
export const WAKE_GAVE_UP_MESSAGE = 'The server is taking longer than usual to wake up. Try again in a moment.';

// ---------- store ----------

let waiting = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function begin(): void {
  waiting += 1;
  if (waiting === 1) emit();
}

function end(): void {
  waiting = Math.max(0, waiting - 1);
  if (waiting === 0) emit();
}

export function isServerWaking(): boolean {
  return waiting > 0;
}

export function subscribeServerWaking(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while at least one GET is waiting for the server to wake up. */
export function useServerWaking(): boolean {
  return useSyncExternalStore(subscribeServerWaking, isServerWaking, () => false);
}

/** Tests only: forget every waiting call. */
export function resetServerWaking(): void {
  waiting = 0;
  emit();
}

// ---------- gave up ----------

const gaveUp = new WeakSet<object>();

/** True for the last answer (or error) of a GET that waited the whole window and gave up. */
export function wakeGaveUp(value: unknown): boolean {
  return typeof value === 'object' && value !== null && gaveUp.has(value);
}

// ---------- the retry ----------

/**
 * Does this answer mean "the server is waking up"? Our own 503 DATABASE_WAKING, and the answers
 * API Gateway gives itself when the app behind it is slow to start: 503 or 504, or a 500 with the
 * gateway's `{"message": ...}` body instead of our `{"error": {...}}` body.
 */
export async function isWakingResponse(response: Response): Promise<boolean> {
  const { status } = response;
  if (status !== 500 && status !== 503 && status !== 504) return false;
  let body: unknown = null;
  try {
    body = await response.clone().json();
  } catch {
    body = null;
  }
  const apiError = typeof body === 'object' && body !== null ? (body as { error?: { code?: unknown } }).error : undefined;
  if (apiError && typeof apiError === 'object') return apiError.code === 'DATABASE_WAKING';
  if (status === 500) {
    return typeof body === 'object' && body !== null && typeof (body as { message?: unknown }).message === 'string';
  }
  return true;
}

function retryAfterMs(response: Response | null, attempt: number): number {
  const header = response?.headers.get('Retry-After');
  const seconds = header ? Number(header) : Number.NaN;
  const base = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2000 * 2 ** (attempt - 1);
  return Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, base));
}

function abortError(): DOMException {
  return new DOMException('The request was stopped.', 'AbortError');
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export interface WakeOptions {
  now?: () => number;
  windowMs?: number;
}

/**
 * Sends `request` with `send`. A GET is repeated while the server is waking up, for up to the
 * window; then the last answer (or error) is returned marked as {@link wakeGaveUp}. Every other
 * method is sent once and never repeated, whatever the answer.
 */
export async function fetchWhileWaking(
  request: Request,
  send: (request: Request) => Promise<Response>,
  { now = Date.now, windowMs = WAKE_RETRY_WINDOW_MS }: WakeOptions = {},
): Promise<Response> {
  if (request.method !== 'GET') return send(request);
  const start = now();
  let attempt = 0;
  let counted = false;
  try {
    for (;;) {
      attempt += 1;
      const sentAt = now();
      let response: Response | null = null;
      let failure: unknown = null;
      try {
        response = await send(request.clone());
      } catch (err) {
        if (isAbort(err)) throw err;
        // A refused connection (server not running, offline) fails at once: show that at once.
        if (now() - sentAt < SLOW_NETWORK_FAILURE_MS) throw err;
        failure = err;
      }
      if (response && !(await isWakingResponse(response))) return response;
      const delay = retryAfterMs(response, attempt);
      if (now() - start + delay >= windowMs) {
        const last: unknown = response ?? failure;
        if (typeof last === 'object' && last !== null) gaveUp.add(last);
        if (response) return response;
        throw failure;
      }
      if (!counted) {
        counted = true;
        begin();
      }
      await pause(delay, request.signal);
    }
  } finally {
    if (counted) end();
  }
}
