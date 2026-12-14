import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import type { Settings } from '../api/types';
import { useSettings } from '../api/hooks';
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

/**
 * How busy the backdrop is behind bare text. Only the calm default (STRIPES) lets text sit straight on
 * it; every other preset, a chosen colour (it may be light) and every custom picture is busy, which
 * turns on the full-width .plate-band under that text (design system 4.4).
 */
export function backdropBusyness(background: Appearance['background']): 'calm' | 'busy' {
  return background === 'STRIPES' ? 'calm' : 'busy';
}

const STORAGE_KEY = 'bet-ai:appearance';

function readCachedAppearance(): Appearance | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Appearance>;
    return { ...DEFAULT_APPEARANCE, ...parsed };
  } catch {
    return null;
  }
}

function writeCachedAppearance(a: Appearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
  } catch {
    /* storage blocked: fine, the API is the source of truth */
  }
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
 * Applies Look & Feel settings instantly: html data attributes (text scale,
 * motion, glass) and the full-screen background. Settings changes made through
 * useUpdateSettings are optimistic, so the change shows before the server answers.
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const settings = useSettings();
  const reducedTransparency = useMediaQuery('(prefers-reduced-transparency: reduce)');
  const cached = useMemo(readCachedAppearance, []);
  const appearance: Appearance = settings.data?.appearance ?? cached ?? DEFAULT_APPEARANCE;
  const svgBackdrop = useMemo(() => isChromium(), []);
  const glassMode = resolveGlassMode(appearance.glass, { reducedTransparency, svgBackdrop });

  useEffect(() => {
    if (settings.data?.appearance) writeCachedAppearance(settings.data.appearance);
  }, [settings.data?.appearance]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.textScale = String(appearance.textScale);
    root.dataset.motion = appearance.motion.toLowerCase();
    root.dataset.glass = glassMode;
    root.dataset.background = appearance.background.toLowerCase();
    root.dataset.backdrop = backdropBusyness(appearance.background);
  }, [appearance.textScale, appearance.motion, appearance.background, glassMode]);

  const value = useMemo<AppearanceValue>(
    () => ({ appearance, glassMode, timeZone: appearance.timeZone || DEFAULT_TIME_ZONE, loaded: Boolean(settings.data) }),
    [appearance, glassMode, settings.data],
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
