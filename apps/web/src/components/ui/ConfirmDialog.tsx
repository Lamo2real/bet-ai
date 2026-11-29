import { useId, useRef, type ReactNode } from 'react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Button } from './Button';
import { Portal, useFocusTrap, useScrollLock } from './overlay';

export interface ConfirmDialogProps {
  open: boolean;
  /** A question that names the action: "Place this paper bet?" */
  title: string;
  /** Exactly what will happen, in plain words. */
  description: ReactNode;
  /** Optional list of facts (amount, odds, account) shown before the buttons. */
  details?: ReactNode;
  /** Explicit verb, never "OK": "Yes, place paper bet". */
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger' | 'accept';
  busy?: boolean;
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation for dangerous or money-related actions.
 * Focus starts on Cancel (the safe choice), stays inside the dialog, Escape cancels.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  details,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  busyLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();
  useFocusTrap(ref, open, { onEscape: busy ? undefined : onCancel, initialFocus: cancelRef });
  useScrollLock(open);

  if (!open) return null;

  return (
    <Portal>
      <div className="overlay-backdrop" onClick={busy ? undefined : onCancel} />
      <div className="dialog-wrap">
        <LiquidGlass
          ref={ref}
          variant="panel"
          tint="strong"
          className="dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          tabIndex={-1}
        >
          <h2 id={titleId} className="dialog__title">
            {title}
          </h2>
          <div id={descId} className="dialog__desc">
            {description}
          </div>
          {details ? <div className="dialog__details">{details}</div> : null}
          <div className="dialog__actions">
            <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={busy}>
              {cancelLabel}
            </Button>
            <Button
              variant={tone === 'danger' ? 'danger' : tone === 'accept' ? 'accept' : 'primary'}
              size="md"
              onClick={onConfirm}
              loading={busy}
              loadingLabel={busyLabel}
            >
              {confirmLabel}
            </Button>
          </div>
        </LiquidGlass>
      </div>
    </Portal>
  );
}
