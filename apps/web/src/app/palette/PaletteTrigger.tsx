import { useRef } from 'react';
import { Search } from 'lucide-react';
import type { ViewportClass } from '../useViewport';
import { usePalette } from './PaletteProvider';
import { shortcutAria, shortcutLabel } from './shortcut';

/**
 * Top bar button that opens the command palette, with the shortcut on its face. Desktop shows the
 * word "Search"; tablet keeps it for screen readers only. Phones reach the palette from More.
 */
export function PaletteTrigger({ viewport }: { viewport: ViewportClass }) {
  const palette = usePalette();
  const ref = useRef<HTMLButtonElement>(null);
  if (!palette || viewport === 'phone') return null;
  const wide = viewport === 'desktop';
  return (
    <button
      ref={ref}
      type="button"
      className={['palette-trigger', `palette-trigger--${viewport}`].join(' ')}
      aria-haspopup="dialog"
      aria-expanded={palette.isOpen}
      aria-keyshortcuts={shortcutAria(palette.apple)}
      onClick={() => palette.open({ returnFocus: ref.current })}
    >
      <Search aria-hidden="true" />
      <span className={wide ? 'palette-trigger__label' : 'visually-hidden'}>Search</span>
      <kbd aria-hidden="true">{shortcutLabel(palette.apple)}</kbd>
    </button>
  );
}
