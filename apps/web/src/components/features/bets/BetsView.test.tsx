import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BetCards, BetHistory, BetsTable, closingLineSentence } from './BetsView';
import { resetSessionSeen } from '../../../lib/motion/sessionSeen';
import { demoBet } from '../testing/fixtures';
import { renderWithProviders } from '../testing/render';
import { MemoryRouter } from 'react-router-dom';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const settled = (over: Parameters<typeof demoBet>[0] = {}) =>
  demoBet({
    state: 'SETTLED',
    result: 'WON',
    acceptedOdds: '2.40',
    requestedOdds: '2.40',
    payout: { amount: '12.00', currency: 'EUR' },
    openingOdds: '2.30',
    closingOdds: '2.20',
    clv: '0.0909',
    fairClv: '0.0462',
    marginAtClose: '0.0428',
    closingLineStatus: 'RECORDED',
    ...over,
  });

describe('closingLineSentence', () => {
  it('says how the odds you took compare with the final price', () => {
    expect(closingLineSentence(settled())).toBe('Opening 2.30, you took 2.40, final 2.20: you beat the final price by 9%');
  });

  it('says so plainly, from your side, when the final price was better', () => {
    // 2.00 / 2.20 - 1 = -9.09%: your odds were 9% worse (2.20 is 10% above 2.00, so not "9% better").
    expect(closingLineSentence(settled({ acceptedOdds: '2.00', closingOdds: '2.20', clv: '-0.0909' }))).toBe(
      'Opening 2.30, you took 2.00, final 2.20: your odds were 9% worse than the final price',
    );
  });

  it('calls a tiny difference a match', () => {
    expect(closingLineSentence(settled({ closingOdds: '2.39', clv: '0.0042' }))).toBe(
      'Opening 2.30, you took 2.40, final 2.39: you matched the final price',
    );
  });

  it('leaves out an unknown opening price', () => {
    expect(closingLineSentence(settled({ openingOdds: null }))).toBe('You took 2.40, final 2.20: you beat the final price by 9%');
  });

  it('explains a missing final price and stays quiet for open bets', () => {
    expect(closingLineSentence(settled({ closingOdds: null, clv: null }))).toMatch(/No final price was recorded/);
    expect(closingLineSentence(demoBet())).toBeNull();
  });

  it('tells a record not worked out yet, or that failed, apart from a missing final price', () => {
    const blank = { openingOdds: null, closingOdds: null, clv: null, fairClv: null, marginAtClose: null };
    expect(closingLineSentence(settled({ ...blank, closingLineStatus: 'PENDING' }))).toBe(
      'The final price for this bet has not been worked out yet.',
    );
    expect(closingLineSentence(settled({ ...blank, closingLineStatus: 'FAILED' }))).toBe(
      'The final price for this bet could not be worked out.',
    );
  });
});

describe('ClosingLine in My bets', () => {
  it('shows the line on a settled bet card, with an explanation that mentions the margin', async () => {
    const user = userEvent.setup();
    renderWithProviders(<BetCards bets={[settled(), demoBet({ id: 'bet-open' })]} recs={new Map()} />);
    const rows = screen.getAllByTestId('bet-clv');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('you beat the final price by 9%');
    await user.click(within(rows[0]!).getByRole('button', { name: /Beating the final price/ }));
    const note = within(rows[0]!).getByRole('note');
    expect(note).toHaveTextContent(/more than the bookmaker's margin/);
    expect(note).toHaveTextContent("On this market the bookmaker's margin at the close was 4.3%.");
    expect(note).toHaveTextContent('your odds were 4.6% better than the fair final price');
  });

  it('adds a full-width row under a settled bet in the table', () => {
    renderWithProviders(<BetsTable bets={[settled(), demoBet({ id: 'bet-open' })]} recs={new Map()} />);
    const table = screen.getByTestId('bets-table');
    const row = within(table).getByTestId('bet-clv');
    expect(row.closest('td')).toHaveAttribute('colspan', '7');
    expect(row).toHaveTextContent('Opening 2.30, you took 2.40, final 2.20');
  });
});

describe('BetsTable motion and layout', () => {
  it('staggers rows on the first data of the session only, never again (refetch, tab switch)', () => {
    resetSessionSeen();
    const first = renderWithProviders(<BetsTable bets={[settled()]} recs={new Map()} />);
    expect(first.container.querySelector('tbody')).toHaveClass('enter-stagger');
    first.unmount();
    const again = renderWithProviders(<BetsTable bets={[settled()]} recs={new Map()} />);
    expect(again.container.querySelector('tbody')).not.toHaveClass('enter-stagger');
  });

  it('drops the stagger class once the first rise is over, so a row added later never rises', () => {
    vi.useFakeTimers();
    try {
      resetSessionSeen();
      const { container } = renderWithProviders(<BetCards bets={[settled()]} recs={new Map()} />);
      expect(container.querySelector('.bet-cards')).toHaveClass('enter-stagger');
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(container.querySelector('.bet-cards')).not.toHaveClass('enter-stagger');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every figure of a row free of a note that repeats the header', () => {
    renderWithProviders(<BetsTable bets={[settled()]} recs={new Map()} />);
    const ret = within(screen.getByTestId('bets-table')).getByText('EUR 12.00', { selector: '.figure' });
    expect(ret.closest('td')?.querySelector('.bets-sub')).toBeNull();
  });

  it('says a finished card\'s status once: no reason sentence that repeats the result and payout', () => {
    renderWithProviders(
      <BetCards
        bets={[
          settled({ stateReason: 'Won. Paid EUR 12.00.' }),
          demoBet({ id: 'bet-u', state: 'SUBMISSION_UNKNOWN', acceptedOdds: null, stateReason: 'No answer yet.' }),
        ]}
        recs={new Map()}
      />,
    );
    expect(screen.queryByText('Won. Paid EUR 12.00.')).toBeNull();
    expect(screen.getByText('No answer yet.')).toBeInTheDocument();
  });

  it('says the state once as plain text and keeps the result as the one chip', () => {
    renderWithProviders(<BetsTable bets={[settled()]} recs={new Map()} />);
    const table = screen.getByTestId('bets-table');
    expect(within(table).getByText('Finished').closest('.bet-state')).not.toBeNull();
    expect(within(table).getByText('Won').closest('.status-chip')).not.toBeNull();
    expect(table.querySelectorAll('tbody tr:first-child .status-chip')).toHaveLength(1);
  });

  it('cross-fades a result that changed on a refetch, and nothing on the first paint', () => {
    const open = demoBet({ id: 'bet-x', state: 'BOOKMAKER_ACCEPTED', result: null });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (b: ReturnType<typeof demoBet>) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <BetsTable bets={[b]} recs={new Map()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { container, rerender } = render(ui(open));
    expect(container.querySelector('.bets-swap')).toBeNull();
    rerender(ui({ ...settled({ id: 'bet-x' }) }));
    const swapped = [...container.querySelectorAll('.bets-swap')];
    expect(swapped.length).toBeGreaterThan(0);
    expect(swapped.some((el) => el.textContent?.includes('Won'))).toBe(true);
  });

  it('right-aligns the figures in mono and keeps the exact strings', () => {
    renderWithProviders(<BetsTable bets={[settled()]} recs={new Map()} />);
    const table = screen.getByTestId('bets-table');
    const odds = within(table).getByText('2.40', { selector: '.figure' });
    expect(odds.closest('td')).toHaveClass('num');
    expect(within(table).getByText('EUR 12.00', { selector: '.figure' })).toBeInTheDocument();
  });
});

describe('BetHistory', () => {
  it('names the routine wait for your OK in neutral words, never as a second OK', () => {
    const t = new Date().toISOString();
    renderWithProviders(
      <BetHistory
        bet={demoBet({
          history: [
            { from: null, to: 'CREATED', atUtc: t, reason: null },
            { from: 'CREATED', to: 'AWAITING_USER', atUtc: t, reason: 'Waiting for your decision.' },
            { from: 'AWAITING_USER', to: 'ACCEPTED_BY_USER', atUtc: t, reason: null },
            { from: 'ACCEPTED_BY_USER', to: 'BOOKMAKER_ACCEPTED', atUtc: t, reason: 'Paper bet recorded.' },
          ],
        })}
      />,
    );
    const list = screen.getByRole('list');
    expect(within(list).getByText('Waiting for your OK')).toBeInTheDocument();
    expect(within(list).getByText('You said yes')).toBeInTheDocument();
    expect(list.textContent ?? '').not.toMatch(/again/i);
  });
});
