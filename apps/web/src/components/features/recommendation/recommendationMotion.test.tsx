import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { Recommendation } from '../../../api/types';
import { RecommendationCard, PRICE_MOVE_MS } from './RecommendationCard';
import { morphPicks, recTransitionName } from './listMorph';
import { UNDO_WINDOW_MS, getDeclineDeadline, resetDeclines } from './declineStore';
import { demoOverview, demoRecommendation } from '../testing/fixtures';
import { mockApi, renderWithProviders } from '../testing/render';

/** The document with startViewTransition as a plain, optional slot the tests can stub. */
const looseDoc = () => document as unknown as { startViewTransition?: unknown };

afterEach(() => {
  resetDeclines();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
});

function api() {
  return mockApi({
    'GET /v1/overview': () => ({ body: demoOverview() }),
    'POST /v1/recommendations/rec-demo-1/reject': () => ({ body: { ok: true } }),
  });
}

describe('listMorph', () => {
  it('makes a valid view-transition name from any id', () => {
    expect(recTransitionName('rec-demo-1')).toBe('rec-rec-demo-1');
    expect(recTransitionName('a b/c:d', 'odds')).toBe('rec-odds-a_b_c_d');
  });

  it('reduced motion: runs the update at once and starts no view transition', async () => {
    document.documentElement.dataset.motion = 'reduced';
    const start = vi.fn();
    looseDoc().startViewTransition = start;
    const scope = document.createElement('div');
    scope.innerHTML = '<div data-rec-id="a"></div>';
    const update = vi.fn();
    const done = morphPicks(scope, update);
    expect(update).toHaveBeenCalledTimes(1); // synchronously, before anything else
    await done;
    expect(start).not.toHaveBeenCalled();
    expect(scope.querySelector<HTMLElement>('[data-rec-id]')!.style.getPropertyValue('view-transition-name')).toBe('');
    delete looseDoc().startViewTransition;
  });

  it('with the View Transitions API: names only for the transition, then cleans up', async () => {
    document.documentElement.dataset.motion = 'full';
    let captured = '';
    looseDoc().startViewTransition = (cb: () => void) => {
      captured = document.querySelector<HTMLElement>('[data-rec-id="x"]')!.style.getPropertyValue('view-transition-name');
      cb();
      return { finished: Promise.resolve() };
    };
    const scope = document.createElement('div');
    scope.innerHTML = '<div data-rec-id="x"></div>';
    document.body.append(scope);
    const update = vi.fn();
    await morphPicks(scope, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(captured).toBe('rec-x');
    expect(scope.querySelector<HTMLElement>('[data-rec-id]')!.style.getPropertyValue('view-transition-name')).toBe('');
    expect(document.documentElement.dataset.vt).toBeUndefined();
    scope.remove();
    delete looseDoc().startViewTransition;
  });
});

/** Card whose odds the test can change, like a refetch would. */
let setRec: (r: Recommendation) => void = () => undefined;
function Harness({ initial }: { initial: Recommendation }) {
  const [rec, set] = useState(initial);
  setRec = set;
  return <RecommendationCard rec={rec} />;
}

describe('odds change on a card', () => {
  it('rolls to the exact new string, says which way for 3 s, and decides the way with Decimal.cmp', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api();
    const base = demoRecommendation();
    renderWithProviders(<Harness initial={{ ...base, quote: { ...base.quote, odds: '9.50' } }} />);
    const card = screen.getByRole('article', { name: /Alex Demoson/ });
    const odds = card.querySelector('.rec-card__odds') as HTMLElement;
    // "10.00" is a higher price than "9.50", although it sorts lower as text.
    act(() => setRec({ ...base, quote: { ...base.quote, odds: '10.00' } }));
    // Screen readers get one polite region with the final string only.
    const live = odds.querySelector('[aria-live="polite"]')!;
    expect(live).toHaveTextContent(/^10\.00$/);
    // The moving copy lands on the exact server string (characters in order), and is aria-hidden.
    const roll = odds.querySelector('.tick-figure__roll')!;
    expect(roll).toHaveAttribute('aria-hidden', 'true');
    expect([...roll.querySelectorAll('.tick-figure__new')].map((n) => n.textContent).join('')).toBe('10.00');
    const note = card.querySelector('.rec-card__move')!;
    expect(note).toHaveTextContent('Price went up from 9.50');
    expect(note).toHaveAttribute('aria-hidden', 'true');
    await act(async () => {
      vi.advanceTimersByTime(PRICE_MOVE_MS + 10);
    });
    expect(card.querySelector('.rec-card__move')).toBeNull();
  });

  it('a drop says "down"', () => {
    api();
    const base = demoRecommendation();
    renderWithProviders(<Harness initial={base} />);
    act(() => setRec({ ...base, quote: { ...base.quote, odds: '4.40' } }));
    expect(document.querySelector('.rec-card__move')).toHaveTextContent('Price went down from 5.00');
  });

  it('reduced motion: the figure does not roll, and still lands on the exact string', () => {
    document.documentElement.dataset.motion = 'reduced';
    api();
    const base = demoRecommendation();
    renderWithProviders(<Harness initial={base} />);
    act(() => setRec({ ...base, quote: { ...base.quote, odds: '5.25' } }));
    const fig = document.querySelector('.rec-card__odds .tick-figure')!;
    expect(fig).toHaveAttribute('data-frozen');
    expect(fig.querySelectorAll('.tick-figure__old')).toHaveLength(0);
    expect([...fig.querySelectorAll('.tick-figure__new')].map((n) => n.textContent).join('')).toBe('5.25');
  });
});

describe("DON'T BET skipped row", () => {
  it('says it once, keeps the count aria-hidden, drains a line from the store deadline and ends on "Skipped"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api();
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await user.click(screen.getByRole('button', { name: /don't bet/i }));
    const row = screen.getByRole('article', { name: /Skipped: Alex Demoson/ });
    expect(within(row).getByRole('status')).toHaveTextContent('No bet placed. Undo is open for 10 seconds.');
    const secs = row.querySelector('.rec-skipped__secs')!;
    expect(secs.closest('[aria-hidden="true"]')).not.toBeNull();
    const line = row.querySelector('.time-left')!;
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(within(row).getByRole('button', { name: 'Undo' })).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 50);
    });
    const after = screen.getByRole('article', { name: /Skipped: Alex Demoson/ });
    expect(within(after).getByRole('status')).toHaveTextContent('Undo is no longer possible.');
    expect(within(after).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(after.querySelector('.rec-skipped__slot')).toHaveTextContent('Skipped');
    expect(after.querySelector('.time-left')).toBeNull();
  });

  it('a second tap before the morph swaps the card in cannot move the deadline or add a toast', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    document.documentElement.dataset.motion = 'full';
    // A view transition that has captured the old frame but not yet run the update: the full card,
    // with its buttons, is still in the DOM.
    let update: (() => void) | undefined;
    looseDoc().startViewTransition = (cb: () => void) => {
      update = cb;
      return { finished: new Promise<void>(() => undefined) };
    };
    api();
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    const skip = screen.getByRole('button', { name: /don't bet/i });
    await user.click(skip);
    const deadline = getDeclineDeadline('rec-demo-1');
    expect(deadline).toBeDefined();
    // The card is leaving: both decisions are off until the skipped row replaces it.
    expect(skip).toBeDisabled();
    expect(screen.getByRole('button', { name: /accept bet/i })).toBeDisabled();
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await user.click(skip);
    // Even a call that gets past the disabled button does nothing while the skip exists.
    skip.removeAttribute('disabled');
    skip.click();
    expect(getDeclineDeadline('rec-demo-1')).toBe(deadline);
    expect(screen.getAllByText('Skipped. No bet placed.')).toHaveLength(1);
    act(() => update?.());
    expect(screen.getByRole('article', { name: /Skipped: Alex Demoson/ })).toBeInTheDocument();
    delete looseDoc().startViewTransition;
  });

  it('the toast offers Undo only until the store deadline, and hovering it does not stretch the window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    api();
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await user.click(screen.getByRole('button', { name: /don't bet/i }));
    const toast = screen.getByText('Skipped. No bet placed.').closest('.toast') as HTMLElement;
    await user.hover(toast);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 400);
    });
    expect(screen.queryByText('Skipped. No bet placed.')).toBeNull();
  });
});

describe('a pick that ran out of time', () => {
  it('stays in place with a clock and the words, and has no decision buttons', () => {
    api();
    const rec = demoRecommendation({ expiresAtUtc: new Date(Date.now() - 60_000).toISOString() });
    renderWithProviders(<RecommendationCard rec={rec} />);
    const card = screen.getByRole('article', { name: /Alex Demoson/ });
    expect(card).toHaveAttribute('data-expired');
    expect(card.querySelector('.rec-card__ran-out')).toHaveTextContent(/^Ran out of time\./);
    expect(card.querySelector('.rec-card__ran-out svg')).not.toBeNull();
    expect(within(card).queryByRole('button', { name: /accept bet/i })).toBeNull();
    expect(within(card).queryByRole('button', { name: /don't bet/i })).toBeNull();
  });
});

describe('pick to detail shared names', () => {
  it('a modified click sets no names, and a plain click takes them off again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api();
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} listIndex={0} />);
    const link = screen.getByRole('link', { name: /open full details/i });
    const odds = document.querySelector<HTMLElement>('.rec-card__odds')!;
    const named = () => odds.style.getPropertyValue('view-transition-name');
    // Ctrl or Cmd click opens a new tab: this page stays, so nothing may be named.
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
    expect(named()).toBe('');
    // A plain click names the parts for the route transition...
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(named()).toBe(recTransitionName('rec-demo-1', 'odds'));
    // ...and if the card is still here afterwards (no navigation), the names go.
    await act(async () => {
      vi.advanceTimersByTime(1100);
    });
    expect(named()).toBe('');
  });
});
