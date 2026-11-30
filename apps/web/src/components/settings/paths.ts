/**
 * Small helpers to read and write one leaf of the Settings object by its
 * dotted path, e.g. "money.limits.maxStakePerBet". Keys may contain hyphens
 * (strategy keys such as "picks.strategies.defender-to-attacker").
 */
import type { Settings } from '../../api/types';

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Value at a dotted path, or undefined when any step is missing. */
export function getAt(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!isPlainObject(cur) || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** True when the path exists (the value may be null or false). */
export function hasPath(obj: unknown, path: string): boolean {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, key)) return false;
    cur = cur[key];
  }
  return true;
}

/** Nested patch object for one path: patchFor("a.b", 1) -> { a: { b: 1 } }. */
export function patchFor(path: string, value: unknown): Record<string, unknown> {
  return patchForMany([[path, value]]);
}

/** One patch object for several paths. Arrays and scalars are replaced whole. */
export function patchForMany(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [path, value] of entries) {
    const keys = path.split('.');
    if (keys.some((k) => FORBIDDEN.has(k))) continue;
    let cur = root;
    keys.forEach((key, i) => {
      if (i === keys.length - 1) {
        cur[key] = value;
        return;
      }
      const next = cur[key];
      if (!isPlainObject(next)) cur[key] = {};
      cur = cur[key] as Record<string, unknown>;
    });
  }
  return root;
}

/** A copy of settings with one leaf changed. Never mutates the input. */
export function setAt(settings: Settings, path: string, value: unknown): Settings {
  const keys = path.split('.');
  if (keys.some((k) => FORBIDDEN.has(k))) return settings;
  const clone = structuredClone(settings) as unknown as Record<string, unknown>;
  let cur = clone;
  keys.forEach((key, i) => {
    if (i === keys.length - 1) {
      cur[key] = value;
      return;
    }
    const next = cur[key];
    cur[key] = isPlainObject(next) ? next : {};
    cur = cur[key] as Record<string, unknown>;
  });
  return clone as unknown as Settings;
}

/** Order-insensitive equality for leaf values (arrays of strings, scalars). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const sa = [...a].map(String).sort();
    const sb = [...b].map(String).sort();
    return sa.every((v, i) => v === sb[i]);
  }
  return a === b;
}
