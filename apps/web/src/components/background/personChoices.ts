/**
 * The small background choices kept in localStorage: own colours, "use my setting as it is" and the
 * closed picture notice. One per person (keys "<base>:<person id>"), like the picture, so a shared
 * browser never shows or changes another person's choice. Signed out means the defaults; nothing is
 * removed at sign-out. customBackground.ts says who the person is (setPictureOwner).
 */
import { useSyncExternalStore } from 'react';

export const COLOR_BG_KEY = 'bet-ai:bg-colors';
export const DIM_OVERRIDE_KEY = 'bet-ai:bg-dim-override';
export const NOTICE_DISMISSED_KEY = 'bet-ai:custom-picture-notice-dismissed';
const CHANGED_EVENT = 'bet-ai:background-choices-changed';

let owner: string | null = null;
/** Choices that could not be written (storage blocked): they last until the page closes. */
const unsaved = new Map<string, string | null>();

const personal = (base: string, id: string) => `${base}:${id}`;

/**
 * A choice saved before choices had owners goes to the first person who signs in. The claim is written
 * first, so nobody else can get it, and the old value is removed only once the copy is made.
 */
function adoptUnowned(id: string) {
  for (const base of [COLOR_BG_KEY, DIM_OVERRIDE_KEY, NOTICE_DISMISSED_KEY]) {
    try {
      const value = localStorage.getItem(base);
      if (value === null) continue;
      const claimKey = `${base}:handed-over`;
      const claim = localStorage.getItem(claimKey) ?? id;
      localStorage.setItem(claimKey, claim);
      if (claim !== id || localStorage.getItem(personal(base, id)) !== null) continue;
      localStorage.setItem(personal(base, id), value);
      localStorage.removeItem(base);
    } catch {
      /* storage trouble: the old value stays where it is, and the same person tries again later */
    }
  }
}

export function setChoiceOwner(id: string | null): void {
  owner = id;
  if (id) adoptUnowned(id);
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** This person's saved choice, or null (nothing saved, or signed out). */
export function readChoice(base: string): string | null {
  if (!owner) return null;
  const key = personal(base, owner);
  if (unsaved.has(key)) return unsaved.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves (or with null, removes) this person's choice. False when we do not know who the person is. */
export function writeChoice(base: string, value: string | null): boolean {
  if (!owner) return false;
  const key = personal(base, owner);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
  return true;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** readChoice that updates when the choice or the person changes, here or in another tab. */
export function useChoice(base: string): string | null {
  return useSyncExternalStore(subscribe, () => readChoice(base));
}
