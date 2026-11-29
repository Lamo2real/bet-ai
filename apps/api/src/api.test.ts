import { ApiError, BetIntent, HealthReport, Notification, Overview, Recommendation, Settings } from '@bet-ai/core';
import { afterEach, describe, expect, it } from 'vitest';
import { testConfig } from './config.js';
import { auditEvents, notifications } from './db/schema.js';
import {
  AccountListResponse,
  BetListResponse,
  MonitoredFixturesResponse,
  NotificationListResponse,
  PerformanceResponse,
  RecommendationListResponse,
} from './http/contracts.js';
import { demoIsStale, ensureDemoData, isDemoSeeded, seedDemo } from './seed/index.js';
import { type TestApp, at, freshDb, seededDb, testApp } from './test/helpers.js';
import { eq } from 'drizzle-orm';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const json = <T = unknown>(res: { body: string }): T => JSON.parse(res.body) as T;

describe('health and errors', () => {
  it('GET /v1/health is public and reports the database', async () => {
    t = await testApp(await freshDb(), { config: testConfig({ authMode: 'cognito', cognito: { userPoolId: 'x', clientId: 'y' } }), tokenVerifier: { verify: async () => { throw new Error('no'); } } });
    const res = await t.app.inject({ method: 'GET', url: '/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ status: 'OK', database: 'OK' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('unknown routes give a plain 404 ApiError', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'GET', url: '/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(ApiError.parse(json(res)).error.code).toBe('NOT_FOUND');
  });

  it('bad query values give VALIDATION_ERROR with details', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'GET', url: '/v1/recommendations?minConfidence=abc' });
    expect(res.statusCode).toBe(400);
    const body = ApiError.parse(json(res));
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(body.error.details)).toBe(true);
  });

  it('invalid JSON gives a plain 400', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'PATCH', url: '/v1/settings', headers: { 'content-type': 'application/json' }, payload: '{bad' });
    expect(res.statusCode).toBe(400);
    expect(ApiError.parse(json(res)).error.code).toBe('VALIDATION_ERROR');
  });

  it('CORS only allows the configured web origin', async () => {
    t = await testApp(await freshDb());
    const ok = await t.app.inject({ method: 'GET', url: '/v1/health', headers: { origin: 'http://localhost:5173' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const bad = await t.app.inject({ method: 'GET', url: '/v1/health', headers: { origin: 'https://evil.example' } });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('auth', () => {
  it('dev mode signs in the single local user', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'GET', url: '/v1/me' });
    expect(json(res)).toMatchObject({ id: 'local-user', displayName: 'You', authMode: 'dev' });
  });

  it('cognito mode needs a valid bearer token and maps sub to a user', async () => {
    t = await testApp(await freshDb(), {
      config: testConfig({ authMode: 'cognito', cognito: { userPoolId: 'eu-north-1_x', clientId: 'client' } }),
      tokenVerifier: {
        verify: async (token) => {
          if (token !== 'good-token') throw new Error('invalid');
          return { sub: 'sub-123', username: 'tester' };
        },
      },
    });
    const none = await t.app.inject({ method: 'GET', url: '/v1/me' });
    expect(none.statusCode).toBe(401);
    expect(ApiError.parse(json(none)).error.code).toBe('UNAUTHORIZED');
    const bad = await t.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: 'Bearer nope' } });
    expect(bad.statusCode).toBe(401);
    const good = await t.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: 'Bearer good-token' } });
    expect(good.statusCode).toBe(200);
    expect(json(good)).toMatchObject({ displayName: 'tester', authMode: 'cognito' });
  });
});

describe('settings', () => {
  it('GET returns safe defaults', async () => {
    t = await testApp(await freshDb());
    const s = Settings.parse(json(await t.app.inject({ method: 'GET', url: '/v1/settings' })));
    expect(s.money.mode).toBe('PAPER');
    expect(s.money.globalStop).toBe(false);
  });

  it('PATCH deep-merges and validates the whole result', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { picks: { minConfidence: 70 } } });
    expect(res.statusCode).toBe(200);
    const s = Settings.parse(json(res));
    expect(s.picks.minConfidence).toBe(70);
    expect(s.picks.minExpectedValue).toBe('0.05');
    const again = Settings.parse(json(await t.app.inject({ method: 'GET', url: '/v1/settings' })));
    expect(again.picks.minConfidence).toBe(70);
  });

  it('PATCH with an invalid value changes nothing and explains why', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { picks: { minConfidence: 0 } } });
    expect(res.statusCode).toBe(400);
    const body = ApiError.parse(json(res));
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(body.error.details)).toContain('picks.minConfidence');
    const s = Settings.parse(json(await t.app.inject({ method: 'GET', url: '/v1/settings' })));
    expect(s.picks.minConfidence).toBe(60);
  });

  it('LIVE mode cannot be switched on yet', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { money: { mode: 'LIVE' } } });
    expect(res.statusCode).toBe(400);
    const body = ApiError.parse(json(res));
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toMatch(/LIVE/);
  });

  it('reset restores safe values for one section', async () => {
    t = await testApp(await freshDb());
    await t.app.inject({ method: 'PATCH', url: '/v1/settings', payload: { picks: { minConfidence: 90 }, appearance: { backgroundDim: 50 } } });
    const res = await t.app.inject({ method: 'POST', url: '/v1/settings/reset', payload: { section: 'picks' } });
    const s = Settings.parse(json(res));
    expect(s.picks.minConfidence).toBe(60);
    expect(s.appearance.backgroundDim).toBe(50);
    const bad = await t.app.inject({ method: 'POST', url: '/v1/settings/reset', payload: { section: 'everything' } });
    expect(bad.statusCode).toBe(400);
  });

  it('POST /v1/stop switches STOP BETTING and records an audit event and a notification', async () => {
    t = await testApp(await freshDb());
    const res = await t.app.inject({ method: 'POST', url: '/v1/stop', payload: { stopped: true } });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toMatchObject({ stopped: true });
    const s = Settings.parse(json(await t.app.inject({ method: 'GET', url: '/v1/settings' })));
    expect(s.money.globalStop).toBe(true);
    const audits = await t.handle.db.select().from(auditEvents).where(eq(auditEvents.action, 'GLOBAL_STOP_ON'));
    expect(audits).toHaveLength(1);
    const notes = await t.handle.db.select().from(notifications).where(eq(notifications.kind, 'RISK_LIMIT'));
    expect(notes.length).toBeGreaterThan(0);
    // A reset of Money & Safety never switches STOP BETTING off.
    const reset = Settings.parse(json(await t.app.inject({ method: 'POST', url: '/v1/settings/reset', payload: { section: 'money' } })));
    expect(reset.money.globalStop).toBe(true);
  });
});

describe('recommendations (seeded DEMO world)', () => {
  it('lists engine-made tips, all labelled DEMO', async () => {
    t = await testApp(await seededDb());
    const { recommendations } = RecommendationListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/recommendations' })));
    expect(recommendations.length).toBeGreaterThanOrEqual(3);
    expect(recommendations.every((r) => r.dataSource === 'DEMO')).toBe(true);
    const awaiting = recommendations.filter((r) => r.status === 'AWAITING_USER');
    expect(awaiting.length).toBeGreaterThanOrEqual(2);
    expect(awaiting.every((r) => r.strategies.some((s) => s.key === 'defender-to-attacker'))).toBe(true);
    expect(recommendations.some((r) => r.status === 'ACCEPTED')).toBe(true);
    expect(recommendations.some((r) => r.status === 'REJECTED')).toBe(true);
  });

  it('filters by status, market, bookmaker and confidence', async () => {
    t = await testApp(await seededDb());
    const get = async (q: string) =>
      RecommendationListResponse.parse(json(await t!.app.inject({ method: 'GET', url: `/v1/recommendations?${q}` }))).recommendations;
    const awaiting = await get('status=AWAITING_USER');
    expect(awaiting.length).toBeGreaterThan(0);
    expect(awaiting.every((r) => r.status === 'AWAITING_USER')).toBe(true);
    expect((await get('market=PLAYER_TACKLES')).length).toBe(0);
    const alpha = await get('bookmaker=DemoBook%20Alpha');
    expect(alpha.every((r) => r.quote.bookmaker === 'DemoBook Alpha')).toBe(true);
    expect((await get('minConfidence=100')).length).toBe(0);
    expect((await get('strategy=defender-to-attacker')).length).toBeGreaterThan(0);
  });

  it('detail includes evidence, confidence factors and a DEMO risk', async () => {
    t = await testApp(await seededDb());
    const { recommendations } = RecommendationListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/recommendations?status=AWAITING_USER' })));
    const res = await t.app.inject({ method: 'GET', url: `/v1/recommendations/${recommendations[0]!.id}` });
    const rec = Recommendation.parse(json(res));
    expect(rec.tacticalChange.evidence.length).toBeGreaterThan(2);
    expect(rec.tacticalChange.evidence.some((e) => e.kind === 'MARKET')).toBe(true);
    expect(rec.confidenceFactors).toHaveLength(10);
    expect(rec.risks.join(' ')).toMatch(/DEMO/);
    const missing = await t.app.inject({ method: 'GET', url: '/v1/recommendations/does-not-exist' });
    expect(missing.statusCode).toBe(404);
  });

  it('tips past their expiry time come back as EXPIRED', async () => {
    t = await testApp(await seededDb(), { now: () => at(45) });
    const { recommendations } = RecommendationListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/recommendations' })));
    expect(recommendations.some((r) => r.status === 'AWAITING_USER')).toBe(false);
    expect(recommendations.filter((r) => r.status === 'EXPIRED').length).toBeGreaterThanOrEqual(2);
  });
});

describe('read pages (seeded DEMO world)', () => {
  it('fixtures show CONFIRMED, EXPECTED and UNKNOWN lineups with role changes', async () => {
    t = await testApp(await seededDb());
    const { fixtures } = MonitoredFixturesResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/fixtures' })));
    expect(fixtures).toHaveLength(5);
    expect(fixtures.every((f) => f.dataSource === 'DEMO')).toBe(true);
    const confirmed = fixtures.find((f) => f.lineupStatus === 'CONFIRMED');
    expect(confirmed?.roleChanges.some((c) => c.player.usualPosition === 'CB' && c.matchRole.position === 'ST')).toBe(true);
    const expected = fixtures.filter((f) => f.lineupStatus === 'EXPECTED');
    expect(expected.some((f) => f.roleChanges.some((c) => c.player.usualPosition === 'LB'))).toBe(true);
    expect(fixtures.some((f) => f.lineupStatus === 'UNKNOWN' && f.formationHome === null)).toBe(true);
    const hours = fixtures.map((f) => (Date.parse(f.fixture.kickoffUtc) - at(1).getTime()) / 3_600_000);
    expect(Math.min(...hours)).toBeGreaterThanOrEqual(1.9);
    expect(Math.max(...hours)).toBeLessThanOrEqual(72);
  });

  it('overview, bets, accounts, performance, notifications and system health match the contract', async () => {
    t = await testApp(await seededDb());
    const overview = Overview.parse(json(await t.app.inject({ method: 'GET', url: '/v1/overview' })));
    expect(overview.mode).toBe('PAPER');
    expect(overview.dataSource).toBe('DEMO');
    expect(overview.settledBets).toBeGreaterThan(0);
    expect(overview.awaitingRecommendations).toBeGreaterThan(0);

    const { bets } = BetListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/bets?mode=PAPER' })));
    expect(bets.length).toBeGreaterThan(0);
    expect(bets.every((b) => b.mode === 'PAPER' && b.platformReference?.startsWith('PAPER-'))).toBe(true);
    const one = BetIntent.parse(json(await t.app.inject({ method: 'GET', url: `/v1/bets/${bets[0]!.id}` })));
    expect(one.history[0]).toMatchObject({ from: null, to: 'CREATED' });

    const { accounts } = AccountListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/accounts' })));
    const wallet = accounts.find((a) => a.displayName === 'Paper wallet');
    expect(wallet?.currency).toBe('EUR');
    expect(wallet?.balance).not.toBeNull();
    const alpha = accounts.find((a) => a.provider === 'DemoBook Alpha');
    expect(alpha?.capabilities.find((c) => c.capability === 'BET_PLACEMENT')?.status).toBe('PENDING_CREDENTIALS');

    const perf = PerformanceResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/performance' })));
    const dta = perf.strategies.find((s) => s.strategyKey === 'defender-to-attacker');
    expect(dta?.settled).toBeGreaterThan(0);
    expect(dta?.sampleSizeWarning).toBe(true);
    expect(perf.calibration).toHaveLength(10);

    const { notifications: notes } = NotificationListResponse.parse(json(await t.app.inject({ method: 'GET', url: '/v1/notifications' })));
    expect(notes.length).toBeGreaterThan(0);
    const unread = notes.find((n) => !n.read)!;
    const read = Notification.parse(json(await t.app.inject({ method: 'POST', url: `/v1/notifications/${unread.id}/read` })));
    expect(read.read).toBe(true);

    const health = HealthReport.parse(json(await t.app.inject({ method: 'GET', url: '/v1/system/health' })));
    expect(health.database).toBe('OK');
    expect(health.integrations.length).toBeGreaterThanOrEqual(3);
  });
});

describe('seed', () => {
  it('is idempotent and rebuilds only when stale', async () => {
    const handle = await seededDb();
    try {
      expect(await isDemoSeeded(handle.db)).toBe(true);
      const again = await seedDemo(handle.db, { now: at(1) });
      expect(again.skipped).toBe(true);
      expect(await demoIsStale(handle.db, at(1))).toBe(false);
      expect(await demoIsStale(handle.db, at(45))).toBe(true);
      const rebuilt = await ensureDemoData(handle.db, { now: at(45), refreshIfStale: true });
      expect(rebuilt.skipped).toBe(false);
      expect(rebuilt.upcomingEngine?.recommended).toBeGreaterThan(0);
      expect(await demoIsStale(handle.db, at(46))).toBe(false);
    } finally {
      await handle.close();
    }
  });
});
