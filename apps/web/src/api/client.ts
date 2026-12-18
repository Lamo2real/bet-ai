/**
 * Typed client for the bet-ai API (the Python FastAPI service in backend/).
 *
 * - Built on openapi-fetch. Paths, parameters, request bodies and responses are typed from
 *   ./generated/schema.d.ts, which `npm run generate:api` writes from backend/openapi.json.
 * - Base URL from VITE_API_BASE_URL (empty = same origin; Vite proxies /v1 in dev).
 * - Runtime response validation with zod is DROPPED on purpose. The server validates every
 *   response with pydantic before it leaves, and CI fails when backend/openapi.json and the
 *   generated types drift apart, so a second check in the browser only added weight.
 * - Errors become ApiClientError with a message written for a non-expert.
 * - While the server is waking up (AWS dev pauses its database when idle), GET requests are
 *   repeated with backoff for at most about 45 s in all (see ./waking.ts). POST and PATCH (ACCEPT BET,
 *   DON'T BET, settings) are sent exactly once and never repeated automatically.
 */
import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from './generated/schema';
import { WAKE_GAVE_UP_MESSAGE, fetchWhileWaking, wakeGaveUp } from './waking';

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check that it is running.";
export const BAD_RESPONSE_MESSAGE =
  'The server sent an answer the app did not understand. Try again, and check System health if it keeps happening.';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  /** A GET that already waited about 45 s for the server to wake up. Do not repeat it on your own. */
  readonly wakeTimedOut: boolean;

  constructor(message: string, opts: { status: number; code: string; details?: unknown; wakeTimedOut?: boolean }) {
    super(message);
    this.name = 'ApiClientError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
    this.wakeTimedOut = opts.wakeTimedOut ?? false;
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

/** Cognito mode: the auth module registers a function that returns the current access token. */
export function setAuthTokenProvider(provider: TokenProvider | null): void {
  tokenProvider = provider;
}

/**
 * Cognito mode: what to do when the API answers 401. `refresh` gets the token that was rejected and
 * returns a fresh one, or null with the reason. The request is then repeated ONCE. `giveUp` (the auth
 * module drops the tokens and shows the sign-in screen) runs only when Cognito refused the refresh or
 * the repeat is refused too, never because the sign-in service could not be reached.
 */
export interface UnauthorizedHandler {
  refresh: (rejectedToken: string | null) => Promise<{ token: string | null; reason: 'ok' | 'network' | 'rejected' }>;
  giveUp: () => void;
}

export const SIGN_IN_UNREACHABLE_MESSAGE = "Can't reach sign-in. Check your connection.";
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    if (tokenProvider) {
      const token = await tokenProvider();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
    }
    return request;
  },
};

const initialBase = apiBaseUrl() || globalThis.location?.origin || 'http://localhost';
let runtimeBase: string | null = null;

/** Runtime config (config.json) can name the API. Call once, before the first request. */
export function setApiBaseUrl(url: string | null): void {
  runtimeBase = url ? url.replace(/\/+$/, '') : null;
}

function withRuntimeBase(request: Request): Request {
  if (!runtimeBase || !request.url.startsWith(initialBase)) return request;
  return new Request(runtimeBase + request.url.slice(initialBase.length), request);
}

async function sendWithRefresh(input: Request): Promise<Response> {
  const request = withRuntimeBase(input);
  const handler = unauthorizedHandler;
  if (!handler) return globalThis.fetch(request);
  const spare = request.clone();
  const response = await globalThis.fetch(request);
  if (response.status !== 401) return response;
  const rejected = /^Bearer (.+)$/.exec(spare.headers.get('Authorization') ?? '')?.[1] ?? null;
  const { token: fresh, reason } = await handler.refresh(rejected);
  if (!fresh) {
    if (reason !== 'network') {
      handler.giveUp();
      return response;
    }
    // The sign-in service could not be reached: keep the session and answer with a 401 that says so
    // (call() turns it into an ApiClientError with this message). Nothing was signed out.
    const body = JSON.stringify({ error: { code: 'AUTH_UNREACHABLE', message: SIGN_IN_UNREACHABLE_MESSAGE } });
    return new Response(body, { status: 401, headers: { 'Content-Type': 'application/json' } });
  }
  const retryRequest = new Request(spare, { headers: new Headers(spare.headers) });
  retryRequest.headers.set('Authorization', `Bearer ${fresh}`);
  const retried = await globalThis.fetch(retryRequest);
  if (retried.status === 401) handler.giveUp();
  return retried;
}

/**
 * The typed client. `fetch` is looked up on every call (not captured once) so tests and polyfills
 * that replace the global keep working. openapi-fetch needs an absolute base, so same-origin mode
 * uses the page origin.
 */
export const api = createClient<paths>({
  baseUrl: initialBase,
  fetch: (request) => fetchWhileWaking(request, sendWithRefresh),
});
api.use(authMiddleware);

function fallbackMessage(status: number): string {
  if (status === 401) return 'You are signed out. Sign in again to continue.';
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return "We couldn't find that. It may have been removed.";
  if (status === 409) return 'Something changed in the meantime. Refresh and try again.';
  if (status === 429) return 'Too many requests at once. Wait a few seconds and try again.';
  if (status >= 500) return `The server had a problem (error ${status}). Try again in a moment.`;
  return `The request did not work (error ${status}). Try again.`;
}

/** The `{ error: { code, message, details? } }` body every failed API call returns. */
function readApiError(body: unknown): { code: string; message: string; details?: unknown } | null {
  if (typeof body !== 'object' || body === null) return null;
  const err = (body as { error?: unknown }).error;
  if (typeof err !== 'object' || err === null) return null;
  const { code, message, details } = err as { code?: unknown; message?: unknown; details?: unknown };
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code, message, details };
}

interface Result<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/**
 * Runs one openapi-fetch call and returns its data, or throws ApiClientError.
 * Aborted requests rethrow the original AbortError so TanStack Query can ignore them.
 */
export async function call<T>(run: () => Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await run();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (err instanceof SyntaxError) {
      throw new ApiClientError(BAD_RESPONSE_MESSAGE, { status: 200, code: 'BAD_RESPONSE', details: String(err) });
    }
    if (wakeGaveUp(err)) {
      throw new ApiClientError(WAKE_GAVE_UP_MESSAGE, { status: 0, code: 'NETWORK', details: String(err), wakeTimedOut: true });
    }
    throw new ApiClientError(NETWORK_ERROR_MESSAGE, { status: 0, code: 'NETWORK', details: String(err) });
  }

  const { response } = result;
  if (!response.ok) {
    const parsed = readApiError(result.error);
    if (wakeGaveUp(response)) {
      throw new ApiClientError(WAKE_GAVE_UP_MESSAGE, {
        status: response.status,
        code: parsed?.code ?? `HTTP_${response.status}`,
        wakeTimedOut: true,
      });
    }
    if (parsed) {
      throw new ApiClientError(parsed.message, { status: response.status, code: parsed.code, details: parsed.details });
    }
    // A dev proxy with no API behind it answers 502/503/504 with an HTML page.
    if ([502, 503, 504].includes(response.status)) {
      throw new ApiClientError(NETWORK_ERROR_MESSAGE, { status: response.status, code: 'NETWORK' });
    }
    throw new ApiClientError(fallbackMessage(response.status), {
      status: response.status,
      code: `HTTP_${response.status}`,
    });
  }
  return result.data as T;
}

/** Same as {@link call} for a call that must return a body (anything except a 204). */
export async function callWithBody<T>(run: () => Promise<Result<T>>): Promise<T> {
  const data = await call(run);
  if (data === undefined || data === null) {
    throw new ApiClientError(BAD_RESPONSE_MESSAGE, { status: 200, code: 'BAD_RESPONSE' });
  }
  return data;
}

/**
 * A call to an endpoint that is not in backend/openapi.json (the identity function behind
 * /v1/admin/identity, which is a separate Lambda). Same sign-in token, same error handling as `call`.
 * Returns the parsed body, or undefined for a 204.
 */
export async function rawCall<T = undefined>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  return call<T>(async () => {
    const headers = new Headers({ Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const token = tokenProvider ? await tokenProvider() : null;
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await sendWithRefresh(
      new Request(initialBase + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    const text = response.status === 204 ? '' : await response.text();
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    return response.ok ? { data: parsed as T, response } : { error: parsed, response };
  });
}

/** Plain message from any thrown value, for UI. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Try again.';
}
