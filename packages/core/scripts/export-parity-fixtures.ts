/**
 * Exports parity fixtures from the TypeScript core for the Python port.
 *
 * Run from packages/core:   npx tsx scripts/export-parity-fixtures.ts
 *
 * Writes backend/tests/parity/fixtures/<module>.json. Each file is an array of
 * cases: { name, fn, input, expected } or { name, fn, input, error }.
 * `input` is the single argument object, or an array of positional arguments
 * (the Python test has one adapter per `fn`). Errors record the JavaScript
 * error name and message; the Python test compares messages for RangeError and
 * IllegalTransitionError, and only the class for ZodError.
 *
 * DEMO data only: every name below is fictional.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { D, dec, fmt4, fmtMoney, fmtStake, oddsDec, probDec } from '../src/decimal.js';
import {
  bookmakerMargin,
  expectedValue,
  impliedProbability,
  marginAdjustedProbabilities,
  potentialReturn,
  probabilityToFraction,
  relativeOddsChange,
} from '../src/odds.js';
import { type ConfidenceInputs, computeConfidence, confidenceGates } from '../src/confidence.js';
import { computeStake, kellyFraction } from '../src/stake.js';
import { type RiskInput, checkRisk } from '../src/risk.js';
import { type RevalidateInput, revalidate } from '../src/revalidate.js';
import {
  SAFE_LIMIT_WARNINGS,
  defaultSettings,
  mergeSettings,
  resetSection,
  settingsWarnings,
} from '../src/settings.js';
import {
  BET_INTENT_TRANSITIONS,
  blocksResubmission,
  canTransition,
  initialHistoryEntry,
  isTerminal,
  transition,
} from '../src/stateMachine.js';
import { type OpportunityInput, evaluateOpportunity } from '../src/opportunity.js';
import {
  betYield,
  brierScore,
  calibrationBuckets,
  closingLineValue,
  logLoss,
  roi,
  wilsonInterval,
} from '../src/metrics.js';
import { evaluateDefenderToAttacker, defenderToAttackerTriggers } from '../src/strategies/defenderToAttacker.js';
import { overLineThreshold, poissonAtLeast, poissonPmf } from '../src/strategies/poisson.js';
import { positionGroupOf, roleGroupOf } from '../src/strategies/positions.js';
import { STRATEGY_REGISTRY, defaultStrategyToggles } from '../src/strategies/registry.js';
import type { BetIntentState, MarketType, Position, Settings } from '../src/schemas.js';
import { BetIntentState as BetIntentStateSchema } from '../src/schemas.js';
import { NOW, demoIntent, demoQuote, demoRecommendation, demoStrategyInput } from '../src/testing/fixtures.js';

type Case = {
  name: string;
  fn: string;
  input: unknown;
  expected?: unknown;
  error?: { name: string; message: string };
};

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'backend', 'tests', 'parity', 'fixtures');
mkdirSync(outDir, { recursive: true });

function make(name: string, fn: string, input: unknown, call: () => unknown): Case {
  try {
    const expected = JSON.parse(JSON.stringify(call() ?? null));
    return { name, fn, input: JSON.parse(JSON.stringify(input)), expected };
  } catch (e) {
    const err = e as Error;
    return { name, fn, input: JSON.parse(JSON.stringify(input)), error: { name: err.name, message: err.message } };
  }
}

const files: Record<string, Case[]> = {};
function emit(module: string, cases: Case[]): void {
  files[module] = cases;
  writeFileSync(join(outDir, `${module}.json`), `${JSON.stringify(cases, null, 2)}\n`, 'utf8');
  const errors = cases.filter((c) => c.error).length;
  console.log(`${module}: ${cases.length} cases (${errors} errors)`);
}

const eur = (amount: string) => ({ amount, currency: 'EUR' });
const base = (): Settings => defaultSettings();
const withSettings = (patch: unknown): Settings => mergeSettings(defaultSettings(), patch);

// ---------------------------------------------------------------------------
// decimals
// ---------------------------------------------------------------------------
{
  const cases: Case[] = [];
  const fmt = (fn: string, f: (d: InstanceType<typeof D>) => string, values: string[]) => {
    for (const v of values) cases.push(make(`${fn} ${v}`, fn, v, () => f(new D(v))));
  };
  fmt('fmt4', fmt4, ['0.12345', '0.12355', '0.12365', '-0.00001', '0', '1', '0.99995', '0.99985', '123.456789', '-0.12345', '0.00005', '0.00015', '1e-7']);
  fmt('fmtMoney', fmtMoney, ['2.675', '2.665', '2.685', '0', '-0.004', '-0.005', '-0.015', '1000000.005', '0.1', '19.995']);
  fmt('fmtStake', fmtStake, ['9.999', '9.99', '0.009', '10', '-0.001', '3.3333', '100.0049', '0']);
  for (const v of ['5', '5.50', 'abc', '', '1e3', 'Infinity', '-12.5', ' 7']) {
    cases.push(make(`dec ${JSON.stringify(v)}`, 'dec', v, () => dec(v).toString()));
  }
  for (const v of ['1.01', '2', '1', '0.5', '1.00', 'x', '-3']) {
    cases.push(make(`oddsDec ${v}`, 'oddsDec', v, () => oddsDec(v).toString()));
  }
  for (const v of ['0', '1', '0.5', '1.2', '-0.1', '0.0001', 'nope']) {
    cases.push(make(`probDec ${v}`, 'probDec', v, () => probDec(v).toString()));
  }
  // toString format of decimal.js (used in messages): trailing zeros removed
  for (const v of ['5.50', '100', '0.0000001', '1e21', '1.5e-9', '0.5', '-0']) {
    cases.push(make(`toString ${v}`, 'toString', v, () => new D(v).toString()));
  }
  emit('decimals', cases);
}

// ---------------------------------------------------------------------------
// odds
// ---------------------------------------------------------------------------
{
  const cases: Case[] = [];
  for (const o of ['5.00', '3.00', '1.90', '1.01', '2', '10.5', '1.00', 'abc', '0.5', '1.5', '7.25', '100', '1.001', '2.05']) {
    cases.push(make(`impliedProbability ${o}`, 'impliedProbability', o, () => impliedProbability(o)));
  }
  for (const [p, o] of [['0.28', '5.00'], ['0.10', '5.00'], ['0.20', '5.00'], ['0', '2'], ['1', '2'], ['1.2', '2.00'], ['0.5', '1.00'], ['0.3333', '3.00'], ['0.55', '1.90'], ['0.0001', '1000'], ['0.45', '2.30'], ['-0.1', '2'], ['0.5', 'x']] as const) {
    cases.push(make(`expectedValue ${p} @ ${o}`, 'expectedValue', [p, o], () => expectedValue(p, o)));
  }
  const markets: string[][] = [['1.90', '1.90'], ['1.50', '2.50'], ['2.10', '3.40', '3.60'], ['2.00', '2.00'], ['2.00'], [], ['1.01', '15'], ['1.80', '2.10'], ['3.00', '3.00', '3.00'], ['1.00', '2.00'], ['4.5', '1.25', '9.0', '2.5']];
  for (const m of markets) {
    cases.push(make(`marginAdjustedProbabilities ${m.join(',')}`, 'marginAdjustedProbabilities', [m], () => marginAdjustedProbabilities(m)));
    cases.push(make(`bookmakerMargin ${m.join(',')}`, 'bookmakerMargin', [m], () => bookmakerMargin(m)));
  }
  for (const [amt, o] of [['5.00', '5.00'], ['3.33', '1.85'], ['-1', '2.00'], ['0.00', '3'], ['10', '1.5'], ['7.77', '2.345'], ['100', '1.01'], ['0.01', '1.5'], ['2.50', '2.15']] as const) {
    cases.push(make(`potentialReturn ${amt} @ ${o}`, 'potentialReturn', [eur(amt), o], () => potentialReturn(eur(amt), o)));
  }
  for (const [a, b] of [['5.00', '4.80'], ['5.00', '5.25'], ['2.00', '2.00'], ['2.00', '1.50'], ['3.33', '3.41'], ['10', '1.01'], ['1.5', '1'], ['5', 'z']] as const) {
    cases.push(make(`relativeOddsChange ${a} -> ${b}`, 'relativeOddsChange', [a, b], () => relativeOddsChange(a, b)));
  }
  for (const p of ['0.28', '0.2849', '0', '0.001', '0.999', '1', '0.005', '0.495', '0.505', '0.0049', '0.9951', '0.5', '2', '-1']) {
    cases.push(make(`probabilityToFraction ${p}`, 'probabilityToFraction', p, () => probabilityToFraction(p)));
  }
  emit('odds', cases);
}

// ---------------------------------------------------------------------------
// confidence
// ---------------------------------------------------------------------------
{
  const strong: ConfidenceInputs = {
    lineupStatus: 'CONFIRMED',
    roleCertainty: 'CONFIRMED',
    oddsAvailable: true,
    oddsAgeMinutes: 1,
    lineupAgeMinutes: 10,
    statsAgeMinutes: 600,
    statsCompleteness: 1,
    minutesCertainty: 0.9,
    sampleSize: 40,
    modelBrier: 0.18,
    baselineBrier: 0.2,
    marketMovement: 0.01,
    modelSpread: 0.02,
    sensitivity: 0.1,
  };
  const variants: [string, Partial<ConfidenceInputs>][] = [
    ['strong', {}],
    ['expected lineup', { lineupStatus: 'EXPECTED' }],
    ['unknown lineup, inferred role', { lineupStatus: 'UNKNOWN', roleCertainty: 'INFERRED' }],
    ['uncertain role', { roleCertainty: 'UNCERTAIN' }],
    ['weak everything', { lineupStatus: 'EXPECTED', roleCertainty: 'UNCERTAIN', minutesCertainty: 0.4, modelBrier: null }],
    ['no model, one model', { modelBrier: null, modelSpread: null }],
    ['baseline zero', { baselineBrier: 0 }],
    ['model worse than baseline', { modelBrier: 0.25, baselineBrier: 0.2 }],
    ['model much better', { modelBrier: 0.1, baselineBrier: 0.2 }],
    ['model skill tie 12.5', { modelBrier: 0.175, baselineBrier: 0.2 }],
    ['stale price at limit', { oddsAgeMinutes: 10 }],
    ['price stale gate', { oddsAgeMinutes: 11 }],
    ['unknown price age', { oddsAgeMinutes: null }],
    ['no odds', { oddsAvailable: false }],
    ['lineup+role unknown', { lineupStatus: 'UNKNOWN', roleCertainty: 'UNKNOWN' }],
    ['sample 4 gate', { sampleSize: 4 }],
    ['sample 5', { sampleSize: 5 }],
    ['sample 12', { sampleSize: 12 }],
    ['sample 30', { sampleSize: 30 }],
    ['sample 100', { sampleSize: 100 }],
    ['two gates', { sampleSize: 2, oddsAvailable: false }],
    ['three gates', { sampleSize: 2, oddsAvailable: false, lineupStatus: 'UNKNOWN', roleCertainty: 'UNKNOWN' }],
    ['old lineup', { lineupAgeMinutes: 150 }],
    ['very old lineup', { lineupAgeMinutes: 400 }],
    ['old stats', { statsAgeMinutes: 15000 }],
    ['old price within gate', { oddsAgeMinutes: 9 }],
    ['no ages besides odds', { lineupAgeMinutes: null, statsAgeMinutes: null }],
    ['volatile market', { marketMovement: 0.06 }],
    ['very volatile market', { marketMovement: 0.2 }],
    ['negative movement', { marketMovement: -0.03 }],
    ['market tie 1.25', { marketMovement: 0.0125 }],
    ['spread large', { modelSpread: 0.15 }],
    ['spread negative', { modelSpread: -0.05 }],
    ['spread 0', { modelSpread: 0 }],
    ['sensitive', { sensitivity: 0.3 }],
    ['sensitivity boundary', { sensitivity: 0.15 }],
    ['sensitivity huge', { sensitivity: 0.9 }],
    ['minutes certainty 0.8', { minutesCertainty: 0.8 }],
    ['minutes certainty 0.79', { minutesCertainty: 0.79 }],
    ['stats completeness 0.5', { statsCompleteness: 0.5 }],
    ['stats completeness 0.123', { statsCompleteness: 0.123 }],
    ['stats completeness tie 0.125', { statsCompleteness: 0.125 }],
    ['everything minimal', { lineupStatus: 'EXPECTED', roleCertainty: 'UNCERTAIN', oddsAgeMinutes: 10, lineupAgeMinutes: 180, statsAgeMinutes: 20160, statsCompleteness: 0, minutesCertainty: 0, sampleSize: 5, modelBrier: 0.3, baselineBrier: 0.2, marketMovement: 0.1, modelSpread: 0.25, sensitivity: 0.6 }],
  ];
  const cases: Case[] = [];
  for (const [name, over] of variants) {
    const input = { ...strong, ...over };
    cases.push(make(`computeConfidence ${name}`, 'computeConfidence', { inputs: input }, () => computeConfidence(input)));
    cases.push(make(`confidenceGates ${name}`, 'confidenceGates', { inputs: input }, () => confidenceGates(input)));
  }
  const custom = { maxOddsAgeMinutes: 5, maxLineupAgeMinutes: 60, maxStatsAgeMinutes: 1440, minSampleSize: 10, targetSampleSize: 20 };
  for (const [name, over] of [['custom thresholds strong', {}], ['custom sample 9', { sampleSize: 9 }], ['custom odds age 6', { oddsAgeMinutes: 6 }], ['custom stats old', { statsAgeMinutes: 2000 }]] as [string, Partial<ConfidenceInputs>][]) {
    const input = { ...strong, ...over };
    cases.push(make(`computeConfidence ${name}`, 'computeConfidence', { inputs: input, thresholds: custom }, () => computeConfidence(input, custom)));
  }
  emit('confidence', cases);
}

// ---------------------------------------------------------------------------
// stake
// ---------------------------------------------------------------------------
{
  const baseIn = { bankroll: eur('1000.00'), available: eur('500.00'), probability: '0.28', odds: '5.00' };
  const cases: Case[] = [];
  const stake = (name: string, patch: unknown, over: Record<string, unknown> = {}) => {
    const settings = patch ? withSettings(patch) : base();
    const input = { ...baseIn, ...over, settings };
    cases.push(make(`computeStake ${name}`, 'computeStake', input, () => computeStake(input as never)));
  };
  stake('fixed default', null);
  stake('fixed capped 25', { money: { stake: { fixedAmount: '25.00' } } });
  stake('fixed exactly max', { money: { stake: { fixedAmount: '10.00' } } });
  stake('fixed 7.777 rounds down', { money: { stake: { fixedAmount: '7.77' } } });
  stake('available 3.50', null, { available: eur('3.50') });
  stake('available 0', null, { available: eur('0.00') });
  stake('available negative', null, { available: eur('-2.00') });
  stake('available null', null, { available: null });
  stake('available above max', null, { available: eur('900.00') });
  stake('percent 0.75 of 1234.56', { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '0.75' } } }, { bankroll: eur('1234.56') });
  stake('percent 1 default', { money: { stake: { method: 'PERCENT_OF_BANKROLL' } } });
  stake('percent 2.5 capped', { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '2.5' } } });
  stake('percent 0', { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '0' } } });
  stake('percent small bankroll', { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '1.33' } } }, { bankroll: eur('77.77') });
  const kelly = { money: { stake: { method: 'FRACTIONAL_KELLY', kellyFraction: '0.25' }, limits: { maxStakePerBet: '100.00' } } };
  stake('kelly 0.25', kelly);
  stake('kelly no edge', kelly, { probability: '0.10' });
  stake('kelly zero edge', kelly, { probability: '0.20' });
  stake('kelly default capped', { money: { stake: { method: 'FRACTIONAL_KELLY' } } });
  stake('kelly half', { money: { stake: { method: 'FRACTIONAL_KELLY', kellyFraction: '0.5' }, limits: { maxStakePerBet: '500.00' } } }, { probability: '0.35', odds: '3.40' });
  stake('kelly fraction 0.333', { money: { stake: { method: 'FRACTIONAL_KELLY', kellyFraction: '0.333' }, limits: { maxStakePerBet: '500.00' } } }, { probability: '0.4', odds: '2.8' });
  stake('kelly bad probability', kelly, { probability: '1.5' });
  stake('kelly bad odds', kelly, { odds: '1.00' });
  stake('currency mismatch bankroll', null, { bankroll: { amount: '100', currency: 'USD' } });
  stake('currency mismatch available', null, { available: { amount: '100', currency: 'SEK' } });
  stake('usd settings', { money: { currency: 'USD' } }, { bankroll: { amount: '1000', currency: 'USD' }, available: { amount: '500', currency: 'USD' } });
  for (const [p, o] of [['0.28', '5.00'], ['0.10', '5.00'], ['0.5', '2.00'], ['0.9', '1.05'], ['0.01', '100'], ['0.6', '1.8'], ['1', '2'], ['0', '3'], ['2', '2'], ['0.4', '1']] as const) {
    cases.push(make(`kellyFraction ${p} @ ${o}`, 'kellyFraction', [p, o], () => kellyFraction(p, o)));
  }
  emit('stake', cases);
}

// ---------------------------------------------------------------------------
// risk
// ---------------------------------------------------------------------------
{
  const ok = (over: Record<string, unknown> = {}, settings: Settings = base()): RiskInput =>
    ({
      settings,
      stake: eur('5.00'),
      openExposure: eur('10.00'),
      todaysLoss: eur('0.00'),
      betsToday: 1,
      confidence: 75,
      expectedValue: '0.4000',
      recommendationCreatedAt: '2026-11-29T17:50:00Z',
      now: NOW,
      bookmaker: 'DemoBook Alpha',
      competition: 'Demo Premier League',
      market: 'PLAYER_SHOTS_ON_TARGET',
      ...over,
    }) as RiskInput;
  const cases: Case[] = [];
  const risk = (name: string, over: Record<string, unknown> = {}, patch: unknown = null) => {
    const input = ok(over, patch ? withSettings(patch) : base());
    cases.push(make(`checkRisk ${name}`, 'checkRisk', input, () => checkRisk(input)));
  };
  risk('normal');
  risk('global stop first', { stake: eur('999.00') }, { money: { globalStop: true } });
  risk('currency mismatch stake', { stake: { amount: '5.00', currency: 'USD' } });
  risk('currency mismatch exposure', { openExposure: { amount: '1.00', currency: 'SEK' } });
  risk('currency mismatch loss', { todaysLoss: { amount: '1.00', currency: 'GBP' } });
  risk('invalid stake zero', { stake: eur('0.00') });
  risk('invalid stake negative', { stake: eur('-1.00') });
  risk('max stake over', { stake: eur('10.01') });
  risk('max stake exactly', { stake: eur('10.00'), openExposure: eur('0.00') });
  risk('max exposure over', { openExposure: eur('46.00') });
  risk('max exposure exactly', { openExposure: eur('45.00') });
  risk('daily loss over', { todaysLoss: eur('21.00') });
  risk('daily loss exactly', { todaysLoss: eur('20.00') });
  risk('max bets', { betsToday: 5 });
  risk('bets 4 ok', { betsToday: 4 });
  risk('low confidence', { confidence: 59 });
  risk('confidence 60 ok', { confidence: 60 });
  risk('low value', { expectedValue: '0.0499' });
  risk('value exact ok', { expectedValue: '0.0500' });
  risk('negative value', { expectedValue: '-0.12345' });
  risk('too old', { recommendationCreatedAt: '2026-11-29T17:29:00Z' });
  risk('age exactly 30 ok', { recommendationCreatedAt: '2026-11-29T17:30:00Z' });
  risk('future created ok', { recommendationCreatedAt: '2026-11-29T18:05:00Z' });
  risk('bad timestamp', { recommendationCreatedAt: 'garbage' });
  risk('bookmaker not allowed', {}, { picks: { bookmakers: ['DemoBook Beta'] } });
  risk('bookmaker allowed', {}, { picks: { bookmakers: ['DemoBook Alpha'] } });
  risk('competition not allowed', {}, { picks: { competitions: ['Demo Cup'] } });
  risk('market not allowed', {}, { picks: { markets: ['ANYTIME_GOALSCORER'] } });
  risk('no markets allowed', {}, { picks: { markets: [] } });
  risk('first failure wins: stake and confidence', { stake: eur('11.00'), confidence: 1 });
  risk('first failure wins: exposure and loss', { openExposure: eur('49.00'), todaysLoss: eur('24.00') });
  risk('first failure wins: bets and value', { betsToday: 9, expectedValue: '0.0000' });
  risk('custom limits', { stake: eur('40.00'), openExposure: eur('60.00') }, { money: { limits: { maxStakePerBet: '50.00', maxOpenExposure: '100.00', maxDailyLoss: '80.00' } } });
  risk('message rounding', { stake: eur('10.005') }, null);
  risk('ev message rounding', { expectedValue: '0.04449' });
  emit('risk', cases);
}

// ---------------------------------------------------------------------------
// revalidate
// ---------------------------------------------------------------------------
{
  const rec = demoRecommendation();
  const mk = (over: Partial<RevalidateInput> = {}): RevalidateInput => ({
    recommendation: rec,
    currentQuote: demoQuote(),
    currentMarket: { ...rec.market },
    settings: base(),
    now: NOW,
    seenOdds: '5.00',
    ...over,
  });
  const cases: Case[] = [];
  const rv = (name: string, over: Partial<RevalidateInput> = {}) => {
    const input = mk(over);
    cases.push(make(`revalidate ${name}`, 'revalidate', input, () => revalidate(input)));
  };
  rv('unchanged');
  rv('small drop 3%', { currentQuote: demoQuote({ odds: '4.85' }) });
  rv('drop beyond tolerance', { currentQuote: demoQuote({ odds: '4.80' }) });
  rv('odds up', { currentQuote: demoQuote({ odds: '5.50' }) });
  rv('odds up tiny', { currentQuote: demoQuote({ odds: '5.01' }) });
  rv('odds dip within', { currentQuote: demoQuote({ odds: '4.90' }) });
  rv('suspended', { currentQuote: demoQuote({ marketStatus: 'SUSPENDED' }) });
  rv('closed', { currentQuote: demoQuote({ marketStatus: 'CLOSED' }) });
  rv('expired by time', { now: '2026-11-29T18:20:00Z' });
  rv('just before expiry', { now: '2026-11-29T18:19:59Z' });
  rv('expired by age setting', { recommendation: demoRecommendation({ expiresAtUtc: '2026-11-30T18:00:00Z' }), now: '2026-11-29T18:21:00Z' });
  rv('age exactly at setting ok', { recommendation: demoRecommendation({ expiresAtUtc: '2026-11-30T18:00:00Z' }), now: '2026-11-29T18:20:00Z' });
  rv('invalid now', { now: 'not a date' });
  rv('no price', { currentQuote: null });
  rv('market gone', { currentMarket: null });
  rv('line changed', { currentMarket: { ...rec.market, line: '1.5' } });
  rv('line 0.50 same', { currentMarket: { ...rec.market, line: '0.50' } });
  rv('line removed', { currentMarket: { ...rec.market, line: null } });
  rv('selection changed', { currentMarket: { ...rec.market, selection: 'UNDER' } });
  rv('settlement changed', { currentMarket: { ...rec.market, settlementRules: 'Extra time included.' } });
  rv('settlement whitespace only', { currentMarket: { ...rec.market, settlementRules: `  ${rec.market.settlementRules}  ` } });
  rv('player changed', { currentPlayerId: 'pl-demo-2' });
  rv('player same explicit', { currentPlayerId: 'pl-demo-1' });
  rv('bookmaker changed', { currentQuote: demoQuote({ bookmaker: 'DemoBook Beta' }) });
  rv('market type changed', { currentMarket: { ...rec.market, type: 'PLAYER_SHOTS' as MarketType } });
  rv('seen 5.20 now 5.00', { seenOdds: '5.20' });
  rv('seen 4.00 now 5.00', { seenOdds: '4.00' });
  rv('seen bad', { seenOdds: '1.00' });
  rv('custom tolerance 10%', { settings: withSettings({ picks: { maxOddsMovement: '0.10' } }), currentQuote: demoQuote({ odds: '4.60' }) });
  rv('custom tolerance 0', { settings: withSettings({ picks: { maxOddsMovement: '0' } }), currentQuote: demoQuote({ odds: '4.99' }) });
  rv('order: price missing beats market gone', { currentQuote: null, currentMarket: null });
  rv('order: bookmaker beats line', { currentQuote: demoQuote({ bookmaker: 'DemoBook Beta' }), currentMarket: { ...rec.market, line: '2.5' } });
  emit('revalidate', cases);
}

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------
{
  const cases: Case[] = [];
  cases.push(make('defaultSettings', 'defaultSettings', null, () => defaultSettings()));
  cases.push(make('defaultStrategyToggles', 'defaultStrategyToggles', null, () => defaultStrategyToggles()));
  cases.push(make('SAFE_LIMIT_WARNINGS paths', 'safeLimitWarningRules', null, () => SAFE_LIMIT_WARNINGS.map((w) => ({ path: w.path, rule: w.rule }))));
  const patches: [string, unknown][] = [
    ['empty patch', {}],
    ['change currency', { money: { currency: 'USD' } }],
    ['nested stake', { money: { stake: { fixedAmount: '8.00' } } }],
    ['limits', { money: { limits: { maxStakePerBet: '60.00', maxBetsPerDay: 25 } } }],
    ['markets replaced', { picks: { markets: ['PLAYER_SHOTS'] } }],
    ['strategies merged', { picks: { strategies: { 'market-lag': true } } }],
    ['alerts email', { alerts: { channels: { email: { enabled: true, address: 'demo@example.test' } } } }],
    ['appearance', { appearance: { background: 'CITY', backgroundDim: 55, textScale: 115 } }],
    ['bad dim', { appearance: { backgroundDim: 99 } }],
    ['bad decimal', { money: { limits: { maxStakePerBet: 'ten' } } }],
    ['bad mode', { money: { mode: 'REAL' } }],
    ['bad text scale', { appearance: { textScale: 120 } }],
    ['bad email', { alerts: { channels: { email: { address: 'nope' } } } }],
    ['inApp false', { alerts: { inApp: false } }],
    ['unknown key stripped', { money: { sneaky: true }, extra: 1 }],
    ['proto key ignored', JSON.parse('{"__proto__":{"polluted":true},"money":{"globalStop":true}}')],
    ['global stop on', { money: { globalStop: true } }],
    ['null replaces nullable', { alerts: { channels: { telegram: { chatId: null } } } }],
    ['non object patch', 'hello'],
    ['array patch', [1, 2]],
    ['min confidence 0', { picks: { minConfidence: 0 } }],
    ['max age 1441', { picks: { maxRecommendationAgeMinutes: 1441 } }],
  ];
  for (const [name, patch] of patches) {
    const input = { current: base(), patch };
    cases.push(make(`mergeSettings ${name}`, 'mergeSettings', input, () => mergeSettings(input.current, patch)));
  }
  const dirty = withSettings({ money: { globalStop: true, currency: 'SEK', stake: { fixedAmount: '9.00' }, limits: { maxStakePerBet: '12.00' } }, picks: { minConfidence: 80 }, appearance: { glass: 'OFF' }, alerts: { minConfidenceToNotify: 90 } });
  for (const section of ['money', 'picks', 'alerts', 'appearance'] as const) {
    cases.push(make(`resetSection ${section} dirty`, 'resetSection', { current: dirty, section }, () => resetSection(dirty, section)));
    cases.push(make(`resetSection ${section} default`, 'resetSection', { current: base(), section }, () => resetSection(base(), section)));
  }
  // settingsWarnings: first-time (no current) and transitions
  const riskies: [string, unknown][] = [
    ['live mode', { money: { mode: 'LIVE' } }],
    ['stake 51', { money: { limits: { maxStakePerBet: '51.00' } } }],
    ['stake exactly 50', { money: { limits: { maxStakePerBet: '50.00' } } }],
    ['exposure 251', { money: { limits: { maxOpenExposure: '251.00' } } }],
    ['loss 101', { money: { limits: { maxDailyLoss: '101.00' } } }],
    ['bets 21', { money: { limits: { maxBetsPerDay: 21 } } }],
    ['percent 6', { money: { stake: { method: 'PERCENT_OF_BANKROLL', percentOfBankroll: '6' } } }],
    ['percent 6 but fixed method', { money: { stake: { percentOfBankroll: '6' } } }],
    ['kelly 0.75', { money: { stake: { method: 'FRACTIONAL_KELLY', kellyFraction: '0.75' } } }],
    ['stop off', { money: { globalStop: false } }],
    ['confidence 39', { picks: { minConfidence: 39 } }],
    ['ev 0.01', { picks: { minExpectedValue: '0.01' } }],
    ['movement 0.11', { picks: { maxOddsMovement: '0.11' } }],
    ['many at once', { money: { mode: 'LIVE', limits: { maxStakePerBet: '99.00', maxDailyLoss: '500.00' } }, picks: { minConfidence: 10 } }],
  ];
  for (const [name, patch] of riskies) {
    const next = withSettings(patch);
    cases.push(make(`settingsWarnings first ${name}`, 'settingsWarnings', { next, current: null }, () => settingsWarnings(next)));
    cases.push(make(`settingsWarnings from default ${name}`, 'settingsWarnings', { next, current: base() }, () => settingsWarnings(next, base())));
    cases.push(make(`settingsWarnings unchanged ${name}`, 'settingsWarnings', { next, current: next }, () => settingsWarnings(next, next)));
  }
  const stopOn = withSettings({ money: { globalStop: true } });
  cases.push(make('settingsWarnings stop switched off', 'settingsWarnings', { next: base(), current: stopOn }, () => settingsWarnings(base(), stopOn)));
  cases.push(make('settingsWarnings default first', 'settingsWarnings', { next: base(), current: null }, () => settingsWarnings(base())));
  emit('settings', cases);
}

// ---------------------------------------------------------------------------
// state machine
// ---------------------------------------------------------------------------
{
  const states = BetIntentStateSchema.options as BetIntentState[];
  const cases: Case[] = [];
  cases.push(make('table', 'transitionTable', null, () => BET_INTENT_TRANSITIONS));
  for (const from of states) {
    cases.push(make(`isTerminal ${from}`, 'isTerminal', from, () => isTerminal(from)));
    cases.push(make(`blocksResubmission ${from}`, 'blocksResubmission', from, () => blocksResubmission(from)));
    for (const to of states) {
      cases.push(make(`canTransition ${from} -> ${to}`, 'canTransition', [from, to], () => canTransition(from, to)));
      const intent = demoIntent({ state: from, history: [{ from: null, to: from, atUtc: NOW, reason: null }] });
      const later = '2026-11-29T18:05:00Z';
      cases.push(make(`transition ${from} -> ${to}`, 'transition', { intent, to, reason: `because ${to}`, now: later }, () => transition(intent, to, `because ${to}`, later)));
    }
  }
  cases.push(make('transition null reason', 'transition', { intent: demoIntent(), to: 'AWAITING_USER', reason: null, now: '2026-11-29T18:01:00Z' }, () => transition(demoIntent(), 'AWAITING_USER', null, '2026-11-29T18:01:00Z')));
  cases.push(make('initialHistoryEntry', 'initialHistoryEntry', NOW, () => initialHistoryEntry(NOW)));
  emit('state_machine', cases);
}

// ---------------------------------------------------------------------------
// opportunity
// ---------------------------------------------------------------------------
{
  const strongInputs: ConfidenceInputs = {
    lineupStatus: 'CONFIRMED',
    roleCertainty: 'CONFIRMED',
    oddsAvailable: true,
    oddsAgeMinutes: 1,
    lineupAgeMinutes: 10,
    statsAgeMinutes: 600,
    statsCompleteness: 1,
    minutesCertainty: 0.9,
    sampleSize: 40,
    modelBrier: 0.18,
    baselineBrier: 0.2,
    marketMovement: 0.01,
    modelSpread: 0.02,
    sensitivity: 0.1,
  };
  const strong = computeConfidence(strongInputs);
  const weak = computeConfidence({ ...strongInputs, lineupStatus: 'EXPECTED', roleCertainty: 'UNCERTAIN', minutesCertainty: 0.4, modelBrier: null, sampleSize: 6, statsCompleteness: 0.3, marketMovement: 0.08, sensitivity: 0.4 });
  const gated = computeConfidence({ ...strongInputs, oddsAvailable: false, sampleSize: 1 });
  const est = (probability: string, over: Record<string, unknown> = {}) => ({ market: 'PLAYER_SHOTS_ON_TARGET' as MarketType, line: '0.5', selection: 'OVER', probability, ...over });
  const cases: Case[] = [];
  const op = (name: string, over: Partial<OpportunityInput> = {}) => {
    const input: OpportunityInput = { estimate: est('0.28'), quote: demoQuote(), comparableQuotes: [], confidence: strong, settings: base(), ...over };
    cases.push(make(`evaluateOpportunity ${name}`, 'evaluateOpportunity', input, () => evaluateOpportunity(input)));
  };
  op('recommend basic');
  op('recommend with complete market', { completeMarketOdds: { odds: ['5.00', '1.18'], selectionIndex: 0 } });
  op('recommend margin higher than ours', { estimate: est('0.17'), completeMarketOdds: { odds: ['3.00', '1.50'], selectionIndex: 0 }, settings: withSettings({ picks: { minExpectedValue: '-0.5' } }) });
  op('complete market bad index', { completeMarketOdds: { odds: ['5.00', '1.18'], selectionIndex: 5 } });
  op('complete market negative index', { completeMarketOdds: { odds: ['5.00', '1.18'], selectionIndex: -1 } });
  op('complete market one price', { completeMarketOdds: { odds: ['5.00'], selectionIndex: 0 } });
  op('complete market null', { completeMarketOdds: null });
  op('better price elsewhere', { comparableQuotes: [demoQuote({ bookmaker: 'DemoBook Beta', odds: '5.40' }), demoQuote({ bookmaker: 'DemoBook Gamma', odds: '5.20' })] });
  op('better price suspended ignored', { comparableQuotes: [demoQuote({ bookmaker: 'DemoBook Beta', odds: '9.00', marketStatus: 'SUSPENDED' })] });
  op('worse price elsewhere', { comparableQuotes: [demoQuote({ bookmaker: 'DemoBook Beta', odds: '4.50' })] });
  op('equal price elsewhere', { comparableQuotes: [demoQuote({ bookmaker: 'DemoBook Beta', odds: '5.00' })] });
  op('non demo quote', { quote: demoQuote({ dataSource: 'LIVE' }) });
  op('low ev', { estimate: est('0.21') });
  op('negative ev', { estimate: est('0.10') });
  op('low confidence', { confidence: weak, estimate: est('0.40') });
  op('low ev and low confidence', { confidence: weak, estimate: est('0.2') });
  op('weak but allowed', { confidence: weak, estimate: est('0.40'), settings: withSettings({ picks: { minConfidence: 1 } }) });
  op('insufficient data', { confidence: gated });
  op('suspended', { quote: demoQuote({ marketStatus: 'SUSPENDED' }) });
  op('closed', { quote: demoQuote({ marketStatus: 'CLOSED' }) });
  op('market switched off', { settings: withSettings({ picks: { markets: ['ANYTIME_GOALSCORER'] } }) });
  op('bad probability', { estimate: est('1.5') });
  op('probability text', { estimate: est('abc') });
  op('goalscorer yes', { estimate: est('0.30', { market: 'ANYTIME_GOALSCORER', line: null, selection: 'YES' }) });
  op('ev tie rounding', { estimate: est('0.2100'), quote: demoQuote({ odds: '5.00' }), settings: withSettings({ picks: { minExpectedValue: '0.05' } }) });
  op('ev exactly at minimum', { estimate: est('0.2100'), settings: withSettings({ picks: { minExpectedValue: '0.0500' } }) });
  op('probability 1', { estimate: est('1'), quote: demoQuote({ odds: '1.50' }) });
  op('probability 0.001', { estimate: est('0.001'), quote: demoQuote({ odds: '1000' }), settings: withSettings({ picks: { minExpectedValue: '-1' } }) });
  emit('opportunity', cases);
}

// ---------------------------------------------------------------------------
// metrics
// ---------------------------------------------------------------------------
{
  const cases: Case[] = [];
  const sets: [string, string[], (0 | 1 | boolean)[]][] = [
    ['coin flips', ['0.5', '0.5', '0.5', '0.5'], [1, 0, 1, 0]],
    ['perfect', ['1', '0', '1'], [1, 0, 1]],
    ['worst', ['0', '1'], [1, 0]],
    ['mixed', ['0.9', '0.8', '0.3', '0.2', '0.65', '0.4'], [1, 1, 0, 0, 1, 1]],
    ['booleans', ['0.7', '0.2', '0.55'], [true, false, true]],
    ['single', ['0.28'], [0]],
    ['tiny prob', ['0.000001', '0.999999'], [1, 0]],
    ['many', ['0.12', '0.34', '0.56', '0.78', '0.91', '0.05', '0.45', '0.5', '0.25', '0.75'], [0, 0, 1, 1, 1, 0, 1, 0, 0, 1]],
    ['ties 4dp', ['0.12345', '0.5', '0.99995'], [0, 1, 1]],
    ['length mismatch', ['0.5', '0.5'], [1]],
    ['empty', [], []],
    ['bad probability', ['1.5'], [1]],
    ['text probability', ['x'], [1]],
  ];
  for (const [name, p, o] of sets) {
    cases.push(make(`brierScore ${name}`, 'brierScore', [p, o], () => brierScore(p, o)));
    cases.push(make(`logLoss ${name}`, 'logLoss', [p, o], () => logLoss(p, o)));
  }
  const calSets: [string, string[], (0 | 1 | boolean)[], number | undefined][] = [
    ['default bins', ['0.05', '0.15', '0.95', '1', '0', '0.55', '0.5', '0.99'], [0, 0, 1, 1, 0, 1, 0, 1], undefined],
    ['5 bins', ['0.1', '0.3', '0.5', '0.7', '0.9', '0.2', '0.8'], [0, 0, 1, 1, 1, 0, 1], 5],
    ['1 bin', ['0.1', '0.9'], [0, 1], 1],
    ['3 bins thirds', ['0.3333', '0.3334', '0.6666', '0.6667', '1'], [1, 0, 1, 0, 1], 3],
    ['empty', [], [], 4],
    ['zero bins', ['0.5'], [1], 0],
    ['fractional bins', ['0.5'], [1], 2.5],
    ['mismatch', ['0.5'], [1, 0], 4],
    ['bad prob', ['2'], [1], 4],
    ['boolean outcomes', ['0.25', '0.75'], [false, true], 2],
  ];
  for (const [name, p, o, bins] of calSets) {
    cases.push(make(`calibrationBuckets ${name}`, 'calibrationBuckets', { predictions: p, outcomes: o, bins: bins ?? null }, () => calibrationBuckets(p, o, bins)));
  }
  for (const [profit, invested] of [['10', '100'], ['-25.5', '100'], ['0', '50'], ['5', '0'], ['5', '-1'], ['1', '3'], ['0.005', '1'], ['abc', '5'], ['100', '33.33']] as const) {
    cases.push(make(`roi ${profit}/${invested}`, 'roi', [profit, invested], () => roi(profit, invested)));
  }
  const yields: [string, { stake: string; payout: string }[]][] = [
    ['mixed', [{ stake: '5.00', payout: '25.00' }, { stake: '5.00', payout: '0.00' }, { stake: '5.00', payout: '0.00' }]],
    ['all lost', [{ stake: '10', payout: '0' }]],
    ['empty', []],
    ['zero stake', [{ stake: '0', payout: '0' }]],
    ['void', [{ stake: '5', payout: '5' }, { stake: '3', payout: '3' }]],
    ['decimals', [{ stake: '3.33', payout: '6.16' }, { stake: '7.77', payout: '0' }]],
    ['bad stake', [{ stake: 'x', payout: '1' }]],
  ];
  for (const [name, bets] of yields) cases.push(make(`yield ${name}`, 'yield', bets, () => betYield(bets)));
  for (const [a, b] of [['2.10', '2.00'], ['1.90', '2.00'], ['2.00', '2.00'], ['5.5', '4.8'], ['1.5', '1.01'], ['1.00', '2'], ['3', '0.9'], ['2.345', '2.1']] as const) {
    cases.push(make(`closingLineValue ${a}/${b}`, 'closingLineValue', [a, b], () => closingLineValue(a, b)));
  }
  for (const [w, n, z] of [[7, 20, undefined], [0, 10, undefined], [10, 10, undefined], [0, 0, undefined], [1, 1, undefined], [50, 100, undefined], [3, 5, '2.576'], [5, 3, undefined], [-1, 3, undefined], [2.5, 5, undefined], [30, 1000, undefined], [1, 200, '1.645']] as const) {
    cases.push(make(`wilsonInterval ${w}/${n} z=${z ?? 'default'}`, 'wilsonInterval', { wins: w, n, z: z ?? null }, () => wilsonInterval(w, n, z)));
  }
  emit('metrics', cases);
}

// ---------------------------------------------------------------------------
// strategies
// ---------------------------------------------------------------------------
{
  const cases: Case[] = [];
  const base0 = demoStrategyInput();
  const def = { appearances: 60, minutes: 5200, shots: 52, shotsOnTarget: 18, goals: 6, assists: 2 };
  const att = { appearances: 4, minutes: 270, shots: 7, shotsOnTarget: 3, goals: 1, assists: 0 };
  const dta = (name: string, over: Record<string, unknown> = {}) => {
    const input = demoStrategyInput(over as never);
    cases.push(make(`defenderToAttacker ${name}`, 'evaluateDefenderToAttacker', input, () => evaluateDefenderToAttacker(input)));
    cases.push(make(`triggers ${name}`, 'defenderToAttackerTriggers', input, () => defenderToAttackerTriggers(input)));
  };
  dta('baseline signal');
  dta('confirmed lineup, inferred role', { matchRole: { ...base0.matchRole, certainty: 'INFERRED' } });
  dta('expected lineup', { lineupStatus: 'EXPECTED', matchRole: { ...base0.matchRole, certainty: 'INFERRED' } });
  dta('expected lineup certain role', { lineupStatus: 'EXPECTED' });
  dta('no attacking history', { history: { DEFENSIVE: def } });
  dta('heavy attacking history', { history: { DEFENSIVE: def, ATTACKING: { appearances: 40, minutes: 3200, shots: 110, shotsOnTarget: 45, goals: 18, assists: 9 } } });
  dta('zero shots history', { history: { DEFENSIVE: { ...def, shots: 0, shotsOnTarget: 0, goals: 0 }, ATTACKING: { ...att, shots: 0, shotsOnTarget: 0, goals: 0 } } });
  dta('midfield history included', { history: { DEFENSIVE: def, MIDFIELD: { appearances: 10, minutes: 700, shots: 14, shotsOnTarget: 5, goals: 1, assists: 2 }, ATTACKING: att } });
  dta('CM role abstains', { matchRole: { ...base0.matchRole, position: 'CM' } });
  dta('CB role abstains', { matchRole: { ...base0.matchRole, position: 'CB' } });
  dta('natural striker abstains', { player: { ...base0.player, usualPosition: 'ST' } });
  dta('midfielder usual abstains', { player: { ...base0.player, usualPosition: 'CM' } });
  for (const pos of ['AM', 'SS', 'CF', 'ST', 'LW', 'RW'] as Position[]) dta(`role ${pos}`, { matchRole: { ...base0.matchRole, position: pos } });
  for (const usual of ['CB', 'LB', 'RB', 'LWB', 'RWB'] as Position[]) dta(`usual ${usual}`, { player: { ...base0.player, usualPosition: usual }, matchRole: { ...base0.matchRole, position: 'RW' } });
  dta('stale lineup', { now: '2026-11-29T20:00:00Z' });
  dta('stale stats', { timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: '2026-11-01T00:00:00Z' } });
  dta('missing stats', { timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: null } });
  dta('missing lineup timestamp uses role time', { timestamps: { lineupAtUtc: null, statsAtUtc: '2026-11-28T06:00:00Z' } });
  dta('minutes uncertain', { expectedMinutes: { minutes: 80, certainty: 0.3 } });
  dta('minutes too few', { expectedMinutes: { minutes: 20, certainty: 0.9 } });
  dta('minutes certainty exactly 0.5', { expectedMinutes: { minutes: 80, certainty: 0.5 } });
  dta('minutes exactly 30', { expectedMinutes: { minutes: 30, certainty: 0.9 } });
  dta('minutes 90', { expectedMinutes: { minutes: 90, certainty: 1 } });
  dta('uncertain role expected lineup', { lineupStatus: 'EXPECTED', matchRole: { ...base0.matchRole, certainty: 'UNCERTAIN' } });
  dta('uncertain role confirmed lineup', { lineupStatus: 'CONFIRMED', matchRole: { ...base0.matchRole, certainty: 'UNCERTAIN' } });
  dta('unknown lineup', { lineupStatus: 'UNKNOWN', matchRole: { ...base0.matchRole, certainty: 'INFERRED' } });
  dta('short history', { history: { DEFENSIVE: { appearances: 3, minutes: 270, shots: 2, shotsOnTarget: 1, goals: 0, assists: 0 } } });
  dta('history exactly 450', { history: { DEFENSIVE: { ...def, minutes: 450 } } });
  dta('future lineup (leakage)', { timestamps: { lineupAtUtc: '2026-11-29T18:30:00Z', statsAtUtc: '2026-11-28T06:00:00Z' } });
  dta('future stats (leakage)', { timestamps: { lineupAtUtc: '2026-11-29T17:45:00Z', statsAtUtc: '2026-11-30T06:00:00Z' } });
  dta('several abstain reasons', { now: '2026-12-20T20:00:00Z', lineupStatus: 'UNKNOWN', expectedMinutes: { minutes: 10, certainty: 0.1 }, history: {} });
  dta('strong attack context', { team: { name: 'Northbridge FC', attackIndex: 1.3 }, opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: 1.4 } });
  dta('context clamped high', { team: { name: 'Northbridge FC', attackIndex: 2 }, opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: 2 } });
  dta('context clamped low', { team: { name: 'Northbridge FC', attackIndex: 0.5 }, opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: 0.5 } });
  dta('context unknown', { team: { name: 'Northbridge FC', attackIndex: null }, opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: null } });
  dta('context 0.85 x 1.1', { team: { name: 'Northbridge FC', attackIndex: 0.85 }, opponent: { name: 'Eastvale Rovers', defenceWeaknessIndex: 1.1 } });
  dta('fractional minutes', { expectedMinutes: { minutes: 72.5, certainty: 0.75 } });
  // poisson
  for (const [l, k] of [['0', 0], ['0', 1], ['1', 0], ['1', 1], ['1', 2], ['2.5', 3], ['0.3', 1], ['5', 5], ['0.0001', 1], ['10', 8], ['3.7', 0], ['2', -1]] as [string, number][]) {
    cases.push(make(`poissonPmf ${l},${k}`, 'poissonPmf', [l, k], () => poissonPmf(l, k).toFixed(30)));
    cases.push(make(`poissonAtLeast ${l},${k}`, 'poissonAtLeast', [l, k], () => poissonAtLeast(l, k).toFixed(30)));
  }
  cases.push(make('poissonPmf negative rate', 'poissonPmf', ['-1', 2], () => poissonPmf('-1', 2).toFixed(30)));
  cases.push(make('poissonPmf bad rate', 'poissonPmf', ['x', 2], () => poissonPmf('x', 2).toFixed(30)));
  for (const line of ['0.5', '1.5', '2.5', '3.5', '0', '1', '4.0', 'abc']) {
    cases.push(make(`overLineThreshold ${line}`, 'overLineThreshold', line, () => overLineThreshold(line)));
  }
  // positions and registry
  const positions: Position[] = ['GK', 'CB', 'LB', 'RB', 'LWB', 'RWB', 'DM', 'CM', 'AM', 'LM', 'RM', 'LW', 'RW', 'SS', 'CF', 'ST'];
  for (const p of positions) {
    cases.push(make(`positionGroupOf ${p}`, 'positionGroupOf', p, () => positionGroupOf(p)));
    cases.push(make(`roleGroupOf ${p}`, 'roleGroupOf', p, () => roleGroupOf(p)));
  }
  cases.push(make('registry', 'registry', null, () => STRATEGY_REGISTRY));
  cases.push(make('defaultStrategyToggles', 'defaultStrategyToggles', null, () => defaultStrategyToggles()));
  emit('strategies', cases);
}

console.log(`Wrote ${Object.keys(files).length} fixture files to ${outDir}`);
