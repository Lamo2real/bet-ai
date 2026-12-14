import { useId, useRef, type ReactNode } from 'react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { usePresence } from '../../lib/motion/usePresence';
import { useModalOverlayFlag } from '../../lib/motion/useModalOverlayFlag';
import { DUR } from '../../lib/motion/tokens';
import { Button } from './Button';
import { Portal, useBackdropDismiss, useEscapeWhile, useFocusTrap, useScrollLock } from './overlay';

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
  /** money: dialogs about bets or money keep a tint of at least 0.62 even while refracting. */
  tintFloor?: 'default' | 'money';
}

/**
 * Modal confirmation for dangerous or money-related actions.
 * Focus starts on Cancel (the safe choice) once the entrance ends, stays inside the dialog, Escape
 * cancels. Entrance: opacity and an 8 px rise over --dur-base, LITE while moving, then the refraction
 * fades on. Exit: opacity and scale 0.98 over 140 ms, focus returned as it starts.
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
  tintFloor,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();
  const { mounted, state, ref } = usePresence<HTMLDivElement>(open, { exitMs: DUR.exit });
  useFocusTrap(ref, mounted && state === 'open', { onEscape: busy ? undefined : onCancel, initialFocus: cancelRef });
  useScrollLock(mounted);
  // In-view glass behind the scrim stops refracting while this is on screen (frame budget).
  useModalOverlayFlag(mounted);
  useEscapeWhile(mounted && state === 'entering', busy ? undefined : onCancel);
  const backdropRef = useRef<HTMLDivElement>(null);
  useBackdropDismiss(backdropRef, busy ? undefined : onCancel, mounted);

  if (!mounted) return null;
  const floor = tintFloor ?? (tone === 'accept' ? 'money' : 'default');

  return (
    <Portal>
      <div ref={backdropRef} className="overlay-backdrop" data-state={state} role="presentation" aria-hidden="true" />
      <div className="dialog-wrap">
        <LiquidGlass
          ref={ref}
          variant="panel"
          tint="strong"
          tintFloor={floor}
          settling={state !== 'open'}
          className="dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-hidden={state === 'closing' ? true : undefined}
          inert={state === 'closing' ? true : undefined}
          data-state={state}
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
