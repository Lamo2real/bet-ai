/**
 * Refraction budget: at most REFRACT_BUDGET surfaces run the SVG refraction filter at once.
 * Every surface that wants to refract registers here; the first ones by priority (then by arrival)
 * get a slot, the rest render LITE until a slot frees. Lower priority number wins:
 * 0 settled overlays (sheets, dialogs), 1 chrome ("always"), 2 content ("in-view").
 */
export const REFRACT_BUDGET = 4;

interface Entry {
  id: number;
  priority: number;
}

let nextId = 1;
let entries: Entry[] = [];
let granted: ReadonlySet<number> = new Set();
const listeners = new Set<() => void>();

function recompute() {
  const sorted = [...entries].sort((a, b) => a.priority - b.priority || a.id - b.id);
  const next = new Set(sorted.slice(0, REFRACT_BUDGET).map((e) => e.id));
  const same = next.size === granted.size && [...next].every((id) => granted.has(id));
  if (same) return;
  granted = next;
  listeners.forEach((l) => l());
}

/** A new id for one surface (stable for its lifetime). */
export function newRefractId(): number {
  return nextId++;
}

/** Ask for a slot. Returns the release function. */
export function requestRefract(id: number, priority: number): () => void {
  entries = [...entries.filter((e) => e.id !== id), { id, priority }];
  recompute();
  return () => {
    entries = entries.filter((e) => e.id !== id);
    recompute();
  };
}

export function hasRefractSlot(id: number): boolean {
  return granted.has(id);
}

export function subscribeRefract(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** How many surfaces hold a slot now (for tests and the perf note). */
export function activeRefractCount(): number {
  return granted.size;
}

/** Test helper. */
export function resetRefractBudget(): void {
  entries = [];
  granted = new Set();
  listeners.forEach((l) => l());
}
