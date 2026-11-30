import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackgroundPreset } from '../../api/types';
import { DRAWERS, PRESETS, type PresetKey } from './presets';
import { CUSTOM_BG_EVENT, loadCustomBackground } from './customBackground';
import './background.css';

export interface BackgroundProps {
  preset: BackgroundPreset;
  /** 0 to 80: percentage of darkening laid over the backdrop. */
  dim: number;
}

const MAX_DPR = 2;

function useViewportSize() {
  const [size, setSize] = useState(() =>
    typeof window === 'undefined' ? { w: 1280, h: 800 } : { w: window.innerWidth, h: window.innerHeight },
  );
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => setSize({ w: window.innerWidth, h: window.innerHeight }), 160);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', onResize);
    };
  }, []);
  return size;
}

function PresetCanvas({ preset }: { preset: PresetKey }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { w, h } = useViewportSize();

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    const draw = async () => {
      if (preset === 'CODE' && typeof document !== 'undefined' && document.fonts?.load) {
        try {
          await document.fonts.load("500 16px 'Geist Mono Variable'");
        } catch {
          /* draw with the fallback mono font */
        }
      }
      if (cancelled) return;
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      DRAWERS[preset](ctx, w, h);
    };
    void draw();
    return () => {
      cancelled = true;
    };
  }, [preset, w, h]);

  return <canvas ref={ref} className="bg__canvas" style={{ background: PRESETS[preset].base }} />;
}

function CustomImage({ onMissing }: { onMissing: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(CUSTOM_BG_EVENT, bump);
    return () => window.removeEventListener(CUSTOM_BG_EVENT, bump);
  }, []);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    void loadCustomBackground().then((blob) => {
      if (cancelled) return;
      if (!blob) {
        setUrl(null);
        onMissing();
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [version, onMissing]);

  if (!url) return null;
  return <img className="bg__image" src={url} alt="" decoding="async" />;
}

/**
 * Fixed full-screen backdrop behind the whole app. Decorative only
 * (aria-hidden). The dim layer keeps text readable on busy pictures.
 * CUSTOM falls back to STRIPES until a picture is saved.
 */
export function Background({ preset, dim }: BackgroundProps) {
  const [customMissing, setCustomMissing] = useState(false);
  const markMissing = useCallback(() => setCustomMissing(true), []);

  useEffect(() => {
    const reset = () => setCustomMissing(false);
    window.addEventListener(CUSTOM_BG_EVENT, reset);
    return () => window.removeEventListener(CUSTOM_BG_EVENT, reset);
  }, []);

  useEffect(() => {
    if (preset !== 'CUSTOM') setCustomMissing(false);
  }, [preset]);

  const showPreset: PresetKey = preset === 'CUSTOM' ? 'STRIPES' : preset;
  const clampedDim = Math.max(0, Math.min(80, dim));

  return (
    <div className="bg" aria-hidden="true" data-background={preset}>
      {preset !== 'CUSTOM' || customMissing ? <PresetCanvas key={showPreset} preset={showPreset} /> : null}
      {preset === 'CUSTOM' ? <CustomImage onMissing={markMissing} /> : null}
      <div className="bg__dim" style={{ opacity: clampedDim / 100 }} />
      <div className="bg__vignette" />
    </div>
  );
}
