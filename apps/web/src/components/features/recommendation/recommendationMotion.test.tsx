import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { Recommendation } from '../../../api/types';
import { RecommendationCard, PRICE_MOVE_MS } from './RecommendationCard';
import { priceGapWords } from './PriceScale';
import { morphPicks, recTransitionName } from './listMorph';
import { UNDO_WINDOW_MS, resetDeclines } from './declineStore';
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

describe('priceGapWords (Decimal maths, plain words)', () => {
  it('says how far our estimate is from the price, in whole points', () => {
    expect(priceGapWords('0.47', '0.45')).toBe('2 points above the price');
    expect(priceGapWords('0.30', '0.29')).toBe('1 point above the price');
    expect(priceGapWords('0.12', '0.20')).toBe('8 points below the price');
    expect(priceGapWords('0.4501', '0.45')).toBe('Level with the price');
  });
  it('rounds half up on the exact decimal, never through floats', () => {
    // 0.285 - 0.280 = 0.005 -> 0.5 points -> 1 (a float sum would give 0.49999...)
    expect(priceGapWords('0.285', '0.28')).toBe('1 point above the price');
  });
  it('says nothing when a chance is missing or not a number', () => {
    expect(priceGapWords(null, '0.2')).toBeNull();
    expect(priceGapWords('0.2', undefined)).toBeNull();
    expect(priceGapWords('abc', '0.2')).toBeNull();
  });
});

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
