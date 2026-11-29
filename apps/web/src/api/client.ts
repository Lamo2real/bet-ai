/**
 * Typed fetch wrapper for the bet-ai API.
 *
 * - Base URL from VITE_API_BASE_URL (empty = same origin; Vite proxies /v1 in dev).
 * - JSON in, JSON out. Every response is validated with a zod schema from
 *   @bet-ai/core (or a local one in ./schemas.ts).
 * - Errors become ApiClientError with a message written for a non-expert.
 */
import { ApiError } from '@bet-ai/core';
import type { ZodType } from 'zod';

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check that it is running.";
export const BAD_RESPONSE_MESSAGE =
  'The server sent an answer the app did not understand. Try again, and check System health if it keeps happening.';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, opts: { status: number; code: string; details?: unknown }) {
    super(message);
    this.name = 'ApiClientError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
  }

  get isNetwork(): boolean {
    return this.code === 'NETWORK';
  }
}

export function apiBaseUrl(): string {
  const raw = (import.meta.env.VITE_API_BASE_URL ?? '').trim();
  return raw.replace(/\/+$/, '');
}

type TokenProvider = () => Promise<string | null> | string | null;
let tokenProvider: TokenProvider | null = null;

/** Cognito mode: the auth module registers a function that returns the current ID/access token. */
export function setAuthTokenProvider(provider: TokenProvider | null): void {
  tokenProvider = provider;
}

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, QueryValue>;
  schema: ZodType<T>;
  signal?: AbortSignal;
}

export function buildUrl(path: string, query?: Record<string, QueryValue>): string {
  const base = apiBaseUrl();
  const qs = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
  }
  const q = qs.toString();
  return `${base}${path}${q ? `?${q}` : ''}`;
}

function fallbackMessage(status: number): string {
  if (status === 401) return 'You are signed out. Sign in again to continue.';
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return "We couldn't find that. It may have been removed.";
  if (status === 409) return 'Something changed in the meantime. Refresh and try again.';
  if (status === 429) return 'Too many requests at once. Wait a few seconds and try again.';
  if (status >= 500) return `The server had a problem (error ${status}). Try again in a moment.`;
  return `The request did not work (error ${status}). Try again.`;
}

export async function apiRequest<T>(path: string, opts: RequestOptions<T>): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (tokenProvider) {
    const token = await tokenProvider();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
      credentials: 'same-origin',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiClientError(NETWORK_ERROR_MESSAGE, { status: 0, code: 'NETWORK', details: String(err) });
  }

  const text = await res.text();
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  if (!res.ok) {
    const parsed = ApiError.safeParse(json);
    if (parsed.success) {
      throw new ApiClientError(parsed.data.error.message, {
        status: res.status,
        code: parsed.data.error.code,
        details: parsed.data.error.details,
      });
    }
    // A dev proxy with no API behind it answers 502/504 with an HTML page.
    if ((res.status === 502 || res.status === 503 || res.status === 504) && json === undefined) {
      throw new ApiClientError(NETWORK_ERROR_MESSAGE, { status: res.status, code: 'NETWORK' });
    }
    throw new ApiClientError(fallbackMessage(res.status), { status: res.status, code: `HTTP_${res.status}` });
  }

  const result = opts.schema.safeParse(json === undefined ? null : json);
  if (!result.success) {
    if (import.meta.env.DEV) {
      console.warn(`[api] ${path} returned an unexpected shape`, result.error.issues);
    }
    throw new ApiClientError(BAD_RESPONSE_MESSAGE, {
      status: res.status,
      code: 'BAD_RESPONSE',
      details: result.error.issues,
    });
  }
  return result.data;
}

/** Plain message from any thrown value, for UI. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Try again.';
}
