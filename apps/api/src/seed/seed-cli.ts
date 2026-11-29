/**
 * npm run db:seed            create the DEMO world if it does not exist yet
 * npm run db:seed -- --reset  remove the DEMO world and build a fresh one (local only)
 */
import { existsSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { isDemoSeeded, resetDemoData, seedDemo } from './index.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
if (config.nodeEnv === 'production') {
  console.error('Refusing to seed DEMO data when NODE_ENV=production.');
  process.exit(1);
}
const reset = process.argv.includes('--reset');
const handle = await createDb(config);
try {
  await runMigrations(handle);
  const now = new Date();
  if (reset && (await isDemoSeeded(handle.db))) {
    await handle.db.transaction(async (tx) => resetDemoData(tx as never, now));
    console.log('Old DEMO data removed.');
  }
  const summary = await seedDemo(handle.db, { now, log: (m) => console.log(m) });
  if (summary.skipped) console.log('DEMO data already exists. Use "npm run db:seed -- --reset" to rebuild it.');
} finally {
  await handle.close();
}
