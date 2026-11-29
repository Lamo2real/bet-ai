import { randomUUID } from 'node:crypto';
import { AcceptOutcome, ApiError, type Recommendation, Settings } from '@bet-ai/core';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { auditEvents, betIntents, betStatusEvents, bets, recommendationDecisions, settlements } from '../db/schema.js';
import { RecommendationListResponse } from '../http/contracts.js';
import { type TestApp, at, seededDb, testApp } from '../test/helpers.js';
import { DemoOddsSource, type OddsSource } from './oddsSource.js';
import { getSettings, saveSettings } from './settings.js';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const json = <T = unknown>(res: { body: string }): T => JSON.parse(res.body) as T;

/** Odds source that changes the price (or market status) the user sees at click time. */
function movedOdds(odds: string | null, status: 'OPEN' | 'SUSPENDED' | 'CLOSED' = 'OPEN'): OddsSource {
  const base = new DemoOddsSource();
  return {
    name: 'test: moved odds',
    async currentQuote(db: Db, selectionId: string, now: Date) {
      const q = await base.currentQuote(db, selectionId, now);
      if (!q.quote) return q;
      return { ...q, quote: odds === null ? null : { ...q.quote, odds, marketStatus: status } };
    },
  };
}

async function awaitingTips(app: TestApp['app']): Promise<Recommendation[]> {
  const res = await app.inject({ method: 'GET', url: '/v1/recommendations?status=AWAITING_USER' });
  return RecommendationListResponse.parse(json(res)).recommendations;
}

async function accept(app: TestApp['app'], rec: Recommendation, over: Partial<{ key: string; odds: string; stake: string }> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/recommendations/${rec.id}/accept`,
    payload: {
      idempotencyKey: over.key ?? randomUUID(),
      seenOdds: over.odds ?? rec.quote.odds,
      seenStake: { amount: over.stake ?? rec.proposedStake.amount, currency: rec.proposedStake.currency },
    },
  });
  return { status: res.statusCode, body: json(res) };
}

async function intentsFor(db: Db, recommendationId: string) {
  return db.select().from(betIntents).where(eq(betIntents.recommendationId, recommendationId));
}

describe('ACCEPT BET (paper mode)', () => {
  it('happy path: places a paper bet, BOOKMAKER_ACCEPTED with a PAPER- reference', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    const r = await accept(t.app, rec!);
    expect(r.status).toBe(200);
    const out = AcceptOutcome.parse(r.body);
    expect(out.outcome).toBe('SUBMITTED');
    if (out.outcome !== 'SUBMITTED') return;
    const bi = out.betIntent;
    expect(bi.state).toBe('BOOKMAKER_ACCEPTED');
    expect(bi.mode).toBe('PAPER');
    expect(bi.platformReference).toMatch(/^PAPER-[0-9a-f]{8}$/);
    expect(bi.acceptedOdds).toBe(rec!.quote.odds);
    expect(bi.history.map((h) => h.to)).toEqual([
      'CREATED',
      'AWAITING_USER',
      'ACCEPTED_BY_USER',
      'REVALIDATING',
      'SUBMISSION_PENDING',
      'BOOKMAKER_ACCEPTED',
    ]);
    const detail = json<Recommendation>(await t.app.inject({ method: 'GET', url: `/v1/recommendations/${rec!.id}` }));
    expect(detail.status).toBe('ACCEPTED');
    const events = await t.handle.db.select().from(betStatusEvents).where(eq(betStatusEvents.betIntentId, bi.id));
    expect(events).toHaveLength(6);
    const audits = await t.handle.db.select().from(auditEvents).where(eq(auditEvents.entityId, bi.id));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['BET_INTENT_CREATED', 'BET_BOOKMAKER_ACCEPTED']));
    const [decision] = await t.handle.db.select().from(recommendationDecisions).where(eq(recommendationDecisions.recommendationId, rec!.id));
    expect(decision?.decision).toBe('ACCEPT');
  });

  it('replaying the same idempotency key returns the same intent and never a second bet', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    const key = randomUUID();
    const first = AcceptOutcome.parse((await accept(t.app, rec!, { key })).body);
    const second = AcceptOutcome.parse((await accept(t.app, rec!, { key })).body);
    expect(first.outcome).toBe('SUBMITTED');
    expect(second.outcome).toBe('SUBMITTED');
    if (first.outcome !== 'SUBMITTED' || second.outcome !== 'SUBMITTED') return;
    expect(second.betIntent.id).toBe(first.betIntent.id);
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(1);
    const placed = await t.handle.db.select().from(bets).where(eq(bets.betIntentId, first.betIntent.id));
    expect(placed).toHaveLength(1);
  });

  it('a different key for an already accepted tip is BLOCKED', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    expect(AcceptOutcome.parse((await accept(t.app, rec!)).body).outcome).toBe('SUBMITTED');
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'ALREADY_BET' });
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(1);
  });

  it('odds dropped beyond the tolerance: NEEDS_REAPPROVAL and nothing is submitted', async () => {
    const handle = await seededDb();
    t = await testApp(handle);
    const [rec] = await awaitingTips(t.app);
    await t.app.close();
    const dropped = (Number(rec!.quote.odds) * 0.9).toFixed(2);
    t = await testApp(handle, { oddsSource: movedOdds(dropped) });
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out.outcome).toBe('NEEDS_REAPPROVAL');
    if (out.outcome !== 'NEEDS_REAPPROVAL') return;
    expect(out.newOdds).toBe(dropped);
    expect(out.reason).toMatch(/Nothing was placed/);
    expect(await intentsFor(handle.db, rec!.id)).toHaveLength(0);
    const detail = json<Recommendation>(await t.app.inject({ method: 'GET', url: `/v1/recommendations/${rec!.id}` }));
    expect(detail.status).toBe('AWAITING_USER');
  });

  it('odds rose: accepted at the better price', async () => {
    const handle = await seededDb();
    t = await testApp(handle);
    const [rec] = await awaitingTips(t.app);
    await t.app.close();
    const better = (Number(rec!.quote.odds) + 0.1).toFixed(2);
    t = await testApp(handle, { oddsSource: movedOdds(better) });
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out.outcome).toBe('SUBMITTED');
    if (out.outcome !== 'SUBMITTED') return;
    expect(out.betIntent.acceptedOdds).toBe(better);
    expect(out.betIntent.state).toBe('BOOKMAKER_ACCEPTED');
  });

  it('a suspended market is BLOCKED', async () => {
    const handle = await seededDb();
    t = await testApp(handle);
    const [rec] = await awaitingTips(t.app);
    await t.app.close();
    t = await testApp(handle, { oddsSource: movedOdds(rec!.quote.odds, 'SUSPENDED') });
    expect(AcceptOutcome.parse((await accept(t.app, rec!)).body)).toMatchObject({ outcome: 'BLOCKED', code: 'MARKET_SUSPENDED' });
    expect(await intentsFor(handle.db, rec!.id)).toHaveLength(0);
  });

  it('STOP BETTING blocks every bet', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    await t.app.inject({ method: 'POST', url: '/v1/stop', payload: { stopped: true } });
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'GLOBAL_STOP' });
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(0);
  });

  it('an expired tip is BLOCKED', async () => {
    const handle = await seededDb();
    t = await testApp(handle);
    const [rec] = await awaitingTips(t.app);
    await t.app.close();
    t = await testApp(handle, { now: () => at(40) });
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'EXPIRED' });
    expect(await intentsFor(handle.db, rec!.id)).toHaveLength(0);
  });

  it('caps the stake at the biggest-bet limit', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    const patch = await t.app.inject({
      method: 'PATCH',
      url: '/v1/settings',
      payload: { money: { stake: { method: 'FIXED', fixedAmount: '9.00' }, limits: { maxStakePerBet: '7.00' } } },
    });
    expect(patch.statusCode).toBe(200);
    const out = AcceptOutcome.parse((await accept(t.app, rec!, { stake: '9.00' })).body);
    expect(out.outcome).toBe('SUBMITTED');
    if (out.outcome !== 'SUBMITTED') return;
    expect(out.betIntent.stake).toEqual({ amount: '7.00', currency: 'EUR' });
    expect(out.betIntent.history.find((h) => h.to === 'SUBMISSION_PENDING')?.reason).toMatch(/biggest-bet limit/);
  });

  it('asks again when the server-side stake is higher than the stake the user saw', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { money: { stake: { fixedAmount: '8.00' } } } });
    const out = AcceptOutcome.parse((await accept(t.app, rec!, { stake: '5.00' })).body);
    expect(out.outcome).toBe('NEEDS_REAPPROVAL');
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(0);
  });

  it('enforces the daily bet count limit', async () => {
    t = await testApp(await seededDb());
    const tips = await awaitingTips(t.app);
    expect(tips.length).toBeGreaterThanOrEqual(2);
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { money: { limits: { maxBetsPerDay: 1 } } } });
    expect(AcceptOutcome.parse((await accept(t.app, tips[0]!)).body).outcome).toBe('SUBMITTED');
    const out = AcceptOutcome.parse((await accept(t.app, tips[1]!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'MAX_BETS_PER_DAY' });
    expect(await intentsFor(t.handle.db, tips[1]!.id)).toHaveLength(0);
  });

  it('LIVE mode is BLOCKED with LIVE_DISABLED', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    // The API refuses LIVE in PATCH; force it in the database to prove the execution path also blocks it.
    const s = await getSettings(t.handle.db, 'local-user');
    await saveSettings(t.handle.db, 'local-user', Settings.parse({ ...s, money: { ...s.money, mode: 'LIVE' } }), at(1));
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'LIVE_DISABLED' });
    if (out.outcome === 'BLOCKED') expect(out.reason).toBe('Real-money betting is switched off until a real bookmaker is connected and tested.');
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(0);
  });

  it('rate limits ACCEPT BET clicks', async () => {
    t = await testApp(await seededDb(), { rateLimits: { accept: 2 } });
    const [rec] = await awaitingTips(t.app);
    await accept(t.app, rec!);
    await accept(t.app, rec!);
    const third = await accept(t.app, rec!);
    expect(third.status).toBe(429);
    expect(ApiError.parse(third.body).error.code).toBe('RATE_LIMITED');
  });

  it('rejects a body that is not a valid accept request', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    const res = await t.app.inject({ method: 'POST', url: `/v1/recommendations/${rec!.id}/accept`, payload: { idempotencyKey: 'not-a-uuid', seenOdds: '0.5' } });
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(json(res)).error.code).toBe('VALIDATION_ERROR');
  });
});

describe("DON'T BET", () => {
  it('records the decision, marks the tip REJECTED, places no bet and stays out of P&L', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    const before = json<{ profitLoss: { amount: string } }>(await t.app.inject({ method: 'GET', url: '/v1/overview' }));
    const res = await t.app.inject({ method: 'POST', url: `/v1/recommendations/${rec!.id}/reject`, payload: { reason: 'PRICE_TOO_LOW', note: 'Not for me' } });
    expect(res.statusCode).toBe(200);
    expect(json<Recommendation>(res).status).toBe('REJECTED');
    const [decision] = await t.handle.db
      .select()
      .from(recommendationDecisions)
      .where(and(eq(recommendationDecisions.recommendationId, rec!.id), eq(recommendationDecisions.decision, 'REJECT')));
    expect(decision?.reason).toBe('PRICE_TOO_LOW');
    expect(await intentsFor(t.handle.db, rec!.id)).toHaveLength(0);
    const after = json<{ profitLoss: { amount: string } }>(await t.app.inject({ method: 'GET', url: '/v1/overview' }));
    expect(after.profitLoss).toEqual(before.profitLoss);
    const out = AcceptOutcome.parse((await accept(t.app, rec!)).body);
    expect(out).toMatchObject({ outcome: 'BLOCKED', code: 'ALREADY_DECIDED' });
  });

  it('cannot reject a tip that already has a bet', async () => {
    t = await testApp(await seededDb());
    const [rec] = await awaitingTips(t.app);
    await accept(t.app, rec!);
    const res = await t.app.inject({ method: 'POST', url: `/v1/recommendations/${rec!.id}/reject`, payload: {} });
    expect(res.statusCode).toBe(409);
  });
});

describe('paper settlement (seeded history)', () => {
  it('settled paper bets have a settlement row and a payout that matches the result', async () => {
    t = await testApp(await seededDb());
    const rows = await t.handle.db.select().from(settlements);
    expect(rows.length).toBeGreaterThan(0);
    for (const s of rows) {
      if (s.result === 'LOST') expect(Number(s.payout)).toBe(0);
      if (s.result === 'WON') expect(Number(s.payout)).toBeGreaterThan(Number(s.profit));
    }
  });
});
