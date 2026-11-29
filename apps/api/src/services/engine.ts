/**
 * Recommendation engine (Stage 3 and 4 baseline). For each fixture with a
 * lineup it runs the enabled IMPLEMENTED strategy skills from core, scores
 * confidence with core computeConfidence, and lets core evaluateOpportunity
 * decide RECOMMEND, NO_BET or INSUFFICIENT_DATA against the actual prices.
 *
 * Every evaluation is stored: strategy_runs (including NO_BET and abstains),
 * model_predictions (immutable), and recommendations with their evidence.
 * Nothing here places a bet.
 */
import {
  type ConfidenceInputs,
  type Evidence,
  type LineupStatus,
  type MarketType,
  type MatchRole,
  type OddsQuote,
  type Position,
  type RoleGroup,
  type RoleHistory,
  type Settings,
  type StrategyInput,
  type StrategySkill,
  computeConfidence,
  computeStake,
  dec,
  evaluateOpportunity,
  fmt4,
  getStrategySkill,
  potentialReturn,
  roleGroupOf,
} from '@bet-ai/core';
import { and, asc, eq, inArray, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  fixtures,
  lineupPlayers,
  lineups,
  modelPredictions,
  modelVersions,
  oddsSnapshots,
  playerMatchStatistics,
  recommendationEvidence,
  recommendations,
  strategyRuns,
  teams,
} from '../db/schema.js';
import { newId } from '../lib/ids.js';
import { iso } from '../lib/time.js';
import { latestWalletState, paperWallet } from './bets.js';
import { equivalentSelections, fixtureSummaries, plainFixture, playerSummaries, snapshotToQuote, type SelectionInfo } from './lookups.js';
import { notify } from './notifications.js';
import { getSettings } from './settings.js';

export const DEMO_MODEL_VERSION = 'demo-baseline-0.1.0';

/** At most this many recommendations per player and fixture (the rest are closely related bets). */
const MAX_RECS_PER_PLAYER = 2;

export interface EngineSummary {
  fixtures: number;
  evaluations: number;
  recommended: number;
  noBet: number;
  insufficient: number;
  noPrice: number;
  abstained: number;
}

interface LineupContext {
  status: LineupStatus;
  source: string;
  publishedAt: Date;
  players: (typeof lineupPlayers.$inferSelect)[];
  teamId: string;
}

/** Pick the best lineup per team: CONFIRMED beats EXPECTED; only lineups published by `now`. */
async function lineupsFor(db: Db, fixtureId: string, now: Date): Promise<LineupContext[]> {
  const rows = await db
    .select()
    .from(lineups)
    .where(and(eq(lineups.fixtureId, fixtureId), lte(lineups.publishedAt, now)));
  const byTeam = new Map<string, typeof lineups.$inferSelect>();
  for (const l of rows) {
    const cur = byTeam.get(l.teamId);
    if (!cur || (cur.status === 'EXPECTED' && l.status === 'CONFIRMED')) byTeam.set(l.teamId, l);
  }
  const out: LineupContext[] = [];
  for (const l of byTeam.values()) {
    const lp = await db.select().from(lineupPlayers).where(eq(lineupPlayers.lineupId, l.id));
    out.push({ status: l.status, source: l.source, publishedAt: l.publishedAt, players: lp, teamId: l.teamId });
  }
  return out;
}

/** Player history before `now`, split by role group. Leakage-safe: only finished fixtures that kicked off before now. */
async function historyFor(db: Db, playerId: string, now: Date): Promise<{ history: Partial<Record<RoleGroup, RoleHistory>>; statsAt: Date | null; matches: number }> {
  const rows = await db
    .select({ s: playerMatchStatistics, kickoff: fixtures.kickoffAt, status: fixtures.status })
    .from(playerMatchStatistics)
    .innerJoin(fixtures, eq(fixtures.id, playerMatchStatistics.fixtureId))
    .where(and(eq(playerMatchStatistics.playerId, playerId), lte(playerMatchStatistics.recordedAt, now)));
  const history: Partial<Record<RoleGroup, RoleHistory>> = {};
  let statsAt: Date | null = null;
  let matches = 0;
  for (const { s, kickoff, status } of rows) {
    if (status !== 'FINISHED' || kickoff.getTime() >= now.getTime() || s.minutes <= 0) continue;
    const g = roleGroupOf(s.positionPlayed as Position);
    const h = history[g] ?? { appearances: 0, minutes: 0, shots: 0, shotsOnTarget: 0, goals: 0, assists: 0 };
    h.appearances += 1;
    h.minutes += s.minutes;
    h.shots += s.shots;
    h.shotsOnTarget += s.shotsOnTarget;
    h.goals += s.goals;
    h.assists += s.assists;
    history[g] = h;
    matches += 1;
    if (!statsAt || s.recordedAt > statsAt) statsAt = s.recordedAt;
  }
  return { history, statsAt, matches };
}

async function snapshotsUpTo(db: Db, selectionId: string, now: Date) {
  return db
    .select()
    .from(oddsSnapshots)
    .where(and(eq(oddsSnapshots.marketSelectionId, selectionId), lte(oddsSnapshots.capturedAt, now)))
    .orderBy(asc(oddsSnapshots.capturedAt));
}

/** Largest relative move of a price in the last hour, compared with the latest price. */
function marketMovement(snaps: { odds: string; capturedAt: Date }[], now: Date): number {
  const latest = snaps[snaps.length - 1];
  if (!latest) return 0;
  const recent = snaps.filter((s) => now.getTime() - s.capturedAt.getTime() <= 60 * 60_000);
  let max = 0;
  for (const s of recent) {
    const change = Math.abs(dec(latest.odds).minus(dec(s.odds)).div(dec(s.odds)).toNumber());
    if (change > max) max = change;
  }
  return max;
}

async function ensureModelVersion(db: Db): Promise<string> {
  const [row] = await db.select().from(modelVersions).where(eq(modelVersions.version, DEMO_MODEL_VERSION)).limit(1);
  if (row) return row.id;
  const id = newId();
  await db
    .insert(modelVersions)
    .values({
      id,
      version: DEMO_MODEL_VERSION,
      description: 'Transparent Poisson baseline from the strategy skills with illustrative priors. Not validated; DEMO only.',
      status: 'EXPERIMENTAL',
    })
    .onConflictDoNothing();
  const [again] = await db.select().from(modelVersions).where(eq(modelVersions.version, DEMO_MODEL_VERSION)).limit(1);
  return again!.id;
}

interface PricedSelection {
  info: SelectionInfo;
  quote: OddsQuote;
  snapshotId: string;
  snaps: { odds: string; capturedAt: Date }[];
}

async function pricedSelections(db: Db, infos: SelectionInfo[], now: Date): Promise<PricedSelection[]> {
  const out: PricedSelection[] = [];
  for (const info of infos) {
    const snaps = await snapshotsUpTo(db, info.selectionId, now);
    const latest = snaps[snaps.length - 1];
    if (!latest) continue;
    out.push({ info, quote: snapshotToQuote(latest, info.bookmaker), snapshotId: latest.id, snaps });
  }
  return out;
}

/** Odds for every selection of the market at one bookmaker, if all are priced and open. */
async function completeMarket(db: Db, best: PricedSelection, now: Date): Promise<{ odds: string[]; selectionIndex: number } | null> {
  const { marketSelections } = await import('../db/schema.js');
  const sels = await db.select().from(marketSelections).where(eq(marketSelections.marketId, best.info.marketId));
  if (sels.length < 2) return null;
  const odds: string[] = [];
  let selectionIndex = -1;
  for (const [i, s] of sels.entries()) {
    const snaps = await snapshotsUpTo(db, s.id, now);
    const latest = snaps[snaps.length - 1];
    if (!latest || latest.marketStatus !== 'OPEN') return null;
    odds.push(latest.odds);
    if (s.id === best.info.selectionId) selectionIndex = i;
  }
  return selectionIndex >= 0 ? { odds, selectionIndex } : null;
}

export interface EngineOptions {
  userId: string;
  now: Date;
  fixtureIds: string[];
  dataSource: 'DEMO' | 'LIVE';
}

export async function runEngine(db: Db, opts: EngineOptions): Promise<EngineSummary> {
  const { userId, now } = opts;
  const settings: Settings = await getSettings(db, userId);
  const modelVersionId = await ensureModelVersion(db);
  const summary: EngineSummary = { fixtures: 0, evaluations: 0, recommended: 0, noBet: 0, insufficient: 0, noPrice: 0, abstained: 0 };
  const skills = Object.entries(settings.picks.strategies)
    .filter(([, on]) => on)
    .map(([key]) => getStrategySkill(key))
    .filter((s): s is StrategySkill => s !== undefined);

  const fx = await fixtureSummaries(db, opts.fixtureIds);
  const wallet = await paperWallet(db, userId);
  const walletState = wallet ? await latestWalletState(db, wallet.id) : null;

  for (const fixtureId of opts.fixtureIds) {
    const f = fx.get(fixtureId);
    if (!f || f.status !== 'SCHEDULED') continue;
    summary.fixtures += 1;
    const teamRows = await db.select().from(teams).where(inArray(teams.id, [f.homeTeamId, f.awayTeamId]));
    const teamById = new Map(teamRows.map((t) => [t.id, t]));
    const lus = await lineupsFor(db, fixtureId, now);
    const starters = lus.flatMap((l) => l.players.filter((p) => p.isStarter).map((p) => ({ lp: p, lineup: l })));
    const people = await playerSummaries(db, starters.map((s) => s.lp.playerId));

    for (const { lp, lineup } of starters) {
      const player = people.get(lp.playerId);
      if (!player) continue;
      const roleChanged = (lp.position as Position) !== player.usualPosition;
      const matchRole: MatchRole = {
        position: lp.position as Position,
        roleDescription: lp.roleDescription,
        certainty: lp.certainty,
        source: lineup.source,
        observedAtUtc: iso(lineup.publishedAt),
      };
      const { history, statsAt, matches } = await historyFor(db, player.id, now);
      const own = teamById.get(lineup.teamId);
      const oppId = lineup.teamId === f.homeTeamId ? f.awayTeamId : f.homeTeamId;
      const opp = teamById.get(oppId);
      const input: StrategyInput = {
        fixture: plainFixture(f),
        player: { id: player.id, name: player.name, team: player.team, usualPosition: player.usualPosition },
        matchRole,
        lineupStatus: lineup.status,
        history,
        expectedMinutes: {
          minutes: lp.expectedMinutes ?? 80,
          certainty: lp.minutesCertainty === null ? 0.6 : Number(lp.minutesCertainty),
        },
        team: { name: own?.name ?? player.team, attackIndex: own?.attackIndex ? Number(own.attackIndex) : null },
        opponent: { name: opp?.name ?? 'Opponent', defenceWeaknessIndex: opp?.defenceWeaknessIndex ? Number(opp.defenceWeaknessIndex) : null },
        timestamps: { lineupAtUtc: iso(lineup.publishedAt), statsAtUtc: statsAt ? iso(statsAt) : null },
        now: iso(now),
      };

      for (const skill of skills) {
        const result = skill.evaluate(input);
        const base = {
          userId,
          strategyKey: skill.key,
          strategyVersion: skill.version,
          fixtureId,
          playerId: player.id,
          ranAt: now,
          dataSource: opts.dataSource,
        };
        if (result.kind === 'ABSTAIN') {
          // Only record abstains for players whose role changed; the rest is noise.
          if (roleChanged) {
            await db.insert(strategyRuns).values({ id: newId(), ...base, outcome: 'ABSTAIN', marketType: null, line: null, selection: null, reasons: result.reasons, features: [] });
            summary.abstained += 1;
          }
          continue;
        }

        const sensitivity = Number(result.features.find((x) => x.key === 'model.assumption_sensitivity')?.value ?? 0.3);
        const candidates: {
          estimate: (typeof result.estimates)[number];
          runId: string;
          predictionId: string;
          best: PricedSelection;
          comparable: OddsQuote[];
          opp: Extract<ReturnType<typeof evaluateOpportunity>, { kind: 'RECOMMEND' }>;
          confidenceFactors: Extract<ReturnType<typeof computeConfidence>, { insufficient: false }>['factors'];
        }[] = [];

        for (const estimate of result.estimates) {
          summary.evaluations += 1;
          const runId = newId();
          const predictionId = newId();
          const infos = await equivalentSelections(db, {
            fixtureId,
            playerId: player.id,
            marketType: estimate.market,
            line: estimate.line,
            selection: estimate.selection,
          });
          const priced = await pricedSelections(db, infos, now);
          const open = priced.filter((p) => p.quote.marketStatus === 'OPEN');
          const best = open.reduce<PricedSelection | null>((b, p) => (b === null || dec(p.quote.odds).gt(dec(b.quote.odds)) ? p : b), null);

          const insertRun = async (outcome: 'RECOMMENDED' | 'NO_BET' | 'INSUFFICIENT_DATA' | 'NO_PRICE', reasons: string[]) => {
            await db.insert(strategyRuns).values({
              id: runId,
              ...base,
              outcome,
              marketType: estimate.market,
              line: estimate.line,
              selection: estimate.selection,
              reasons,
              features: result.features,
            });
            await db.insert(modelPredictions).values({
              id: predictionId,
              modelVersionId,
              strategyRunId: runId,
              fixtureId,
              playerId: player.id,
              marketType: estimate.market,
              line: estimate.line,
              selection: estimate.selection,
              probability: estimate.probability,
              predictedAt: now,
              dataSource: opts.dataSource,
            });
          };

          if (!best) {
            await insertRun('NO_PRICE', ['No bookmaker offers this bet right now, so there is nothing to compare with.']);
            summary.noPrice += 1;
            continue;
          }
          const comparable = priced.filter((p) => p !== best).map((p) => p.quote);
          const oddsAge = (now.getTime() - Date.parse(best.quote.capturedAtUtc)) / 60_000;
          const confInputs: ConfidenceInputs = {
            lineupStatus: lineup.status,
            roleCertainty: lp.certainty,
            oddsAvailable: true,
            oddsAgeMinutes: oddsAge,
            lineupAgeMinutes: (now.getTime() - lineup.publishedAt.getTime()) / 60_000,
            statsAgeMinutes: statsAt ? (now.getTime() - statsAt.getTime()) / 60_000 : null,
            statsCompleteness: matches > 0 ? 1 : 0,
            minutesCertainty: input.expectedMinutes.certainty,
            sampleSize: matches,
            modelBrier: null,
            baselineBrier: null,
            marketMovement: marketMovement(best.snaps, now),
            modelSpread: null,
            sensitivity,
          };
          const confidence = computeConfidence(confInputs);
          const opp = evaluateOpportunity({
            estimate: { market: estimate.market, line: estimate.line, selection: estimate.selection, probability: estimate.probability },
            quote: best.quote,
            comparableQuotes: comparable,
            completeMarketOdds: await completeMarket(db, best, now),
            confidence,
            settings,
          });
          if (opp.kind === 'NO_BET') {
            await insertRun('NO_BET', opp.reasons);
            summary.noBet += 1;
            continue;
          }
          if (opp.kind === 'INSUFFICIENT_DATA' || confidence.insufficient) {
            await insertRun('INSUFFICIENT_DATA', opp.reasons);
            summary.insufficient += 1;
            continue;
          }
          candidates.push({ estimate, runId, predictionId, best, comparable, opp, confidenceFactors: confidence.factors });
        }

        // Correlated bets on the same player: keep the strongest few, record the rest as NO_BET.
        candidates.sort((a, b) => dec(b.opp.expectedValue).cmp(dec(a.opp.expectedValue)));
        for (const [i, c] of candidates.entries()) {
          if (i >= MAX_RECS_PER_PLAYER) {
            await db.insert(strategyRuns).values({
              id: c.runId,
              ...base,
              outcome: 'NO_BET',
              marketType: c.estimate.market,
              line: c.estimate.line,
              selection: c.estimate.selection,
              reasons: ['We already suggest a closely related bet on this player. Taking both would double the same risk.'],
              features: result.features,
            });
            await db.insert(modelPredictions).values({
              id: c.predictionId,
              modelVersionId,
              strategyRunId: c.runId,
              fixtureId,
              playerId: player.id,
              marketType: c.estimate.market,
              line: c.estimate.line,
              selection: c.estimate.selection,
              probability: c.estimate.probability,
              predictedAt: now,
              dataSource: opts.dataSource,
            });
            summary.noBet += 1;
            continue;
          }
          await db.insert(strategyRuns).values({
            id: c.runId,
            ...base,
            outcome: 'RECOMMENDED',
            marketType: c.estimate.market,
            line: c.estimate.line,
            selection: c.estimate.selection,
            reasons: c.opp.reasons,
            features: result.features,
          });
          await db.insert(modelPredictions).values({
            id: c.predictionId,
            modelVersionId,
            strategyRunId: c.runId,
            fixtureId,
            playerId: player.id,
            marketType: c.estimate.market,
            line: c.estimate.line,
            selection: c.estimate.selection,
            probability: c.estimate.probability,
            predictedAt: now,
            dataSource: opts.dataSource,
          });

          const cur = settings.money.currency;
          const bankroll = walletState && walletState.currency === cur ? walletState.balance : settings.money.stake.fixedAmount;
          const available = walletState && walletState.currency === cur ? walletState.available : null;
          const stake = computeStake({
            settings,
            bankroll: { amount: bankroll, currency: cur },
            available: available === null ? null : { amount: available, currency: cur },
            probability: c.estimate.probability,
            odds: c.best.quote.odds,
          });
          const ret = potentialReturn(stake.stake, c.best.quote.odds);
          const kickoff = Date.parse(f.kickoffUtc);
          const expires = new Date(Math.min(kickoff, now.getTime() + settings.picks.maxRecommendationAgeMinutes * 60_000));
          const recId = newId();
          await db.insert(recommendations).values({
            id: recId,
            userId,
            status: 'AWAITING_USER',
            mode: settings.money.mode,
            dataSource: opts.dataSource,
            fixtureId,
            playerId: player.id,
            marketSelectionId: c.best.info.selectionId,
            oddsSnapshotId: c.best.snapshotId,
            modelPredictionId: c.predictionId,
            strategyRunId: c.runId,
            modelVersion: DEMO_MODEL_VERSION,
            matchRole,
            tacticalHeadline: result.signals.map((s) => s.headline).join(' '),
            comparablePrices: c.comparable,
            estimatedProbability: c.estimate.probability,
            impliedProbability: c.opp.impliedProbability,
            marginAdjustedProbability: c.opp.marginAdjustedProbability,
            expectedValue: c.opp.expectedValue,
            confidence: c.opp.confidence,
            confidenceFactors: c.confidenceFactors,
            proposedStake: stake.stake.amount,
            potentialReturn: ret.amount,
            currency: stake.stake.currency,
            reasons: [...c.opp.reasons, stake.explanation],
            risks: c.opp.risks,
            strategies: [{ key: skill.key, version: skill.version }],
            lineupAt: lineup.publishedAt,
            statsAt,
            oddsCheckedAt: new Date(c.best.quote.capturedAtUtc),
            createdAt: now,
            expiresAt: expires,
            updatedAt: now,
          });
          const evidence: Evidence[] = [
            ...result.evidence,
            {
              kind: 'MARKET',
              text: `${c.best.quote.bookmaker} offers ${c.best.quote.odds} for "${c.best.info.market.label}". That price needs about ${Math.round(Number(c.opp.impliedProbability) * 100)} in 100; we estimate ${Math.round(Number(c.estimate.probability) * 100)} in 100.${c.best.quote.dataSource === 'DEMO' ? ' DEMO price, not a real offer.' : ''}`,
              source: c.best.quote.bookmaker,
              observedAtUtc: c.best.quote.capturedAtUtc,
            },
          ];
          await db.insert(recommendationEvidence).values(
            evidence.map((e, position) => ({
              id: newId(),
              recommendationId: recId,
              position,
              kind: e.kind,
              text: e.text,
              source: e.source,
              observedAt: new Date(e.observedAtUtc),
            })),
          );
          summary.recommended += 1;
          if (settings.alerts.triggers.newRecommendation && c.opp.confidence >= settings.alerts.minConfidenceToNotify) {
            await notify(db, {
              userId,
              kind: 'NEW_RECOMMENDATION',
              title: `New tip: ${player.name}`,
              body: `${c.best.info.market.label} at ${c.best.quote.odds} (${c.best.quote.bookmaker}). We trust this analysis ${c.opp.confidence} out of 100.${opts.dataSource === 'DEMO' ? ' DEMO data.' : ''}`,
              link: `/inbox/${recId}`,
              at: now,
            });
          }
        }
      }
    }
  }
  return summary;
}

/** Expected-value as a percentage string, for logs. */
export const pctString = (ev: string): string => `${fmt4(dec(ev).mul(100))}%`;

export type { MarketType };
