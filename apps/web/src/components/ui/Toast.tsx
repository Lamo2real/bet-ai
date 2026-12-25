import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { usePresence } from '../../lib/motion/usePresence';
import { getMotionPreference } from '../../lib/motion/preference';
import { DUR, EASE } from '../../lib/motion/tokens';
import { StatusChip, type StatusTone } from './StatusChip';
import { TimeLeftLine } from './TimeLeftLine';
import { Portal } from './overlay';

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: StatusTone;
  /** Word for the status chip, e.g. "Saved". Defaults per tone. */
  statusLabel?: string;
  /** Usually "Undo". */
  action?: { label: string; onClick: () => void };
  /** ms before it disappears. Toasts with an action stay 8 s by default. 0 = stay until closed. */
  duration?: number;
  /**
   * Epoch ms when the toast must go (an undo window that someone else owns, such as declineStore's
   * sendAt). When set it owns dismissal: the toast never pauses and never restarts, and its time-left
   * line reads this deadline.
   */
  deadline?: number;
  /**
   * Full length of the deadline's window in ms (for a 10 s undo window, 10 000), so the line starts at
   * the right length. When left out, the window is the time from when the toast was raised to the
   * deadline. Ignored without a deadline.
   */
  windowMs?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
  open: boolean;
  /** Epoch ms when toast() was called. */
  createdAt: number;
}

/** Length of the time-left line's window: explicit, else raised-to-deadline, else the own duration. */
export function toastWindowMs(item: Pick<ToastItem, 'deadline' | 'windowMs' | 'createdAt'>, duration: number): number {
  if (item.deadline === undefined) return duration;
  if (item.windowMs !== undefined && item.windowMs > 0) return item.windowMs;
  return Math.max(1, item.deadline - item.createdAt);
}

interface ToastApi {
  toast: (opts: ToastOptions) => number;
  dismiss: (id: number) => void;
  dismissAll: () => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DEFAULT_STATUS: Record<StatusTone, string> = {
  positive: 'Done',
  negative: 'Problem',
  warning: 'Check this',
  info: 'Note',
  neutral: 'Note',
  expected: 'Waiting',
};

/** The toast API, or null outside a ToastProvider (the sign-in screens in unit tests). */
export function useOptionalToast(): ToastApi | null {
  return useContext(ToastContext);
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}

/**
 * The toast's own timer. It tracks the time that is left, so pausing (hover, focus) and resuming
 * never restarts the full duration. With a deadline it runs to that moment and cannot pause.
 */
function useToastTimer(onDone: () => void, duration: number, deadline: number | undefined) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const remaining = useRef(duration);
  const startedAt = useRef(0);
  const [paused, setPaused] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const run = useCallback(() => {
    clearTimeout(timer.current);
    if (deadline !== undefined) {
      timer.current = setTimeout(() => doneRef.current(), Math.max(0, deadline - Date.now()));
      return;
    }
    if (duration <= 0) return;
    startedAt.current = Date.now();
    timer.current = setTimeout(() => doneRef.current(), Math.max(0, remaining.current));
  }, [deadline, duration]);

  useEffect(() => {
    remaining.current = duration;
    run();
    return () => clearTimeout(timer.current);
  }, [run, duration]);

  const pause = useCallback(() => {
    if (deadline !== undefined || duration <= 0 || paused) return;
    clearTimeout(timer.current);
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
    setPaused(true);
  }, [deadline, duration, paused]);

  const resume = useCallback(() => {
    if (deadline !== undefined || duration <= 0 || !paused) return;
    setPaused(false);
    run();
  }, [deadline, duration, paused, run]);

  return { pause, resume, paused };
}

function ToastView({
  item,
  onClose,
  onExited,
  register,
}: {
  item: ToastItem;
  onClose: () => void;
  onExited: () => void;
  register: (el: HTMLElement | null) => void;
}) {
  const tone = item.tone ?? 'positive';
  const duration = item.duration ?? (item.action ? 8000 : 5000);
  const { pause, resume, paused } = useToastTimer(onClose, duration, item.deadline);
  const { mounted, state, ref } = usePresence<HTMLElement>(item.open, { exitMs: DUR.exit });

  useEffect(() => {
    if (!mounted) onExited();
  }, [mounted, onExited]);

  if (!mounted) return null;
  const showLine = Boolean(item.action) && (item.deadline !== undefined || duration > 0);

  return (
    <LiquidGlass
      ref={(el: HTMLElement | null) => {
        ref.current = el;
        register(el);
      }}
      variant="card"
      tint="strong"
      className={item.description ? 'toast toast--stacked' : 'toast'}
      data-state={state}
      role={tone === 'negative' ? 'alert' : 'status'}
      onPointerEnter={pause}
      onPointerLeave={resume}
      onFocus={pause}
      onBlur={resume}
    >
      <StatusChip tone={tone} label={item.statusLabel ?? DEFAULT_STATUS[tone]} size="sm" />
      <div className="toast__body">
        <p className="toast__title">{item.title}</p>
        {item.description ? <p className="toast__desc">{item.description}</p> : null}
      </div>
      <div className="toast__actions">
        {item.action ? (
          <button
            type="button"
            className="toast__action"
            onClick={() => {
              item.action?.onClick();
              onClose();
            }}
          >
            {item.action.label}
          </button>
        ) : null}
        <button type="button" className="toast__close" aria-label="Close message" onClick={onClose}>
          <X aria-hidden="true" />
        </button>
      </div>
      {showLine ? (
        <TimeLeftLine
          className="toast__time"
          deadline={item.deadline}
          windowMs={toastWindowMs(item, duration)}
          paused={paused}
        />
      ) : null}
    </LiquidGlass>
  );
}

/**
 * Toast messages with an optional Undo action. Announced politely to screen readers. Enter: opacity
 * and an 8 px rise over --dur-base. Exit: opacity and 8 px down over 140 ms. The others glide to
 * their new places (FLIP, translateY only, --dur-move).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const elements = useRef(new Map<number, HTMLElement>());
  const lastTops = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => setItems((list) => list.map((t) => (t.id === id ? { ...t, open: false } : t))), []);
  const remove = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const dismissAll = useCallback(() => setItems((list) => list.map((t) => ({ ...t, open: false }))), []);
  const toast = useCallback((opts: ToastOptions) => {
    const id = nextId.current++;
    setItems((list) => {
      const open = list.filter((t) => t.open);
      // At most four on screen: the oldest open one leaves.
      const drop = open.length >= 4 ? open[0]?.id : undefined;
      return [...list.map((t) => (t.id === drop ? { ...t, open: false } : t)), { ...opts, id, open: true, createdAt: Date.now() }];
    });
    return id;
  }, []);

  // Stack FLIP: toasts that stay glide from their old place to the new one.
  useLayoutEffect(() => {
    const reduced = getMotionPreference() === 'reduced';
    const next = new Map<number, number>();
    elements.current.forEach((el, id) => {
      const top = el.getBoundingClientRect().top;
      next.set(id, top);
      const before = lastTops.current.get(id);
      if (reduced || before === undefined || typeof el.animate !== 'function') return;
      const dy = before - top;
      if (Math.abs(dy) < 0.5 || el.getAttribute('data-state') === 'closing') return;
      el.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: DUR.move, easing: EASE.standard });
    });
    lastTops.current = next;
  }, [items]);

  const api = useMemo(() => ({ toast, dismiss, dismissAll }), [toast, dismiss, dismissAll]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <Portal>
        <div className="toast-region" role="region" aria-label="Messages">
          {items.map((item) => (
            <ToastView
              key={item.id}
              item={item}
              onClose={() => dismiss(item.id)}
              onExited={() => remove(item.id)}
              register={(el) => {
                if (el) elements.current.set(item.id, el);
                else elements.current.delete(item.id);
              }}
            />
          ))}
        </div>
      </Portal>
    </ToastContext.Provider>
  );
}
