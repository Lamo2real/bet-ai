import { useId, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { LiquidGlass, type GlassRefract } from '../glass/LiquidGlass';
import { usePresence } from '../../lib/motion/usePresence';
import { useModalOverlayFlag } from '../../lib/motion/useModalOverlayFlag';
import { DUR } from '../../lib/motion/tokens';
import { Portal, useBackdropDismiss, useEscapeWhile, useFocusTrap, useScrollLock } from './overlay';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Optional one-line explanation under the title. */
  description?: ReactNode;
  children: ReactNode;
  /** Action row that stays visible at the bottom while the body scrolls. */
  stickyFooter?: ReactNode;
  /**
   * Drag down from the handle to dismiss (rubber band above the start, closes past 30 percent of the
   * height or faster than 0.5 px/ms). Off by default; the accept sheet never turns it on.
   */
  draggable?: boolean;
  /** money (default): the sheet keeps a tint of at least 0.62 even while refracting, so the accept sheet is covered without opting in. */
  tintFloor?: 'default' | 'money';
  /** When the settled sheet may refract. Default always; the accept sheet passes never on phones (frame budget). */
  refract?: GlassRefract;
  className?: string;
}

const DISMISS_SHARE = 0.3;
const DISMISS_VELOCITY = 0.5; // px per ms

/**
 * Glass sheet from the bottom edge (phones; a centred card from 768 px). It enters as one block:
 * opacity and a 16 px rise over --dur-base while it renders LITE, then the refraction fades on over
 * --dur-bloom ("glass settles"). Exit: opacity and 16 px down over 140 ms, focus returned as it starts.
 * Escape, the close button or the backdrop closes it. Nothing inside moves after it can be read.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  description,
  children,
  stickyFooter,
  draggable = false,
  tintFloor = 'money',
  refract,
  className,
}: BottomSheetProps) {
  const titleId = useId();
  const presence = usePresence<HTMLDivElement>(open, { exitMs: DUR.exit });
  const { mounted, state, ref } = presence;
  // Focus lands when the entrance ends and goes back as the exit starts.
  useFocusTrap(ref, mounted && state === 'open', { onEscape: onClose });
  useScrollLock(mounted);
  // In-view glass behind the scrim stops refracting while this is on screen (frame budget).
  useModalOverlayFlag(mounted);
  useEscapeWhile(mounted && state === 'entering', onClose);
  const backdropRef = useRef<HTMLDivElement>(null);
  useBackdropDismiss(backdropRef, onClose, mounted);
  const drag = useRef<{ y: number; t: number; dy: number; v: number; h: number } | null>(null);

  if (!mounted) return null;

  const onHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggable || state !== 'open') return;
    const el = ref.current;
    if (!el) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, t: e.timeStamp, dy: 0, v: 0, h: el.getBoundingClientRect().height };
    el.setAttribute('data-dragging', '');
  };
  const onHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    const raw = e.clientY - d.y;
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = (raw - d.dy) / dt;
    d.t = e.timeStamp;
    d.dy = raw;
    // Rubber band above the resting place: a quarter of the pull, at most 16 px.
    const shown = raw < 0 ? Math.max(-16, raw / 4) : raw;
    el.style.transform = `translateY(${shown}px)`;
  };
  const onHandleUp = () => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el) return;
    el.removeAttribute('data-dragging');
    if (d.dy > d.h * DISMISS_SHARE || d.v > DISMISS_VELOCITY) {
      onClose();
    } else if (typeof el.animate === 'function') {
      const from = el.style.transform;
      el.style.transform = '';
      el.animate([{ transform: from }, { transform: 'none' }], { duration: DUR.base, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    } else {
      el.style.transform = '';
    }
  };

  return (
    <Portal>
      <div ref={backdropRef} className="overlay-backdrop" data-state={state} role="presentation" aria-hidden="true" />
      <LiquidGlass
        ref={ref}
        variant="panel"
        tint="strong"
        tintFloor={tintFloor}
        refract={refract}
        settling={state !== 'open'}
        className={['sheet', stickyFooter ? 'sheet--footer' : '', className ?? ''].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-hidden={state === 'closing' ? true : undefined}
        inert={state === 'closing' ? true : undefined}
        data-state={state}
        tabIndex={-1}
      >
        <div
          className={['sheet__handle', draggable ? 'sheet__handle--drag' : ''].filter(Boolean).join(' ')}
          aria-hidden="true"
          onPointerDown={draggable ? onHandleDown : undefined}
          onPointerMove={draggable ? onHandleMove : undefined}
          onPointerUp={draggable ? onHandleUp : undefined}
          onPointerCancel={draggable ? onHandleUp : undefined}
        />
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
        {stickyFooter ? <div className="sheet__footer">{stickyFooter}</div> : null}
      </LiquidGlass>
    </Portal>
  );
}
