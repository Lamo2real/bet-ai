/**
 * Strategy skill: defender-to-attacker, v1.0.0.
 *
 * Plain idea: a player who usually defends is picked to play in attack. The
 * bookmaker may still price him like a defender (few shots, rarely scores).
 * We estimate his chances in the new role and let the value check decide.
 *
 * A role change alone is never enough for a bet. This skill only produces
 * probability estimates; `evaluateOpportunity` compares them with the price.
 *
 * Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md):
 *   rate90  = w * playerAttackingRate90 + (1 - w) * positionalPrior * DEFENDER_ADJUSTMENT
 *   w       = attackingMinutes / (attackingMinutes + PRIOR_STRENGTH_MINUTES)
 *   lambda  = rate90 * expectedMinutes / 90 * contextMultiplier
 *   P(X >= k) from a Poisson distribution with mean lambda.
 *   Goals: lambdaGoals = lambdaShots * conversion, where conversion blends the
 *   player's own goals per shot with a positional prior.
 *
 * The priors are illustrative starting values, NOT fitted on licensed data yet.
 * They must be re-fitted and validated (Stage 4) before LIVE use.
 */
import { D, type Dec, dec, fmt4, maxDec, minDec } from '../decimal.js';
import type { Evidence, Position } from '../schemas.js';
import { overLineThreshold, poissonAtLeast } from './poisson.js';
import { ATTACKING_POSITIONS, POSITION_NAMES, positionGroupOf } from './positions.js';
import type { MarketEstimate, RoleHistory, StrategyFeature, StrategyInput, StrategyResult, StrategySkill } from './types.js';

export const DEFENDER_TO_ATTACKER_KEY = 'defender-to-attacker';
export const DEFENDER_TO_ATTACKER_VERSION = '1.0.0';

export const DTA_THRESHOLDS = Object.freeze({
  /** Lineup or role information older than this is stale. */
  maxLineupAgeMinutes: 120,
  /** Statistics older than this are stale. */
  maxStatsAgeDays: 14,
  /** Below this minutes certainty (0 to 1) we abstain. */
  minMinutesCertainty: 0.5,
  /** Below this many expected minutes we abstain. */
  minExpectedMinutes: 30,
  /** Total career minutes in the history (all roles) needed to trust anything. */
  minHistoryMinutes: 450,
  /** Attacking-role minutes at which player history and prior get equal weight. */
  priorStrengthMinutes: 900,
  /** Shots at which the player's own conversion and the prior get equal weight. */
  conversionPriorStrengthShots: 30,
  /** Converted defenders are assumed less sharp than natural attackers: volume priors times 0.75. */
  defenderVolumeAdjustment: 0.75,
  /** And finishing (goals per shot) prior times 0.85. */
  defenderConversionAdjustment: 0.85,
  /** Limits for the team and opponent context multiplier. */
  contextMin: 0.6,
  contextMax: 1.6,
});

/** Per-90 positional priors for attacking roles (illustrative, to be re-fitted). */
export const ATTACKING_ROLE_PRIORS: Readonly<
  Record<'AM' | 'SS' | 'CF' | 'ST' | 'LW' | 'RW', { shots: number; shotsOnTarget: number; assists: number; conversion: number }>
> = Object.freeze({
  ST: { shots: 2.6, shotsOnTarget: 0.95, assists: 0.1, conversion: 0.13 },
  CF: { shots: 2.5, shotsOnTarget: 0.9, assists: 0.11, conversion: 0.13 },
  SS: { shots: 2.1, shotsOnTarget: 0.75, assists: 0.15, conversion: 0.12 },
  LW: { shots: 1.9, shotsOnTarget: 0.65, assists: 0.17, conversion: 0.1 },
  RW: { shots: 1.9, shotsOnTarget: 0.65, assists: 0.17, conversion: 0.1 },
  AM: { shots: 1.7, shotsOnTarget: 0.6, assists: 0.2, conversion: 0.09 },
});

const SHOT_LINES = ['0.5', '1.5', '2.5'] as const;
const SOT_LINES = ['0.5', '1.5'] as const;

type Rates = { shots: Dec; shotsOnTarget: Dec; assists: Dec; conversion: Dec };

const emptyHistory: RoleHistory = { appearances: 0, minutes: 0, shots: 0, shotsOnTarget: 0, goals: 0, assists: 0 };

function sumHistory(input: StrategyInput): RoleHistory {
  return Object.values(input.history).reduce<RoleHistory>(
    (acc, h) => ({
      appearances: acc.appearances + (h?.appearances ?? 0),
      minutes: acc.minutes + (h?.minutes ?? 0),
      shots: acc.shots + (h?.shots ?? 0),
      shotsOnTarget: acc.shotsOnTarget + (h?.shotsOnTarget ?? 0),
      goals: acc.goals + (h?.goals ?? 0),
      assists: acc.assists + (h?.assists ?? 0),
    }),
    { ...emptyHistory },
  );
}

const minutesBetween = (fromIso: string, toIso: string): number => (Date.parse(toIso) - Date.parse(fromIso)) / 60000;

/** True when the skill's trigger applies: usual position is a defender, match position is attacking. */
export function defenderToAttackerTriggers(input: StrategyInput): boolean {
  return positionGroupOf(input.player.usualPosition) === 'DEF' && ATTACKING_POSITIONS.includes(input.matchRole.position);
}

function abstainReasons(input: StrategyInput, total: RoleHistory): string[] {
  const t = DTA_THRESHOLDS;
  const reasons: string[] = [];
  // Leakage guard: nothing may be observed after the decision time.
  const nowMs = Date.parse(input.now);
  const observed = [input.timestamps.lineupAtUtc, input.timestamps.statsAtUtc, input.matchRole.observedAtUtc];
  if (observed.some((t) => t !== null && Date.parse(t) > nowMs)) {
    reasons.push('Some data is dated after the decision time. We never use information from the future.');
  }
  const lineupAt = input.timestamps.lineupAtUtc ?? input.matchRole.observedAtUtc;
  const lineupAge = minutesBetween(lineupAt, input.now);
  if (!Number.isFinite(lineupAge) || lineupAge > t.maxLineupAgeMinutes) {
    reasons.push(`The lineup information is too old (older than ${t.maxLineupAgeMinutes} minutes).`);
  }
  if (!input.timestamps.statsAtUtc) {
    reasons.push('We have no player statistics with a known date.');
  } else {
    const statsAge = minutesBetween(input.timestamps.statsAtUtc, input.now);
    if (!Number.isFinite(statsAge) || statsAge > t.maxStatsAgeDays * 24 * 60) {
      reasons.push(`The player statistics are too old (older than ${t.maxStatsAgeDays} days).`);
    }
  }
  if (input.lineupStatus === 'UNKNOWN') {
    reasons.push('There is no lineup yet, not even an expected one.');
  }
  if (input.matchRole.certainty === 'UNCERTAIN' && input.lineupStatus !== 'CONFIRMED') {
    reasons.push('We are unsure about his role and the lineup is not official yet.');
  }
  if (input.expectedMinutes.certainty < t.minMinutesCertainty) {
    reasons.push('We are too unsure how long he will play.');
  }
  if (input.expectedMinutes.minutes < t.minExpectedMinutes) {
    reasons.push(`He is expected to play fewer than ${t.minExpectedMinutes} minutes.`);
  }
  if (total.minutes < t.minHistoryMinutes) {
    reasons.push(`Not enough past playing time to judge him (${total.minutes} minutes, we need ${t.minHistoryMinutes}).`);
  }
  return reasons;
}

function blendedRates(input: StrategyInput, position: keyof typeof ATTACKING_ROLE_PRIORS, total: RoleHistory, scale = 1): { rates: Rates; weight: Dec } {
  const t = DTA_THRESHOLDS;
  const prior = ATTACKING_ROLE_PRIORS[position];
  const att = input.history.ATTACKING ?? emptyHistory;
  const m = dec(att.minutes);
  const weight = m.div(m.plus(t.priorStrengthMinutes));
  const per90 = (count: number): Dec => (m.gt(0) ? dec(count).div(m).mul(90) : new D(0));
  const blend = (hist: Dec, priorRate: number): Dec =>
    weight.mul(hist).plus(new D(1).minus(weight).mul(dec(priorRate).mul(t.defenderVolumeAdjustment).mul(scale)));

  const shots = blend(per90(att.shots), prior.shots);
  const shotsOnTarget = minDec(blend(per90(att.shotsOnTarget), prior.shotsOnTarget), shots);
  const assists = blend(per90(att.assists), prior.assists);

  const s = dec(total.shots);
  const cw = s.div(s.plus(t.conversionPriorStrengthShots));
  const ownConversion = s.gt(0) ? dec(total.goals).div(s) : new D(0);
  const conversion = cw.mul(ownConversion).plus(new D(1).minus(cw).mul(dec(prior.conversion).mul(t.defenderConversionAdjustment).mul(scale)));
  return { rates: { shots, shotsOnTarget, assists, conversion }, weight };
}

function contextMultiplier(input: StrategyInput): Dec {
  const t = DTA_THRESHOLDS;
  const raw = dec(input.team.attackIndex ?? 1).mul(dec(input.opponent.defenceWeaknessIndex ?? 1));
  return maxDec(dec(t.contextMin), minDec(dec(t.contextMax), raw));
}

function goalProbability(rates: Rates, minutes: number, ctx: Dec): Dec {
  const lambdaGoals = rates.shots.mul(minutes).div(90).mul(ctx).mul(rates.conversion);
  return poissonAtLeast(lambdaGoals, 1);
}

function buildEvidence(input: StrategyInput, total: RoleHistory, rates: Rates): Evidence[] {
  const p = input.player;
  const pos = input.matchRole.position;
  const role = input.matchRole;
  const evidence: Evidence[] = [];
  const statsAt = input.timestamps.statsAtUtc ?? input.now;
  const def = input.history.DEFENSIVE ?? emptyHistory;

  evidence.push({
    kind: 'STATISTIC',
    text: `${p.name} usually plays as a ${POSITION_NAMES[p.usualPosition]}. ${def.minutes} of his ${total.minutes} recorded minutes were in defence.`,
    source: 'player history',
    observedAtUtc: statsAt,
  });
  if (input.lineupStatus === 'CONFIRMED' && role.certainty === 'CONFIRMED') {
    evidence.push({
      kind: 'FACT',
      text: `The official lineup lists ${p.name} as ${POSITION_NAMES[pos]} (${pos}).`,
      source: role.source,
      observedAtUtc: role.observedAtUtc,
    });
  } else if (input.lineupStatus === 'CONFIRMED') {
    evidence.push({
      kind: 'FACT',
      text: `${p.name} is in the official starting lineup.`,
      source: role.source,
      observedAtUtc: role.observedAtUtc,
    });
    evidence.push({
      kind: 'INFERENCE',
      text: `From the shape of the lineup we think he will play as ${POSITION_NAMES[pos]} (${pos}). The lineup does not say this directly.`,
      source: role.source,
      observedAtUtc: role.observedAtUtc,
    });
  } else {
    evidence.push({
      kind: 'INFERENCE',
      text: `The expected lineup (not official yet) suggests ${p.name} will play as ${POSITION_NAMES[pos]} (${pos}).`,
      source: role.source,
      observedAtUtc: role.observedAtUtc,
    });
  }
  evidence.push({
    kind: 'INFERENCE',
    text: `Playing as ${POSITION_NAMES[pos]} usually means more shots and chances near goal than playing in defence. This is our reading of the tactics, not a confirmed fact.`,
    source: `${DEFENDER_TO_ATTACKER_KEY} v${DEFENDER_TO_ATTACKER_VERSION}`,
    observedAtUtc: input.now,
  });
  evidence.push({
    kind: 'STATISTIC',
    text: `Our estimate for this role: about ${rates.shots.toDecimalPlaces(2).toString()} shots and ${rates.shotsOnTarget.toDecimalPlaces(2).toString()} shots on target per 90 minutes.`,
    source: `${DEFENDER_TO_ATTACKER_KEY} v${DEFENDER_TO_ATTACKER_VERSION}`,
    observedAtUtc: input.now,
  });
  return evidence;
}

export function evaluateDefenderToAttacker(input: StrategyInput): StrategyResult {
  if (!defenderToAttackerTriggers(input)) {
    return { kind: 'ABSTAIN', reasons: ['This player is not a defender playing in an attacking role.'] };
  }
  const total = sumHistory(input);
  const reasons = abstainReasons(input, total);
  if (reasons.length > 0) return { kind: 'ABSTAIN', reasons };

  const pos = input.matchRole.position as keyof typeof ATTACKING_ROLE_PRIORS;
  const { rates, weight } = blendedRates(input, pos, total);
  const ctx = contextMultiplier(input);
  const minutes = input.expectedMinutes.minutes;
  const exposure = dec(minutes).div(90).mul(ctx);
  const lambdaShots = rates.shots.mul(exposure);
  const lambdaSot = rates.shotsOnTarget.mul(exposure);
  const lambdaAssists = rates.assists.mul(exposure);
  const lambdaGoals = lambdaShots.mul(rates.conversion);

  const estimates: MarketEstimate[] = [
    ...SHOT_LINES.map((line) => ({
      market: 'PLAYER_SHOTS' as const,
      line,
      selection: 'OVER' as const,
      probability: fmt4(poissonAtLeast(lambdaShots, overLineThreshold(line))),
    })),
    ...SOT_LINES.map((line) => ({
      market: 'PLAYER_SHOTS_ON_TARGET' as const,
      line,
      selection: 'OVER' as const,
      probability: fmt4(poissonAtLeast(lambdaSot, overLineThreshold(line))),
    })),
    { market: 'ANYTIME_GOALSCORER', line: null, selection: 'YES', probability: fmt4(poissonAtLeast(lambdaGoals, 1)) },
    { market: 'PLAYER_ASSIST', line: null, selection: 'YES', probability: fmt4(poissonAtLeast(lambdaAssists, 1)) },
  ];

  // Sensitivity: nudge minutes by 15% and priors by 20% both ways, see how much P(goal) moves.
  const base = poissonAtLeast(lambdaGoals, 1);
  const low = goalProbability(blendedRates(input, pos, total, 0.8).rates, minutes * 0.85, ctx);
  const high = goalProbability(blendedRates(input, pos, total, 1.2).rates, Math.min(90, minutes * 1.15), ctx);
  const sensitivity = base.gt(0) ? high.minus(low).div(base.mul(2)) : new D(1);

  const features: StrategyFeature[] = [
    { key: 'role.usual_group', value: positionGroupOf(input.player.usualPosition) },
    { key: 'role.match_position', value: input.matchRole.position as Position },
    { key: 'role.position_change', value: true },
    { key: 'role.certainty', value: input.matchRole.certainty },
    { key: 'lineup.status', value: input.lineupStatus },
    { key: 'history.total_minutes', value: total.minutes },
    { key: 'history.total_appearances', value: total.appearances },
    { key: 'history.attacking_minutes', value: input.history.ATTACKING?.minutes ?? 0 },
    { key: 'model.history_weight', value: fmt4(weight) },
    { key: 'model.shots_per90', value: fmt4(rates.shots) },
    { key: 'model.shots_on_target_per90', value: fmt4(rates.shotsOnTarget) },
    { key: 'model.assists_per90', value: fmt4(rates.assists) },
    { key: 'model.conversion', value: fmt4(rates.conversion) },
    { key: 'minutes.expected', value: minutes },
    { key: 'minutes.certainty', value: input.expectedMinutes.certainty },
    { key: 'context.multiplier', value: fmt4(ctx) },
    { key: 'model.lambda_shots', value: fmt4(lambdaShots) },
    { key: 'model.lambda_goals', value: fmt4(lambdaGoals) },
    { key: 'model.assumption_sensitivity', value: fmt4(sensitivity) },
  ];

  return {
    kind: 'SIGNAL',
    signals: [
      {
        key: DEFENDER_TO_ATTACKER_KEY,
        headline: `${input.player.name}, usually a ${POSITION_NAMES[input.player.usualPosition]}, is set to play as ${POSITION_NAMES[input.matchRole.position]}.`,
      },
    ],
    evidence: buildEvidence(input, total, rates),
    features,
    estimates,
  };
}

export const defenderToAttacker: StrategySkill = {
  key: DEFENDER_TO_ATTACKER_KEY,
  version: DEFENDER_TO_ATTACKER_VERSION,
  name: 'Defender to attacker',
  description:
    'Detects a usual defender (CB, LB, RB, LWB, RWB) deployed in an attacking role (AM, SS, CF, ST, LW, RW) and estimates shots, shots on target, goal and assist probabilities with a Poisson baseline that blends attacking-role history with positional priors.',
  plainDescription:
    'A player who normally defends has been picked to play in attack. Bookmakers may still price him like a defender, so his odds to shoot or score could be too generous.',
  relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'ANYTIME_GOALSCORER', 'PLAYER_ASSIST'],
  evaluate: evaluateDefenderToAttacker,
};
