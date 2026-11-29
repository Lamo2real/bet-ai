/** Plain-language market labels and outcome rules for player markets. */
import type { MarketType, Selection } from '@bet-ai/core';

const NOUN: Record<MarketType, string> = {
  ANYTIME_GOALSCORER: 'goals',
  PLAYER_SHOTS: 'shots',
  PLAYER_SHOTS_ON_TARGET: 'shots on target',
  PLAYER_ASSIST: 'assists',
  PLAYER_PASSES: 'passes',
  PLAYER_TACKLES: 'tackles',
};

/** Normalise a numeric line from the database ("0.50" becomes "0.5"). */
export function normLine(line: string | null): string | null {
  if (line === null) return null;
  const n = Number(line);
  return Number.isFinite(n) ? String(n) : line;
}

export function marketLabel(type: MarketType, line: string | null, selection: Selection): string {
  const l = normLine(line);
  switch (type) {
    case 'ANYTIME_GOALSCORER':
      return selection === 'YES' ? 'Scores at any time' : 'Does not score';
    case 'PLAYER_ASSIST':
      return selection === 'YES' ? 'Gets at least 1 assist' : 'Gets no assist';
    default:
      if (selection === 'OVER') return `Over ${l} ${NOUN[type]}`;
      if (selection === 'UNDER') return `Under ${l} ${NOUN[type]}`;
      return `${selection} ${NOUN[type]}`;
  }
}

/** Fictional DEMO settlement rules. Real rules come from each bookmaker. */
export function demoSettlementRules(type: MarketType): string {
  const base = 'DEMO rules: the player must start the match. Only the 90 minutes plus stoppage time count, not extra time. If he does not play, the bet is void and the stake comes back.';
  if (type === 'ANYTIME_GOALSCORER') return `${base} Own goals do not count.`;
  if (type === 'PLAYER_SHOTS_ON_TARGET') return `${base} Shots blocked by a defender do not count as on target.`;
  return base;
}

export interface StatLine {
  minutes: number;
  shots: number;
  shotsOnTarget: number;
  goals: number;
  assists: number;
  passes: number | null;
  tackles: number | null;
}

/** Did the selection win, given the player's match statistics? VOID if he did not play. */
export function selectionResult(
  type: MarketType,
  line: string | null,
  selection: Selection,
  stats: StatLine | null,
): 'WON' | 'LOST' | 'VOID' {
  if (!stats || stats.minutes <= 0) return 'VOID';
  const count = ((): number | null => {
    switch (type) {
      case 'ANYTIME_GOALSCORER':
        return stats.goals;
      case 'PLAYER_ASSIST':
        return stats.assists;
      case 'PLAYER_SHOTS':
        return stats.shots;
      case 'PLAYER_SHOTS_ON_TARGET':
        return stats.shotsOnTarget;
      case 'PLAYER_PASSES':
        return stats.passes;
      case 'PLAYER_TACKLES':
        return stats.tackles;
    }
  })();
  if (count === null) return 'VOID';
  let happened: boolean;
  if (selection === 'YES' || selection === 'NO') {
    happened = count >= 1;
    return (selection === 'YES') === happened ? 'WON' : 'LOST';
  }
  const threshold = Number(line ?? '0');
  happened = count > threshold;
  return (selection === 'OVER') === happened ? 'WON' : 'LOST';
}
