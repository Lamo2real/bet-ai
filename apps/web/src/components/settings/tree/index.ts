/**
 * The Settings FIELD, described as data.
 *
 *   Field  ->  4 Orchards (categories, each with a number, fruit and colour)
 *          ->  Trees     (topics, one screen each: /settings/:orchardId/:treeId)
 *          ->  Branches  (groups inside a topic, one glass section each)
 *          ->  Leaves    (one setting each, bound to a path in core Settings)
 *          ->  Fruit     (a live, plain sentence saying what the value means)
 *
 * Everything the Settings screens show comes from these files: one per orchard, plus the types and
 * the formatting helpers. Danger rules come from core SAFE_LIMIT_WARNINGS (see dangerFor in
 * editor.tsx) plus each leaf's `extraDanger`.
 */
import { getMeta } from '../../../api/meta';
import type { BookmakerAccount } from '../../../api/types';
import { alertsOrchard } from './alerts';
import { appearanceOrchard } from './appearance';
import { moneyOrchard } from './money';
import { buildPicksOrchard } from './picks';
import type { Branch, Leaf, Orchard, SettingText, Tree } from './types';

export type * from './types';
export { ORCHARD_TITLE, SETTINGS_PATH_SEPARATOR, fractionToPercentText, fractionToSlider, settingsPath, sliderToFraction, timeZoneCity } from './format';
export { backgroundName } from './appearance';
export { DEVIG_METHOD_LABEL } from './picks';

const fieldCache = new WeakMap<object, readonly Orchard[]>();

/**
 * The four orchards. The Strategies topic is built from the registry that GET /v1/meta sent, so
 * this needs the app constants to be loaded (the Settings page waits for them).
 */
export function getSettingsField(): readonly Orchard[] {
  const meta = getMeta();
  let field = fieldCache.get(meta);
  if (!field) {
    field = [moneyOrchard, buildPicksOrchard(meta.strategies), alertsOrchard, appearanceOrchard];
    fieldCache.set(meta, field);
  }
  return field;
}

export interface LeafLocation {
  orchard: Orchard;
  tree: Tree;
  branch: Branch;
  leaf: Leaf;
}

export function allLeaves(): LeafLocation[] {
  const out: LeafLocation[] = [];
  for (const orchard of getSettingsField())
    for (const tree of orchard.trees)
      for (const branch of tree.branches) for (const l of branch.leaves) out.push({ orchard, tree, branch, leaf: l });
  return out;
}

export function findOrchard(id: string | undefined): Orchard | undefined {
  return getSettingsField().find((o) => o.id === id);
}

export function findTree(orchardId: string | undefined, treeId: string | undefined): Tree | undefined {
  return findOrchard(orchardId)?.trees.find((t) => t.id === treeId);
}

export function findLeaf(id: string): LeafLocation | undefined {
  return allLeaves().find((l) => l.leaf.id === id);
}

/** True only when a real (not demo) bookmaker is connected and can place bets. */
export function isLiveUnlocked(accounts: BookmakerAccount[]): boolean {
  return accounts.some(
    (a) =>
      a.dataSource === 'LIVE' &&
      a.connection === 'CONNECTED' &&
      a.capabilities.some((c) => c.capability === 'BET_PLACEMENT' && c.status === 'SUPPORTED'),
  );
}

export function treeHref(orchardId: string, treeId?: string): string {
  return treeId ? `/settings/${orchardId}/${treeId}` : `/settings/${orchardId}`;
}

export interface SearchHit extends Omit<LeafLocation, 'leaf'> {
  leaf: SettingText;
  score: number;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Every leaf, plus the settings kept on this device. */
function searchable(): Omit<SearchHit, 'score'>[] {
  const onDevice = getSettingsField().flatMap((orchard) =>
    orchard.trees.flatMap((tree) =>
      tree.branches.flatMap((branch) => (branch.deviceSetting ? [{ orchard, tree, branch, leaf: branch.deviceSetting }] : [])),
    ),
  );
  return [...allLeaves(), ...onDevice];
}

/**
 * Find leaves by name, description or synonyms. Every word of the query must
 * appear somewhere; title and synonym hits rank first.
 */
export function searchLeaves(query: string, limit = 8): SearchHit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const words = q.split(' ');
  const hits: SearchHit[] = [];
  for (const loc of searchable()) {
    const title = norm(loc.leaf.title);
    const syn = norm((loc.leaf.synonyms ?? []).join(' | '));
    const desc = norm(`${loc.leaf.description} ${loc.leaf.help ?? ''}`);
    const where = norm(`${loc.tree.title} ${loc.branch.title} ${loc.orchard.title}`);
    const hay = `${title} ${syn} ${desc} ${where}`;
    if (!words.every((w) => hay.includes(w))) continue;
    let score = 0;
    if (title.includes(q)) score += 10;
    if (syn.includes(q)) score += 8;
    if (title.startsWith(q)) score += 3;
    for (const w of words) {
      if (title.includes(w)) score += 3;
      if (syn.includes(w)) score += 2;
      if (where.includes(w)) score += 1;
      if (desc.includes(w)) score += 1;
    }
    hits.push({ ...loc, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
