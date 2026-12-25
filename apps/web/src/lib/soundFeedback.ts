import { ClickSounds } from './clickSounds';

/**
 * Decides when the click sounds play, for the whole app, from one place. main.tsx installs it once.
 *
 * - A click on a button, link, toggle, tab or menu item plays the click sound.
 * - A click on a control that is off, a click that shows a validation error, and an action the server
 *   refuses play the fail sound.
 * - One sound per click: the click sound waits CLICK_WAIT_MS, and a failure in that time replaces it.
 *   A server that says no later is heard when it answers, once.
 *
 * It only listens. It never stops, delays or changes a click, so ACCEPT BET and DON'T BET work the same.
 */

/** Long enough for React to show a validation error, too short to notice. */
export const CLICK_WAIT_MS = 50;

/** A click event can follow the pointer event that already failed. */
const SAME_CLICK_MS = 100;

const CONTROL = [
  'a[href]',
  'button',
  'summary',
  'select',
  ...['button', 'checkbox', 'file', 'radio', 'reset', 'submit'].map((t) => `input[type="${t}"]`),
  ...['button', 'checkbox', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'switch', 'tab'].map(
    (r) => `[role="${r}"]`,
  ),
].join(',');

const INVALID = '[aria-invalid="true"]';

/**
 * The accept sheet's "not placed" steps. An unclear answer is not one of them (it is a warning), so it
 * never sounds like a refusal.
 */
const REFUSED = '.accept-status--negative';

let pending: ReturnType<typeof setTimeout> | undefined;
/** True once this action has played the fail sound. The next click or key press starts a new action. */
let failed = false;
let failedAt = -Infinity;

function newAction(): void {
  failed = false;
}

/** Something the person asked for did not work. Plays the fail sound, at most once per action. */
export function reportFailure(): void {
  clearTimeout(pending);
  if (failed) return;
  failed = true;
  failedAt = performance.now();
  if (!document.hidden) ClickSounds.fail();
}

/** The control under the pointer. A label counts as its control. */
function controlAt(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest(CONTROL) ?? target.closest('label')?.control ?? target.closest('input, textarea');
}

const isOff = (el: Element) => el.matches(':disabled') || el.closest('[aria-disabled="true"]') !== null;
/** Still working on the last click: a second click does nothing, and that is not a failure. */
const isBusy = (el: Element) => el.closest('[aria-busy="true"]') === el;

function submitsForm(el: Element): HTMLFormElement | null {
  return (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) && el.type === 'submit' ? el.form : null;
}

function onClick(e: MouseEvent): void {
  const control = e.target instanceof Element ? e.target.closest(CONTROL) : null;
  if (!control || isBusy(control)) return;
  if (performance.now() - failedAt > SAME_CLICK_MS) newAction();
  if (isOff(control)) {
    reportFailure();
    return;
  }
  ClickSounds.prepare();
  const invalidBefore = new Set(document.querySelectorAll(INVALID));
  const form = submitsForm(control);
  clearTimeout(pending);
  pending = setTimeout(() => {
    // A field that was already marked still counts when its form is sent again.
    const refused =
      form?.querySelector(INVALID) != null || [...document.querySelectorAll(INVALID)].some((el) => !invalidBefore.has(el));
    if (refused) reportFailure();
    else ClickSounds.click();
  }, CLICK_WAIT_MS);
}

/** Starts listening. Returns a function that stops it. */
export function installSoundFeedback(): () => void {
  const abort = new AbortController();
  const options = { capture: true, passive: true, signal: abort.signal };

  // Browsers send no click event for a disabled control, so those are caught from the pointer.
  let pressed: Element | null = null;
  window.addEventListener(
    'pointerdown',
    (e) => {
      newAction();
      pressed = e.button === 0 ? controlAt(e.target) : null;
    },
    options,
  );
  window.addEventListener(
    'pointerup',
    (e) => {
      if (pressed && pressed === controlAt(e.target) && pressed.matches(':disabled') && !isBusy(pressed)) reportFailure();
      pressed = null;
    },
    options,
  );
  window.addEventListener('keydown', (e) => !e.repeat && newAction(), options);
  window.addEventListener('click', onClick, options);

  const observer = new MutationObserver((records) => {
    const refused = records.some((r) =>
      r.type === 'attributes'
        ? (r.target as Element).matches(REFUSED) && !r.oldValue?.includes('accept-status--negative')
        : [...r.addedNodes].some((n) => n instanceof Element && (n.matches(REFUSED) || n.querySelector(REFUSED))),
    );
    if (refused) reportFailure();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
    attributeOldValue: true,
  });

  return () => {
    abort.abort();
    observer.disconnect();
    clearTimeout(pending);
    failed = false;
    failedAt = -Infinity;
  };
}
