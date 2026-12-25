/**
 * What the command palette can offer, as plain data. Pure: no React, no I/O.
 *
 * Three kinds only, all of them read-only navigation or a look-and-feel preference:
 * - page: go to one of the main pages (the same list as the navigation).
 * - setting: open one setting in Settings (the Settings search index). It only opens the page;
 *   the value is changed there, with the same checks and confirmations as always.
 * - preference: set Motion or Glass effect, two appearance settings that never touch money.
 *
 * The palette never offers ACCEPT BET, DON'T BET, a stake change, the stop switch itself (not even as a
 * setting to open, which would focus it) or anything else that places, skips or changes a bet. For
 * "stop", "stop betting" or "emergency" it offers one navigation-only result that opens the Emergency
 * stop page without focusing the switch. PREFERENCE_PATHS is the whole list of values it may write.
 */
import type { LucideIcon } from 'lucide-react';
import { Layers, OctagonX, Waves } from 'lucide-react';
import { getMeta } from '../../api/meta';
import type { Settings } from '../../api/types';
import { ORCHARD_TITLE, SETTINGS_PATH_SEPARATOR, findLeaf, searchLeaves, treeHref, type OrchardId } from '../../components/settings/tree';
import { isPhoneAppOpen } from '../../pages/getapp/phoneApp';
import { GET_APP_ITEM, PALETTE_PAGES, STOP_LEAF_PATH, isActive, type NavItem } from '../nav';

/** The only settings the palette may change. Both are appearance settings. */
export const PREFERENCE_PATHS = ['appearance.motion', 'appearance.glass'] as const;
export type PreferencePath = (typeof PREFERENCE_PATHS)[number];

export interface PageItem {
  kind: 'page';
  id: string;
  label: string;
  description: string;
  to: string;
  icon: LucideIcon;
  /** The page on screen now. */
  current: boolean;
}

export interface SettingItem {
  kind: 'setting';
  id: string;
  label: string;
  description: string;
  /** Settings tree page with a #leaf- hash, so the setting is highlighted when it opens. */
  to: string;
  /** "Money and safety > Limits" */
  where: string;
  orchard: OrchardId;
}

export interface PreferenceItem {
  kind: 'preference';
  id: string;
  label: string;
  description: string;
  path: PreferencePath;
  value: string;
  /** Leaf title for the toast ("Motion"). */
  settingTitle: string;
  /** Option word for the toast ("Reduced"). */
  valueLabel: string;
  icon: LucideIcon;
  /** True when settings are not loaded, so nothing can be saved. */
  disabled: boolean;
}

export type PaletteItem = PageItem | SettingItem | PreferenceItem;

export interface PaletteGroup {
  id: 'pages' | 'settings' | 'preferences';
  label: string;
  items: PaletteItem[];
}

/** Everyday words people may type for a page, on top of its label and description. */
const PAGE_WORDS: Record<string, string> = {
  home: 'overview start today dashboard money',
  picks: 'suggestions recommendations tips ideas inbox',
  live: 'matches games now lineups watching',
  bets: 'history tickets placed accepted',
  accounts: 'bookmakers balance wallet practice money',
  performance: 'results stats statistics edge how good evidence',
  settings: 'preferences options limits rules look',
  health: 'status working feeds logs system',
  help: 'glossary words questions faq explain',
  'get-app': 'download install desktop computer mac macos windows linux dmg exe iphone ipad android phone home screen dock',
};

export function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pageScore(item: NavItem, q: string, words: string[]): number {
  const label = norm(`${item.label} ${item.short}`);
  const hay = `${label} ${norm(item.description)} ${PAGE_WORDS[item.key] ?? ''}`;
  if (!words.every((w) => hay.includes(w))) return 0;
  let score = 1;
  if (label.startsWith(q)) score += 10;
  else if (label.includes(q)) score += 6;
  for (const w of words) if (label.includes(w)) score += 2;
  return score;
}

function pageItems(query: string, pathname: string): PageItem[] {
  const q = norm(query);
  const words = q ? q.split(' ') : [];
  // Running from the phone's own icon: there is nothing left to get.
  const pages = isPhoneAppOpen() ? PALETTE_PAGES.filter((p) => p.key !== GET_APP_ITEM.key) : PALETTE_PAGES;
  const scored = pages.map((item, i) => ({
    item,
    i,
    score: q ? pageScore(item, q, words) : 1,
  }));
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ item }) => ({
      kind: 'page',
      id: `page-${item.key}`,
      label: item.label,
      description: item.description,
      to: item.to,
      icon: item.icon,
      current: isActive(item, pathname),
    }));
}

/** Words that ask for the emergency stop. A query must start one of them (or be one). */
const STOP_KEYWORDS = ['stop', 'emergency', 'kill', 'panic', 'halt', 'freeze'];
const STOP_HAY = `${STOP_KEYWORDS.join(' ')} betting bets bet switch pause all`;

/**
 * "stop", "stop betting", "emergency": a pointer to where the emergency stop is. Navigation only: it
 * opens the Emergency stop page (no #leaf- hash), so the switch is not focused and nothing changes.
 */
export function stopItems(query: string, pathname: string): PageItem[] {
  const q = norm(query);
  if (!q) return [];
  const words = q.split(' ');
  if (!words.every((w) => STOP_HAY.includes(w))) return [];
  const asks = words.some((w) => w.length >= 2 && STOP_KEYWORDS.some((k) => k.startsWith(w) || w.startsWith(k)));
  if (!asks) return [];
  return [
    {
      kind: 'page',
      id: 'page-emergency-stop',
      label: `Emergency stop (Settings, ${ORCHARD_TITLE.money})`,
      description: 'Opens the page with the emergency stop switch. Nothing changes until you use the switch there.',
      to: STOP_LEAF_PATH,
      icon: OctagonX,
      current: pathname === STOP_LEAF_PATH,
    },
  ];
}

/**
 * Settings the palette never lists, even as a shortcut that only opens the page: the stop switch
 * (control type 'stop'). Opening it puts focus on the switch, one Enter away from changing it.
 */
function offered(leaf: { control?: { type: string } }): boolean {
  return leaf.control?.type !== 'stop';
}

function settingItems(query: string, limit: number): SettingItem[] {
  // Ask for one more than needed, so dropping a left-out setting still fills the list.
  const hits = searchLeaves(query, limit + 1).filter((hit) => offered(hit.leaf)).slice(0, limit);
  return hits.map((hit) => ({
    kind: 'setting',
    id: `setting-${hit.leaf.id}`,
    label: hit.leaf.title,
    description: hit.leaf.description,
    to: `${treeHref(hit.orchard.id, hit.tree.id)}#leaf-${encodeURIComponent(hit.leaf.id)}`,
    where: [hit.orchard.title, hit.tree.title].join(SETTINGS_PATH_SEPARATOR),
    orchard: hit.orchard.id,
  }));
}

const PREFERENCE_LEAVES: ReadonlyArray<{
  leafId: string;
  path: PreferencePath;
  icon: LucideIcon;
}> = [
  { leafId: 'appearance-motion', path: 'appearance.motion', icon: Waves },
  { leafId: 'appearance-glass', path: 'appearance.glass', icon: Layers },
];

function currentValue(settings: Settings | undefined, path: PreferencePath): string | undefined {
  if (!settings) return undefined;
  return path === 'appearance.motion' ? settings.appearance.motion : settings.appearance.glass;
}

/**
 * One item per choice that is not the current one ("Motion: reduced" while motion follows the
 * device). The labels and words come from the Settings tree, so the two never disagree.
 */
function preferenceItems(query: string, settings: Settings | undefined): PreferenceItem[] {
  const q = norm(query);
  const words = q ? q.split(' ') : [];
  const out: PreferenceItem[] = [];
  for (const def of PREFERENCE_LEAVES) {
    const loc = findLeaf(def.leafId);
    if (!loc || loc.leaf.control.type !== 'segmented') continue;
    const { leaf } = loc;
    const now = currentValue(settings, def.path);
    const nowLabel = loc.leaf.control.options.find((o) => o.value === now)?.label;
    for (const opt of loc.leaf.control.options) {
      if (typeof opt.value !== 'string' || opt.value === now) continue;
      const label = `${leaf.title}: ${opt.label.toLowerCase()}`;
      const hay = norm(`${label} ${(leaf.synonyms ?? []).join(' ')} preference look appearance`);
      if (words.length && !words.every((w) => hay.includes(w))) continue;
      out.push({
        kind: 'preference',
        id: `pref-${leaf.id}-${opt.value.toLowerCase()}`,
        label,
        description: nowLabel ? `Now: ${nowLabel.toLowerCase()}.` : 'Settings are not loaded, so this cannot be changed now.',
        path: def.path,
        value: opt.value,
        settingTitle: leaf.title,
        valueLabel: opt.label,
        icon: def.icon,
        disabled: !settings,
      });
    }
  }
  return out;
}

/** The Settings index is built from GET /v1/meta. Until it has loaded (or when it failed) only pages are offered. */
function settingsIndexReady(): boolean {
  try {
    getMeta();
    return true;
  } catch {
    return false;
  }
}

export interface PaletteContext {
  pathname: string;
  /** Loaded settings, or undefined while loading or offline (preferences are then disabled). */
  settings: Settings | undefined;
}

/**
 * Groups for a query. Empty query: every page, then the look-and-feel choices. Two or more letters
 * also search the settings (up to 6, the same ranking as the Settings search box). Quick choices come
 * before the settings, so "motion reduced" puts "Motion: reduced" first.
 */
export function buildPaletteGroups(query: string, ctx: PaletteContext): PaletteGroup[] {
  const ready = settingsIndexReady();
  const groups: PaletteGroup[] = [
    { id: 'pages', label: 'Pages', items: [...pageItems(query, ctx.pathname), ...stopItems(query, ctx.pathname)] },
    { id: 'preferences', label: ORCHARD_TITLE.appearance, items: ready ? preferenceItems(query, ctx.settings) : [] },
    { id: 'settings', label: 'Settings', items: ready ? settingItems(query, 6) : [] },
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** Every item in display order, for the arrow keys. */
export function flatItems(groups: PaletteGroup[]): PaletteItem[] {
  return groups.flatMap((g) => g.items);
}

/** Next active index for an arrow key, wrapping at both ends. -1 when there is nothing to pick. */
export function stepIndex(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}
