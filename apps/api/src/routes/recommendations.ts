/** Inbox: list, detail, ACCEPT BET, DON'T BET. */
import {
  AcceptOutcome,
  AcceptRecommendationRequest,
  Recommendation,
  RecommendationFilter,
  RejectRecommendationRequest,
} from '@bet-ai/core';
import type { FastifyInstance } from 'fastify';
import { IdParams, RecommendationListResponse } from '../http/contracts.js';
import { userOf } from '../plugins/auth.js';
import { acceptRecommendation, rejectRecommendation } from '../services/execution.js';
import { getRecommendation, listRecommendations } from '../services/recommendations.js';
import type { RouteContext } from './context.js';

export function recommendationRoutes(app: FastifyInstance, ctx: RouteContext): void {
  app.get('/v1/recommendations', async (req) => {
    const user = userOf(req);
    const filter = RecommendationFilter.parse(req.query ?? {});
    const recommendations = await listRecommendations(ctx.db, user.id, filter, ctx.now());
    return RecommendationListResponse.parse({ recommendations });
  });

  app.get('/v1/recommendations/:id', async (req) => {
    const user = userOf(req);
    const { id } = IdParams.parse(req.params);
    return Recommendation.parse(await getRecommendation(ctx.db, user.id, id, ctx.now()));
  });

  app.post(
    '/v1/recommendations/:id/accept',
    { config: { rateLimit: { max: ctx.rateLimits.accept, timeWindow: '1 minute' } } },
    async (req) => {
      const user = userOf(req);
      const { id } = IdParams.parse(req.params);
      const body = AcceptRecommendationRequest.parse(req.body ?? {});
      const outcome = await acceptRecommendation(
        { db: ctx.db, oddsSource: ctx.oddsSource, adapters: ctx.adapters, now: ctx.now },
        user.id,
        id,
        body,
      );
      return AcceptOutcome.parse(outcome);
    },
  );

  app.post('/v1/recommendations/:id/reject', async (req) => {
    const user = userOf(req);
    const { id } = IdParams.parse(req.params);
    const body = RejectRecommendationRequest.parse(req.body ?? {});
    return Recommendation.parse(await rejectRecommendation({ db: ctx.db, now: ctx.now }, user.id, id, body));
  });
}
