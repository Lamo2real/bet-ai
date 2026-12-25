import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../app/App';
import { ClickSounds } from './clickSounds';
import { CLICK_WAIT_MS, installSoundFeedback, reportFailure } from './soundFeedback';

let stop: () => void;
let click: ReturnType<typeof vi.spyOn>;
let fail: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  click = vi.spyOn(ClickSounds, 'click').mockImplementation(() => {});
  fail = vi.spyOn(ClickSounds, 'fail').mockImplementation(() => {});
  stop = installSoundFeedback();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;

/** A real press: pointer down, pointer up, then click (which browsers leave out for a disabled control). */
function press(el: HTMLElement) {
  el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  el.click();
}
const settle = () => vi.advanceTimersByTimeAsync(CLICK_WAIT_MS);
const heard = () => ({ click: click.mock.calls.length, fail: fail.mock.calls.length });

describe('clicks', () => {
  it.each([
    ['a button', '<button><svg></svg><span id="t">Save</span></button>'],
    ['a link', '<a id="t" href="#x">Go</a>'],
    ['a switch', '<div id="t" role="switch"></div>'],
    ['a tab', '<div id="t" role="tab"></div>'],
    ['a menu item', '<div id="t" role="menuitem"></div>'],
    ['a label with its checkbox', '<label><input type="checkbox"><b id="t">Yes</b></label>'],
  ])('%s plays the click sound once', async (_name, html) => {
    document.body.innerHTML = html;
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 1, fail: 0 });
  });

  it('plain text is silent', async () => {
    document.body.innerHTML = '<p id="t">Text</p>';
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 0 });
  });
});

describe('controls that are off', () => {
  it.each([
    ['disabled', '<button id="t" disabled>Save</button>'],
    ['aria-disabled', '<button id="t" aria-disabled="true">Save</button>'],
    ['in a disabled fieldset', '<fieldset disabled><button id="t">Save</button></fieldset>'],
    ['the label of a disabled radio', '<label><input type="radio" disabled><b id="t">Real money</b></label>'],
  ])('%s: only the fail sound, once', async (_name, html) => {
    document.body.innerHTML = html;
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 1 });
  });

  it('a second click on a busy button is silent', async () => {
    document.body.innerHTML = '<button id="t" aria-disabled="true" aria-busy="true">Saving</button>';
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 0 });
  });
});

describe('validation errors', () => {
  it('sending a form with a mistake plays only the fail sound, every time', async () => {
    document.body.innerHTML = '<form><input id="f"><button id="t" type="submit">Send</button></form>';
    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      $('#f').setAttribute('aria-invalid', 'true');
    });
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 1 });
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 2 });
  });

  it('an old mistake elsewhere does not spoil another click', async () => {
    document.body.innerHTML = '<input aria-invalid="true"><button id="t">Other</button>';
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 1, fail: 0 });
  });
});

describe('refused actions', () => {
  it('a refusal at once replaces the click sound', async () => {
    document.body.innerHTML = '<button id="t">Save</button>';
    $('#t').addEventListener('click', () => reportFailure());
    press($('#t'));
    await settle();
    expect(heard()).toEqual({ click: 0, fail: 1 });
  });

  it('a refusal later is heard once, however often it is reported', async () => {
    document.body.innerHTML = '<button id="t">Save</button>';
    press($('#t'));
    await settle();
    reportFailure();
    reportFailure();
    expect(heard()).toEqual({ click: 1, fail: 1 });
  });

  it('a failed mutation is a refusal, unless it is marked quiet', async () => {
    const run = (meta?: Record<string, unknown>) => {
      const qc = createQueryClient();
      return qc
        .getMutationCache()
        .build(qc, { mutationFn: () => Promise.reject(new Error('no')), meta })
        .execute(undefined)
        .catch(() => {});
    };
    await run({ quietFailure: true });
    expect(heard().fail).toBe(0);
    await run();
    expect(heard().fail).toBe(1);
  });

  it('the accept sheet buzzes for "not placed", never for "not sure yet"', async () => {
    document.body.innerHTML = '<div id="s" class="accept-status"></div>';
    $('#s').className = 'accept-status accept-status--warning';
    await settle();
    expect(heard().fail).toBe(0);
    $('#s').className = 'accept-status accept-status--negative';
    await settle();
    expect(heard().fail).toBe(1);
  });
});
