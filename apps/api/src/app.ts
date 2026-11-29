/**
 * Builds the Fastify app. Used by the local server, the Lambda handler and
 * tests (which inject an in-memory database, a clock, an odds source and
 * adapters).
 */
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { type AdapterRegistry, defaultAdapters } from './adapters/index.js';
import type { AppConfig } from './config.js';
import type { Db } from './db/client.js';
import { ApiHttpError } from './lib/errors.js';
import { systemClock } from './lib/time.js';
import { type TokenVerifier, registerAuth } from './plugins/auth.js';
import { registerErrorHandlers } from './plugins/errors.js';
import type { RouteContext } from './routes/context.js';
import { readRoutes } from './routes/read.js';
import { recommendationRoutes } from './routes/recommendations.js';
import { settingsRoutes } from './routes/settings.js';
import { DemoOddsSource, type OddsSource } from './services/oddsSource.js';

export interface BuildAppOptions {
  config: AppConfig;
  db: Db;
  now?: () => Date;
  oddsSource?: OddsSource;
  adapters?: AdapterRegistry;
  /** Replaces the Cognito verifier (tests). */
  tokenVerifier?: TokenVerifier;
  rateLimits?: Partial<RouteContext['rateLimits']>;
}

/** Log redaction: never write tokens, cookies or secrets to the logs. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.idToken',
  '*.apiKey',
  '*.authorization',
  '*.cookie',
];

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = opts;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    },
    bodyLimit: 64 * 1024,
    trustProxy: config.nodeEnv === 'production',
    // No request ids from clients; Fastify makes its own.
    requestIdHeader: false,
  });

  const ctx: RouteContext = {
    config,
    db: opts.db,
    now: opts.now ?? systemClock,
    oddsSource: opts.oddsSource ?? new DemoOddsSource(),
    adapters: opts.adapters ?? defaultAdapters(),
    rateLimits: { global: opts.rateLimits?.global ?? 300, accept: opts.rateLimits?.accept ?? 10 },
  };

  registerErrorHandlers(app);
  await app.register(helmet, { global: true });
  await app.register(cors, {
    origin: [config.webOrigin],
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['x-settings-warnings'],
    credentials: false,
    maxAge: 600,
  });
  await app.register(rateLimit, {
    global: true,
    max: ctx.rateLimits.global,
    timeWindow: '1 minute',
    errorResponseBuilder: () => new ApiHttpError(429, 'RATE_LIMITED', 'Too many requests. Please wait a minute and try again.'),
  });
  registerAuth(app, { config, db: opts.db, ...(opts.tokenVerifier ? { verifier: opts.tokenVerifier } : {}) });

  readRoutes(app, ctx);
  recommendationRoutes(app, ctx);
  settingsRoutes(app, ctx);

  return app;
}
