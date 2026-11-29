/** GET /v1/overview: bankroll, exposure, P&L, ROI, feed health. */
import { type BetIntentState, D, Overview, dec, fmtMoney, roi } from '@bet-ai/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { betIntents, bets, recommendations, settlements } from '../db/schema.js';
import { OPEN_STATES, latestWalletState, paperWallet } from './bets.js';
import { feedStatuses } from './feeds.js';
import { effectiveStatus } from './recommendations.js';
import { getSettings } from './settings.js';

export async function getOverview(db: Db, userId: string, now: Date): Promise<Overview> {
  const settings = await getSettings(db, userId);
  const mode = settings.money.mode;
  const cur = settings.money.currency;

  const wallet = mode === 'PAPER' ? await paperWallet(db, userId) : null;
  const walletState = wallet ? await latestWalletState(db, wallet.id) : null;

  const intents = await db
    .select({ state: betIntents.state, stake: betIntents.stake })
    .from(betIntents)
    .where(and(eq(betIntents.userId, userId), eq(betIntents.mode, mode)));
  const open = intents.filter((i) => OPEN_STATES.includes(i.state as BetIntentState));
  const openExposure = open.reduce((acc, i) => acc.plus(dec(i.stake)), new D(0));
  const settledBets = intents.filter((i) => i.state === 'SETTLED' || i.state === 'VOIDED').length;

  // P&L only counts bets that were really placed and settled. Rejected tips never count.
  const settled = await db
    .select({ profit: settlements.profit, stake: bets.stake, result: settlements.result })
    .from(settlements)
    .innerJoin(bets, eq(bets.id, settlements.betId))
    .innerJoin(betIntents, eq(betIntents.id, bets.betIntentId))
    .where(and(eq(betIntents.userId, userId), eq(bets.mode, mode)));
  const profit = settled.reduce((acc, s) => acc.plus(dec(s.profit)), new D(0));
  const staked = settled.filter((s) => s.result !== 'VOID').reduce((acc, s) => acc.plus(dec(s.stake)), new D(0));

  const recRows = await db
    .select({ status: recommendations.status, expiresAt: recommendations.expiresAt, dataSource: recommendations.dataSource })
    .from(recommendations)
    .where(eq(recommendations.userId, userId));
  const awaiting = recRows.filter((r) => effectiveStatus(r, now) === 'AWAITING_USER').length;

  const dataSource = wallet?.dataSource === 'LIVE' && recRows.every((r) => r.dataSource === 'LIVE') ? 'LIVE' : 'DEMO';

  return Overview.parse({
    mode,
    dataSource,
    bankroll: walletState ? { amount: walletState.balance, currency: walletState.currency } : { amount: '0.00', currency: cur },
    openExposure: { amount: fmtMoney(openExposure), currency: walletState?.currency ?? cur },
    openBets: open.length,
    settledBets,
    profitLoss: { amount: fmtMoney(profit), currency: walletState?.currency ?? cur },
    roi: roi(profit.toString(), staked.toString()),
    awaitingRecommendations: awaiting,
    globalStop: settings.money.globalStop,
    feeds: await feedStatuses(db),
  });
}
