import { useEffect, useRef, useState } from 'react';
import type { BackgroundPreset } from '../../api/types';
import { DRAWERS, PRESETS, type PresetKey } from './presets';
import { colorCss, useColorBackground } from './colorBackground';
import { useCustomPicture, useEffectiveDim } from './useCustomPicture';
import { backdropBusyness } from './busyness';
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

function CustomImage({ url }: { url: string }) {
  return <img className="bg__image" src={url} alt="" decoding="async" />;
}

/**
 * Fixed full-screen backdrop behind the whole app. Decorative only
 * (aria-hidden). The dim layer keeps text readable on busy pictures, and it is
 * raised automatically for bright custom pictures (see luminance.ts).
 * CUSTOM falls back to the default (Night lines) until a picture is saved. It also tells the page
 * whether text needs a plate band (html[data-backdrop], see busyness.ts).
 */
export function Background({ preset, dim }: BackgroundProps) {
  const picture = useCustomPicture(preset === 'CUSTOM');
  const { effective, adjusted } = useEffectiveDim(dim, preset === 'CUSTOM', preset === 'COLOR');
  const colors = useColorBackground();
  const customMissing = preset === 'CUSTOM' && picture.loaded && !picture.url;
  const showPreset: PresetKey = preset === 'CUSTOM' || preset === 'COLOR' ? 'STRIPES' : preset;
  const showCanvas = (preset !== 'CUSTOM' && preset !== 'COLOR') || customMissing;
  const clampedDim = Math.max(0, Math.min(80, effective));
  const backdrop = backdropBusyness(preset, { customMissing });

  // html[data-backdrop]: "busy" turns on the plate band under bare text (global.css).
  useEffect(() => {
    document.documentElement.dataset.backdrop = backdrop;
  }, [backdrop]);

  return (
    <div className="bg" aria-hidden="true" data-background={preset} data-dim={clampedDim} data-auto-dim={adjusted ? 'on' : 'off'}>
      {showCanvas ? <PresetCanvas key={showPreset} preset={showPreset} /> : null}
      {preset === 'COLOR' ? <div className="bg__color" style={{ background: colorCss(colors) }} /> : null}
      {preset === 'CUSTOM' && picture.url ? <CustomImage url={picture.url} /> : null}
      <div className="bg__dim" style={{ opacity: clampedDim / 100 }} />
      <div className="bg__vignette" />
    </div>
  );
}
