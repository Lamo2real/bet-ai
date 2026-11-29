/** Read side of recommendations: rows to the core Recommendation shape. */
import {
  ConfidenceFactor,
  Evidence,
  MatchRole,
  OddsQuote,
  Recommendation,
  type RecommendationFilter,
  type RecommendationStatus,
  dec,
  fmt4,
  fmtMoney,
} from '@bet-ai/core';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { oddsSnapshots, recommendationEvidence, recommendations } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { iso, isoOrNull } from '../lib/time.js';
import {
  fixtureSummaries,
  plainFixture,
  plainPlayer,
  playerSummaries,
  selectionInfos,
  snapshotToQuote,
} from './lookups.js';

type RecRow = typeof recommendations.$inferSelect;

/** Stored status, except that an unanswered tip past its expiry time is EXPIRED. */
export function effectiveStatus(row: Pick<RecRow, 'status' | 'expiresAt'>, now: Date): RecommendationStatus {
  if (row.status === 'AWAITING_USER' && row.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return row.status;
}

const prob4 = (v: string): string => fmt4(dec(v));
const money2 = (v: string): string => fmtMoney(dec(v));

async function assemble(db: Db, rows: RecRow[], now: Date): Promise<Recommendation[]> {
  if (rows.length === 0) return [];
  const [fx, pl, sel, snaps, ev] = await Promise.all([
    fixtureSummaries(db, rows.map((r) => r.fixtureId)),
    playerSummaries(db, rows.map((r) => r.playerId)),
    selectionInfos(db, rows.map((r) => r.marketSelectionId)),
    db.select().from(oddsSnapshots).where(inArray(oddsSnapshots.id, rows.map((r) => r.oddsSnapshotId))),
    db
      .select()
      .from(recommendationEvidence)
      .where(inArray(recommendationEvidence.recommendationId, rows.map((r) => r.id)))
      .orderBy(asc(recommendationEvidence.recommendationId), asc(recommendationEvidence.position)),
  ]);
  const snapById = new Map(snaps.map((s) => [s.id, s]));
  const evByRec = new Map<string, Evidence[]>();
  for (const e of ev) {
    const list = evByRec.get(e.recommendationId) ?? [];
    list.push({ kind: e.kind, text: e.text, source: e.source, observedAtUtc: iso(e.observedAt) });
    evByRec.set(e.recommendationId, list);
  }

  return rows.map((r) => {
    const f = fx.get(r.fixtureId);
    const p = pl.get(r.playerId);
    const s = sel.get(r.marketSelectionId);
    const snap = snapById.get(r.oddsSnapshotId);
    if (!f || !p || !s || !snap) throw new Error(`Recommendation ${r.id} points at missing data.`);
    return Recommendation.parse({
      id: r.id,
      status: effectiveStatus(r, now),
      mode: r.mode,
      dataSource: r.dataSource,
      createdAtUtc: iso(r.createdAt),
      expiresAtUtc: iso(r.expiresAt),
      fixture: plainFixture(f),
      player: plainPlayer(p),
      matchRole: MatchRole.parse(r.matchRole),
      tacticalChange: { headline: r.tacticalHeadline, evidence: evByRec.get(r.id) ?? [] },
      market: s.market,
      quote: snapshotToQuote(snap, s.bookmaker),
      comparablePrices: z.array(OddsQuote).parse(r.comparablePrices),
      estimatedProbability: prob4(r.estimatedProbability),
      impliedProbability: prob4(r.impliedProbability),
      marginAdjustedProbability: r.marginAdjustedProbability === null ? null : prob4(r.marginAdjustedProbability),
      expectedValue: prob4(r.expectedValue),
      confidence: r.confidence,
      confidenceFactors: z.array(ConfidenceFactor).parse(r.confidenceFactors),
      proposedStake: { amount: money2(r.proposedStake), currency: r.currency },
      potentialReturn: { amount: money2(r.potentialReturn), currency: r.currency },
      reasons: r.reasons,
      risks: r.risks,
      strategies: r.strategies,
      freshness: {
        lineupAtUtc: isoOrNull(r.lineupAt),
        statsAtUtc: isoOrNull(r.statsAt),
        oddsCheckedAtUtc: iso(r.oddsCheckedAt),
      },
      modelVersion: r.modelVersion,
    });
  });
}

const STATUS_ORDER: Record<RecommendationStatus, number> = { AWAITING_USER: 0, ACCEPTED: 1, REJECTED: 2, EXPIRED: 3, INVALIDATED: 4 };

export async function listRecommendations(db: Db, userId: string, filter: RecommendationFilter, now: Date): Promise<Recommendation[]> {
  const rows = await db.select().from(recommendations).where(eq(recommendations.userId, userId));
  const all = await assemble(db, rows, now);
  return all
    .filter((r) => !filter.status || r.status === filter.status)
    .filter((r) => !filter.competition || r.fixture.competition === filter.competition)
    .filter((r) => !filter.bookmaker || r.quote.bookmaker === filter.bookmaker)
    .filter((r) => !filter.strategy || r.strategies.some((s) => s.key === filter.strategy))
    .filter((r) => !filter.market || r.market.type === filter.market)
    .filter((r) => filter.minConfidence === undefined || r.confidence >= filter.minConfidence)
    .sort(
      (a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        Date.parse(b.createdAtUtc) - Date.parse(a.createdAtUtc) ||
        b.confidence - a.confidence,
    );
}

export async function getRecommendation(db: Db, userId: string, id: string, now: Date): Promise<Recommendation> {
  const rows = await db
    .select()
    .from(recommendations)
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)))
    .limit(1);
  const [rec] = await assemble(db, rows, now);
  if (!rec) throw notFound('tip');
  return rec;
}

export async function getRecommendationRow(db: Db, userId: string, id: string): Promise<RecRow | null> {
  const [row] = await db
    .select()
    .from(recommendations)
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)))
    .limit(1);
  return row ?? null;
}
