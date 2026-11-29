/**
 * Local entry point: read settings, run migrations, add DEMO data if asked,
 * then listen on PORT (default 4000).
 */
import { existsSync } from 'node:fs';
import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { ensureDemoData } from './seed/index.js';

if (existsSync('.env')) process.loadEnvFile('.env');

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const handle = await createDb(config);
await runMigrations(handle);
if (config.seedDemo) {
  await ensureDemoData(handle.db, { now: new Date(), refreshIfStale: config.nodeEnv !== 'production', log: (m) => console.log(m) });
}

const app = await buildApp({ config, db: handle.db });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
  } finally {
    await handle.close();
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`bet-ai API ready on http://${config.host}:${config.port} (${handle.driver === 'postgres' ? 'PostgreSQL' : `PGlite in ${config.pgliteDir}`}, auth ${config.authMode})`);
} catch (err) {
  app.log.error({ err }, 'could not start the API');
  await handle.close();
  process.exit(1);
}
