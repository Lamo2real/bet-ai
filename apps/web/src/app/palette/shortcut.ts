/** Keyboard shortcut rules for the command palette. Pure functions of the event, so they are easy to test. */

/** Mac, iPhone and iPad use Cmd (metaKey); everything else uses Ctrl. */
export function isApplePlatform(nav: Pick<Navigator, 'platform' | 'userAgent'> | undefined = globalThis.navigator): boolean {
  if (!nav) return false;
  const data = (nav as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = data?.platform || nav.platform || nav.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** The words on the trigger and in the help line: "⌘K" or "Ctrl K". */
export function shortcutLabel(apple: boolean): string {
  return apple ? '⌘K' : 'Ctrl K';
}

/** aria-keyshortcuts value for the trigger. */
export function shortcutAria(apple: boolean): string {
  return apple ? 'Meta+K' : 'Control+K';
}

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
]);

/** True where typing or text editing owns the keys: text fields, text areas, selects, contenteditable. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has(((el as HTMLInputElement).getAttribute('type') ?? '').toLowerCase());
  const role = el.getAttribute('role');
  return role === 'textbox' || role === 'combobox' || role === 'searchbox' || role === 'spinbutton';
}

export type ShortcutKind = 'mod-k' | 'slash' | null;

/** Which palette shortcut this key press is, if any. Cmd+K on Apple, Ctrl+K elsewhere, or a plain "/". */
export function shortcutKind(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'>,
  apple: boolean,
): ShortcutKind {
  if (e.isComposing) return null;
  const key = e.key.toLowerCase();
  if (key === 'k' && !e.altKey && !e.shiftKey && (apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return 'mod-k';
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) return 'slash';
  return null;
}

/**
 * Should a shortcut open the palette now? Never from a text field (the browser and text editing own
 * Cmd+K, Ctrl+K and "/" there) and never over another modal: the palette never opens on top of the
 * ACCEPT BET sheet, a confirmation or any other dialog.
 */
export function mayOpenFrom(target: EventTarget | null, doc: Document = document): boolean {
  if (isEditableTarget(target)) return false;
  // A dialog that is already leaving (aria-hidden while its exit runs) does not count.
  return doc.querySelector('[aria-modal="true"]:not([aria-hidden="true"])') === null;
}
