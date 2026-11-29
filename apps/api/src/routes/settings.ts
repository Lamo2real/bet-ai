/** Settings and the STOP BETTING switch. */
import { Settings } from '@bet-ai/core';
import type { FastifyInstance } from 'fastify';
import { ResetRequest, StopRequest, StopResponse } from '../http/contracts.js';
import { userOf } from '../plugins/auth.js';
import { getSettings, patchSettings, resetSettingsSection, setGlobalStop } from '../services/settings.js';
import type { RouteContext } from './context.js';

export function settingsRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/v1/settings', async (req) => {
    const user = userOf(req);
    return Settings.parse(await getSettings(ctx.db, user.id));
  });

  app.patch('/v1/settings', async (req, reply) => {
    const user = userOf(req);
    const { settings, warnings } = await patchSettings(ctx.db, user.id, req.body, ctx.now());
    // Warnings are informational; the UI asks "are you sure?" before sending risky values.
    if (warnings.length > 0) reply.header('x-settings-warnings', encodeURIComponent(JSON.stringify(warnings)));
    return Settings.parse(settings);
  });

  app.post('/v1/settings/reset', async (req) => {
    const user = userOf(req);
    const { section } = ResetRequest.parse(req.body ?? {});
    return Settings.parse(await resetSettingsSection(ctx.db, user.id, section, ctx.now()));
  });

  app.post('/v1/stop', async (req) => {
    const user = userOf(req);
    const { stopped } = StopRequest.parse(req.body ?? {});
    const settings = await setGlobalStop(ctx.db, user.id, stopped, ctx.now());
    return StopResponse.parse({ stopped: settings.money.globalStop, settings });
  });
}
