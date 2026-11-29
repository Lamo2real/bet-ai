/**
 * Test helpers: in-memory PGlite databases. Migrations (and optionally the
 * DEMO seed) run once per test file into a template; each test gets a clone,
 * so tests never share state.
 */
import type { PGliteInterface } from '@electric-sql/pglite';
import type { FastifyInstance } from 'fastify';
import { type BuildAppOptions, buildApp } from '../app.js';
import { testConfig } from '../config.js';
import { type DbHandle, wrapPglite } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { seedDemo } from '../seed/index.js';

/** Fixed "now" for the seeded template. Tests run their clocks relative to it. */
export const SEED_NOW = new Date(Math.floor(Date.now() / 60_000) * 60_000);
export const at = (minutesAfterSeed: number): Date => new Date(SEED_NOW.getTime() + minutesAfterSeed * 60_000);

let emptyTemplate: Promise<PGliteInterface> | null = null;
let seededTemplate: Promise<PGliteInterface> | null = null;

async function newMigrated(): Promise<PGliteInterface> {
  const { PGlite } = await import('@electric-sql/pglite');
  const client = new PGlite();
  const handle = await wrapPglite(client);
  await runMigrations(handle);
  return client;
}

/** Empty, migrated database. */
export async function freshDb(): Promise<DbHandle> {
  emptyTemplate ??= newMigrated();
  return wrapPglite(await (await emptyTemplate).clone());
}

/** Migrated database with the DEMO world seeded at SEED_NOW. */
export async function seededDb(): Promise<DbHandle> {
  seededTemplate ??= (async () => {
    const client = await newMigrated();
    const handle = await wrapPglite(client);
    await seedDemo(handle.db, { now: SEED_NOW });
    return client;
  })();
  return wrapPglite(await (await seededTemplate).clone());
}

export interface TestApp {
  app: FastifyInstance;
  handle: DbHandle;
  close(): Promise<void>;
}

export async function testApp(handle: DbHandle, over: Partial<BuildAppOptions> = {}): Promise<TestApp> {
  const app = await buildApp({ config: testConfig(), db: handle.db, now: () => at(1), ...over });
  await app.ready();
  return {
    app,
    handle,
    async close() {
      await app.close();
      await handle.close();
    },
  };
}
