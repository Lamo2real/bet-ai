/**
 * API configuration, read from environment variables and checked with zod.
 * Every problem is reported in plain words, and the app refuses to start
 * with an unsafe combination (dev sign-in in production).
 */
import { z } from 'zod';

const boolFromEnv = z
  .enum(['true', 'false', '1', '0', 'yes', 'no'])
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const emptyToUndefined = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const EnvSchema = z.object({
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(4000)),
  HOST: z.preprocess(emptyToUndefined, z.string().default('127.0.0.1')),
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(['development', 'test', 'production']).default('development')),
  AUTH_MODE: z.preprocess(emptyToUndefined, z.enum(['dev', 'cognito']).default('dev')),
  COGNITO_USER_POOL_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  COGNITO_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().url('DATABASE_URL must look like postgres://user:password@host:5432/db').optional()),
  PGLITE_DIR: z.preprocess(emptyToUndefined, z.string().default('.data/pglite')),
  WEB_ORIGIN: z.preprocess(emptyToUndefined, z.string().url().default('http://localhost:5173')),
  SEED_DEMO: z.preprocess(emptyToUndefined, boolFromEnv.optional()),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ),
});

export interface AppConfig {
  port: number;
  host: string;
  nodeEnv: 'development' | 'test' | 'production';
  authMode: 'dev' | 'cognito';
  cognito: { userPoolId: string; clientId: string } | null;
  databaseUrl: string | null;
  pgliteDir: string;
  webOrigin: string;
  seedDemo: boolean;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Parse and check configuration. Throws ConfigError with a plain message. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `- ${i.path.join('.') || 'value'}: ${i.message}`);
    throw new ConfigError(`The API settings are not valid:\n${lines.join('\n')}`);
  }
  const e = parsed.data;

  if (e.AUTH_MODE === 'dev' && e.NODE_ENV === 'production') {
    throw new ConfigError(
      'Refusing to start: AUTH_MODE=dev lets anyone in without a password, so it is not allowed when NODE_ENV=production. ' +
        'Set AUTH_MODE=cognito with COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID.',
    );
  }
  let cognito: AppConfig['cognito'] = null;
  if (e.AUTH_MODE === 'cognito') {
    if (!e.COGNITO_USER_POOL_ID || !e.COGNITO_CLIENT_ID) {
      throw new ConfigError('AUTH_MODE=cognito needs both COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID.');
    }
    cognito = { userPoolId: e.COGNITO_USER_POOL_ID, clientId: e.COGNITO_CLIENT_ID };
  }

  return {
    port: e.PORT,
    host: e.HOST,
    nodeEnv: e.NODE_ENV,
    authMode: e.AUTH_MODE,
    cognito,
    databaseUrl: e.DATABASE_URL ?? null,
    pgliteDir: e.PGLITE_DIR,
    webOrigin: e.WEB_ORIGIN,
    // Demo data is seeded by default in development only.
    seedDemo: e.SEED_DEMO ?? e.NODE_ENV === 'development',
    logLevel: e.LOG_LEVEL,
  };
}

/** Config for tests: in-memory database, dev auth, no seed unless asked. */
export function testConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    authMode: 'dev',
    cognito: null,
    databaseUrl: null,
    pgliteDir: 'memory://',
    webOrigin: 'http://localhost:5173',
    seedDemo: false,
    logLevel: 'silent',
    ...over,
  };
}
