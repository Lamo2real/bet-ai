/** Batch loaders that turn database rows into core API shapes. */
import type { FixtureSummary, MarketSpec, MarketType, OddsQuote, PlayerSummary, Position, Selection } from '@bet-ai/core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { competitions, dataProviders, fixtures, marketSelections, markets, oddsSnapshots, players, teams } from '../db/schema.js';
import { iso } from '../lib/time.js';
import { marketLabel, normLine } from './markets.js';

const uniq = (xs: string[]): string[] => [...new Set(xs)];

export async function teamNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const list = uniq(ids);
  if (list.length === 0) return new Map();
  const rows = await db.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function fixtureSummaries(db: Db, ids: string[]): Promise<Map<string, FixtureSummary & { homeTeamId: string; awayTeamId: string; dataSource: 'DEMO' | 'LIVE' }>> {
  const list = uniq(ids);
  if (list.length === 0) return new Map();
  const rows = await db
    .select({ f: fixtures, competition: competitions.name })
    .from(fixtures)
    .innerJoin(competitions, eq(competitions.id, fixtures.competitionId))
    .where(inArray(fixtures.id, list));
  const names = await teamNames(db, rows.flatMap((r) => [r.f.homeTeamId, r.f.awayTeamId]));
  return new Map(
    rows.map((r) => [
      r.f.id,
      {
        id: r.f.id,
        competition: r.competition,
        homeTeam: names.get(r.f.homeTeamId) ?? 'Unknown team',
        awayTeam: names.get(r.f.awayTeamId) ?? 'Unknown team',
        kickoffUtc: iso(r.f.kickoffAt),
        status: r.f.status,
        homeTeamId: r.f.homeTeamId,
        awayTeamId: r.f.awayTeamId,
        dataSource: r.f.dataSource,
      },
    ]),
  );
}

/** Strip helper fields so the object matches FixtureSummary exactly. */
export function plainFixture(f: FixtureSummary): FixtureSummary {
  return { id: f.id, competition: f.competition, homeTeam: f.homeTeam, awayTeam: f.awayTeam, kickoffUtc: f.kickoffUtc, status: f.status };
}

export async function playerSummaries(db: Db, ids: string[]): Promise<Map<string, PlayerSummary & { teamId: string | null }>> {
  const list = uniq(ids);
  if (list.length === 0) return new Map();
  const rows = await db.select().from(players).where(inArray(players.id, list));
  const names = await teamNames(db, rows.map((r) => r.teamId).filter((x): x is string => x !== null));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: r.name,
        team: r.teamId ? (names.get(r.teamId) ?? 'Unknown team') : 'No team',
        usualPosition: r.usualPosition as Position,
        teamId: r.teamId,
      },
    ]),
  );
}

export function plainPlayer(p: PlayerSummary): PlayerSummary {
  return { id: p.id, name: p.name, team: p.team, usualPosition: p.usualPosition };
}

export interface SelectionInfo {
  selectionId: string;
  marketId: string;
  fixtureId: string;
  playerId: string | null;
  bookmakerProviderId: string;
  bookmaker: string;
  market: MarketSpec;
  dataSource: 'DEMO' | 'LIVE';
}

export async function selectionInfos(db: Db, selectionIds: string[]): Promise<Map<string, SelectionInfo>> {
  const list = uniq(selectionIds);
  if (list.length === 0) return new Map();
  const rows = await db
    .select({ s: marketSelections, m: markets, bookmaker: dataProviders.name })
    .from(marketSelections)
    .innerJoin(markets, eq(markets.id, marketSelections.marketId))
    .innerJoin(dataProviders, eq(dataProviders.id, markets.bookmakerProviderId))
    .where(inArray(marketSelections.id, list));
  return new Map(rows.map((r) => [r.s.id, toSelectionInfo(r.s, r.m, r.bookmaker)]));
}

export function toSelectionInfo(
  s: typeof marketSelections.$inferSelect,
  m: typeof markets.$inferSelect,
  bookmaker: string,
): SelectionInfo {
  const type = m.marketType as MarketType;
  const line = normLine(m.line);
  return {
    selectionId: s.id,
    marketId: m.id,
    fixtureId: m.fixtureId,
    playerId: m.playerId,
    bookmakerProviderId: m.bookmakerProviderId,
    bookmaker,
    market: {
      type,
      line,
      selection: s.selection as Selection,
      label: marketLabel(type, line, s.selection as Selection),
      settlementRules: m.settlementRules,
    },
    dataSource: m.dataSource,
  };
}

export function snapshotToQuote(snap: typeof oddsSnapshots.$inferSelect, bookmaker: string): OddsQuote {
  return {
    bookmaker,
    odds: decimalOdds(snap.odds),
    capturedAtUtc: iso(snap.capturedAt),
    marketStatus: snap.marketStatus,
    dataSource: snap.dataSource,
  };
}

/** numeric(18,8) "5.00000000" -> "5.00" (at least 2 decimals, no trailing zeros beyond that). */
export function decimalOdds(v: string): string {
  return trimDecimal(v, 2);
}

/** Trim trailing zeros but keep at least `minDp` decimals. */
export function trimDecimal(v: string, minDp: number): string {
  const neg = v.startsWith('-');
  const s = neg ? v.slice(1) : v;
  const [int, frac = ''] = s.split('.');
  let f = frac.replace(/0+$/, '');
  if (f.length < minDp) f = f.padEnd(minDp, '0');
  const out = f.length > 0 ? `${int}.${f}` : (int ?? '0');
  return neg ? `-${out}` : out;
}

/** Latest snapshot for a selection at or before `at`. */
export async function latestSnapshot(db: Db, selectionId: string, at?: Date): Promise<typeof oddsSnapshots.$inferSelect | null> {
  const rows = await db
    .select()
    .from(oddsSnapshots)
    .where(eq(oddsSnapshots.marketSelectionId, selectionId))
    .orderBy(desc(oddsSnapshots.capturedAt), desc(oddsSnapshots.createdAt))
    .limit(20);
  const ok = at ? rows.filter((r) => r.capturedAt.getTime() <= at.getTime()) : rows;
  return ok[0] ?? null;
}

/** All selections for the same fixture, player, market type, line and selection at every bookmaker. */
export async function equivalentSelections(
  db: Db,
  q: { fixtureId: string; playerId: string; marketType: string; line: string | null; selection: string },
): Promise<SelectionInfo[]> {
  const rows = await db
    .select({ s: marketSelections, m: markets, bookmaker: dataProviders.name })
    .from(marketSelections)
    .innerJoin(markets, eq(markets.id, marketSelections.marketId))
    .innerJoin(dataProviders, eq(dataProviders.id, markets.bookmakerProviderId))
    .where(
      and(
        eq(markets.fixtureId, q.fixtureId),
        eq(markets.playerId, q.playerId),
        eq(markets.marketType, q.marketType),
        eq(marketSelections.selection, q.selection as 'YES'),
      ),
    );
  const line = normLine(q.line);
  return rows.filter((r) => normLine(r.m.line) === line).map((r) => toSelectionInfo(r.s, r.m, r.bookmaker));
}
