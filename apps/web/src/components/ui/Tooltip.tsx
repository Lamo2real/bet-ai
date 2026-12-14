import { cloneElement, isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { usePresence } from '../../lib/motion/usePresence';
import { DUR } from '../../lib/motion/tokens';

export interface TooltipProps {
  content: ReactNode;
  /** One focusable element (button, link). The tooltip describes it. */
  children: ReactElement<Record<string, unknown>>;
  side?: 'top' | 'bottom';
  className?: string;
}

/**
 * Short description for a control. Opens on hover, keyboard focus and tap
 * (so it works on phones too). Escape closes. Never put essential actions in here.
 */
export function Tooltip({ content, children, side = 'bottom', className }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const presence = usePresence<HTMLSpanElement>(open, { exitMs: DUR.exit });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  if (!isValidElement(children)) return children;

  const childProps = children.props;
  const trigger = cloneElement(children, {
    'aria-describedby': [childProps['aria-describedby'], open ? id : undefined].filter(Boolean).join(' ') || undefined,
    onFocus: (e: unknown) => {
      setOpen(true);
      (childProps.onFocus as ((e: unknown) => void) | undefined)?.(e);
    },
    onBlur: (e: unknown) => {
      setOpen(false);
      (childProps.onBlur as ((e: unknown) => void) | undefined)?.(e);
    },
    onClick: (e: unknown) => {
      // Focus already opened it on desktop; on touch this is what opens it. Tap elsewhere closes.
      setOpen(true);
      (childProps.onClick as ((e: unknown) => void) | undefined)?.(e);
    },
  });

  return (
    <span
      ref={wrapRef}
      className={['tooltip', className ?? ''].join(' ')}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setOpen(true), 250);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(hoverTimer.current);
        setOpen(false);
      }}
    >
      {trigger}
      {presence.mounted ? (
        <span
          ref={presence.ref}
          id={id}
          role="tooltip"
          className={`tooltip__bubble tooltip__bubble--${side}`}
          data-state={presence.state}
          aria-hidden={presence.state === 'closing' ? true : undefined}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}
