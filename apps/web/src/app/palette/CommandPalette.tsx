import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CornerDownRight, Search, SlidersHorizontal, X } from 'lucide-react';
import { useSettings, useUpdateSettings } from '../../api/hooks';
import { errorMessage } from '../../api/client';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { FruitIcon } from '../../components/settings/FruitIcon';
import { findOrchard } from '../../components/settings/settingsTree';
import { patchFor } from '../../components/settings/paths';
import { Portal, focusableIn, useBackdropDismiss, useScrollLock } from '../../components/ui/overlay';
import { useToast } from '../../components/ui/Toast';
import { usePresence } from '../../lib/motion/usePresence';
import { DUR } from '../../lib/motion/tokens';
import { useRouteTransition } from '../useRouteTransition';
import { useViewport } from '../useViewport';
import { buildPaletteGroups, flatItems, stepIndex, type PaletteItem, type PreferenceItem } from './paletteItems';
import { shortcutLabel } from './shortcut';
import './palette.css';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  /**
   * Closes after a setting was chosen. Focus goes to the main region, not the trigger, so a quick
   * second Enter does nothing until the Settings page focuses the chosen setting.
   */
  onCloseToPage?: () => void;
  /** Called once as the exit starts: the provider puts focus back here. */
  onExitStart?: () => void;
  apple: boolean;
}

/**
 * Phones: the on-screen keyboard covers the bottom of the window but not the layout viewport, so a
 * bottom sheet would sit under it. Writes the covered height to --palette-kb on the dialog wrapper.
 */
function useKeyboardInset(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const el = ref.current;
    if (!active || !vv || !el) return;
    const update = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      el.style.setProperty('--palette-kb', `${covered}px`);
      el.style.setProperty('--palette-vvh', `${Math.round(vv.height)}px`);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [ref, active]);
}

function OptionLead({ item }: { item: PaletteItem }) {
  if (item.kind === 'setting') {
    const orchard = findOrchard(item.orchard);
    return (
      <span className="palette__lead palette__lead--orchard" style={orchard ? { ['--orchard' as string]: orchard.accent } : undefined}>
        {orchard ? <FruitIcon fruit={orchard.fruit} /> : <SlidersHorizontal />}
      </span>
    );
  }
  const Icon = item.icon;
  return (
    <span className="palette__lead">
      <Icon />
    </span>
  );
}

/**
 * Cmd or Ctrl+K: search and go to any page or setting, or set Motion and Glass effect.
 *
 * Accessible combobox in a modal dialog: focus stays in the search field, the arrow keys move the
 * active option (aria-activedescendant), Enter opens it, Escape closes and focus goes back to where
 * it was. Tab moves between the field and Close only. Glass settles: the panel moves LITE (opacity and
 * 8 px, a 16 px rise for the phone sheet) and the refraction fades on after. Reduced motion: a 120 ms
 * fade, nothing moves. Nothing here places, skips or changes a bet.
 */
export function CommandPalette({ open, onClose, onCloseToPage, onExitStart, apple }: CommandPaletteProps) {
  const presence = usePresence<HTMLDivElement>(open, {
    exitMs: DUR.exit,
    onExitStart,
  });
  const { mounted, state, ref } = presence;
  const viewport = useViewport();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const transition = useRouteTransition();
  const settingsQ = useSettings();
  const update = useUpdateSettings();
  const { toast } = useToast();

  const titleId = useId();
  const listId = useId();
  const hintId = useId();
  const baseId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  // A fresh, empty search every time it opens.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }

  useScrollLock(mounted);
  useBackdropDismiss(backdropRef, onClose, mounted);
  useKeyboardInset(wrapRef, mounted && viewport === 'phone');

  // Focus the field at once (not after the entrance): people type straight after Cmd+K.
  // Again once it is still, in case something else took focus while it entered.
  useLayoutEffect(() => {
    if (mounted && open) inputRef.current?.focus({ preventScroll: true });
  }, [mounted, open]);
  useEffect(() => {
    if (state === 'open' && ref.current && !ref.current.contains(document.activeElement)) inputRef.current?.focus({ preventScroll: true });
  }, [state, ref]);

  const groups = useMemo(() => buildPaletteGroups(query, { pathname, settings: settingsQ.data }), [query, pathname, settingsQ.data]);
  const items = useMemo(() => flatItems(groups), [groups]);
  const activeIndex = items.length === 0 ? -1 : Math.min(Math.max(active, 0), items.length - 1);
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  // Keep the active option in view while the arrow keys move it.
  useEffect(() => {
    if (activeIndex < 0) return;
    document.getElementById(`${baseId}-opt-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, baseId]);

  if (!mounted) return null;

  const setPreference = (item: PreferenceItem) => {
    const settings = settingsQ.data;
    if (!settings || item.disabled) return;
    const prev = item.path === 'appearance.motion' ? settings.appearance.motion : settings.appearance.glass;
    update.mutate(patchFor(item.path, item.value), {
      onSuccess: () =>
        toast({
          title: `Saved: ${item.settingTitle}`,
          description: item.valueLabel,
          statusLabel: 'Saved',
          tone: 'positive',
          action: {
            label: 'Undo',
            onClick: () =>
              update.mutate(patchFor(item.path, prev), {
                onError: (err) =>
                  toast({
                    title: `Couldn't put back ${item.settingTitle.toLowerCase()}`,
                    description: errorMessage(err),
                    tone: 'negative',
                  }),
              }),
          },
        }),
      onError: (err) =>
        toast({
          title: `Couldn't save ${item.settingTitle.toLowerCase()}`,
          description: errorMessage(err),
          tone: 'negative',
        }),
    });
  };

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    if (item.kind === 'preference') {
      if (item.disabled) return;
      setPreference(item);
      onClose();
      return;
    }
    if (item.kind === 'setting' && onCloseToPage) onCloseToPage();
    else onClose();
    navigate(item.to, { viewTransition: transition });
  };

  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(stepIndex(activeIndex, e.key === 'ArrowDown' ? 1 : -1, items.length));
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      const step = e.key === 'PageDown' ? 5 : -5;
      setActive(Math.min(Math.max(activeIndex + step, 0), items.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[activeIndex]);
    }
  };

  // Escape closes; Tab stays inside the dialog (the field and Close).
  const onDialogKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const focusables = focusableIn(ref.current);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const trimmed = query.trim();
  const status = items.length === 0 ? 'No results' : `${items.length} ${items.length === 1 ? 'result' : 'results'}`;
  let index = -1;

  return (
    <Portal>
      <div ref={backdropRef} className="overlay-backdrop palette-backdrop" data-state={state} role="presentation" aria-hidden="true" />
      <div ref={wrapRef} className="palette-wrap">
        <LiquidGlass
          ref={ref}
          variant="panel"
          tint="strong"
          refract={viewport === 'phone' ? 'never' : undefined}
          settling={state !== 'open'}
          className="palette"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-hidden={state === 'closing' ? true : undefined}
          inert={state === 'closing' ? true : undefined}
          data-state={state}
          onKeyDown={onDialogKey}
        >
          <h2 id={titleId} className="visually-hidden">
            Search and go to
          </h2>
          <div className="palette__handle" aria-hidden="true" />
          <div className="palette__head">
            <Search className="palette__search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              className="palette__input"
              type="text"
              role="combobox"
              aria-label="Search pages and settings"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
              aria-describedby={viewport === 'phone' ? undefined : hintId}
              placeholder="Search pages and settings"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onInputKey}
            />
            <button type="button" className="icon-button palette__close" onClick={onClose} aria-label="Close">
              <X aria-hidden="true" />
            </button>
          </div>
          <p className="visually-hidden" role="status" aria-live="polite">
            {trimmed ? status : ''}
          </p>
          <div id={listId} role="listbox" aria-label="Results" className="palette__list">
            {groups.map((group) => {
              const labelId = `${baseId}-${group.id}`;
              return (
                <div key={group.id} role="group" aria-labelledby={labelId} className="palette__group">
                  <div id={labelId} className="palette__group-label" aria-hidden="true">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    index += 1;
                    const i = index;
                    const selected = i === activeIndex;
                    const disabled = item.kind === 'preference' && item.disabled;
                    return (
                      <div
                        key={item.id}
                        id={optionId(i)}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={disabled || undefined}
                        className="palette__option"
                        data-kind={item.kind}
                        // Pointer only: the field keeps focus, so typing goes on.
                        onPointerDown={(e) => e.preventDefault()}
                        onPointerMove={() => {
                          if (!selected) setActive(i);
                        }}
                        onClick={() => choose(item)}
                      >
                        <OptionLead item={item} />
                        <span className="palette__text">
                          <span className="palette__label">{item.label}</span>
                          <span className="palette__desc">
                            {item.kind === 'setting' ? (
                              <>
                                <CornerDownRight aria-hidden="true" />
                                {item.where}
                              </>
                            ) : (
                              item.description
                            )}
                          </span>
                        </span>
                        {item.kind === 'page' && item.current ? <span className="palette__meta">You are here</span> : null}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {items.length === 0 ? (
            <p className="palette__empty">
              Nothing matches “{trimmed}”. Try a page, like “bets”, or a setting, like “limit” or “background”.
            </p>
          ) : null}
          <p id={hintId} className="palette__foot">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> to move
            </span>
            <span>
              <kbd>Enter</kbd> to open
            </span>
            <span>
              <kbd>Esc</kbd> to close
            </span>
            <span className="palette__foot-end">
              <kbd>{shortcutLabel(apple)}</kbd> opens this anywhere
            </span>
          </p>
        </LiquidGlass>
      </div>
    </Portal>
  );
}
