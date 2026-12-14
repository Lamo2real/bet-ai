import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CommandPalette } from './CommandPalette';
import { isApplePlatform, mayOpenFrom, shortcutKind } from './shortcut';

interface PaletteApi {
  isOpen: boolean;
  /** True on Mac, iPhone and iPad (Cmd), false elsewhere (Ctrl). */
  apple: boolean;
  /** Open the palette. Focus goes back to `returnFocus` when it closes (default: what had focus). */
  open: (opts?: { returnFocus?: HTMLElement | null }) => void;
  close: () => void;
}

const PaletteContext = createContext<PaletteApi | null>(null);

/** The palette, or null outside the app shell (tests that render one piece alone). */
export function usePalette(): PaletteApi | null {
  return useContext(PaletteContext);
}

/** Visible top bar trigger, the fallback focus target when the palette was opened from nowhere. */
function visibleTrigger(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>('.palette-trigger');
  return el && el.getClientRects().length > 0 ? el : null;
}

/**
 * Holds the palette state and the global shortcut: Cmd+K (Mac) or Ctrl+K (elsewhere), and "/" when
 * focus is not in a text field. Rendered once inside the app shell, so it has the router.
 */
export function PaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const apple = useMemo(() => isApplePlatform(), []);
  const returnRef = useRef<HTMLElement | null>(null);

  const open = useCallback<PaletteApi['open']>((opts) => {
    const active = document.activeElement as HTMLElement | null;
    const from = opts?.returnFocus ?? (active && active !== document.body ? active : null);
    returnRef.current = from ?? visibleTrigger();
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  // After a setting is chosen: focus waits on main#main until the Settings page focuses the setting.
  const closeToPage = useCallback(() => {
    returnRef.current = document.getElementById('main');
    setOpen(false);
  }, []);

  // Focus goes back as the exit starts, not after it (same rule as the sheets and dialogs).
  const onExitStart = useCallback(() => {
    const target = returnRef.current;
    returnRef.current = null;
    const el = target && target.isConnected ? target : visibleTrigger();
    el?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const kind = shortcutKind(e, apple);
      if (!kind) return;
      if (isOpen) {
        // Cmd+K again closes it. "/" is a normal letter in the search field.
        if (kind === 'mod-k') {
          e.preventDefault();
          setOpen(false);
        }
        return;
      }
      if (!mayOpenFrom(e.target)) return;
      e.preventDefault();
      open();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [apple, isOpen, open]);

  const api = useMemo<PaletteApi>(() => ({ isOpen, apple, open, close }), [isOpen, apple, open, close]);

  return (
    <PaletteContext.Provider value={api}>
      {children}
      <CommandPalette open={isOpen} onClose={close} onCloseToPage={closeToPage} onExitStart={onExitStart} apple={apple} />
    </PaletteContext.Provider>
  );
}
