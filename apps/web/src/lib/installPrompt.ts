import { useSyncExternalStore } from 'react';

/**
 * Chrome and Edge fire `beforeinstallprompt` once, early, when bet-ai can be installed as an app.
 * main.tsx starts listening before the first screen, so the Get the app page can offer the browser's
 * own Install button later. Safari and Firefox never fire it: the page shows written steps there.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function captureInstallPrompt(win: Window = window): void {
  win.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  win.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    notify();
  });
}

export type InstallState = 'available' | 'installed' | 'unavailable';

function snapshot(): InstallState {
  if (installed) return 'installed';
  return deferred ? 'available' : 'unavailable';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the browser's install dialog. Resolves true when the person chose Install. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  // The event can be used once.
  deferred = null;
  notify();
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'accepted') {
    installed = true;
    notify();
  }
  return outcome === 'accepted';
}

export function useInstallPrompt(): InstallState {
  return useSyncExternalStore(subscribe, snapshot, () => 'unavailable');
}

/** For tests only. */
export function __resetInstallPrompt(): void {
  deferred = null;
  installed = false;
  notify();
}
