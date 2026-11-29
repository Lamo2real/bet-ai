/** GET /v1/fixtures: monitored matches with lineup status and role changes. */
import { MatchRole, type PlayerSummary, type Position } from '@bet-ai/core';
import { and, asc, gte, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { fixtures, lineupPlayers, lineups } from '../db/schema.js';
import { MonitoredFixturesResponse } from '../http/contracts.js';
import { iso } from '../lib/time.js';
import { fixtureSummaries, plainFixture, plainPlayer, playerSummaries } from './lookups.js';

export type MonitoredFixtures = z.infer<typeof MonitoredFixturesResponse>;

/** Matches that kicked off up to 3 hours ago or start in the next 7 days. */
export async function listMonitoredFixtures(db: Db, now: Date): Promise<MonitoredFixtures> {
  const from = new Date(now.getTime() - 3 * 60 * 60_000);
  const to = new Date(now.getTime() + 7 * 24 * 60 * 60_000);
  const rows = await db
    .select({ id: fixtures.id })
    .from(fixtures)
    .where(and(inArray(fixtures.status, ['SCHEDULED', 'LIVE']), gte(fixtures.kickoffAt, from), lte(fixtures.kickoffAt, to)))
    .orderBy(asc(fixtures.kickoffAt));
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return MonitoredFixturesResponse.parse({ fixtures: [] });

  const summaries = await fixtureSummaries(db, ids);
  const allLineups = (await db.select().from(lineups).where(inArray(lineups.fixtureId, ids))).filter(
    (l) => l.publishedAt.getTime() <= now.getTime(),
  );
  const lps = allLineups.length
    ? await db.select().from(lineupPlayers).where(inArray(lineupPlayers.lineupId, allLineups.map((l) => l.id)))
    : [];
  const people = await playerSummaries(db, lps.map((p) => p.playerId));

  const out = ids.map((id) => {
    const f = summaries.get(id)!;
    // Best lineup per team: CONFIRMED beats EXPECTED.
    const best = new Map<string, (typeof allLineups)[number]>();
    for (const l of allLineups.filter((x) => x.fixtureId === id)) {
      const cur = best.get(l.teamId);
      if (!cur || (cur.status === 'EXPECTED' && l.status === 'CONFIRMED')) best.set(l.teamId, l);
    }
    const home = best.get(f.homeTeamId) ?? null;
    const away = best.get(f.awayTeamId) ?? null;
    const chosen = [home, away].filter((l): l is NonNullable<typeof l> => l !== null);
    const lineupStatus =
      chosen.length === 0 ? 'UNKNOWN' : chosen.length === 2 && chosen.every((l) => l.status === 'CONFIRMED') ? 'CONFIRMED' : 'EXPECTED';

    const roleChanges: { player: PlayerSummary; matchRole: MatchRole }[] = [];
    for (const l of chosen) {
      for (const lp of lps.filter((p) => p.lineupId === l.id && p.isStarter)) {
        const p = people.get(lp.playerId);
        if (!p || (lp.position as Position) === p.usualPosition) continue;
        roleChanges.push({
          player: plainPlayer(p),
          matchRole: MatchRole.parse({
            position: lp.position,
            roleDescription: lp.roleDescription,
            certainty: lp.certainty,
            source: l.source,
            observedAtUtc: iso(l.publishedAt),
          }),
        });
      }
    }
    const updated = chosen.map((l) => l.publishedAt.getTime()).sort((a, b) => b - a)[0];
    return {
      fixture: plainFixture(f),
      dataSource: f.dataSource,
      lineupStatus,
      formationHome: home?.formation ?? null,
      formationAway: away?.formation ?? null,
      roleChanges,
      lineupUpdatedAtUtc: updated === undefined ? null : new Date(updated).toISOString(),
    };
  });
  return MonitoredFixturesResponse.parse({ fixtures: out });
}
