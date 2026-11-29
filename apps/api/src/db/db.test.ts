import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { DbHandle } from './client.js';
import { auditEvents, betIntents, modelPredictions, oddsSnapshots, recommendationEvidence } from './schema.js';
import { seededDb } from '../test/helpers.js';

let handle: DbHandle | null = null;
afterEach(async () => {
  await handle?.close();
  handle = null;
});

describe('immutability triggers', () => {
  it('rejects UPDATE and DELETE on odds_snapshots', async () => {
    handle = await seededDb();
    const [snap] = await handle.db.select().from(oddsSnapshots).limit(1);
    expect(snap).toBeDefined();
    await expect(handle.db.update(oddsSnapshots).set({ odds: '9.99' }).where(eq(oddsSnapshots.id, snap!.id))).rejects.toThrow();
    await expect(handle.db.delete(oddsSnapshots).where(eq(oddsSnapshots.id, snap!.id))).rejects.toThrow();
    const [again] = await handle.db.select().from(oddsSnapshots).where(eq(oddsSnapshots.id, snap!.id));
    expect(again!.odds).toBe(snap!.odds);
  });

  it('rejects changes to model_predictions, recommendation_evidence and audit_events', async () => {
    handle = await seededDb();
    await expect(handle.db.update(modelPredictions).set({ probability: '0.5' })).rejects.toThrow();
    await expect(handle.db.delete(recommendationEvidence)).rejects.toThrow();
    await expect(handle.db.update(auditEvents).set({ detail: 'changed' })).rejects.toThrow();
    await expect(handle.db.delete(auditEvents)).rejects.toThrow();
  });

  it('still allows new odds snapshots to be added', async () => {
    handle = await seededDb();
    const [snap] = await handle.db.select().from(oddsSnapshots).limit(1);
    await handle.db.insert(oddsSnapshots).values({ ...snap!, id: 'new-snapshot', odds: '2.00' });
    const rows = await handle.db.select().from(oddsSnapshots).where(eq(oddsSnapshots.id, 'new-snapshot'));
    expect(rows).toHaveLength(1);
  });
});

describe('constraints', () => {
  it('has a unique idempotency key and a partial unique index on active intents per recommendation', async () => {
    handle = await seededDb();
    const idx = await handle.db.execute(sql`select indexname, indexdef from pg_indexes where tablename = 'bet_intents'`);
    const rows = (idx as unknown as { rows: { indexname: string; indexdef: string }[] }).rows;
    const partial = rows.find((r) => r.indexname === 'bet_intents_one_active_per_recommendation_uq');
    expect(partial?.indexdef).toMatch(/UNIQUE/);
    expect(partial?.indexdef).toMatch(/FAILED/);
    expect(rows.some((r) => /idempotency_key/.test(r.indexdef) && /UNIQUE/.test(r.indexdef))).toBe(true);

    const [intent] = await handle.db.select().from(betIntents).limit(1);
    expect(intent).toBeDefined();
    // A second active intent for the same recommendation is refused by the database itself.
    await expect(
      handle.db.insert(betIntents).values({ ...intent!, id: 'dup-intent', idempotencyKey: '00000000-0000-4000-8000-000000000000', state: 'SUBMISSION_PENDING' }),
    ).rejects.toThrow();
  });
});
