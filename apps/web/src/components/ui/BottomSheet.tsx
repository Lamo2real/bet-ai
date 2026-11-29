import { useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Portal, useFocusTrap, useScrollLock } from './overlay';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional one-line explanation under the title. */
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Glass sheet that slides up from the bottom (phones). Escape, the close button or the backdrop closes it. */
export function BottomSheet({ open, onClose, title, description, children, className }: BottomSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(ref, open, { onEscape: onClose });
  useScrollLock(open);

  if (!open) return null;

  return (
    <Portal>
      <div className="overlay-backdrop" onClick={onClose} />
      <LiquidGlass
        ref={ref}
        variant="panel"
        tint="strong"
        className={['sheet', className ?? ''].join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="sheet__handle" aria-hidden="true" />
        <div className="sheet__head">
          <div>
            <h2 id={titleId} className="sheet__title">
              {title}
            </h2>
            {description ? <p className="sheet__desc">{description}</p> : null}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="sheet__body">{children}</div>
      </LiquidGlass>
    </Portal>
  );
}
