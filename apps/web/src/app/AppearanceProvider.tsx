import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import type { Settings } from '../api/types';
import { useMe, useSettings } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { setPictureOwner } from '../components/background/customBackground';
import { Background } from '../components/background/Background';
import { GlassModeContext } from '../components/glass/GlassModeContext';
import { isChromium, resolveGlassMode, type GlassMode } from '../components/glass/support';
import { DEFAULT_TIME_ZONE } from '../lib/format';
import { useMediaQuery } from './useMediaQuery';

export type Appearance = Settings['appearance'];

/** Safe defaults used before settings load or when the API is unreachable. */
export const DEFAULT_APPEARANCE: Appearance = {
  background: 'STRIPES',
  backgroundDim: 30,
  glass: 'FULL',
  timeZone: DEFAULT_TIME_ZONE,
  textScale: 100,
  motion: 'SYSTEM',
  oddsFormat: 'DECIMAL',
};

/** Re-exported for older imports; Background sets html[data-backdrop] from what is really shown. */
export { backdropBusyness } from '../components/background/busyness';

/** The cached look, one per person, so a shared browser never shows one person's look to another. */
const STORAGE_KEY = 'bet-ai:appearance';
/** Who is signed in on this tab. Lives as long as the sign-in itself, so a reload knows whose look to show. */
const OWNER_KEY = 'bet-ai:appearance-owner';

function readCachedAppearance(owner: string | null): Appearance | null {
  if (!owner) return null;
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY}:${owner}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return { ...DEFAULT_APPEARANCE, ...parsed };
  } catch {
    return null;
  }
}

function writeCachedAppearance(owner: string, a: Appearance) {
  try {
    localStorage.setItem(`${STORAGE_KEY}:${owner}`, JSON.stringify(a));
  } catch {
    /* storage blocked: fine, the API is the source of truth */
  }
}

function readRememberedOwner(): string | null {
  try {
    return sessionStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

/**
 * The stable id of the person whose look and picture may be shown, or null (signed out, or not known
 * yet). Without sign-in (local development) there is one person, "dev".
 */
function usePersonId(): string | null {
  const { mode, status } = useAuth();
  const me = useMe();
  const signedIn = mode === 'cognito' && status === 'signedIn';
  // A reload keeps the tab signed in but does not know who yet; "unreachable" keeps the note for Try again.
  const restoring = mode === 'cognito' && status === 'restoring';
  const known = signedIn ? (me.data?.id ?? null) : null;

  useEffect(() => {
    if (mode !== 'cognito') return;
    try {
      if (known) sessionStorage.setItem(OWNER_KEY, known);
      else if (status === 'signedOut' || status === 'exchanging' || status === 'error') sessionStorage.removeItem(OWNER_KEY);
    } catch {
      /* storage blocked: a reload shows the default look until the server answers */
    }
  }, [mode, status, known]);

  if (mode === 'dev') return 'dev';
  if (known) return known;
  return signedIn || restoring ? readRememberedOwner() : null;
}

interface AppearanceValue {
  appearance: Appearance;
  glassMode: GlassMode;
  timeZone: string;
  /** True once real settings arrived from the API. */
  loaded: boolean;
}

const AppearanceContext = createContext<AppearanceValue>({
  appearance: DEFAULT_APPEARANCE,
  glassMode: 'lite',
  timeZone: DEFAULT_TIME_ZONE,
  loaded: false,
});

export function useAppearance(): AppearanceValue {
  return useContext(AppearanceContext);
}

/**
 * Applies Look and feel settings instantly: html data attributes (text scale,
 * motion, glass) and the full-screen background. Settings changes made through
 * useUpdateSettings are optimistic, so the change shows before the server answers.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const settings = useSettings();
  const reducedTransparency = useMediaQuery('(prefers-reduced-transparency: reduce)');
  const { mode, status } = useAuth();
  const person = usePersonId();
  const cached = useMemo(() => readCachedAppearance(person), [person]);
  // Settings still held from before a sign-out belong to the person who left: not shown.
  const signedIn = mode === 'dev' || status === 'signedIn';
  const server = signedIn ? settings.data?.appearance : undefined;
  const appearance: Appearance = server ?? cached ?? DEFAULT_APPEARANCE;
  const svgBackdrop = useMemo(() => isChromium(), []);
  const glassMode = resolveGlassMode(appearance.glass, { reducedTransparency, svgBackdrop });

  useEffect(() => {
    if (server && person) writeCachedAppearance(person, server);
  }, [server, person]);

  useLayoutEffect(() => setPictureOwner(person), [person]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.textScale = String(appearance.textScale);
    root.dataset.motion = appearance.motion.toLowerCase();
    root.dataset.glass = glassMode;
    root.dataset.background = appearance.background.toLowerCase();
  }, [appearance.textScale, appearance.motion, appearance.background, glassMode]);

  const value = useMemo<AppearanceValue>(
    () => ({ appearance, glassMode, timeZone: appearance.timeZone || DEFAULT_TIME_ZONE, loaded: signedIn && Boolean(settings.data) }),
    [appearance, glassMode, signedIn, settings.data],
  );

  return (
    <AppearanceContext.Provider value={value}>
      <GlassModeContext.Provider value={glassMode}>
        <Background preset={appearance.background} dim={appearance.backgroundDim} />
        {children}
      </GlassModeContext.Provider>
    </AppearanceContext.Provider>
  );
}
