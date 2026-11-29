import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import { quantizeSize } from './displacement';
import { getDisplacementMapUrl } from './displacementMap';
import { useGlassMode } from './GlassModeContext';
import './glass.css';

export type GlassVariant = 'panel' | 'card' | 'pill' | 'navbar';
export type GlassTint = 'clear' | 'regular' | 'strong';

interface VariantRecipe {
  /** Corner radius in px, or 'auto' for a full pill (half the height). */
  radius: number | 'auto';
  /** Rim band width in px (where the lens bends). */
  bezel: number;
  /** feDisplacementMap scale: how far, in px, the rim pulls the backdrop. */
  scale: number;
  /** Chromatic split: red bends this much more, blue this much less. */
  dispersion: number;
  /** Small blur after the bend, px. */
  blur: number;
  saturate: number;
}

/** Tuning lives here. See docs/DESIGN_SYSTEM.md, "Glass recipe". */
export const GLASS_RECIPES: Record<GlassVariant, VariantRecipe> = {
  panel: { radius: 28, bezel: 52, scale: 130, dispersion: 0.08, blur: 1.5, saturate: 1.6 },
  card: { radius: 22, bezel: 38, scale: 100, dispersion: 0.08, blur: 1.5, saturate: 1.55 },
  navbar: { radius: 26, bezel: 24, scale: 70, dispersion: 0.1, blur: 2, saturate: 1.7 },
  pill: { radius: 'auto', bezel: 16, scale: 40, dispersion: 0.1, blur: 1, saturate: 1.6 },
};

export interface LiquidGlassProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  variant?: GlassVariant;
  /** Tint under the content. Use "strong" (default for panel and card) behind body text. */
  tint?: GlassTint;
  /** Override the corner radius in px. */
  radius?: number;
  /** Multiply the bend strength (1 = recipe default). */
  strength?: number;
  /** Interactive glass (buttons, links) gets hover and press states. */
  interactive?: boolean;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
  [key: `data-${string}`]: unknown;
}

interface Size {
  w: number;
  h: number;
}

function cssSafeId(raw: string): string {
  return `lg-${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

/**
 * A glass surface that refracts what is behind it.
 *
 * FULL (Chromium): an SVG filter built from a per-size edge-lens displacement
 * map is applied through `backdrop-filter: url(#id)`, with the R, G and B
 * channels displaced by slightly different amounts for a chromatic rim.
 * LITE: blur + saturate. OFF: a solid translucent panel.
 */
export function LiquidGlass({
  as,
  variant = 'panel',
  tint,
  radius,
  strength = 1,
  interactive = false,
  className,
  style,
  ref,
  children,
  ...rest
}: LiquidGlassProps) {
  const Tag: ElementType = as ?? 'div';
  const mode = useGlassMode();
  const recipe = GLASS_RECIPES[variant];
  const filterId = cssSafeId(useId());
  const localRef = useRef<HTMLElement | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const resolvedTint: GlassTint = tint ?? (variant === 'pill' ? 'regular' : 'strong');
  const full = mode === 'full';

  // Measure only when refraction is on. Quantized so small reflows reuse the cached map.
  useLayoutEffect(() => {
    if (!full) return;
    const el = localRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = { w: quantizeSize(rect.width, 2), h: quantizeSize(rect.height, 2) };
      setSize((prev) => (prev && prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [full]);

  const [mapUrl, setMapUrl] = useState<string | null>(null);
  const r = size
    ? Math.min(radius ?? (recipe.radius === 'auto' ? size.h / 2 : recipe.radius), size.w / 2, size.h / 2)
    : 0;
  const bezel = size ? Math.min(recipe.bezel, Math.max(4, Math.min(size.w, size.h) / 2 - 1)) : 0;

  useEffect(() => {
    if (!full || !size) {
      setMapUrl(null);
      return;
    }
    setMapUrl(getDisplacementMapUrl({ width: size.w, height: size.h, radius: r, bezel }));
  }, [full, size, r, bezel]);

  const refracting = full && size !== null && mapUrl !== null;
  const s = recipe.scale * strength;

  const mergedStyle: CSSProperties = {
    ...(radius !== undefined ? { borderRadius: radius } : null),
    ...(refracting
      ? {
          backdropFilter: `url(#${filterId}) blur(${recipe.blur}px) saturate(${recipe.saturate})`,
        }
      : null),
    ...style,
  };

  const setRefs = (node: HTMLElement | null) => {
    localRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref && typeof ref === 'object') (ref as { current: HTMLElement | null }).current = node;
  };

  return (
    <Tag
      ref={setRefs}
      className={['lg', `lg--${variant}`, `lg--tint-${resolvedTint}`, interactive ? 'lg--interactive' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      data-glass-render={refracting ? 'refract' : mode}
      style={mergedStyle}
      {...rest}
    >
      {refracting && size && mapUrl ? (
        <svg className="lg__defs" aria-hidden="true" focusable="false" width="0" height="0">
          <filter
            id={filterId}
            x="0"
            y="0"
            width={size.w}
            height={size.h}
            filterUnits="userSpaceOnUse"
            primitiveUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feImage href={mapUrl} x="0" y="0" width={size.w} height={size.h} preserveAspectRatio="none" result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={s * (1 + recipe.dispersion)} xChannelSelector="R" yChannelSelector="G" result="dispR" />
            <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={s} xChannelSelector="R" yChannelSelector="G" result="dispG" />
            <feColorMatrix in="dispG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale={s * (1 - recipe.dispersion)} xChannelSelector="R" yChannelSelector="G" result="dispB" />
            <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue" />
            <feBlend in="red" in2="green" mode="screen" result="rg" />
            <feBlend in="rg" in2="blue" mode="screen" />
          </filter>
        </svg>
      ) : null}
      {children}
    </Tag>
  );
}
