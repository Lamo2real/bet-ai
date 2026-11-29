/**
 * Simple drawn illustrations for "How bet-ai works". Decorative: the step
 * text says the same thing, so they are hidden from screen readers.
 * One stroke weight (2), light lines, the orange accent for the one thing
 * that matters in each picture.
 */
import './help.css';

const common = { viewBox: '0 0 160 100', className: 'help-ill', 'aria-hidden': true, focusable: false } as const;

/** 1. We watch the lineups: a pitch, one defender pushed forward. */
export function WatchIllustration() {
  return (
    <svg {...common}>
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
      <path d="M44 70 C 70 72, 92 70, 110 62" className="help-ill__accent-line" strokeDasharray="4 4" />
      <circle cx="116" cy="60" r="6" className="help-ill__accent" />
    </svg>
  );
}

/** 2. We compare our chance with the bookmaker's. */
export function CompareIllustration() {
  return (
    <svg {...common}>
      <line x1="20" y1="84" x2="140" y2="84" className="help-ill__line" />
      <rect x="40" y="30" width="28" height="54" rx="4" className="help-ill__accent" />
      <rect x="92" y="50" width="28" height="34" rx="4" className="help-ill__soft" />
      <text x="54" y="22" textAnchor="middle" className="help-ill__text">
        Us
      </text>
      <text x="106" y="42" textAnchor="middle" className="help-ill__text">
        Bookmaker
      </text>
    </svg>
  );
}

/** 3. You decide: two buttons. */
export function DecideIllustration() {
  return (
    <svg {...common}>
      <rect x="14" y="34" width="60" height="32" rx="8" className="help-ill__line help-ill__line--strong" />
      <path d="M36 44 l12 12 M48 44 l-12 12" className="help-ill__line help-ill__line--strong" />
      <rect x="86" y="34" width="60" height="32" rx="8" className="help-ill__accent" />
      <path d="M104 50 l7 7 l14 -14" className="help-ill__on-accent" />
    </svg>
  );
}

/** 4. We check, place a paper bet and track it. */
export function TrackIllustration() {
  return (
    <svg {...common}>
      <path d="M50 14 h50 l12 12 v62 h-62 z" className="help-ill__line" />
      <line x1="62" y1="40" x2="100" y2="40" className="help-ill__line" />
      <line x1="62" y1="52" x2="100" y2="52" className="help-ill__line" />
      <line x1="62" y1="64" x2="88" y2="64" className="help-ill__line" />
      <circle cx="112" cy="74" r="16" className="help-ill__accent" />
      <path d="M104 74 l6 6 l11 -12" className="help-ill__on-accent" />
    </svg>
  );
}
