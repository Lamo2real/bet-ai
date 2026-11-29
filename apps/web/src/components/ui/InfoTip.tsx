import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { GLOSSARY, type GlossaryKey } from '../../lib/glossary';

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
 * returns to the button.
 */
export function InfoTip({ term, title, children, align = 'start', className }: InfoTipProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const entry = term ? GLOSSARY[term] : undefined;
  const heading = title ?? entry?.term ?? 'What does this mean?';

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
      {open ? (
        <span id={id} role="note" className={`infotip__bubble infotip__bubble--${align}`}>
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
