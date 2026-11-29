/**
 * Feed status for the Overview and System Health pages.
 * Until licensed feeds are connected, the honest answer is: DEMO data is
 * available, the real providers are NOT_CONFIGURED.
 */
import type { Overview } from '@bet-ai/core';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { lineups, oddsSnapshots, playerMatchStatistics } from '../db/schema.js';
import { isoOrNull } from '../lib/time.js';

export type FeedStatus = Overview['feeds'][number];

export async function feedStatuses(db: Db): Promise<FeedStatus[]> {
  const [odds] = await db
    .select({ at: oddsSnapshots.capturedAt })
    .from(oddsSnapshots)
    .where(eq(oddsSnapshots.dataSource, 'DEMO'))
    .orderBy(desc(oddsSnapshots.capturedAt))
    .limit(1);
  const [lineup] = await db
    .select({ at: lineups.publishedAt })
    .from(lineups)
    .where(eq(lineups.dataSource, 'DEMO'))
    .orderBy(desc(lineups.publishedAt))
    .limit(1);
  const [stats] = await db
    .select({ at: playerMatchStatistics.recordedAt })
    .from(playerMatchStatistics)
    .where(eq(playerMatchStatistics.dataSource, 'DEMO'))
    .orderBy(desc(playerMatchStatistics.recordedAt))
    .limit(1);
  const footballAt = [lineup?.at, stats?.at].filter((d): d is Date => d instanceof Date).sort((a, b) => b.getTime() - a.getTime())[0];

  return [
    { name: 'DEMO football data (made-up matches and players)', status: footballAt ? 'OK' : 'DOWN', lastUpdateUtc: isoOrNull(footballAt) },
    { name: 'DEMO odds (made-up prices)', status: odds ? 'OK' : 'DOWN', lastUpdateUtc: isoOrNull(odds?.at) },
    { name: 'Licensed football data provider', status: 'NOT_CONFIGURED', lastUpdateUtc: null },
    { name: 'Licensed odds feed', status: 'NOT_CONFIGURED', lastUpdateUtc: null },
  ];
}
