/**
 * GET /v1/performance: per-strategy results and calibration buckets.
 *
 * - recommendations / accepted / settled / wins / ROI come from real (paper)
 *   bets. Rejected tips never count in ROI.
 * - Brier score and calibration use every stored model prediction whose match
 *   has finished (not only the ones that became bets), compared with what
 *   happened. VOID outcomes (player did not play) are left out.
 * - Closing line value compares the odds we took with the last stored price
 *   before kick-off for the same selection.
 * All math uses the core metric functions.
 */
import {
  type BetIntentState,
  D,
  type MarketType,
  type Selection,
  StrategyPerformance,
  brierScore,
  calibrationBuckets,
  closingLineValue,
  dec,
  fmt4,
  roi,
  STRATEGY_REGISTRY,
} from '@bet-ai/core';
import { and, desc, eq, inArray, lte } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  betIntents,
  bets,
  fixtures,
  modelPredictions,
  oddsSnapshots,
  playerMatchStatistics,
  recommendations,
  settlements,
  strategyRuns,
} from '../db/schema.js';
import { PerformanceResponse } from '../http/contracts.js';
import { normLine, selectionResult } from './markets.js';

/** Below this many settled bets the UI says "too early to tell". */
export const MIN_SETTLED_SAMPLE = 30;

const PLACED: BetIntentState[] = ['BOOKMAKER_ACCEPTED', 'SETTLED', 'VOIDED', 'SUBMISSION_UNKNOWN', 'SUBMISSION_PENDING'];

export type Performance = z.infer<typeof PerformanceResponse>;

interface ScoredPrediction {
  strategyKey: string;
  probability: string;
  outcome: 0 | 1;
}

async function scoredPredictions(db: Db, userId: string): Promise<ScoredPrediction[]> {
  const rows = await db
    .select({
      strategyKey: strategyRuns.strategyKey,
      probability: modelPredictions.probability,
      marketType: modelPredictions.marketType,
      line: modelPredictions.line,
      selection: modelPredictions.selection,
      stats: playerMatchStatistics,
    })
    .from(modelPredictions)
    .innerJoin(strategyRuns, eq(strategyRuns.id, modelPredictions.strategyRunId))
    .innerJoin(fixtures, eq(fixtures.id, modelPredictions.fixtureId))
    .leftJoin(
      playerMatchStatistics,
      and(eq(playerMatchStatistics.fixtureId, modelPredictions.fixtureId), eq(playerMatchStatistics.playerId, modelPredictions.playerId)),
    )
    .where(and(eq(strategyRuns.userId, userId), eq(fixtures.status, 'FINISHED')));
  const out: ScoredPrediction[] = [];
  for (const r of rows) {
    const result = selectionResult(r.marketType as MarketType, normLine(r.line), r.selection as Selection, r.stats ?? null);
    if (result === 'VOID') continue;
    out.push({ strategyKey: r.strategyKey, probability: fmt4(dec(r.probability)), outcome: result === 'WON' ? 1 : 0 });
  }
  return out;
}

export async function getPerformance(db: Db, userId: string): Promise<Performance> {
  const recRows = await db
    .select({
      id: recommendations.id,
      strategies: recommendations.strategies,
      marketSelectionId: recommendations.marketSelectionId,
      kickoff: fixtures.kickoffAt,
    })
    .from(recommendations)
    .innerJoin(fixtures, eq(fixtures.id, recommendations.fixtureId))
    .where(eq(recommendations.userId, userId));
  const recIds = recRows.map((r) => r.id);
  const intents = recIds.length
    ? await db
        .select({
          recommendationId: betIntents.recommendationId,
          state: betIntents.state,
          acceptedOdds: bets.acceptedOdds,
          stake: bets.stake,
          result: settlements.result,
          profit: settlements.profit,
        })
        .from(betIntents)
        .leftJoin(bets, eq(bets.betIntentId, betIntents.id))
        .leftJoin(settlements, eq(settlements.betId, bets.id))
        .where(inArray(betIntents.recommendationId, recIds))
    : [];
  const predictions = await scoredPredictions(db, userId);

  const keys = new Set<string>(STRATEGY_REGISTRY.filter((s) => s.status === 'IMPLEMENTED').map((s) => s.key));
  for (const r of recRows) for (const s of r.strategies) keys.add(s.key);

  const strategies: StrategyPerformance[] = [];
  for (const key of keys) {
    const meta = STRATEGY_REGISTRY.find((s) => s.key === key);
    const recs = recRows.filter((r) => r.strategies.some((s) => s.key === key));
    const recById = new Map(recs.map((r) => [r.id, r]));
    const mine = intents.filter((i) => recById.has(i.recommendationId));
    const accepted = new Set(mine.filter((i) => PLACED.includes(i.state as BetIntentState)).map((i) => i.recommendationId)).size;
    const settled = mine.filter((i) => i.result !== null && i.result !== 'VOID');
    const wins = settled.filter((i) => i.result === 'WON' || i.result === 'HALF_WON').length;
    const profit = settled.reduce((acc, i) => acc.plus(dec(i.profit ?? '0')), new D(0));
    const staked = settled.reduce((acc, i) => acc.plus(dec(i.stake ?? '0')), new D(0));

    const preds = predictions.filter((p) => p.strategyKey === key);
    const brier = preds.length ? brierScore(preds.map((p) => p.probability), preds.map((p) => p.outcome)) : null;

    const clvs: string[] = [];
    for (const i of settled) {
      const rec = recById.get(i.recommendationId);
      if (!rec || !i.acceptedOdds) continue;
      const [closing] = await db
        .select({ odds: oddsSnapshots.odds })
        .from(oddsSnapshots)
        .where(and(eq(oddsSnapshots.marketSelectionId, rec.marketSelectionId), lte(oddsSnapshots.capturedAt, rec.kickoff)))
        .orderBy(desc(oddsSnapshots.capturedAt))
        .limit(1);
      if (closing) clvs.push(closingLineValue(i.acceptedOdds, closing.odds));
    }
    const avgClv = clvs.length ? fmt4(clvs.reduce((acc, c) => acc.plus(dec(c)), new D(0)).div(clvs.length)) : null;

    strategies.push(
      StrategyPerformance.parse({
        strategyKey: key,
        strategyName: meta?.name ?? key,
        recommendations: recs.length,
        accepted,
        settled: settled.length,
        wins,
        roi: roi(profit.toString(), staked.toString()),
        brierScore: brier,
        avgClosingLineValue: avgClv,
        sampleSizeWarning: settled.length < MIN_SETTLED_SAMPLE,
      }),
    );
  }

  const buckets = calibrationBuckets(predictions.map((p) => p.probability), predictions.map((p) => p.outcome), 10);
  const calibration = buckets.map((b) => ({
    bucket: `${b.bin * 10} to ${(b.bin + 1) * 10}%`,
    predicted: b.meanPredicted ?? fmt4(dec(b.lower).plus(dec(b.upper)).div(2)),
    observed: b.observedFrequency,
    count: b.count,
  }));

  return PerformanceResponse.parse({ strategies, calibration });
}
