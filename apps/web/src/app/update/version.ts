/** How often an open, visible tab asks whether a new version was deployed. */
export const UPDATE_CHECK_INTERVAL_MS = 5 * 60_000;

const ID_PATTERN = /^[\w.-]{1,100}$/;

/** Reads the build id out of a /version.json body. Anything unexpected gives null. */
export function parseBuildId(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const id = (body as { buildId?: unknown }).buildId;
  return typeof id === 'string' && ID_PATTERN.test(id) ? id : null;
}

/**
 * Build id of the code running in this tab: <meta name="betai-build"> in the index.html it was
 * loaded from (see vite.config.ts), the same value as that build's /version.json. Null if missing.
 */
export function readRunningBuildId(doc: Document = document): string | null {
  const content = doc.querySelector<HTMLMetaElement>('meta[name="betai-build"]')?.content;
  return parseBuildId({ buildId: content });
}

const runningId = typeof document === 'undefined' ? null : readRunningBuildId();

/** Build id of the code running in this tab. */
export const BUILD_ID: string = runningId ?? 'unknown';

/**
 * Off in development so `npm run dev` never nags, unless VITE_UPDATE_CHECK=on (the e2e suite).
 * Also off when the running build id is unknown: every deployed id would look new.
 */
export const UPDATE_CHECK_ENABLED: boolean =
  runningId !== null && (import.meta.env.PROD || import.meta.env.VITE_UPDATE_CHECK === 'on');

/**
 * Asks the server which build is deployed now. Never throws: a network error, a missing file
 * or the SPA fallback page (HTML instead of JSON) all give null, which means "no news".
 */
export async function fetchDeployedBuildId(fetchImpl: typeof fetch = globalThis.fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return parseBuildId(await res.json());
  } catch {
    return null;
  }
}
