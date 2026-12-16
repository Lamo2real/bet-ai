/**
 * Runtime config for sign-in.
 *
 * In AWS, Terraform (module `api`) publishes `/config.json` next to the app. Every value in it is
 * public (ids and URLs, never a secret). Exact shape:
 *
 *   {
 *     "stage": "dev",
 *     "apiBaseUrl": "https://abc123.execute-api.eu-north-1.amazonaws.com",
 *     "auth": {
 *       "mode": "cognito",
 *       "region": "eu-north-1",
 *       "userPoolId": "eu-north-1_XXXXXXXXX",
 *       "clientId": "<public app client id, no secret>",
 *       "hostedDomain": "https://<prefix>.auth.eu-north-1.amazoncognito.com",
 *       "redirectPath": "/auth/callback"
 *     }
 *   }
 *
 * If `/config.json` is missing (404, or the dev server answers with a web page instead of JSON),
 * the app falls back to the Vite variables VITE_AUTH_MODE and VITE_COGNITO_*. With no config at all
 * the mode is "dev": no sign-in, exactly like `npm run dev`.
 */

export interface CognitoConfig {
  mode: 'cognito';
  region: string;
  userPoolId: string;
  clientId: string;
  /**
   * Hosted UI base URL, no trailing slash, or "" when not set. bet-ai signs people in on its own screens;
   * this is only needed to finish a Hosted UI sign-in that comes back to /auth/callback.
   */
  hostedDomain: string;
  /** Full callback URL, registered as a callback URL on the app client. */
  redirectUri: string;
  /** Where Cognito sends the browser after /logout. Registered as a logout URL. */
  logoutUri: string;
}

export type AuthConfig = { mode: 'dev' } | CognitoConfig | { mode: 'broken' };

export interface RuntimeConfig {
  auth: AuthConfig;
  /** Absolute API base URL from config.json, when it names one. */
  apiBaseUrl: string | null;
}

export const CALLBACK_PATH = '/auth/callback';

type Env = Record<string, string | boolean | undefined>;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function normaliseDomain(raw: string): string {
  if (!raw) return '';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, '');
}

function build(
  fields: { mode: string; region: string; userPoolId: string; clientId: string; hostedDomain: string; redirect: string },
  origin: string,
): AuthConfig {
  if (fields.mode !== 'cognito') return { mode: 'dev' };
  const hostedDomain = normaliseDomain(fields.hostedDomain);
  // The in-app sign-in calls cognito-idp.<region>.amazonaws.com: the region and the pool id must agree.
  const regionOk = /^[a-z]{2}(-[a-z]+)+-\d$/.test(fields.region);
  const poolOk = regionOk && fields.userPoolId.startsWith(`${fields.region}_`) && fields.userPoolId.length > fields.region.length + 1;
  if (!fields.clientId || !poolOk) return { mode: 'broken' };
  const redirect = fields.redirect || CALLBACK_PATH;
  const redirectUri = /^https?:\/\//i.test(redirect) ? redirect : `${origin}${redirect.startsWith('/') ? '' : '/'}${redirect}`;
  return {
    mode: 'cognito',
    region: fields.region,
    userPoolId: fields.userPoolId,
    clientId: fields.clientId,
    hostedDomain,
    redirectUri,
    logoutUri: `${origin}/`,
  };
}

/** Reads the Vite variables. Used when there is no config.json. */
export function configFromEnv(env: Env, origin: string): AuthConfig {
  return build(
    {
      mode: str(env.VITE_AUTH_MODE) || 'dev',
      region: str(env.VITE_COGNITO_REGION),
      userPoolId: str(env.VITE_COGNITO_USER_POOL_ID),
      clientId: str(env.VITE_COGNITO_CLIENT_ID),
      hostedDomain: str(env.VITE_COGNITO_DOMAIN),
      redirect: str(env.VITE_COGNITO_REDIRECT_URI),
    },
    origin,
  );
}

/** Reads a parsed config.json. Returns null when it is not the shape Terraform writes. */
export function configFromJson(json: unknown, origin: string): RuntimeConfig | null {
  if (typeof json !== 'object' || json === null) return null;
  const root = json as Record<string, unknown>;
  const authRaw = root.auth;
  if (typeof authRaw !== 'object' || authRaw === null) return null;
  const a = authRaw as Record<string, unknown>;
  const apiBaseUrl = str(root.apiBaseUrl).replace(/\/+$/, '');
  return {
    auth: build(
      {
        mode: str(a.mode),
        region: str(a.region),
        userPoolId: str(a.userPoolId),
        clientId: str(a.clientId),
        hostedDomain: str(a.hostedDomain),
        redirect: str(a.redirectPath),
      },
      origin,
    ),
    apiBaseUrl: apiBaseUrl || null,
  };
}

/** Loads `/config.json`, falling back to the Vite variables. Never throws. */
export async function loadRuntimeConfig(
  opts: { fetchImpl?: typeof fetch; env?: Env; origin?: string } = {},
): Promise<RuntimeConfig> {
  const origin = opts.origin ?? globalThis.location?.origin ?? 'http://localhost';
  const env = opts.env ?? (import.meta.env as Env);
  const doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  try {
    const res = await doFetch('/config.json', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (res.ok) {
      const parsed = configFromJson(await res.json(), origin);
      if (parsed) return parsed;
    }
  } catch {
    // No config.json (or not JSON): use the Vite variables below.
  }
  return { auth: configFromEnv(env, origin), apiBaseUrl: null };
}
