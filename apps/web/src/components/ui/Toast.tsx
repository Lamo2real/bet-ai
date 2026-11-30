import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { StatusChip, type StatusTone } from './StatusChip';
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
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastApi {
  toast: (opts: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DEFAULT_STATUS: Record<StatusTone, string> = {
  positive: 'Done',
  negative: 'Problem',
  warning: 'Check this',
  info: 'Note',
  neutral: 'Note',
  accent: 'New',
};

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}

function ToastView({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const tone = item.tone ?? 'positive';
  const duration = item.duration ?? (item.action ? 8000 : 5000);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useCallback(() => {
    if (duration > 0) timer.current = setTimeout(onClose, duration);
  }, [duration, onClose]);
  const stop = () => clearTimeout(timer.current);

  useEffect(() => {
    start();
    return () => clearTimeout(timer.current);
  }, [start]);

  return (
    <LiquidGlass
      variant="card"
      tint="strong"
      className="toast"
      role={tone === 'negative' ? 'alert' : 'status'}
      onPointerEnter={stop}
      onPointerLeave={start}
      onFocus={stop}
      onBlur={start}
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
    </LiquidGlass>
  );
}

/** Toast messages with an optional Undo action. Announced politely to screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const toast = useCallback((opts: ToastOptions) => {
    const id = nextId.current++;
    setItems((list) => [...list.slice(-3), { ...opts, id }]);
    return id;
  }, []);

  const api = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <Portal>
        <div className="toast-region" role="region" aria-label="Messages">
          {items.map((item) => (
            <ToastView key={item.id} item={item} onClose={() => dismiss(item.id)} />
          ))}
        </div>
      </Portal>
    </ToastContext.Provider>
  );
}
