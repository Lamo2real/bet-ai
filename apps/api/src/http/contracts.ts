/**
 * Response envelopes for the v1 API. Item shapes come from @bet-ai/core.
 * Shapes that core does not define (fixtures, performance) match
 * apps/web/src/api/schemas.ts exactly. Every response is parsed with one of
 * these schemas before it is sent.
 */
import {
  BetIntent,
  BookmakerAccount,
  DataSource,
  FixtureSummary,
  MatchRole,
  Notification,
  PlayerSummary,
  Recommendation,
  Settings,
  StrategyPerformance,
} from '@bet-ai/core';
import { z } from 'zod';

export const RecommendationListResponse = z.object({ recommendations: z.array(Recommendation) });
export const BetListResponse = z.object({ bets: z.array(BetIntent) });
export const AccountListResponse = z.object({ accounts: z.array(BookmakerAccount) });
export const NotificationListResponse = z.object({ notifications: z.array(Notification) });

export const LineupStatus = z.enum(['CONFIRMED', 'EXPECTED', 'UNKNOWN']);

export const MonitoredFixture = z.object({
  fixture: FixtureSummary,
  dataSource: DataSource,
  lineupStatus: LineupStatus,
  formationHome: z.string().nullable(),
  formationAway: z.string().nullable(),
  roleChanges: z.array(z.object({ player: PlayerSummary, matchRole: MatchRole })),
  lineupUpdatedAtUtc: z.string().datetime({ offset: true }).nullable(),
});
export const MonitoredFixturesResponse = z.object({ fixtures: z.array(MonitoredFixture) });

export const CalibrationBucketResponse = z.object({
  /** Label such as "20 to 30%". */
  bucket: z.string(),
  /** Average predicted probability in the bucket, decimal string 0 to 1. */
  predicted: z.string(),
  /** Share that actually happened, null when the bucket is empty. */
  observed: z.string().nullable(),
  count: z.number().int().min(0),
});
export const PerformanceResponse = z.object({
  strategies: z.array(StrategyPerformance),
  calibration: z.array(CalibrationBucketResponse),
});

export const PublicHealthResponse = z.object({
  status: z.enum(['OK', 'DEGRADED', 'DOWN']),
  database: z.enum(['OK', 'DOWN']),
  version: z.string(),
  modelVersion: z.string(),
  timeUtc: z.string().datetime({ offset: true }),
});

export const MeResponse = z.object({
  id: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  authMode: z.enum(['dev', 'cognito']),
});

export const StopRequest = z.object({ stopped: z.boolean() });
export const StopResponse = z.object({ stopped: z.boolean(), settings: Settings });

export const ResetRequest = z.object({ section: z.enum(['money', 'picks', 'alerts', 'appearance']) });

/** Path parameter ":id". */
export const IdParams = z.object({ id: z.string().min(1).max(128) });
