import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import { quantizeSize } from './displacement';
import { getDisplacementMapUrl } from './displacementMap';
import { useGlassMode } from './GlassModeContext';
import { hasRefractSlot, newRefractId, requestRefract, subscribeRefract } from './refractBudget';
import { installScrollingFlag, isScrolling, subscribeScrolling } from '../../lib/motion/useScrollingFlag';
import { installPointerRim } from '../../lib/motion/usePointerRim';
import { isModalOverlayOpen, subscribeModalOverlay } from '../../lib/motion/useModalOverlayFlag';
import './glass.css';

export type GlassVariant = 'panel' | 'card' | 'pill' | 'navbar';
export type GlassTint = 'clear' | 'regular' | 'strong';
/**
 * When the surface may refract (FULL mode only):
 * always = chrome (sidebar, rail, bar, settled sheets and dialogs), in-view = at most one hero card,
 * only while 60 percent visible, the page is not scrolling and no sheet or dialog covers it,
 * never = LITE body with the rim.
 */
export type GlassRefract = 'always' | 'in-view' | 'never';

const DEFAULT_REFRACT: Record<GlassVariant, GlassRefract> = {
  panel: 'always',
  navbar: 'always',
  card: 'never',
  pill: 'never',
};

/** Share of the surface that must be on screen for in-view refraction. */
export const IN_VIEW_THRESHOLD = 0.6;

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
  // Chrome over moving content: no colour split (it turned text under the bar into red and blue smears) and more blur.
  navbar: { radius: 26, bezel: 24, scale: 70, dispersion: 0, blur: 10, saturate: 1.7 },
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
  /** When the surface may refract. Default: always for panel and navbar, never for card and pill. */
  refract?: GlassRefract;
  /**
   * True while the surface moves (an entering sheet or dialog). It renders LITE, then the refraction
   * fades on over --dur-bloom once this turns false. The filter never runs during a transform.
   */
  settling?: boolean;
  /** money: bet path surfaces keep a tint of at least 0.62 even while refracting. */
  tintFloor?: 'default' | 'money';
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

const noopSubscribe = () => () => undefined;

/** Tracks whether `el` is at least IN_VIEW_THRESHOLD visible. Only runs when enabled. */
/** Visibility steps for in-view refraction (fine enough for surfaces taller than the screen). */
const IN_VIEW_STEPS = Array.from({ length: 21 }, (_, i) => i / 20);

/**
 * True when 60 percent of the surface is on screen, or (for a surface taller than the screen, such as
 * a pick card on a phone) when it fills 60 percent of the screen. Pure, for tests.
 */
export function isMostlyVisible(ratio: number, visibleHeight: number, rootHeight: number | undefined): boolean {
  if (ratio >= IN_VIEW_THRESHOLD) return true;
  return rootHeight !== undefined && rootHeight > 0 && visibleHeight >= rootHeight * IN_VIEW_THRESHOLD;
}

function useMostlyVisible(ref: { current: HTMLElement | null }, enabled: boolean): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (e) {
          setVisible(e.isIntersecting && isMostlyVisible(e.intersectionRatio, e.intersectionRect.height, e.rootBounds?.height));
        }
      },
      { threshold: IN_VIEW_STEPS },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
  return enabled && visible;
}

/**
 * A glass surface that refracts what is behind it.
 *
 * FULL (Chromium): an SVG filter built from a per-size edge-lens displacement
 * map is applied through `backdrop-filter: url(#id)` on a layer under the
 * content, with the R, G and B channels displaced by slightly different
 * amounts for a chromatic rim. Over it sits a LITE blur layer that fades out
 * over --dur-bloom once the surface is allowed to refract ("glass settles").
 * Refraction runs only on chrome, settled overlays and at most one in-view
 * hero card, and never on more than REFRACT_BUDGET surfaces at once.
 * LITE: blur + saturate. OFF: a solid translucent panel.
 */
export function LiquidGlass({
  as,
  variant = 'panel',
  tint,
  radius,
  strength = 1,
  interactive = false,
  refract,
  settling,
  tintFloor = 'default',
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
  const policy: GlassRefract = refract ?? DEFAULT_REFRACT[variant];
  // The surface may refract at all: FULL mode and a policy other than never. Only these get the layers.
  const capable = mode === 'full' && policy !== 'never';
  const inView = policy === 'in-view';

  // One pointer-rim listener and one scrolling flag for the whole app (reference counted).
  useEffect(() => installPointerRim(), []);
  useEffect(() => (capable && inView ? installScrollingFlag() : undefined), [capable, inView]);

  const visible = useMostlyVisible(localRef, capable && inView);
  const scrolling = useSyncExternalStore(capable && inView ? subscribeScrolling : noopSubscribe, isScrolling, () => false);
  // Under a modal overlay (sheet or dialog) in-view content is behind the scrim: it stays LITE.
  const covered = useSyncExternalStore(capable && inView ? subscribeModalOverlay : noopSubscribe, isModalOverlayOpen, () => false);
  const wants = capable && !settling && (!inView || (visible && !scrolling && !covered));

  // Refraction budget: at most REFRACT_BUDGET surfaces at once.
  const [refractId] = useState(newRefractId);
  const priority = settling !== undefined ? 0 : policy === 'always' ? 1 : 2;
  useEffect(() => (wants ? requestRefract(refractId, priority) : undefined), [wants, refractId, priority]);
  const slot = useSyncExternalStore(subscribeRefract, () => hasRefractSlot(refractId), () => false);
  const full = wants && slot;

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
    ...style,
  };
  const refractStyle: CSSProperties = {
    backdropFilter: `url(#${filterId}) blur(${recipe.blur}px) saturate(${recipe.saturate})`,
  };

  const setRefs = (node: HTMLElement | null) => {
    localRef.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref && typeof ref === 'object') (ref as { current: HTMLElement | null }).current = node;
  };

  return (
    <Tag
      ref={setRefs}
      className={[
        'lg',
        `lg--${variant}`,
        `lg--tint-${resolvedTint}`,
        tintFloor === 'money' ? 'lg--floor-money' : '',
        interactive ? 'lg--interactive' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-glass-render={refracting ? 'refract' : mode}
      data-glass-layers={capable ? '' : undefined}
      data-glass-settling={capable && settling ? '' : undefined}
      data-refract={policy}
      style={mergedStyle}
      {...rest}
    >
      {capable ? (
        <>
          {refracting ? <span className="lg__refract" aria-hidden="true" style={refractStyle} /> : null}
          <span className="lg__lite" aria-hidden="true" />
        </>
      ) : null}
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
