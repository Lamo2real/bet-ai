/** Read side of bet intents, plus the paper wallet balance. */
import { BetIntent, type BetIntentState, D, dec, fmtMoney, type ExecutionMode } from '@bet-ai/core';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  accountBalanceSnapshots,
  betIntents,
  betStatusEvents,
  bets,
  bookmakerAccounts,
  dataProviders,
  settlements,
} from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { iso } from '../lib/time.js';
import { decimalOdds } from './lookups.js';

type IntentRow = typeof betIntents.$inferSelect;

/** Money riding on these states counts as open exposure. */
export const OPEN_STATES: BetIntentState[] = ['SUBMISSION_PENDING', 'SUBMISSION_UNKNOWN', 'BOOKMAKER_ACCEPTED'];
/** States that count as "a bet made today" for the daily bet limit. */
export const PLACED_STATES: BetIntentState[] = [
  'SUBMISSION_PENDING',
  'SUBMISSION_UNKNOWN',
  'BOOKMAKER_ACCEPTED',
  'SETTLED',
  'VOIDED',
];

export async function assembleIntents(db: Db, rows: IntentRow[]): Promise<BetIntent[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [events, books, betRows] = await Promise.all([
    db.select().from(betStatusEvents).where(inArray(betStatusEvents.betIntentId, ids)).orderBy(asc(betStatusEvents.betIntentId), asc(betStatusEvents.seq)),
    db
      .select({ id: dataProviders.id, name: dataProviders.name })
      .from(dataProviders)
      .where(inArray(dataProviders.id, [...new Set(rows.map((r) => r.bookmakerProviderId))])),
    db
      .select({ bet: bets, settlement: settlements })
      .from(bets)
      .leftJoin(settlements, eq(settlements.betId, bets.id))
      .where(inArray(bets.betIntentId, ids)),
  ]);
  const bookName = new Map(books.map((b) => [b.id, b.name]));
  const history = new Map<string, BetIntent['history']>();
  for (const e of events) {
    const list = history.get(e.betIntentId) ?? [];
    list.push({ from: (e.fromState as BetIntentState | null) ?? null, to: e.toState as BetIntentState, atUtc: iso(e.at), reason: e.reason });
    history.set(e.betIntentId, list);
  }
  const settlementByIntent = new Map(betRows.map((b) => [b.bet.betIntentId, b.settlement]));

  return rows.map((r) => {
    const s = settlementByIntent.get(r.id) ?? null;
    return BetIntent.parse({
      id: r.id,
      recommendationId: r.recommendationId,
      idempotencyKey: r.idempotencyKey,
      mode: r.mode,
      state: r.state,
      bookmaker: bookName.get(r.bookmakerProviderId) ?? 'Unknown bookmaker',
      requestedOdds: decimalOdds(r.requestedOdds),
      acceptedOdds: r.acceptedOdds === null ? null : decimalOdds(r.acceptedOdds),
      stake: { amount: fmtMoney(dec(r.stake)), currency: r.currency },
      potentialReturn: { amount: fmtMoney(dec(r.potentialReturn)), currency: r.currency },
      platformReference: r.platformReference,
      result: s ? s.result : null,
      payout: s ? { amount: fmtMoney(dec(s.payout)), currency: s.currency } : null,
      stateReason: r.stateReason,
      createdAtUtc: iso(r.createdAt),
      updatedAtUtc: iso(r.updatedAt),
      history: history.get(r.id) ?? [],
    });
  });
}

export async function listBets(
  db: Db,
  userId: string,
  filter: { mode?: ExecutionMode | undefined; state?: BetIntentState | undefined },
): Promise<BetIntent[]> {
  const conds: SQL[] = [eq(betIntents.userId, userId)];
  if (filter.mode) conds.push(eq(betIntents.mode, filter.mode));
  if (filter.state) conds.push(eq(betIntents.state, filter.state));
  const rows = await db
    .select()
    .from(betIntents)
    .where(and(...conds))
    .orderBy(desc(betIntents.createdAt))
    .limit(500);
  return assembleIntents(db, rows);
}

export async function getBet(db: Db, userId: string, id: string): Promise<BetIntent> {
  const rows = await db
    .select()
    .from(betIntents)
    .where(and(eq(betIntents.id, id), eq(betIntents.userId, userId)))
    .limit(1);
  const [intent] = await assembleIntents(db, rows);
  if (!intent) throw notFound('bet');
  return intent;
}

// ---------------------------------------------------------------------------
// Paper wallet
// ---------------------------------------------------------------------------

export async function paperWallet(db: Db, userId: string): Promise<typeof bookmakerAccounts.$inferSelect | null> {
  const [row] = await db
    .select({ a: bookmakerAccounts })
    .from(bookmakerAccounts)
    .innerJoin(dataProviders, eq(dataProviders.id, bookmakerAccounts.providerId))
    .where(and(eq(bookmakerAccounts.userId, userId), eq(dataProviders.kind, 'PAPER'), eq(bookmakerAccounts.mode, 'PAPER')))
    .limit(1);
  return row?.a ?? null;
}

export interface WalletState {
  balance: string;
  available: string;
  openExposure: string;
  currency: string;
  at: Date | null;
}

export async function latestWalletState(db: Db, accountId: string): Promise<WalletState | null> {
  const [s] = await db
    .select()
    .from(accountBalanceSnapshots)
    .where(eq(accountBalanceSnapshots.accountId, accountId))
    .orderBy(desc(accountBalanceSnapshots.capturedAt), desc(accountBalanceSnapshots.id))
    .limit(1);
  if (!s) return null;
  return {
    balance: fmtMoney(dec(s.balance)),
    available: fmtMoney(dec(s.available)),
    openExposure: fmtMoney(dec(s.openExposure)),
    currency: s.currency,
    at: s.capturedAt,
  };
}

/**
 * Recompute the paper wallet from its opening balance, settled profit and
 * open stakes, and store a new balance snapshot.
 */
export async function recomputeWallet(db: Db, accountId: string, now: Date, reason: string): Promise<WalletState> {
  const [opening] = await db
    .select()
    .from(accountBalanceSnapshots)
    .where(and(eq(accountBalanceSnapshots.accountId, accountId), eq(accountBalanceSnapshots.reason, 'OPENING_BALANCE')))
    .orderBy(asc(accountBalanceSnapshots.capturedAt))
    .limit(1);
  if (!opening) throw new Error('The paper wallet has no opening balance.');
  const intents = await db.select().from(betIntents).where(eq(betIntents.accountId, accountId));
  const settled = await db
    .select({ profit: settlements.profit })
    .from(settlements)
    .innerJoin(bets, eq(bets.id, settlements.betId))
    .where(eq(bets.accountId, accountId));
  const balance = settled.reduce((acc, s) => acc.plus(dec(s.profit)), dec(opening.balance));
  const exposure = intents
    .filter((i) => OPEN_STATES.includes(i.state as BetIntentState))
    .reduce((acc, i) => acc.plus(dec(i.stake)), new D(0));
  const state: WalletState = {
    balance: fmtMoney(balance),
    available: fmtMoney(balance.minus(exposure)),
    openExposure: fmtMoney(exposure),
    currency: opening.currency,
    at: now,
  };
  await db.insert(accountBalanceSnapshots).values({
    id: newId(),
    accountId,
    balance: state.balance,
    available: state.available,
    openExposure: state.openExposure,
    currency: state.currency,
    capturedAt: now,
    reason,
    dataSource: opening.dataSource,
  });
  return state;
}
