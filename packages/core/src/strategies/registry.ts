/**
 * Registry of all strategy skills from the project brief (section 4).
 * Only IMPLEMENTED skills have code that runs. DESIGNED skills are specified
 * in docs/STRATEGY_SKILLS.md and will be built in later stages.
 */
import { defenderToAttacker } from './defenderToAttacker.js';
import type { StrategySkill, StrategySkillMeta } from './types.js';

export const STRATEGY_REGISTRY: readonly StrategySkillMeta[] = Object.freeze([
  {
    key: 'position-mismatch',
    name: 'Position mismatch',
    plainDescription: 'A player is picked to play somewhere different from his usual position, which can change what he does on the pitch.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'ANYTIME_GOALSCORER', 'PLAYER_ASSIST', 'PLAYER_PASSES', 'PLAYER_TACKLES'],
  },
  {
    key: defenderToAttacker.key,
    name: defenderToAttacker.name,
    plainDescription: defenderToAttacker.plainDescription,
    status: 'IMPLEMENTED',
    version: defenderToAttacker.version,
    relevantMarkets: defenderToAttacker.relevantMarkets,
  },
  {
    key: 'advanced-full-back',
    name: 'Advanced full-back',
    plainDescription: 'A full-back is told to push much further forward than usual, so he may cross, shoot or assist more.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_ASSIST', 'PLAYER_SHOTS', 'PLAYER_PASSES'],
  },
  {
    key: 'formation-change',
    name: 'Formation change',
    plainDescription: 'The team changes its shape (for example from four defenders to three), which changes the jobs of several players.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_PASSES', 'PLAYER_TACKLES', 'PLAYER_ASSIST'],
  },
  {
    key: 'penalty-responsibility',
    name: 'Penalty responsibility',
    plainDescription: 'Someone new is likely to take the penalties, which makes him more likely to score.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['ANYTIME_GOALSCORER', 'PLAYER_SHOTS_ON_TARGET'],
  },
  {
    key: 'set-piece-responsibility',
    name: 'Set-piece responsibility',
    plainDescription: 'Someone new takes the corners and free kicks, so he may get more assists and shots.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_ASSIST', 'PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET'],
  },
  {
    key: 'expected-minutes-mismatch',
    name: 'Expected-minutes mismatch',
    plainDescription: 'The player will probably play a lot more (or less) than the bookmaker seems to think.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'PLAYER_PASSES', 'PLAYER_TACKLES', 'ANYTIME_GOALSCORER'],
  },
  {
    key: 'substitution-tactical-change',
    name: 'Substitution or tactical change',
    plainDescription: 'During a match, a substitution or tactic switch changes a player\'s job. Needs fast live data, so it comes later.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'ANYTIME_GOALSCORER'],
  },
  {
    key: 'opponent-weakness',
    name: 'Opponent weakness',
    plainDescription: 'The other team is weak exactly where this player is strong, for example a slow full-back against a fast winger.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'ANYTIME_GOALSCORER', 'PLAYER_ASSIST', 'PLAYER_TACKLES'],
  },
  {
    key: 'market-lag',
    name: 'Market lag',
    plainDescription: 'Important news (like the official lineup) is out, but the bookmaker has not changed the price yet.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['ANYTIME_GOALSCORER', 'PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'PLAYER_ASSIST', 'PLAYER_PASSES', 'PLAYER_TACKLES'],
  },
  {
    key: 'odds-comparison',
    name: 'Odds comparison',
    plainDescription: 'Finds which connected bookmaker pays the most for the exact same bet.',
    status: 'DESIGNED',
    version: '0.1.0',
    relevantMarkets: ['ANYTIME_GOALSCORER', 'PLAYER_SHOTS', 'PLAYER_SHOTS_ON_TARGET', 'PLAYER_ASSIST', 'PLAYER_PASSES', 'PLAYER_TACKLES'],
  },
]);

/** Runnable skills, keyed by skill key. */
export const IMPLEMENTED_SKILLS: Readonly<Record<string, StrategySkill>> = Object.freeze({
  [defenderToAttacker.key]: defenderToAttacker,
});

export function getStrategySkill(key: string): StrategySkill | undefined {
  return IMPLEMENTED_SKILLS[key];
}

export function getStrategyMeta(key: string): StrategySkillMeta | undefined {
  return STRATEGY_REGISTRY.find((s) => s.key === key);
}

/** Default on/off switch per skill for Settings: implemented skills on, designed ones off. */
export function defaultStrategyToggles(): Record<string, boolean> {
  return Object.fromEntries(STRATEGY_REGISTRY.map((s) => [s.key, s.status === 'IMPLEMENTED']));
}
