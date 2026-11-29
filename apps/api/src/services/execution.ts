/**
 * ACCEPT BET and DON'T BET (docs/ARCHITECTURE.md section 5).
 *
 * Safety rules:
 * - Only this module creates bet intents, and only after an authenticated click.
 * - The same idempotency key always returns the same intent (UNIQUE in the DB).
 * - At most one active intent per recommendation (partial UNIQUE index).
 * - Odds, market terms, limits and STOP BETTING are re-checked at click time
 *   with the core functions revalidate, checkRisk and computeStake.
 * - The intent is stored as SUBMISSION_PENDING (transaction 1) BEFORE the
 *   adapter is called, so a crash can never hide a bet; the adapter answer is
 *   stored in transaction 2. An unclear answer becomes SUBMISSION_UNKNOWN,
 *   which blocks any new submission until reconciled. No blind retries.
 * - LIVE mode is blocked until a real bookmaker adapter exists (Stage 7).
 */
import {
  type AcceptOutcome,
  type AcceptRecommendationRequest,
  type BetIntent,
  type BetIntentState,
  type Recommendation,
  type RejectRecommendationRequest,
  type Settings,
  D,
  blocksResubmission,
  checkRisk,
  computeStake,
  dec,
  expectedValue,
  fmtMoney,
  initialHistoryEntry,
  potentialReturn,
  revalidate,
  transition,
} from '@bet-ai/core';
import { and, eq, gte, inArray } from 'drizzle-orm';
import type { AdapterRegistry } from '../adapters/index.js';
import type { SubmitResult } from '../adapters/types.js';
import { type Db, UNIQUE_VIOLATION, pgConstraint, pgErrorCode } from '../db/client.js';
import { betIntents, betStatusEvents, bets, marketSelections, markets, recommendationDecisions, recommendations, settlements } from '../db/schema.js';
import { ApiHttpError, conflict, notFound } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import { startOfLocalDay } from '../lib/time.js';
import { audit } from './audit.js';
import { OPEN_STATES, PLACED_STATES, assembleIntents, latestWalletState, paperWallet, recomputeWallet } from './bets.js';
import { notify } from './notifications.js';
import type { OddsSource } from './oddsSource.js';
import { effectiveStatus, getRecommendation, getRecommendationRow } from './recommendations.js';
import { getSettings } from './settings.js';

export interface ExecutionDeps {
  db: Db;
  oddsSource: OddsSource;
  adapters: AdapterRegistry;
  now: () => Date;
}

export const LIVE_DISABLED_MESSAGE = 'Real-money betting is switched off until a real bookmaker is connected and tested.';

const blocked = (code: string, reason: string): AcceptOutcome => ({ outcome: 'BLOCKED', code, reason });

/** Risk codes that also create a RISK_LIMIT notification. */
const LIMIT_CODES = new Set(['GLOBAL_STOP', 'MAX_STAKE', 'MAX_EXPOSURE', 'DAILY_LOSS', 'MAX_BETS_PER_DAY']);

async function intentByKey(db: Db, key: string) {
  const [row] = await db.select().from(betIntents).where(eq(betIntents.idempotencyKey, key)).limit(1);
  return row ?? null;
}

async function submittedOutcome(db: Db, row: typeof betIntents.$inferSelect): Promise<AcceptOutcome> {
  const [intent] = await assembleIntents(db, [row]);
  return { outcome: 'SUBMITTED', betIntent: intent! };
}

/** Persist one state change: update the row, append bet_status_events. */
async function persistTransition(db: Db, before: BetIntent, to: BetIntentState, reason: string | null, actor: string, now: Date): Promise<BetIntent> {
  const next = transition(before, to, reason, now.toISOString());
  await db
    .update(betIntents)
    .set({
      state: next.state,
      stateReason: next.stateReason,
      updatedAt: now,
      acceptedOdds: next.acceptedOdds,
      platformReference: next.platformReference,
    })
    .where(eq(betIntents.id, next.id));
  await db.insert(betStatusEvents).values({
    id: newId(),
    betIntentId: next.id,
    seq: next.history.length - 1,
    fromState: before.state,
    toState: to,
    reason,
    actor,
    at: now,
  });
  return next;
}

interface RiskContext {
  openExposure: string;
  todaysLoss: string;
  betsToday: number;
}

async function riskContext(db: Db, userId: string, settings: Settings, now: Date): Promise<RiskContext> {
  const mode = settings.money.mode;
  const dayStart = startOfLocalDay(now, settings.appearance.timeZone);
  const intents = await db
    .select()
    .from(betIntents)
    .where(and(eq(betIntents.userId, userId), eq(betIntents.mode, mode)));
  const openExposure = intents
    .filter((i) => OPEN_STATES.includes(i.state as BetIntentState))
    .reduce((acc, i) => acc.plus(dec(i.stake)), new D(0));
  const betsToday = intents.filter(
    (i) => PLACED_STATES.includes(i.state as BetIntentState) && i.createdAt.getTime() >= dayStart.getTime(),
  ).length;
  const settledToday = await db
    .select({ profit: settlements.profit })
    .from(settlements)
    .innerJoin(bets, eq(bets.id, settlements.betId))
    .innerJoin(betIntents, eq(betIntents.id, bets.betIntentId))
    .where(and(eq(betIntents.userId, userId), eq(bets.mode, mode), gte(settlements.settledAt, dayStart)));
  const net = settledToday.reduce((acc, s) => acc.plus(dec(s.profit)), new D(0));
  return {
    openExposure: fmtMoney(openExposure),
    todaysLoss: fmtMoney(net.lt(0) ? net.neg() : new D(0)),
    betsToday,
  };
}

export async function acceptRecommendation(
  deps: ExecutionDeps,
  userId: string,
  recommendationId: string,
  body: AcceptRecommendationRequest,
): Promise<AcceptOutcome> {
  const { db } = deps;
  const now = deps.now();
  const actor = userId;

  const row = await getRecommendationRow(db, userId, recommendationId);
  if (!row) throw notFound('tip');

  // 1. Same idempotency key seen before? Return that intent, never a second bet.
  const existing = await intentByKey(db, body.idempotencyKey);
  if (existing) {
    if (existing.userId !== userId || existing.recommendationId !== recommendationId) {
      throw conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different bet. Please reload the page and try again.');
    }
    return submittedOutcome(db, existing);
  }

  const auditBlocked = async (code: string, reason: string, data: Record<string, unknown> = {}): Promise<AcceptOutcome> => {
    await audit(db, {
      userId,
      actor,
      action: 'ACCEPT_BLOCKED',
      entityType: 'recommendation',
      entityId: recommendationId,
      detail: reason,
      data: { code, seenOdds: body.seenOdds, seenStake: body.seenStake, idempotencyKey: body.idempotencyKey, ...data },
      at: now,
    });
    if (LIMIT_CODES.has(code)) {
      await notify(db, { userId, kind: 'RISK_LIMIT', title: 'A bet was stopped by your safety limits', body: reason, link: `/inbox/${recommendationId}`, at: now });
    }
    return blocked(code, reason);
  };

  const settings = await getSettings(db, userId);

  // 2. Real money is locked.
  if (settings.money.mode === 'LIVE' || row.mode === 'LIVE') return auditBlocked('LIVE_DISABLED', LIVE_DISABLED_MESSAGE);

  // 3. Is the tip still open for a decision?
  if (row.status === 'REJECTED') return auditBlocked('ALREADY_DECIDED', 'You already chose DON\'T BET for this tip.');
  if (row.status === 'INVALIDATED') return auditBlocked('INVALIDATED', 'This tip is no longer valid because the facts behind it changed.');

  const priorIntents = await db.select().from(betIntents).where(eq(betIntents.recommendationId, recommendationId));
  const blocking = priorIntents.find((i) => blocksResubmission(i.state as BetIntentState));
  if (blocking) {
    return blocking.state === 'SUBMISSION_UNKNOWN' || blocking.state === 'SUBMISSION_PENDING'
      ? auditBlocked('CHECKING_EARLIER_BET', 'We are still checking whether your earlier bet on this tip went through. No new bet is placed until we know.')
      : auditBlocked('ALREADY_BET', 'You already have a bet on this tip. We never place the same bet twice.');
  }
  if (effectiveStatus(row, now) === 'EXPIRED') {
    return auditBlocked('EXPIRED', 'This tip has expired. Things may have changed, so we do not bet on it.');
  }

  // 4. STOP BETTING beats everything else.
  if (settings.money.globalStop) return auditBlocked('GLOBAL_STOP', 'Betting is paused because the STOP BETTING switch is on.');

  // 5. Re-fetch the price and market terms, compare with what the user saw.
  const rec: Recommendation = await getRecommendation(db, userId, recommendationId, now);
  const current = await deps.oddsSource.currentQuote(db, row.marketSelectionId, now);
  const rv = revalidate({
    recommendation: rec,
    currentQuote: current.quote,
    currentMarket: current.market,
    ...(current.playerId ? { currentPlayerId: current.playerId } : {}),
    settings,
    now: now.toISOString(),
    seenOdds: body.seenOdds,
  });

  const wallet = await paperWallet(db, userId);
  if (!wallet) return auditBlocked('NO_ACCOUNT', 'There is no practice wallet to place this paper bet from.');
  const walletState = (await latestWalletState(db, wallet.id)) ?? (await recomputeWallet(db, wallet.id, now, 'RECALCULATED'));

  const stakeAt = (odds: string) =>
    computeStake({
      settings,
      bankroll: { amount: walletState.balance, currency: walletState.currency },
      available: { amount: walletState.available, currency: walletState.currency },
      probability: rec.estimatedProbability,
      odds,
    });

  if (rv.status === 'BLOCKED') return auditBlocked(rv.code, rv.reason, { currentOdds: current.quote?.odds ?? null });
  if (rv.status === 'NEEDS_REAPPROVAL') {
    const newStake = rv.newOdds ? stakeAt(rv.newOdds).stake : null;
    await audit(db, {
      userId,
      actor,
      action: 'ACCEPT_NEEDS_REAPPROVAL',
      entityType: 'recommendation',
      entityId: recommendationId,
      detail: rv.reason,
      data: { code: rv.code, seenOdds: body.seenOdds, newOdds: rv.newOdds, idempotencyKey: body.idempotencyKey },
      at: now,
    });
    await notify(db, {
      userId,
      kind: 'ODDS_MOVED',
      title: 'Please check this tip again',
      body: `${rv.reason} Nothing was placed.`,
      link: `/inbox/${recommendationId}`,
      at: now,
    });
    return { outcome: 'NEEDS_REAPPROVAL', reason: `${rv.reason} Nothing was placed.`, newOdds: rv.newOdds, newStake };
  }

  // 6. Final stake under the user's rules and caps.
  const acceptedOdds = rv.acceptedOdds;
  const stake = stakeAt(acceptedOdds);
  if (stake.stake.currency !== body.seenStake.currency) {
    return { outcome: 'NEEDS_REAPPROVAL', reason: `The stake is now in ${stake.stake.currency}, not ${body.seenStake.currency}. Please check again. Nothing was placed.`, newOdds: acceptedOdds, newStake: stake.stake };
  }
  if (dec(stake.stake.amount).gt(dec(body.seenStake.amount))) {
    return {
      outcome: 'NEEDS_REAPPROVAL',
      reason: `The stake would be ${stake.stake.currency} ${stake.stake.amount}, more than the ${body.seenStake.currency} ${body.seenStake.amount} you saw. Please check again. Nothing was placed.`,
      newOdds: acceptedOdds,
      newStake: stake.stake,
    };
  }

  // 7. Limits and STOP BETTING (core checkRisk), with EV at the price we would take.
  const ctx = await riskContext(db, userId, settings, now);
  const cur = settings.money.currency;
  const risk = checkRisk({
    settings,
    stake: stake.stake,
    openExposure: { amount: ctx.openExposure, currency: cur },
    todaysLoss: { amount: ctx.todaysLoss, currency: cur },
    betsToday: ctx.betsToday,
    confidence: rec.confidence,
    expectedValue: expectedValue(rec.estimatedProbability, acceptedOdds),
    recommendationCreatedAt: rec.createdAtUtc,
    now: now.toISOString(),
    bookmaker: rec.quote.bookmaker,
    competition: rec.fixture.competition,
    market: rec.market.type,
  });
  if (!risk.ok) return auditBlocked(risk.code, risk.message, { stake: stake.stake, ...ctx });

  const adapter = deps.adapters.forMode(settings.money.mode, rec.quote.bookmaker);
  if (!adapter) return auditBlocked('LIVE_DISABLED', LIVE_DISABLED_MESSAGE);

  const selection = await db
    .select({ providerId: markets.bookmakerProviderId })
    .from(marketSelections)
    .innerJoin(markets, eq(markets.id, marketSelections.marketId))
    .where(eq(marketSelections.id, row.marketSelectionId))
    .limit(1);
  const bookmakerProviderId = selection[0]?.providerId;
  if (!bookmakerProviderId) return auditBlocked('MARKET_GONE', 'This bet is no longer offered by the bookmaker.');

  // 8. Transaction 1: create the intent and walk it to SUBMISSION_PENDING.
  const nowIso = now.toISOString();
  const ret = potentialReturn(stake.stake, acceptedOdds);
  let intent: BetIntent;
  try {
    intent = await db.transaction(async (tx) => {
      // STOP BETTING is checked again inside the execution path.
      const fresh = await getSettings(tx, userId);
      if (fresh.money.globalStop) throw new ApiHttpError(409, 'GLOBAL_STOP', 'Betting is paused because the STOP BETTING switch is on.');

      const id = newId();
      let bi: BetIntent = {
        id,
        recommendationId,
        idempotencyKey: body.idempotencyKey,
        mode: settings.money.mode,
        state: 'CREATED',
        bookmaker: rec.quote.bookmaker,
        requestedOdds: acceptedOdds,
        acceptedOdds: null,
        stake: stake.stake,
        potentialReturn: ret,
        platformReference: null,
        result: null,
        payout: null,
        stateReason: null,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
        history: [initialHistoryEntry(nowIso)],
      };
      await tx.insert(betIntents).values({
        id,
        userId,
        recommendationId,
        idempotencyKey: body.idempotencyKey,
        mode: bi.mode,
        state: 'CREATED',
        bookmakerProviderId,
        accountId: wallet.id,
        requestedOdds: acceptedOdds,
        acceptedOdds: null,
        stake: stake.stake.amount,
        potentialReturn: ret.amount,
        currency: stake.stake.currency,
        platformReference: null,
        stateReason: null,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(betStatusEvents).values({ id: newId(), betIntentId: id, seq: 0, fromState: null, toState: 'CREATED', reason: null, actor: 'system', at: now });

      bi = await persistTransition(tx, bi, 'AWAITING_USER', 'Waiting for your decision.', 'system', now);
      bi = await persistTransition(tx, bi, 'ACCEPTED_BY_USER', `You clicked ACCEPT BET at odds ${body.seenOdds}.`, actor, now);
      bi = await persistTransition(tx, bi, 'REVALIDATING', 'Checking the price, the bet rules and your limits again.', 'system', now);
      const notes = [...rv.notes, stake.explanation].join(' ');
      bi = await persistTransition(tx, bi, 'SUBMISSION_PENDING', `All checks passed. ${notes}`, 'system', now);

      await tx
        .insert(recommendationDecisions)
        .values({ id: newId(), recommendationId, userId, decision: 'ACCEPT', reason: null, note: null, seenOdds: body.seenOdds, decidedAt: now })
        .onConflictDoUpdate({ target: recommendationDecisions.recommendationId, set: { decision: 'ACCEPT', seenOdds: body.seenOdds, decidedAt: now } });
      await audit(tx, {
        userId,
        actor,
        action: 'BET_INTENT_CREATED',
        entityType: 'bet_intent',
        entityId: id,
        detail: `ACCEPT BET on "${rec.market.label}" for ${rec.player.name}: ${stake.stake.currency} ${stake.stake.amount} at ${acceptedOdds} (${bi.mode}).`,
        data: {
          recommendationId,
          idempotencyKey: body.idempotencyKey,
          seenOdds: body.seenOdds,
          seenStake: body.seenStake,
          acceptedOdds,
          oddsChange: rv.oddsChange,
          stake: stake.stake,
          stakeMethod: stake.method,
          cappedBy: stake.cappedBy,
          bookmaker: rec.quote.bookmaker,
        },
        at: now,
      });
      await recomputeWallet(tx, wallet.id, now, 'BET_PENDING');
      return bi;
    });
  } catch (err) {
    if (err instanceof ApiHttpError && err.code === 'GLOBAL_STOP') return auditBlocked('GLOBAL_STOP', err.message);
    if (pgErrorCode(err) === UNIQUE_VIOLATION) {
      const again = await intentByKey(db, body.idempotencyKey);
      if (again && again.recommendationId === recommendationId && again.userId === userId) return submittedOutcome(db, again);
      const constraint = pgConstraint(err) ?? '';
      if (constraint.includes('idempotency')) {
        throw conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different bet. Please reload the page and try again.');
      }
      return auditBlocked('ALREADY_BET', 'Another bet on this tip is already being placed. We never place the same bet twice.');
    }
    throw err;
  }

  // 9. Submit through the adapter (paper now). Errors are treated as UNKNOWN: never retry blindly.
  let result: SubmitResult;
  try {
    result = await adapter.submit(intent);
  } catch (err) {
    result = { status: 'UNKNOWN', reason: 'The bookmaker did not answer clearly.', raw: { error: (err as Error).message } };
  }

  // 10. Transaction 2: record the answer.
  const after = deps.now();
  const final = await db.transaction(async (tx) => {
    let bi = intent;
    if (result.status === 'ACCEPTED') {
      const acceptedStake = { amount: fmtMoney(dec(result.acceptedStake)), currency: bi.stake.currency };
      const acceptedReturn = potentialReturn(acceptedStake, result.acceptedOdds);
      bi = { ...bi, acceptedOdds: result.acceptedOdds, platformReference: result.platformReference };
      bi = await persistTransition(
        tx,
        bi,
        'BOOKMAKER_ACCEPTED',
        bi.mode === 'PAPER'
          ? `Paper bet placed at odds ${result.acceptedOdds}. Reference ${result.platformReference}. No real money was used.`
          : `Bet accepted by ${bi.bookmaker} at odds ${result.acceptedOdds}. Reference ${result.platformReference}.`,
        adapter.key,
        after,
      );
      await tx
        .update(betIntents)
        .set({ stake: acceptedStake.amount, potentialReturn: acceptedReturn.amount })
        .where(eq(betIntents.id, bi.id));
      await tx.insert(bets).values({
        id: newId(),
        betIntentId: bi.id,
        accountId: wallet.id,
        mode: bi.mode,
        platformReference: result.platformReference,
        acceptedOdds: result.acceptedOdds,
        stake: acceptedStake.amount,
        potentialReturn: acceptedReturn.amount,
        currency: acceptedStake.currency,
        status: 'OPEN',
        placedAt: after,
        rawResponse: result.raw,
      });
      await tx.update(recommendations).set({ status: 'ACCEPTED', updatedAt: after }).where(eq(recommendations.id, recommendationId));
      await notify(tx, {
        userId,
        kind: 'BET_ACCEPTED',
        title: bi.mode === 'PAPER' ? 'Paper bet placed' : 'Bet accepted',
        body: `${rec.player.name}: ${rec.market.label}. Stake ${acceptedStake.currency} ${acceptedStake.amount} at odds ${result.acceptedOdds}.${bi.mode === 'PAPER' ? ' Practice only, no real money.' : ''}`,
        link: `/bets/${bi.id}`,
        at: after,
      });
    } else if (result.status === 'REJECTED') {
      bi = await persistTransition(tx, bi, 'BOOKMAKER_REJECTED', `The bookmaker said no: ${result.reason}`, adapter.key, after);
      await notify(tx, { userId, kind: 'BET_REJECTED', title: 'The bet was not accepted', body: `${rec.player.name}: ${rec.market.label}. ${result.reason}`, link: `/bets/${bi.id}`, at: after });
    } else {
      bi = await persistTransition(
        tx,
        bi,
        'SUBMISSION_UNKNOWN',
        `${result.reason} We will check whether the bet exists before allowing another one.`,
        adapter.key,
        after,
      );
      await notify(tx, {
        userId,
        kind: 'BET_FAILED',
        title: 'We are not sure the bet went through',
        body: `${rec.player.name}: ${rec.market.label}. We are checking with the bookmaker. No new bet will be placed on this tip until we know.`,
        link: `/bets/${bi.id}`,
        at: after,
      });
    }
    await audit(tx, {
      userId,
      actor: adapter.key,
      action: `BET_${bi.state}`,
      entityType: 'bet_intent',
      entityId: bi.id,
      detail: bi.stateReason ?? bi.state,
      data: { response: result.raw, status: result.status },
      at: after,
    });
    await recomputeWallet(tx, wallet.id, after, `BET_${bi.state}`);
    const [r] = await tx.select().from(betIntents).where(eq(betIntents.id, bi.id)).limit(1);
    return r!;
  });
  return submittedOutcome(db, final);
}

export async function rejectRecommendation(
  deps: Pick<ExecutionDeps, 'db' | 'now'>,
  userId: string,
  recommendationId: string,
  body: RejectRecommendationRequest,
): Promise<Recommendation> {
  const { db } = deps;
  const now = deps.now();
  const row = await getRecommendationRow(db, userId, recommendationId);
  if (!row) throw notFound('tip');
  if (row.status === 'REJECTED') return getRecommendation(db, userId, recommendationId, now);

  const intents = await db.select().from(betIntents).where(eq(betIntents.recommendationId, recommendationId));
  if (row.status === 'ACCEPTED' || intents.some((i) => blocksResubmission(i.state as BetIntentState))) {
    throw conflict('ALREADY_BET', 'You already accepted this tip and a bet exists, so it cannot be changed to DON\'T BET.');
  }

  await db.transaction(async (tx) => {
    await tx
      .insert(recommendationDecisions)
      .values({
        id: newId(),
        recommendationId,
        userId,
        decision: 'REJECT',
        reason: body.reason ?? null,
        note: body.note ?? null,
        seenOdds: null,
        decidedAt: now,
      })
      .onConflictDoUpdate({
        target: recommendationDecisions.recommendationId,
        set: { decision: 'REJECT', reason: body.reason ?? null, note: body.note ?? null, decidedAt: now },
      });
    await tx.update(recommendations).set({ status: 'REJECTED', updatedAt: now }).where(eq(recommendations.id, recommendationId));
    await audit(tx, {
      userId,
      actor: userId,
      action: 'RECOMMENDATION_REJECTED',
      entityType: 'recommendation',
      entityId: recommendationId,
      detail: `You chose DON'T BET${body.reason ? ` (${body.reason})` : ''}. No bet was placed.`,
      data: { reason: body.reason ?? null, note: body.note ?? null, statusBefore: effectiveStatus(row, now) },
      at: now,
    });
  });
  return getRecommendation(db, userId, recommendationId, now);
}

/** Intents for a set of recommendations (used by tests and reports). */
export async function intentsForRecommendations(db: Db, ids: string[]) {
  if (ids.length === 0) return [];
  return db.select().from(betIntents).where(inArray(betIntents.recommendationId, ids));
}
