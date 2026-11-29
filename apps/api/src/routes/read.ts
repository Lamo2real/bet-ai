/** Read-only pages: health, me, overview, bets, fixtures, accounts, performance, notifications, system health. */
import { BetIntent, BetIntentState, ExecutionMode, HealthReport, Notification, Overview } from '@bet-ai/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AccountListResponse,
  BetListResponse,
  IdParams,
  MeResponse,
  MonitoredFixturesResponse,
  NotificationListResponse,
  PerformanceResponse,
  PublicHealthResponse,
} from '../http/contracts.js';
import { userOf } from '../plugins/auth.js';
import { listAccounts } from '../services/accounts.js';
import { getBet, listBets } from '../services/bets.js';
import { listMonitoredFixtures } from '../services/fixtures.js';
import { publicHealth, systemHealth } from '../services/health.js';
import { listNotifications, markNotificationRead } from '../services/notifications.js';
import { getOverview } from '../services/overview.js';
import { getPerformance } from '../services/performance.js';
import type { RouteContext } from './context.js';

const BetQuery = z.object({ mode: ExecutionMode.optional(), state: BetIntentState.optional() });

export function readRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/v1/health', { config: { public: true } }, async (_req, reply) => {
    const h = await publicHealth(ctx.db, ctx.now());
    if (h.status !== 'OK') reply.status(503);
    return PublicHealthResponse.parse(h);
  });

  app.get('/v1/me', async (req) => {
    const u = userOf(req);
    return MeResponse.parse({ id: u.id, displayName: u.displayName, email: u.email, authMode: ctx.config.authMode });
  });

  app.get('/v1/overview', async (req) => Overview.parse(await getOverview(ctx.db, userOf(req).id, ctx.now())));

  app.get('/v1/bets', async (req) => {
    const filter = BetQuery.parse(req.query ?? {});
    return BetListResponse.parse({ bets: await listBets(ctx.db, userOf(req).id, filter) });
  });

  app.get('/v1/bets/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    return BetIntent.parse(await getBet(ctx.db, userOf(req).id, id));
  });

  app.get('/v1/fixtures', async (req) => {
    userOf(req);
    return MonitoredFixturesResponse.parse(await listMonitoredFixtures(ctx.db, ctx.now()));
  });

  app.get('/v1/accounts', async (req) => AccountListResponse.parse({ accounts: await listAccounts(ctx.db, userOf(req).id) }));

  app.get('/v1/performance', async (req) => PerformanceResponse.parse(await getPerformance(ctx.db, userOf(req).id)));

  app.get('/v1/notifications', async (req) =>
    NotificationListResponse.parse({ notifications: await listNotifications(ctx.db, userOf(req).id) }),
  );

  app.post('/v1/notifications/:id/read', async (req) => {
    const { id } = IdParams.parse(req.params);
    return Notification.parse(await markNotificationRead(ctx.db, userOf(req).id, id, ctx.now()));
  });

  app.get('/v1/system/health', async (req) => HealthReport.parse(await systemHealth(ctx.db, userOf(req).id)));
}
