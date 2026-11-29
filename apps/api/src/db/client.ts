/**
 * Database connection. Two drivers, one Drizzle API:
 * - DATABASE_URL set: real PostgreSQL through postgres-js (AWS RDS, or the optional docker compose db).
 * - otherwise: PGlite (PostgreSQL compiled to WebAssembly) stored in PGLITE_DIR,
 *   or fully in memory with "memory://" (tests).
 *
 * PGlite is loaded with a dynamic import so the Lambda bundle never needs it.
 */
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema.js';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

export interface DbHandle {
  db: Db;
  driver: 'pglite' | 'postgres';
  close(): Promise<void>;
}

export interface DbOptions {
  databaseUrl: string | null;
  /** Folder for PGlite data, or "memory://" for an in-memory database. */
  pgliteDir: string;
}

export async function createDb(opts: DbOptions): Promise<DbHandle> {
  if (opts.databaseUrl) {
    const { default: postgres } = await import('postgres');
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const client = postgres(opts.databaseUrl, { max: 5, onnotice: () => undefined });
    const db = drizzle(client, { schema }) as unknown as Db;
    return { db, driver: 'postgres', close: () => client.end({ timeout: 5 }) };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const inMemory = opts.pgliteDir === 'memory://' || opts.pgliteDir === '';
  if (!inMemory) {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(opts.pgliteDir, { recursive: true });
  }
  const client = inMemory ? new PGlite() : new PGlite(opts.pgliteDir);
  await client.waitReady;
  return wrapPglite(client);
}

/** Wrap an existing PGlite instance (tests clone a migrated template database). */
export async function wrapPglite(client: import('@electric-sql/pglite').PGliteInterface): Promise<DbHandle> {
  const { drizzle } = await import('drizzle-orm/pglite');
  await client.waitReady;
  const db = drizzle(client as never, { schema }) as unknown as Db;
  return { db, driver: 'pglite', close: () => client.close() };
}

/** Postgres error code of a failed query (drizzle may wrap the driver error). */
export function pgErrorCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Name of the violated constraint, when the driver reports it. */
export function pgConstraint(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    const c = (e as { constraint?: unknown; constraint_name?: unknown }).constraint ?? (e as { constraint_name?: unknown }).constraint_name;
    if (typeof c === 'string') return c;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

export const UNIQUE_VIOLATION = '23505';
