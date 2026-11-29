/**
 * DEMO seed. Builds a clearly labelled, fully FICTIONAL world:
 * 2 competitions, 6 clubs, 66 players with match history, a double round of
 * finished matches, 5 upcoming matches (2 to 72 hours ahead), lineups with
 * role changes, made-up odds from "DemoBook Alpha" and "DemoBook Beta", a
 * "Paper wallet" with EUR 500.00, and fictional bookmaker accounts.
 *
 * Recommendations are NOT written by hand: the seed runs the real engine
 * (core strategy skills, confidence and evaluateOpportunity). Past paper bets
 * go through the real ACCEPT BET flow and the paper settlement helper.
 *
 * Every data row carries data_source = 'DEMO'. The seed runs in one
 * transaction and is idempotent: if the DEMO world exists it does nothing.
 */
import { randomUUID } from 'node:crypto';
import { D, type Position, STRATEGY_REGISTRY, dec } from '@bet-ai/core';
import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { defaultAdapters } from '../adapters/index.js';
import type { Db } from '../db/client.js';
import {
  accountBalanceSnapshots,
  bookmakerAccounts,
  bookmakerCapabilities,
  competitions,
  dataProviders,
  fixtures,
  lineupPlayers,
  lineups,
  marketSelections,
  markets,
  matchEvents,
  notifications,
  oddsSnapshots,
  playerMatchStatistics,
  playerPositionHistory,
  players,
  providerIdentifierMappings,
  recommendations,
  seasons,
  strategyDefinitions,
  tacticalObservations,
  teams,
} from '../db/schema.js';
import { newId } from '../lib/ids.js';
import { audit } from '../services/audit.js';
import { recomputeWallet } from '../services/bets.js';
import { runEngine, type EngineSummary } from '../services/engine.js';
import { acceptRecommendation, rejectRecommendation } from '../services/execution.js';
import { demoSettlementRules } from '../services/markets.js';
import { notify } from '../services/notifications.js';
import { DemoOddsSource } from '../services/oddsSource.js';
import { getRecommendation } from '../services/recommendations.js';
import { settlePaperBets } from '../services/settlement.js';
import { getSettings } from '../services/settings.js';
import { LOCAL_USER, ensureUser } from '../services/users.js';
import { binomial, intBetween, makeRng, poisson } from './random.js';
import {
  DEMO_BOOKMAKERS,
  DEMO_COMPETITIONS,
  DEMO_TEAMS,
  POSITION_RATES,
  PRICES_DEFENDER_STYLE,
  PRICES_PARTLY_ADJUSTED,
  type PriceLine,
} from './world.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const PAPER_PROVIDER_KEY = 'paper';

export interface SeedOptions {
  now: Date;
  userId?: string;
  log?: (message: string) => void;
}

export interface SeedSummary {
  skipped: boolean;
  teams: number;
  players: number;
  fixtures: number;
  upcomingFixtures: number;
  pastEngine: EngineSummary[];
  upcomingEngine: EngineSummary | null;
  paperBetsPlaced: number;
}

/** Tables wiped by a DEMO reset. Users, settings, risk limit history and the audit trail are kept. */
const RESET_TABLES = [
  'settlements',
  'bet_status_events',
  'bets',
  'bet_intents',
  'recommendation_decisions',
  'recommendation_evidence',
  'recommendations',
  'model_predictions',
  'model_versions',
  'strategy_runs',
  'strategy_definitions',
  'odds_snapshots',
  'market_selections',
  'markets',
  'account_balance_snapshots',
  'bookmaker_capabilities',
  'bookmaker_accounts',
  'notifications',
  'player_match_statistics',
  'match_events',
  'tactical_observations',
  'lineup_players',
  'lineups',
  'fixtures',
  'player_position_history',
  'players',
  'teams',
  'seasons',
  'competitions',
  'provider_identifier_mappings',
  'data_providers',
];

export async function isDemoSeeded(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: dataProviders.id }).from(dataProviders).where(eq(dataProviders.key, PAPER_PROVIDER_KEY)).limit(1);
  return Boolean(row);
}

/**
 * True when the DEMO world is out of date: no upcoming match left, or every
 * tip has expired (tips expire after a few minutes by design).
 */
export async function demoIsStale(db: Db, now: Date): Promise<boolean> {
  const [upcoming] = await db
    .select({ id: fixtures.id })
    .from(fixtures)
    .where(and(eq(fixtures.dataSource, 'DEMO'), eq(fixtures.status, 'SCHEDULED'), gt(fixtures.kickoffAt, now)))
    .limit(1);
  if (!upcoming) return true;
  const [open] = await db
    .select({ id: recommendations.id })
    .from(recommendations)
    .where(and(eq(recommendations.status, 'AWAITING_USER'), gt(recommendations.expiresAt, now)))
    .limit(1);
  return !open;
}

/** Remove the DEMO world (local development only). Row triggers do not fire on TRUNCATE. */
export async function resetDemoData(db: Db, now: Date, userId = LOCAL_USER.id): Promise<void> {
  await db.execute(sql.raw(`TRUNCATE TABLE ${RESET_TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`));
  await ensureUser(db, { id: userId, authSubject: userId, displayName: LOCAL_USER.displayName });
  await audit(db, {
    userId,
    actor: 'system',
    action: 'DEMO_DATA_RESET',
    detail: 'The DEMO data was removed so it can be rebuilt with fresh made-up matches.',
    at: now,
  });
}

/** Seed when empty. With `refreshIfStale`, rebuild an out-of-date DEMO world. */
export async function ensureDemoData(db: Db, opts: SeedOptions & { refreshIfStale?: boolean }): Promise<SeedSummary> {
  const log = opts.log ?? (() => undefined);
  if (await isDemoSeeded(db)) {
    if (!opts.refreshIfStale || !(await demoIsStale(db, opts.now))) {
      log('DEMO data already exists, nothing to do.');
      return emptySummary(true);
    }
    log('DEMO data is out of date (no open tips or no upcoming matches), so it is being rebuilt.');
    await db.transaction(async (tx) => resetDemoData(tx as unknown as Db, opts.now, opts.userId));
  }
  return seedDemo(db, opts);
}

function emptySummary(skipped: boolean): SeedSummary {
  return { skipped, teams: 0, players: 0, fixtures: 0, upcomingFixtures: 0, pastEngine: [], upcomingEngine: null, paperBetsPlaced: 0 };
}

/** Build the DEMO world in one transaction. Does nothing if it already exists. */
export async function seedDemo(db: Db, opts: SeedOptions): Promise<SeedSummary> {
  if (await isDemoSeeded(db)) return emptySummary(true);
  return db.transaction(async (tx) => seedInto(tx as unknown as Db, opts));
}

// ---------------------------------------------------------------------------

interface TeamRow {
  id: string;
  key: string;
  name: string;
  players: { id: string; name: string; position: Position }[];
}

interface Override {
  playerName: string;
  position: Position;
  roleDescription: string;
  certainty: 'CONFIRMED' | 'INFERRED' | 'UNCERTAIN';
}

const round2 = (v: string, factor: string): string => {
  const x = dec(v).mul(dec(factor)).toDecimalPlaces(2);
  return (x.lte(1.01) ? new D('1.01') : x).toFixed(2);
};

async function seedInto(db: Db, opts: SeedOptions): Promise<SeedSummary> {
  const now = opts.now;
  const log = opts.log ?? (() => undefined);
  const userId = opts.userId ?? LOCAL_USER.id;
  const summary = emptySummary(false);
  const rng = makeRng(20261129);

  await ensureUser(db, { id: userId, authSubject: userId, displayName: LOCAL_USER.displayName });
  await getSettings(db, userId);

  // Providers (all fictional).
  const footballProvider = { id: newId(), key: 'demo-football', name: 'DEMO Football Data', kind: 'FOOTBALL_DATA' as const };
  const paperProvider = { id: newId(), key: PAPER_PROVIDER_KEY, name: 'Paper trading', kind: 'PAPER' as const };
  const books = DEMO_BOOKMAKERS.map((b) => ({ id: newId(), key: b.key, name: b.name, kind: 'BOOKMAKER' as const }));
  await db.insert(dataProviders).values([footballProvider, paperProvider, ...books].map((p) => ({ ...p, dataSource: 'DEMO' as const, createdAt: now })));
  const [alpha, beta] = books as [(typeof books)[number], (typeof books)[number]];

  await db.insert(bookmakerCapabilities).values([
    ...books.flatMap((b) => [
      { id: newId(), providerId: b.id, capability: 'ODDS_FEED', status: 'SUPPORTED' as const, notes: 'DEMO: made-up prices only.', verifiedAt: null },
      { id: newId(), providerId: b.id, capability: 'PLAYER_PROPS', status: 'SUPPORTED' as const, notes: 'DEMO: made-up player markets.', verifiedAt: null },
      { id: newId(), providerId: b.id, capability: 'BALANCE', status: 'PENDING_CREDENTIALS' as const, notes: 'Fictional bookmaker. No real account exists.', verifiedAt: null },
      { id: newId(), providerId: b.id, capability: 'BET_HISTORY', status: 'PENDING_CREDENTIALS' as const, notes: 'Fictional bookmaker. No real account exists.', verifiedAt: null },
      { id: newId(), providerId: b.id, capability: 'BET_PLACEMENT', status: 'PENDING_CREDENTIALS' as const, notes: 'Real-money betting stays off until a real, tested bookmaker is connected.', verifiedAt: null },
      { id: newId(), providerId: b.id, capability: 'STATUS_RECONCILIATION', status: 'UNVERIFIED' as const, notes: 'Not checked against any official documentation.', verifiedAt: null },
    ]),
    { id: newId(), providerId: paperProvider.id, capability: 'ODDS_FEED', status: 'NOT_SUPPORTED' as const, notes: 'Paper trading uses the stored DEMO prices.', verifiedAt: null },
    { id: newId(), providerId: paperProvider.id, capability: 'PLAYER_PROPS', status: 'NOT_SUPPORTED' as const, notes: null, verifiedAt: null },
    { id: newId(), providerId: paperProvider.id, capability: 'BALANCE', status: 'SUPPORTED' as const, notes: 'Practice money only.', verifiedAt: null },
    { id: newId(), providerId: paperProvider.id, capability: 'BET_HISTORY', status: 'SUPPORTED' as const, notes: null, verifiedAt: null },
    { id: newId(), providerId: paperProvider.id, capability: 'BET_PLACEMENT', status: 'SUPPORTED' as const, notes: 'Simulated. Nothing is sent to a bookmaker.', verifiedAt: null },
    { id: newId(), providerId: paperProvider.id, capability: 'STATUS_RECONCILIATION', status: 'SUPPORTED' as const, notes: null, verifiedAt: null },
  ]);

  // Competitions and seasons.
  const league = { id: newId(), ...DEMO_COMPETITIONS.league };
  const cup = { id: newId(), ...DEMO_COMPETITIONS.cup };
  await db.insert(competitions).values([league, cup].map((c) => ({ id: c.id, name: c.name, country: c.country, dataSource: 'DEMO' as const, createdAt: now })));
  const seasonStart = new Date(now.getTime() - 120 * DAY).toISOString().slice(0, 10);
  const seasonEnd = new Date(now.getTime() + 240 * DAY).toISOString().slice(0, 10);
  const leagueSeason = newId();
  const cupSeason = newId();
  await db.insert(seasons).values([
    { id: leagueSeason, competitionId: league.id, name: 'Demo season', startDate: seasonStart, endDate: seasonEnd, dataSource: 'DEMO' },
    { id: cupSeason, competitionId: cup.id, name: 'Demo season', startDate: seasonStart, endDate: seasonEnd, dataSource: 'DEMO' },
  ]);

  // Teams and players.
  const teamRows: TeamRow[] = [];
  for (const [ti, t] of DEMO_TEAMS.entries()) {
    const teamId = newId();
    await db.insert(teams).values({
      id: teamId,
      name: t.name,
      shortName: t.shortName,
      attackIndex: t.attackIndex,
      defenceWeaknessIndex: t.defenceWeaknessIndex,
      dataSource: 'DEMO',
      createdAt: now,
    });
    const ps = t.players.map((p) => ({ id: newId(), name: p.name, position: p.position }));
    await db.insert(players).values(
      ps.map((p, pi) => ({
        id: p.id,
        name: p.name,
        teamId,
        usualPosition: p.position,
        dateOfBirth: `${1994 + ((ti * 3 + pi) % 10)}-0${1 + (pi % 9)}-1${pi % 10}`,
        dataSource: 'DEMO' as const,
        createdAt: now,
      })),
    );
    await db.insert(playerPositionHistory).values(
      ps.map((p) => ({ id: newId(), playerId: p.id, position: p.position, fromDate: seasonStart, toDate: null, source: 'DEMO squad list', dataSource: 'DEMO' as const })),
    );
    await db.insert(providerIdentifierMappings).values([
      { id: newId(), providerId: footballProvider.id, entityType: 'team', internalId: teamId, externalId: `DEMO-T-${t.key}`, createdAt: now },
      ...ps.map((p, pi) => ({
        id: newId(),
        providerId: footballProvider.id,
        entityType: 'player',
        internalId: p.id,
        externalId: `DEMO-P-${t.key}-${String(pi + 1).padStart(2, '0')}`,
        createdAt: now,
      })),
    ]);
    teamRows.push({ id: teamId, key: t.key, name: t.name, players: ps });
  }
  summary.teams = teamRows.length;
  summary.players = teamRows.reduce((n, t) => n + t.players.length, 0);
  const team = (key: string): TeamRow => teamRows.find((t) => t.key === key)!;
  const playerByName = (name: string) => teamRows.flatMap((t) => t.players).find((p) => p.name === name)!;

  // Accounts: the paper wallet (EUR 500.00 practice money) and two fictional bookmaker accounts.
  const walletId = newId();
  await db.insert(bookmakerAccounts).values([
    { id: walletId, userId, providerId: paperProvider.id, displayName: 'Paper wallet', connection: 'DEMO', mode: 'PAPER', currency: 'EUR', dataSource: 'DEMO', createdAt: now },
    ...books.map((b) => ({
      id: newId(),
      userId,
      providerId: b.id,
      displayName: `${b.name} (fictional)`,
      connection: 'PENDING_CREDENTIALS' as const,
      mode: 'LIVE' as const,
      currency: 'EUR',
      dataSource: 'DEMO' as const,
      createdAt: now,
    })),
  ]);
  await db.insert(accountBalanceSnapshots).values({
    id: newId(),
    accountId: walletId,
    balance: '500.00',
    available: '500.00',
    openExposure: '0.00',
    currency: 'EUR',
    capturedAt: new Date(now.getTime() - 90 * DAY),
    reason: 'OPENING_BALANCE',
    dataSource: 'DEMO',
  });

  await db.insert(strategyDefinitions).values(
    STRATEGY_REGISTRY.map((s) => ({
      key: s.key,
      version: s.version,
      name: s.name,
      plainDescription: s.plainDescription,
      status: s.status,
      relevantMarkets: [...s.relevantMarkets],
      createdAt: now,
    })),
  );

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------

  const insertFixture = async (f: { competitionId: string; seasonId: string; home: TeamRow; away: TeamRow; kickoff: Date }) => {
    const id = newId();
    await db.insert(fixtures).values({
      id,
      competitionId: f.competitionId,
      seasonId: f.seasonId,
      homeTeamId: f.home.id,
      awayTeamId: f.away.id,
      kickoffAt: f.kickoff,
      status: 'SCHEDULED',
      homeGoals: null,
      awayGoals: null,
      dataSource: 'DEMO',
      createdAt: now,
      updatedAt: now,
    });
    summary.fixtures += 1;
    return id;
  };

  const insertLineup = async (l: {
    fixtureId: string;
    team: TeamRow;
    status: 'CONFIRMED' | 'EXPECTED';
    formation: string;
    publishedAt: Date;
    source: string;
    override?: Override;
  }) => {
    const lineupId = newId();
    await db.insert(lineups).values({
      id: lineupId,
      fixtureId: l.fixtureId,
      teamId: l.team.id,
      status: l.status,
      formation: l.formation,
      publishedAt: l.publishedAt,
      source: l.source,
      dataSource: 'DEMO',
    });
    await db.insert(lineupPlayers).values(
      l.team.players.map((p) => {
        const o = l.override && l.override.playerName === p.name ? l.override : null;
        const confirmed = l.status === 'CONFIRMED';
        return {
          id: newId(),
          lineupId,
          playerId: p.id,
          position: o ? o.position : p.position,
          roleDescription: o ? o.roleDescription : `Usual role: ${p.position}`,
          certainty: o ? o.certainty : confirmed ? ('CONFIRMED' as const) : ('INFERRED' as const),
          isStarter: true,
          expectedMinutes: o ? 80 : p.position === 'GK' || p.position === 'CB' ? 90 : 85,
          minutesCertainty: confirmed ? '0.9000' : '0.7000',
        };
      }),
    );
  };

  /** Made-up statistics for every player of both teams; the override player gets fixed numbers. */
  const finishFixture = async (
    fixtureId: string,
    home: TeamRow,
    away: TeamRow,
    kickoff: Date,
    fixed?: { playerName: string; position: Position; shots: number; shotsOnTarget: number; goals: number; assists: number },
  ) => {
    const recordedAt = new Date(kickoff.getTime() + 2 * HOUR);
    const goalsBy = new Map<string, number>();
    const rows = [home, away].flatMap((t) =>
      t.players.map((p) => {
        const f = fixed && fixed.playerName === p.name ? fixed : null;
        const position = f ? f.position : p.position;
        const r = POSITION_RATES[position];
        const minutes = p.position === 'GK' || p.position === 'CB' || f ? 90 : intBetween(rng, 62, 90);
        const shots = f ? f.shots : poisson(rng, (r.shots * minutes) / 90);
        const sot = f ? f.shotsOnTarget : binomial(rng, shots, r.sotShare);
        const goals = f ? f.goals : binomial(rng, sot, 0.3);
        const assists = f ? f.assists : poisson(rng, (r.assists * minutes) / 90);
        goalsBy.set(t.id, (goalsBy.get(t.id) ?? 0) + goals);
        return {
          id: newId(),
          fixtureId,
          playerId: p.id,
          teamId: t.id,
          positionPlayed: position,
          minutes,
          shots,
          shotsOnTarget: sot,
          goals,
          assists,
          passes: poisson(rng, (r.passes * minutes) / 90),
          tackles: poisson(rng, (r.tackles * minutes) / 90),
          recordedAt,
          dataSource: 'DEMO' as const,
        };
      }),
    );
    await db.insert(playerMatchStatistics).values(rows);
    const events = rows.flatMap((s) =>
      Array.from({ length: s.goals }, () => ({
        id: newId(),
        fixtureId,
        playerId: s.playerId,
        teamId: s.teamId,
        minute: intBetween(rng, 3, 90),
        eventType: 'GOAL',
        detail: 'DEMO goal',
        dataSource: 'DEMO' as const,
      })),
    );
    if (events.length) await db.insert(matchEvents).values(events);
    await db
      .update(fixtures)
      .set({ status: 'FINISHED', homeGoals: goalsBy.get(home.id) ?? 0, awayGoals: goalsBy.get(away.id) ?? 0, updatedAt: recordedAt })
      .where(eq(fixtures.id, fixtureId));
  };

  /** Markets, selections and price history for one player at both fictional bookmakers. */
  const insertPrices = async (p: { fixtureId: string; playerId: string; table: PriceLine[]; decisionAt: Date; closingAt?: Date }) => {
    const snaps: (typeof oddsSnapshots.$inferInsert)[] = [];
    for (const line of p.table) {
      for (const [book, prices] of [
        [alpha, line.alpha],
        [beta, line.beta],
      ] as const) {
        if (!prices) continue;
        const marketId = newId();
        await db.insert(markets).values({
          id: marketId,
          fixtureId: p.fixtureId,
          playerId: p.playerId,
          bookmakerProviderId: book.id,
          marketType: line.market,
          line: line.line,
          settlementRules: demoSettlementRules(line.market),
          dataSource: 'DEMO',
          createdAt: now,
        });
        for (const [i, sel] of line.selections.entries()) {
          const odds = prices[i];
          if (!odds) continue;
          const selId = newId();
          await db.insert(marketSelections).values({ id: selId, marketId, selection: sel, label: `${sel} ${line.market} ${line.line ?? ''}`.trim() });
          // OVER / YES prices drift slightly down before the decision (small, steady market),
          // and further down by kick-off (the made-up market catches up).
          const first = i === 0;
          snaps.push({ id: newId(), marketSelectionId: selId, odds: first ? round2(odds, '1.02') : odds, marketStatus: 'OPEN', capturedAt: new Date(p.decisionAt.getTime() - 15 * MIN), dataSource: 'DEMO', createdAt: now });
          snaps.push({ id: newId(), marketSelectionId: selId, odds, marketStatus: 'OPEN', capturedAt: new Date(p.decisionAt.getTime() - 2 * MIN), dataSource: 'DEMO', createdAt: now });
          if (p.closingAt) {
            snaps.push({ id: newId(), marketSelectionId: selId, odds: first ? round2(odds, '0.93') : round2(odds, '1.03'), marketStatus: 'OPEN', capturedAt: p.closingAt, dataSource: 'DEMO', createdAt: now });
          }
        }
      }
    }
    if (snaps.length) await db.insert(oddsSnapshots).values(snaps);
  };

  const execDeps = (at: Date) => ({ db, oddsSource: new DemoOddsSource(), adapters: defaultAdapters(), now: () => at });

  // ---------------------------------------------------------------------
  // Past matches: double round robin, one round a week, last round 3 days ago.
  // ---------------------------------------------------------------------
  const order = ['NBR', 'EVR', 'HCA', 'MBU', 'RCT', 'SGW'];
  const firstLeg: [string, string][][] = [];
  let rot = [...order];
  for (let r = 0; r < 5; r++) {
    const pairs: [string, string][] = [];
    for (let i = 0; i < 3; i++) {
      const a = rot[i]!;
      const b = rot[5 - i]!;
      pairs.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    firstLeg.push(pairs);
    rot = [rot[0]!, rot[5]!, rot[1]!, rot[2]!, rot[3]!, rot[4]!];
  }
  const rounds = [...firstLeg, ...firstLeg.map((ps) => ps.map(([h, a]) => [a, h] as [string, string]))];
  const lastRoundDay = new Date(now.getTime() - 3 * DAY);
  lastRoundDay.setUTCHours(12, 0, 0, 0);

  /** Past matches where a defender played in attack. Paper bets are placed on these through the real flow. */
  const featured: Record<number, { teamKey: string; override: Override; formation: string; fixed: { shots: number; shotsOnTarget: number; goals: number; assists: number }; decisions: ('ACCEPT' | 'REJECT' | 'NONE')[] }> = {
    7: {
      teamKey: 'MBU',
      override: { playerName: 'Owen Hartley', position: 'CF', roleDescription: 'Centre-back moved up front as the main striker', certainty: 'CONFIRMED' },
      formation: '4-4-2',
      fixed: { shots: 3, shotsOnTarget: 2, goals: 1, assists: 0 },
      decisions: ['ACCEPT', 'ACCEPT'],
    },
    8: {
      teamKey: 'NBR',
      override: { playerName: 'Callum Reade', position: 'ST', roleDescription: 'Centre-back used as a striker because of injuries up front', certainty: 'CONFIRMED' },
      formation: '4-4-2',
      fixed: { shots: 2, shotsOnTarget: 0, goals: 0, assists: 0 },
      decisions: ['ACCEPT', 'REJECT'],
    },
    9: {
      teamKey: 'RCT',
      override: { playerName: 'Felix Marsh', position: 'LW', roleDescription: 'Left-back pushed up to play as left winger', certainty: 'CONFIRMED' },
      formation: '4-3-3',
      fixed: { shots: 1, shotsOnTarget: 1, goals: 0, assists: 1 },
      decisions: ['ACCEPT', 'NONE'],
    },
  };

  for (const [ri, pairs] of rounds.entries()) {
    const roundStart = new Date(lastRoundDay.getTime() - (rounds.length - 1 - ri) * 7 * DAY);
    for (const [mi, [hk, ak]] of pairs.entries()) {
      const home = team(hk);
      const away = team(ak);
      const kickoff = new Date(roundStart.getTime() + [1, 3.5, 6][mi]! * HOUR);
      const fixtureId = await insertFixture({ competitionId: league.id, seasonId: leagueSeason, home, away, kickoff });
      const feat = featured[ri];
      if (!feat || (feat.teamKey !== hk && feat.teamKey !== ak)) {
        await finishFixture(fixtureId, home, away, kickoff);
        continue;
      }

      // A featured match: official lineups an hour before, prices, the engine, then decisions.
      const publishedAt = new Date(kickoff.getTime() - 60 * MIN);
      const decisionAt = new Date(kickoff.getTime() - 40 * MIN);
      const clickAt = new Date(kickoff.getTime() - 35 * MIN);
      for (const t of [home, away]) {
        await insertLineup({
          fixtureId,
          team: t,
          status: 'CONFIRMED',
          formation: t.key === feat.teamKey ? feat.formation : '4-3-3',
          publishedAt,
          source: 'DEMO official team sheet',
          ...(t.key === feat.teamKey ? { override: feat.override } : {}),
        });
      }
      const featuredPlayer = playerByName(feat.override.playerName);
      await insertPrices({ fixtureId, playerId: featuredPlayer.id, table: PRICES_DEFENDER_STYLE, decisionAt, closingAt: new Date(kickoff.getTime() - 2 * MIN) });
      const engine = await runEngine(db, { userId, now: decisionAt, fixtureIds: [fixtureId], dataSource: 'DEMO' });
      summary.pastEngine.push(engine);

      const recs = await db
        .select({ id: recommendations.id })
        .from(recommendations)
        .where(eq(recommendations.fixtureId, fixtureId))
        .orderBy(desc(recommendations.expectedValue), asc(recommendations.id));
      for (const [i, r] of recs.entries()) {
        const decision = feat.decisions[i] ?? 'NONE';
        if (decision === 'ACCEPT') {
          const rec = await getRecommendation(db, userId, r.id, clickAt);
          const outcome = await acceptRecommendation(execDeps(clickAt), userId, r.id, {
            idempotencyKey: randomUUID(),
            seenOdds: rec.quote.odds,
            seenStake: rec.proposedStake,
          });
          if (outcome.outcome === 'SUBMITTED') summary.paperBetsPlaced += 1;
          else log(`Seed note: a past DEMO paper bet was not placed (${outcome.outcome}: ${outcome.reason}).`);
        } else if (decision === 'REJECT') {
          await rejectRecommendation(execDeps(clickAt), userId, r.id, { reason: 'TOO_RISKY', note: 'DEMO: one bet on this player is enough.' });
        }
      }

      await finishFixture(fixtureId, home, away, kickoff, { playerName: feat.override.playerName, position: feat.override.position, ...feat.fixed });
      await settlePaperBets(db, userId, new Date(kickoff.getTime() + 2 * HOUR + 5 * MIN));
    }
  }

  // ---------------------------------------------------------------------
  // Upcoming matches (2 to 72 hours ahead).
  // ---------------------------------------------------------------------
  const upcoming: { home: string; away: string; inHours: number; competition: 'league' | 'cup' }[] = [
    { home: 'NBR', away: 'HCA', inHours: 2.25, competition: 'league' },
    { home: 'EVR', away: 'MBU', inHours: 26, competition: 'league' },
    { home: 'MBU', away: 'RCT', inHours: 40, competition: 'league' },
    { home: 'RCT', away: 'SGW', inHours: 50, competition: 'league' },
    { home: 'SGW', away: 'NBR', inHours: 68, competition: 'cup' },
  ];
  const upcomingIds: string[] = [];
  for (const u of upcoming) {
    const kickoff = new Date(Math.floor((now.getTime() + u.inHours * HOUR) / (5 * MIN)) * 5 * MIN);
    const comp = u.competition === 'league' ? league : cup;
    upcomingIds.push(
      await insertFixture({ competitionId: comp.id, seasonId: u.competition === 'league' ? leagueSeason : cupSeason, home: team(u.home), away: team(u.away), kickoff }),
    );
  }
  summary.upcomingFixtures = upcomingIds.length;
  const [u1, u2, uQuiet, uUnknown, uCup] = upcomingIds as [string, string, string, string, string];

  // 1) Official (CONFIRMED) lineups: a centre-back starts as striker.
  const officialAt = new Date(now.getTime() - 12 * MIN);
  await insertLineup({
    fixtureId: u1,
    team: team('NBR'),
    status: 'CONFIRMED',
    formation: '4-4-2',
    publishedAt: officialAt,
    source: 'DEMO official team sheet',
    override: { playerName: 'Callum Reade', position: 'ST', roleDescription: 'Centre-back named as striker next to Marco Bellini', certainty: 'CONFIRMED' },
  });
  await insertLineup({ fixtureId: u1, team: team('HCA'), status: 'CONFIRMED', formation: '4-3-3', publishedAt: officialAt, source: 'DEMO official team sheet' });
  await insertPrices({ fixtureId: u1, playerId: playerByName('Callum Reade').id, table: PRICES_PARTLY_ADJUSTED, decisionAt: now });
  await db.insert(tacticalObservations).values({
    id: newId(),
    fixtureId: u1,
    playerId: playerByName('Callum Reade').id,
    teamId: team('NBR').id,
    kind: 'ROLE_CHANGE',
    description: 'Callum Reade, usually a centre-back, is named as a striker on the DEMO team sheet.',
    certainty: 'CONFIRMED',
    source: 'DEMO official team sheet',
    observedAt: officialAt,
    dataSource: 'DEMO',
  });

  // 2) EXPECTED lineups: an advanced full-back (left-back expected on the left wing).
  const expectedAt = new Date(now.getTime() - 25 * MIN);
  await insertLineup({
    fixtureId: u2,
    team: team('EVR'),
    status: 'EXPECTED',
    formation: '3-4-3',
    publishedAt: expectedAt,
    source: 'DEMO expected lineup (made-up press reports)',
    override: { playerName: 'Jonah Whitlock', position: 'LW', roleDescription: 'Left-back expected to push up as a left winger in a back three system', certainty: 'INFERRED' },
  });
  await insertLineup({ fixtureId: u2, team: team('MBU'), status: 'EXPECTED', formation: '4-2-3-1', publishedAt: expectedAt, source: 'DEMO expected lineup (made-up press reports)' });
  await insertPrices({ fixtureId: u2, playerId: playerByName('Jonah Whitlock').id, table: PRICES_DEFENDER_STYLE, decisionAt: now });
  await db.insert(tacticalObservations).values({
    id: newId(),
    fixtureId: u2,
    playerId: playerByName('Jonah Whitlock').id,
    teamId: team('EVR').id,
    kind: 'ROLE_CHANGE',
    description: 'Made-up press reports expect left-back Jonah Whitlock to play much higher, on the left wing.',
    certainty: 'INFERRED',
    source: 'DEMO expected lineup (made-up press reports)',
    observedAt: expectedAt,
    dataSource: 'DEMO',
  });

  // 3) EXPECTED lineups with no role change.
  await insertLineup({ fixtureId: uQuiet, team: team('MBU'), status: 'EXPECTED', formation: '4-4-2', publishedAt: expectedAt, source: 'DEMO expected lineup (made-up press reports)' });
  await insertLineup({ fixtureId: uQuiet, team: team('RCT'), status: 'EXPECTED', formation: '4-3-3', publishedAt: expectedAt, source: 'DEMO expected lineup (made-up press reports)' });

  // 4) Redcliff v Stonegate has no lineup yet: UNKNOWN. Nothing to insert.
  void uUnknown;

  // 5) Cup match: a right-back MIGHT play on the wing, but nobody is sure. The skill abstains.
  await insertLineup({
    fixtureId: uCup,
    team: team('SGW'),
    status: 'EXPECTED',
    formation: '4-3-3',
    publishedAt: expectedAt,
    source: 'DEMO expected lineup (made-up press reports)',
    override: { playerName: 'Danny Pryce', position: 'RW', roleDescription: 'Right-back rumoured to play right wing (unconfirmed)', certainty: 'UNCERTAIN' },
  });
  await insertPrices({ fixtureId: uCup, playerId: playerByName('Danny Pryce').id, table: PRICES_DEFENDER_STYLE, decisionAt: now });

  summary.upcomingEngine = await runEngine(db, { userId, now, fixtureIds: upcomingIds, dataSource: 'DEMO' });

  await notify(db, {
    userId,
    kind: 'LINEUP_CHANGE',
    title: 'Official lineup: Callum Reade starts as striker',
    body: 'Northbridge FC named centre-back Callum Reade as a striker against Harbour City Athletic. DEMO data, made-up match.',
    link: '/fixtures',
    at: officialAt,
  });
  await notify(db, {
    userId,
    kind: 'LINEUP_CHANGE',
    title: 'Expected lineup: Jonah Whitlock on the left wing',
    body: 'Eastvale Rovers are expected to play left-back Jonah Whitlock much further forward. Not official yet. DEMO data, made-up match.',
    link: '/fixtures',
    at: expectedAt,
  });

  // Old notifications are shown as already read.
  await db
    .update(notifications)
    .set({ readAt: sql`${notifications.createdAt}` })
    .where(and(eq(notifications.userId, userId), lt(notifications.createdAt, new Date(now.getTime() - 12 * HOUR))));

  await recomputeWallet(db, walletId, now, 'RECALCULATED');
  await audit(db, {
    userId,
    actor: 'system',
    action: 'DEMO_SEED_COMPLETED',
    detail: `DEMO data created: ${summary.teams} made-up clubs, ${summary.players} made-up players, ${summary.fixtures} matches, ${summary.paperBetsPlaced} past paper bets.`,
    data: { upcomingEngine: summary.upcomingEngine as unknown as Record<string, unknown> },
    at: now,
  });
  log(
    `DEMO data created: ${summary.fixtures} made-up matches (${summary.upcomingFixtures} upcoming), ` +
      `${summary.upcomingEngine?.recommended ?? 0} new tips from the engine, ${summary.paperBetsPlaced} past paper bets.`,
  );
  return summary;
}

/** Ids of the upcoming DEMO fixtures, soonest first (used by tests). */
export async function upcomingDemoFixtureIds(db: Db, now: Date): Promise<string[]> {
  const rows = await db
    .select({ id: fixtures.id })
    .from(fixtures)
    .where(and(eq(fixtures.status, 'SCHEDULED'), gt(fixtures.kickoffAt, now), inArray(fixtures.dataSource, ['DEMO'])))
    .orderBy(asc(fixtures.kickoffAt));
  return rows.map((r) => r.id);
}
