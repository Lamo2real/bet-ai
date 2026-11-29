/**
 * Settles PAPER bets from the player's match statistics once the fixture is
 * FINISHED. Real bets will be settled from the bookmaker's own result (Stage 7).
 */
import { type BetIntentState, type MarketType, type Selection, dec, fmtMoney } from '@bet-ai/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  betIntents,
  bets,
  fixtures,
  marketSelections,
  markets,
  playerMatchStatistics,
  recommendations,
  settlements,
} from '../db/schema.js';
import { newId } from '../lib/ids.js';
import { audit } from './audit.js';
import { assembleIntents, recomputeWallet } from './bets.js';
import { marketLabel, normLine, selectionResult } from './markets.js';
import { notify } from './notifications.js';
import { transition } from '@bet-ai/core';
import { betStatusEvents } from '../db/schema.js';

export interface SettleSummary {
  settled: number;
  won: number;
  lost: number;
  voided: number;
}

export async function settlePaperBets(db: Db, userId: string, now: Date): Promise<SettleSummary> {
  const open = await db
    .select({
      intent: betIntents,
      bet: bets,
      fixtureStatus: fixtures.status,
      fixtureId: fixtures.id,
      playerId: recommendations.playerId,
      marketType: markets.marketType,
      line: markets.line,
      selection: marketSelections.selection,
    })
    .from(betIntents)
    .innerJoin(bets, eq(bets.betIntentId, betIntents.id))
    .innerJoin(recommendations, eq(recommendations.id, betIntents.recommendationId))
    .innerJoin(fixtures, eq(fixtures.id, recommendations.fixtureId))
    .innerJoin(marketSelections, eq(marketSelections.id, recommendations.marketSelectionId))
    .innerJoin(markets, eq(markets.id, marketSelections.marketId))
    .where(and(eq(betIntents.userId, userId), eq(betIntents.mode, 'PAPER'), eq(betIntents.state, 'BOOKMAKER_ACCEPTED')));

  const summary: SettleSummary = { settled: 0, won: 0, lost: 0, voided: 0 };
  for (const o of open) {
    if (o.fixtureStatus !== 'FINISHED') continue;
    const [stats] = await db
      .select()
      .from(playerMatchStatistics)
      .where(and(eq(playerMatchStatistics.fixtureId, o.fixtureId), eq(playerMatchStatistics.playerId, o.playerId)))
      .limit(1);
    const type = o.marketType as MarketType;
    const line = normLine(o.line);
    const result = selectionResult(type, line, o.selection as Selection, stats ?? null);
    const stake = dec(o.bet.stake);
    const payout = result === 'WON' ? stake.mul(dec(o.bet.acceptedOdds)) : result === 'VOID' ? stake : dec(0);
    const profit = payout.minus(stake);
    const to: BetIntentState = result === 'VOID' ? 'VOIDED' : 'SETTLED';

    await db.transaction(async (tx) => {
      const [before] = await assembleIntents(tx, [o.intent]);
      const reason =
        result === 'WON'
          ? `Won. Paid ${o.bet.currency} ${fmtMoney(payout)}.`
          : result === 'LOST'
            ? 'Lost. The stake is gone.'
            : 'Void: the player did not play, so the stake came back.';
      const next = transition(before!, to, reason, now.toISOString());
      await tx.update(betIntents).set({ state: to, stateReason: reason, updatedAt: now }).where(eq(betIntents.id, o.intent.id));
      await tx.insert(betStatusEvents).values({
        id: newId(),
        betIntentId: o.intent.id,
        seq: next.history.length - 1,
        fromState: 'BOOKMAKER_ACCEPTED',
        toState: to,
        reason,
        actor: 'paper-settlement',
        at: now,
      });
      await tx.update(bets).set({ status: result === 'VOID' ? 'VOIDED' : 'SETTLED' }).where(eq(bets.id, o.bet.id));
      await tx.insert(settlements).values({
        id: newId(),
        betId: o.bet.id,
        result,
        payout: fmtMoney(payout),
        profit: fmtMoney(profit),
        currency: o.bet.currency,
        source: 'DEMO player statistics',
        settledAt: now,
      });
      await audit(tx, {
        userId,
        actor: 'paper-settlement',
        action: 'BET_SETTLED',
        entityType: 'bet_intent',
        entityId: o.intent.id,
        detail: reason,
        data: { result, payout: fmtMoney(payout), profit: fmtMoney(profit) },
        at: now,
      });
      await notify(tx, {
        userId,
        kind: 'BET_ACCEPTED',
        title: result === 'WON' ? 'Paper bet won' : result === 'LOST' ? 'Paper bet lost' : 'Paper bet void',
        body: `${marketLabel(type, line, o.selection as Selection)}: ${reason} Practice only, no real money.`,
        link: `/bets/${o.intent.id}`,
        at: now,
      });
      await recomputeWallet(tx, o.bet.accountId, now, 'BET_SETTLED');
    });
    summary.settled += 1;
    if (result === 'WON') summary.won += 1;
    else if (result === 'LOST') summary.lost += 1;
    else summary.voided += 1;
  }
  return summary;
}
