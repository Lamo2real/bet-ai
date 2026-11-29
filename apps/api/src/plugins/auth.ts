/**
 * Authentication.
 * - dev: one local user ("local-user", shown as "You"), no password. Local only:
 *   loadConfig refuses AUTH_MODE=dev when NODE_ENV=production.
 * - cognito: every request needs "Authorization: Bearer <access token>". The
 *   token is verified with aws-jwt-verify (signature, expiry, issuer, token use
 *   "access", client id). The token "sub" is mapped to a user row.
 * Routes marked `config: { public: true }` (GET /v1/health) skip the check.
 */
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { ApiHttpError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { type AppUser, LOCAL_USER, ensureUser } from '../services/users.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: AppUser | null;
  }
  interface FastifyContextConfig {
    /** true = no sign-in needed. */
    public?: boolean;
  }
}

/** Verifies a bearer token and returns its claims. Injected in tests. */
export interface TokenVerifier {
  verify(token: string): Promise<{ sub: string; username?: string; email?: string }>;
}

export function cognitoVerifier(cfg: { userPoolId: string; clientId: string }): TokenVerifier {
  const v = CognitoJwtVerifier.create({ userPoolId: cfg.userPoolId, tokenUse: 'access', clientId: cfg.clientId });
  return {
    async verify(token) {
      const p = await v.verify(token);
      return { sub: p.sub, username: typeof p.username === 'string' ? p.username : undefined };
    },
  };
}

const unauthorized = (message: string): ApiHttpError => new ApiHttpError(401, 'UNAUTHORIZED', message);

export function registerAuth(app: FastifyInstance, opts: { config: AppConfig; db: Db; verifier?: TokenVerifier }): void {
  const { config, db } = opts;
  const verifier =
    opts.verifier ?? (config.authMode === 'cognito' && config.cognito ? cognitoVerifier(config.cognito) : null);
  if (config.authMode === 'cognito' && !verifier) throw new Error('Cognito sign-in is selected but not configured.');

  const cache = new Map<string, AppUser>();

  async function resolve(req: FastifyRequest): Promise<AppUser> {
    if (config.authMode === 'dev') {
      const hit = cache.get(LOCAL_USER.id);
      if (hit) return hit;
      const u = await ensureUser(db, { id: LOCAL_USER.id, authSubject: LOCAL_USER.id, displayName: LOCAL_USER.displayName });
      cache.set(LOCAL_USER.id, u);
      return u;
    }
    const header = req.headers.authorization;
    if (!header || !/^Bearer\s+\S+$/i.test(header)) throw unauthorized('Please sign in first.');
    const token = header.replace(/^Bearer\s+/i, '');
    let claims: Awaited<ReturnType<TokenVerifier['verify']>>;
    try {
      claims = await verifier!.verify(token);
    } catch {
      throw unauthorized('Your sign-in has expired or is not valid. Please sign in again.');
    }
    const hit = cache.get(claims.sub);
    if (hit) return hit;
    const u = await ensureUser(db, {
      id: newId(),
      authSubject: claims.sub,
      displayName: claims.username ?? 'You',
      email: claims.email ?? null,
    });
    cache.set(claims.sub, u);
    return u;
  }

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (req) => {
    if (req.method === 'OPTIONS') return;
    // No matching route: let the 404 handler answer.
    if (!req.routeOptions.url) return;
    if (req.routeOptions.config?.public) return;
    req.user = await resolve(req);
  });
}

/** The signed-in user. Only call in routes that are not public. */
export function userOf(req: FastifyRequest): AppUser {
  if (!req.user) throw unauthorized('Please sign in first.');
  return req.user;
}
