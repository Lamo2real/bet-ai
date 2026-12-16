/**
 * Links from a BLOCKED code to the setting behind it. It lives next to the settings tree (not in
 * labels.ts) because it reads the tree, and the tree reads labels.ts.
 */
import { isMetaLoaded } from '../../api/meta';
import { findOrchard, findTree, treeHref, type OrchardId } from './settingsTree';

export interface SettingLink {
  /** Path shown to the user, built from the settings tree: "Settings > Money & Safety > Limits". */
  label: string;
  /** The topic page, with a #leaf- hash so the setting is highlighted when it opens. */
  to: string;
}

export interface SettingPlace {
  orchard: OrchardId;
  tree: string;
  leaf: string;
}

/**
 * The setting leaf behind each BLOCKED code (core risk and revalidation codes). Market codes (paused,
 * closed) and PROVIDER_DAILY_LOSS_CAP are not settings, so they have none. LOW_VALUE_FOR_STRATEGY has
 * none either: the bar is the strategy's own built-in minimum, which no setting changes.
 */
export const BLOCK_CODE_SETTING: Readonly<Record<string, SettingPlace>> = {
  GLOBAL_STOP: { orchard: 'money', tree: 'stop', leaf: 'money-globalStop' },
  INVALID_STAKE: { orchard: 'money', tree: 'stake', leaf: 'money-stake-method' },
  CURRENCY_MISMATCH: { orchard: 'money', tree: 'mode', leaf: 'money-currency' },
  MAX_STAKE: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxStakePerBet' },
  MAX_STAKE_BANKROLL: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxStakePercentOfBankroll' },
  MAX_EXPOSURE: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxOpenExposure' },
  DAILY_LOSS: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxDailyLoss' },
  MAX_BETS_PER_DAY: { orchard: 'money', tree: 'limits', leaf: 'money-limits-maxBetsPerDay' },
  LOW_CONFIDENCE: { orchard: 'picks', tree: 'quality', leaf: 'picks-minConfidence' },
  LOW_VALUE: { orchard: 'picks', tree: 'quality', leaf: 'picks-minExpectedValue' },
  LOW_VALUE_FOR_ODDS: { orchard: 'picks', tree: 'quality', leaf: 'picks-oddsBands-shortUpTo' },
  ODDS_TOO_LONG: { orchard: 'picks', tree: 'quality', leaf: 'picks-maxOdds' },
  SMALL_EDGE_OVER_FAIR: { orchard: 'picks', tree: 'quality', leaf: 'picks-minEdgeOverFair' },
  TOO_OLD: { orchard: 'picks', tree: 'prices', leaf: 'picks-maxRecommendationAgeMinutes' },
  BOOKMAKER_NOT_ALLOWED: { orchard: 'picks', tree: 'bookmakers', leaf: 'picks-bookmakers' },
  COMPETITION_NOT_ALLOWED: { orchard: 'picks', tree: 'competitions', leaf: 'picks-competitions' },
  MARKET_NOT_ALLOWED: { orchard: 'picks', tree: 'markets', leaf: 'picks-markets' },
};

/** Orchard and tree titles, or null while the app constants (which the settings tree needs) still load. */
function treeTitles(place: SettingPlace): { orchard: string; tree: string } | null {
  if (!isMetaLoaded()) return null;
  const orchard = findOrchard(place.orchard);
  const tree = findTree(place.orchard, place.tree);
  return orchard && tree ? { orchard: orchard.title, tree: tree.title } : null;
}

/** The setting that caused a BLOCKED code, as a link into the settings tree, or null when no setting did. */
export function settingForBlockCode(code: string): SettingLink | null {
  const place = BLOCK_CODE_SETTING[code];
  if (!place) return null;
  const titles = treeTitles(place);
  return {
    label: titles ? `Settings > ${titles.orchard} > ${titles.tree}` : 'Settings',
    to: `${treeHref(place.orchard, place.tree)}#leaf-${encodeURIComponent(place.leaf)}`,
  };
}
