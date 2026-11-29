/** Liveness (GET /v1/health, public) and the System Health page (GET /v1/system/health). */
import { HealthReport } from '@bet-ai/core';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import { auditEvents, dataProviders } from '../db/schema.js';
import { PublicHealthResponse } from '../http/contracts.js';
import { iso } from '../lib/time.js';
import { API_VERSION } from '../version.js';
import { capabilitiesByProvider } from './accounts.js';
import { DEMO_MODEL_VERSION } from './engine.js';
import { feedStatuses } from './feeds.js';

export async function databaseOk(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

export async function publicHealth(db: Db, now: Date): Promise<z.infer<typeof PublicHealthResponse>> {
  const ok = await databaseOk(db);
  return PublicHealthResponse.parse({
    status: ok ? 'OK' : 'DOWN',
    database: ok ? 'OK' : 'DOWN',
    version: API_VERSION,
    modelVersion: DEMO_MODEL_VERSION,
    timeUtc: iso(now),
  });
}

export async function systemHealth(db: Db, userId: string): Promise<HealthReport> {
  const ok = await databaseOk(db);
  if (!ok) {
    return HealthReport.parse({
      status: 'DOWN',
      version: API_VERSION,
      modelVersion: DEMO_MODEL_VERSION,
      database: 'DOWN',
      feeds: [],
      integrations: [],
      recentAuditEvents: [],
    });
  }
  const feeds = await feedStatuses(db);
  const providers = await db
    .select()
    .from(dataProviders)
    .where(inArray(dataProviders.kind, ['BOOKMAKER', 'PAPER']));
  const caps = await capabilitiesByProvider(db, providers.map((p) => p.id));
  const audits = await db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.userId, userId))
    .orderBy(desc(auditEvents.at))
    .limit(20);
  // Real feeds are not configured yet; that is expected, not a failure.
  const degraded = feeds.some((f) => f.status === 'DOWN' || f.status === 'DEGRADED');
  return HealthReport.parse({
    status: degraded ? 'DEGRADED' : 'OK',
    version: API_VERSION,
    modelVersion: DEMO_MODEL_VERSION,
    database: 'OK',
    feeds,
    integrations: providers.map((p) => ({ provider: p.name, capabilities: caps.get(p.id) ?? [] })),
    recentAuditEvents: audits.map((a) => ({ atUtc: iso(a.at), actor: a.actor === userId ? 'You' : a.actor, action: a.action, detail: a.detail })),
  });
}
