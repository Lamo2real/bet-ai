/**
 * Response shapes the web app expects from the API, built from the shared
 * contract in @bet-ai/core. Shapes that core does not define yet are defined
 * here and documented so the API can match them exactly.
 *
 * List endpoints: the web accepts EITHER a bare array OR an envelope object
 * `{ <key>: [...] }` (for example `{ "recommendations": [...] }`). The
 * envelope is preferred. Both parse to a plain array.
 */
import { z } from 'zod';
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

function listOf<T extends z.ZodType>(key: string, item: T) {
  return z
    .union([z.array(item), z.object({ [key]: z.array(item) })])
    .transform((v) => (Array.isArray(v) ? v : (v as Record<string, z.infer<T>[]>)[key] ?? [])) as unknown as z.ZodType<
    z.infer<T>[]
  >;
}

export const RecommendationList = listOf('recommendations', Recommendation);
export const BetList = listOf('bets', BetIntent);
export const AccountList = listOf('accounts', BookmakerAccount);
export const NotificationList = listOf('notifications', Notification);

/**
 * GET /v1/performance
 * {
 *   strategies: StrategyPerformance[],
 *   calibration: { bucket: string, predicted: string, observed: string | null, count: number }[]
 * }
 * bucket: label such as "20 to 30%". predicted / observed: decimal strings 0 to 1.
 * observed is null when the bucket has no settled bets yet.
 */
export const CalibrationBucket = z.object({
  bucket: z.string(),
  predicted: z.string(),
  observed: z.string().nullable(),
  count: z.number().int().min(0),
});
export type CalibrationBucket = z.infer<typeof CalibrationBucket>;

export const PerformanceResponse = z.object({
  strategies: z.array(StrategyPerformance),
  calibration: z.array(CalibrationBucket),
});
export type PerformanceResponse = z.infer<typeof PerformanceResponse>;

/**
 * GET /v1/fixtures  (monitored matches with lineups and role changes)
 * {
 *   fixtures: {
 *     fixture: FixtureSummary,
 *     dataSource: "DEMO" | "LIVE",
 *     lineupStatus: "CONFIRMED" | "EXPECTED" | "UNKNOWN",
 *     formationHome: string | null,      // e.g. "4-3-3"
 *     formationAway: string | null,
 *     roleChanges: { player: PlayerSummary, matchRole: MatchRole }[],
 *     lineupUpdatedAtUtc: string | null  // ISO-8601 UTC
 *   }[]
 * }
 */
export const LineupStatus = z.enum(['CONFIRMED', 'EXPECTED', 'UNKNOWN']);
export type LineupStatus = z.infer<typeof LineupStatus>;

export const MonitoredFixture = z.object({
  fixture: FixtureSummary,
  dataSource: DataSource,
  lineupStatus: LineupStatus,
  formationHome: z.string().nullable(),
  formationAway: z.string().nullable(),
  roleChanges: z.array(z.object({ player: PlayerSummary, matchRole: MatchRole })),
  lineupUpdatedAtUtc: z.string().datetime({ offset: true }).nullable(),
});
export type MonitoredFixture = z.infer<typeof MonitoredFixture>;

export const FixturesResponse = z.object({ fixtures: z.array(MonitoredFixture) });
export type FixturesResponse = z.infer<typeof FixturesResponse>;

/**
 * Responses the web does not need to read in detail (it refetches after the
 * mutation). Anything JSON, or an empty 204 body, is accepted.
 */
export const AnyResponse = z.unknown();

/** POST /v1/stop -> echo of the new state. Lenient: refetch overview and settings afterwards. */
export const StopResponse = z.unknown();

export const SettingsResponse = Settings;

export type SettingsSection = 'money' | 'picks' | 'alerts' | 'appearance';
