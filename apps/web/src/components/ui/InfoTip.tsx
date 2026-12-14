import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { GLOSSARY, type GlossaryKey } from '../../lib/glossary';
import { usePresence } from '../../lib/motion/usePresence';
import { DUR } from '../../lib/motion/tokens';

export interface InfoTipProps {
  /** Glossary entry to explain. */
  term?: GlossaryKey;
  /** Or a custom title + text. */
  title?: string;
  children?: ReactNode;
  /** Which side the bubble opens to on wide screens. */
  align?: 'start' | 'end';
  className?: string;
}

/**
 * A small "?" button that opens a plain-language explanation.
 * Click or Enter/Space toggles, Escape or a click elsewhere closes, focus
 * returns to the button. The bubble enters 8 px from the button (--dur-base) and leaves in 140 ms.
 */
export function InfoTip({ term, title, children, align = 'start', className }: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const entry = term ? GLOSSARY[term] : undefined;
  const heading = title ?? entry?.term ?? 'What does this mean?';
  const presence = usePresence<HTMLSpanElement>(open, { exitMs: DUR.exit });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className={['infotip', className ?? ''].join(' ')}>
      <button
        ref={btnRef}
        type="button"
        className="infotip__button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`What does "${heading}" mean?`}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">?</span>
      </button>
      {presence.mounted ? (
        <span
          ref={presence.ref}
          id={id}
          role="note"
          className={`infotip__bubble infotip__bubble--${align}`}
          data-state={presence.state}
          aria-hidden={presence.state === 'closing' ? true : undefined}
        >
          <strong className="infotip__title">{heading}</strong>
          {children ?? (
            <>
              <span className="infotip__short">{entry?.short}</span>
              {entry?.long ? <span className="infotip__long">{entry.long}</span> : null}
            </>
          )}
        </span>
      ) : null}
    </span>
  );
}
