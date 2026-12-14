import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { SlidingIndicator } from './SlidingIndicator';

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export interface TabItem<T extends string> {
  value: T;
  label: string;
  /** Optional count shown after the label. */
  count?: number;
  content: ReactNode;
}

export interface TabsProps<T extends string> {
  label: string;
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/** WAI-ARIA tabs with arrow key, Home and End support (automatic activation). */
export function Tabs<T extends string>({ label, items, value, onChange, className }: TabsProps<T>) {
  const base = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const index = Math.max(
    0,
    items.findIndex((i) => i.value === value),
  );

  const onKey = (e: KeyboardEvent) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const item = items[next];
    if (!item) return;
    onChange(item.value);
    refs.current[next]?.focus();
  };

  const active = items[index];
  return (
    <div className={['tabs', className ?? ''].join(' ')}>
      {/* The bar carries the plate band, not the scrolling list: a band painted inside a scroller would
          scroll away with the tabs. */}
      <div className="tabs__bar plate-band">
        <div role="tablist" aria-label={label} className="tabs__list" onKeyDown={onKey} ref={listRef}>
          <SlidingIndicator containerRef={listRef} selector='[aria-selected="true"]' selectedKey={String(value)} inset={12} className="tabs__indicator" />
          {items.map((item, i) => {
            const selected = i === index;
            return (
              <button
                key={item.value}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`${base}-tab-${i}`}
                aria-selected={selected}
                aria-controls={`${base}-panel-${i}`}
                tabIndex={selected ? 0 : -1}
                className={['tabs__tab', selected ? 'is-selected' : ''].join(' ')}
                onClick={() => onChange(item.value)}
              >
                <span>{item.label}</span>
                {item.count !== undefined ? <span className="tabs__count tabular">{item.count}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
      {active ? (
        <div
          key={index}
          role="tabpanel"
          id={`${base}-panel-${index}`}
          aria-labelledby={`${base}-tab-${index}`}
          className="tabs__panel"
          tabIndex={0}
        >
          {active.content}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Breadcrumbs
// ---------------------------------------------------------------------------

export interface Crumb {
  label: string;
  /** Omit for the current page. */
  to?: string;
}

export function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={['breadcrumbs', 'plate-band', className ?? ''].join(' ')}>
      <ol>
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${c.label}-${i}`}>
              {c.to && !last ? <Link to={c.to}>{c.label}</Link> : <span aria-current={last ? 'page' : undefined}>{c.label}</span>}
              {!last ? <ChevronRight className="breadcrumbs__sep" aria-hidden="true" /> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// ProgressDashes
// ---------------------------------------------------------------------------

export interface ProgressDashesProps {
  /** Total number of steps. */
  total: number;
  /** How many are done (0 to total). */
  value: number;
  /** Spoken label, e.g. "Pick checks passed". */
  label: string;
  tone?: 'accent' | 'light';
  className?: string;
}

/** Segmented progress dashes. Announced as "3 of 5". */
export function ProgressDashes({ total, value, label, tone = 'accent', className }: ProgressDashesProps) {
  const done = Math.max(0, Math.min(total, value));
  return (
    <div
      className={['dashes', `dashes--${tone}`, className ?? ''].join(' ')}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${total}`}
    >
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={['dashes__dash', i < done ? 'is-done' : ''].join(' ')} />
      ))}
    </div>
  );
}
