/**
 * Simple drawn illustrations for "How the app works". Decorative: the step text says the same thing, so
 * they are hidden from screen readers. One stroke weight (1.5), neutral hairlines, and amber spent on
 * exactly one signal element per drawing (the run line, our bar, the yes, the check).
 *
 * Motion: once per session, when a drawing is first in view, its strokes draw in (stroke-dashoffset on a
 * small SVG) and the signal element follows. Static under reduced motion.
 */
import { useRef, useState, type ReactNode } from 'react';
import { useMotionPreference } from '../../../lib/motion/preference';
import { hasBeenSeen, useInViewOnce } from '../../../lib/motion/useInViewOnce';
import './help.css';

/** Draw state for one drawing: pending (not seen yet), play (drawing now) or done (static). */
export function useIllustrationDraw(id: string) {
  const ref = useRef<SVGSVGElement>(null);
  const motion = useMotionPreference();
  const [seenBefore] = useState(() => hasBeenSeen(id));
  const seen = useInViewOnce(ref, { id, threshold: 0.5 });
  const draw = motion === 'reduced' || seenBefore ? 'done' : seen ? 'play' : 'pending';
  return { ref, draw } as const;
}

function Ill({ id, children }: { id: string; children: ReactNode }) {
  const { ref, draw } = useIllustrationDraw(`help-ill-${id}`);
  return (
    <svg ref={ref} viewBox="0 0 160 100" className="help-ill" aria-hidden="true" focusable="false" data-draw={draw}>
      {children}
    </svg>
  );
}

/** 1. We watch the lineups: a pitch, one defender pushed forward along the run line. */
export function WatchIllustration() {
  return (
    <Ill id="watch">
      <rect x="8" y="8" width="144" height="84" rx="10" className="help-ill__line" />
      <line x1="80" y1="8" x2="80" y2="92" className="help-ill__line" />
      <circle cx="80" cy="50" r="12" className="help-ill__line" />
      <rect x="8" y="32" width="18" height="36" className="help-ill__line" />
      <rect x="134" y="32" width="18" height="36" className="help-ill__line" />
      {[30, 50, 70].map((yy) => (
        <circle key={yy} cx="40" cy={yy} r="4.5" className="help-ill__dot" />
      ))}
      <circle cx="60" cy="38" r="4.5" className="help-ill__dot" />
      <circle cx="60" cy="62" r="4.5" className="help-ill__dot" />
      <path d="M44 70 C 70 72, 92 70, 110 62" className="help-ill__signal" />
      <circle cx="116" cy="60" r="5" className="help-ill__line help-ill__line--strong" />
    </Ill>
  );
}

/** 2. We compare our chance with the bookmaker's: our bar is the signal. */
export function CompareIllustration() {
  return (
    <Ill id="compare">
      <line x1="20" y1="84" x2="140" y2="84" className="help-ill__line" />
      <rect x="40" y="30" width="28" height="54" rx="4" className="help-ill__signal-fill" />
      <rect x="92" y="50" width="28" height="34" rx="4" className="help-ill__soft" />
      <text x="54" y="22" textAnchor="middle" className="help-ill__text">
        Us
      </text>
      <text x="106" y="42" textAnchor="middle" className="help-ill__text">
        Bookmaker
      </text>
    </Ill>
  );
}

/** 3. You decide: two buttons, the yes mark is the signal. */
export function DecideIllustration() {
  return (
    <Ill id="decide">
      <rect x="14" y="34" width="60" height="32" rx="8" className="help-ill__line" />
      <path d="M38 44 l12 12 M50 44 l-12 12" className="help-ill__line help-ill__line--strong" />
      <rect x="86" y="34" width="60" height="32" rx="8" className="help-ill__line help-ill__line--strong" />
      <path d="M104 50 l7 7 l14 -14" className="help-ill__signal" />
    </Ill>
  );
}

/** 4. We check, place a paper bet and track it: the check is the signal. */
export function TrackIllustration() {
  return (
    <Ill id="track">
      <path d="M50 14 h50 l12 12 v62 h-62 z" className="help-ill__line" />
      <line x1="62" y1="40" x2="100" y2="40" className="help-ill__line" />
      <line x1="62" y1="52" x2="100" y2="52" className="help-ill__line" />
      <line x1="62" y1="64" x2="88" y2="64" className="help-ill__line" />
      <circle cx="112" cy="74" r="16" className="help-ill__disc" />
      <path d="M104 74 l6 6 l11 -12" className="help-ill__signal" />
    </Ill>
  );
}
