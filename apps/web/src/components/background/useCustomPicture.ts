import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { CUSTOM_BG_EVENT, loadCustomBackground, loadCustomStats, pictureOwner } from './customBackground';
import { colorAutoDim, useColorBackground } from './colorBackground';
import { autoDimFor, effectiveDim, isAutoAdjusted, type PictureStats } from './luminance';

export interface CustomPicture {
  /** False until the first look into storage is finished. */
  loaded: boolean;
  /** An object URL for the picture saved on this device, or null when there is none. */
  url: string | null;
  stats: PictureStats | null;
}

const NOT_LOADED: CustomPicture = { loaded: false, url: null, stats: null };

function subscribeOwner(onChange: () => void) {
  window.addEventListener(CUSTOM_BG_EVENT, onChange);
  return () => window.removeEventListener(CUSTOM_BG_EVENT, onChange);
}

/** This person's picture saved on this device (and how bright it is). Updates when it is saved or removed. */
export function useCustomPicture(enabled = true): CustomPicture {
  const owner = useSyncExternalStore(subscribeOwner, pictureOwner);
  const [state, setState] = useState<CustomPicture & { owner: string | null }>({ ...NOT_LOADED, owner: null });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(CUSTOM_BG_EVENT, bump);
    return () => window.removeEventListener(CUSTOM_BG_EVENT, bump);
  }, []);

  useEffect(() => {
    if (!enabled || !owner) return;
    let cancelled = false;
    let made: string | null = null;
    void loadCustomBackground().then(async (blob) => {
      if (cancelled) return;
      if (!blob) {
        setState({ owner, loaded: true, url: null, stats: null });
        return;
      }
      const stats = await loadCustomStats(blob);
      if (cancelled) return;
      made = URL.createObjectURL(blob);
      setState({ owner, loaded: true, url: made, stats });
    });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [enabled, version, owner]);

  // Never the last person's picture, not even for the one frame before the new one is read.
  return owner && state.owner === owner ? state : NOT_LOADED;
}

/** "Use my setting as it is": the person turned the automatic darkening off for bright pictures. Kept on this device. */
export const DIM_OVERRIDE_KEY = 'bet-ai:bg-dim-override';
const DIM_OVERRIDE_EVENT = 'bet-ai:bg-dim-override-changed';

function readOverride(): boolean {
  try {
    return localStorage.getItem(DIM_OVERRIDE_KEY) === '1';
  } catch {
    return false;
  }
}

export function useDimOverride(): [boolean, (value: boolean) => void] {
  const [override, setOverride] = useState(readOverride);
  useEffect(() => {
    const sync = () => setOverride(readOverride());
    window.addEventListener(DIM_OVERRIDE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(DIM_OVERRIDE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const set = useCallback((value: boolean) => {
    try {
      if (value) localStorage.setItem(DIM_OVERRIDE_KEY, '1');
      else localStorage.removeItem(DIM_OVERRIDE_KEY);
    } catch {
      /* storage blocked: the choice lasts until the page closes */
    }
    setOverride(value);
    window.dispatchEvent(new Event(DIM_OVERRIDE_EVENT));
  }, []);
  return [override, set];
}

export interface DimInfo {
  /** The darkening that is really applied (0 to 80). */
  effective: number;
  /** What a bright picture needs, or null when the background is not a measured custom picture. */
  auto: number | null;
  /** True while the automatic darkening is higher than the person's own setting. */
  adjusted: boolean;
  override: boolean;
  setOverride: (value: boolean) => void;
}

/** The darkening to show: the person's setting, raised for bright custom pictures unless they say no. */
export function useEffectiveDim(userDim: number, isCustom: boolean, isColor = false): DimInfo {
  const picture = useCustomPicture(isCustom);
  const colors = useColorBackground();
  const [override, setOverride] = useDimOverride();
  const auto = isColor ? colorAutoDim(colors) : isCustom && picture.url && picture.stats ? autoDimFor(picture.stats) : null;
  return {
    effective: effectiveDim(userDim, auto, override),
    auto,
    adjusted: isAutoAdjusted(userDim, auto, override),
    override,
    setOverride,
  };
}
