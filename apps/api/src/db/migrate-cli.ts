/** npm run db:migrate: apply migrations to DATABASE_URL or the local PGlite folder. */
import { existsSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { createDb } from './client.js';
import { runMigrations } from './migrate.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
const handle = await createDb(config);
try {
  await runMigrations(handle);
  console.log(`Database is up to date (${handle.driver === 'postgres' ? 'PostgreSQL' : `PGlite in ${config.pgliteDir}`}).`);
} finally {
  await handle.close();
}
