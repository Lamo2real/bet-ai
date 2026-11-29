/**
 * AWS Lambda entry point: the same Fastify app behind API Gateway (HTTP API).
 *
 * Database: the Lambda reads DATABASE_URL from its environment. The CDK stack
 * must provide it (see infra/lib/api-stack.ts, which today passes DB_SECRET_ARN,
 * DB_HOST, DB_PORT and DB_NAME instead).
 * TODO(Stage 1b): build the connection string from the Secrets Manager secret
 * in DB_SECRET_ARN at cold start. The AWS SDK is not a dependency yet, so this
 * is not implemented; until then the stack must set DATABASE_URL.
 *
 * Migrations do not run on every cold start. Set RUN_MIGRATIONS_ON_START=true
 * only for a controlled first deployment (a separate migration job is planned).
 */
import awsLambdaFastify from '@fastify/aws-lambda';
import type { Context } from 'aws-lambda';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';

type Proxy = (event: unknown, context: Context) => Promise<unknown>;
let proxy: Promise<Proxy> | null = null;

async function init(): Promise<Proxy> {
  const config = loadConfig(process.env);
  if (!config.databaseUrl) {
    throw new ConfigError(
      'DATABASE_URL is required on AWS Lambda (the built-in PGlite database is for local use only). ' +
        'Reading it from Secrets Manager (DB_SECRET_ARN) is planned for Stage 1b.',
    );
  }
  const handle = await createDb(config);
  if (process.env.RUN_MIGRATIONS_ON_START === 'true') await runMigrations(handle);
  const app = await buildApp({ config, db: handle.db });
  await app.ready();
  return awsLambdaFastify(app, { callbackWaitsForEmptyEventLoop: false });
}

export const handler = async (event: unknown, context: Context) => {
  proxy ??= init().catch((err: unknown) => {
    // Do not cache a failed start; the next request tries again.
    proxy = null;
    throw err;
  });
  const p = await proxy;
  return p(event, context);
};
