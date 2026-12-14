import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BetsPage from './BetsPage';
import { demoBet, demoRecommendation } from '../../components/features/testing/fixtures';
import { mockApi, mockViewport, renderWithProviders } from '../../components/features/testing/render';

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.unstubAllGlobals();
});

function setup(width: number) {
  mockViewport(width);
  mockApi({
    'GET /v1/bets': () => ({
      body: {
        bets: [
          demoBet(),
          demoBet({ id: 'bet-demo-2', state: 'SUBMISSION_UNKNOWN', acceptedOdds: null, platformReference: null, stateReason: 'No answer yet.' }),
        ],
      },
    }),
    'GET /v1/recommendations': () => ({ body: { recommendations: [demoRecommendation()] } }),
  });
  return renderWithProviders(<BetsPage />, { route: '/bets' });
}

describe('BetsPage', () => {
  it('shows stacked cards on phones', async () => {
    setup(375);
    expect(await screen.findByTestId('bet-cards')).toBeInTheDocument();
    expect(screen.queryByTestId('bets-table')).toBeNull();
    const card = screen.getByRole('article');
    expect(within(card).getAllByText('Placed')[0]!.closest('.bet-card__top')).not.toBeNull();
    expect(within(card).getByText('PAPER-0001')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Alex Demoson: Over 0.5 shots on target' })).toHaveAttribute('href', '/picks/rec-demo-1');
  });

  it('shows a table on desktops, with history in an expander', async () => {
    const user = userEvent.setup();
    setup(1440);
    const table = await screen.findByTestId('bets-table');
    expect(screen.queryByTestId('bet-cards')).toBeNull();
    expect(within(table).getByRole('columnheader', { name: 'Your odds' })).toHaveClass('num');
    expect(within(table).getByRole('columnheader', { name: 'Stake' })).toHaveClass('num');
    // The sub-label sits in the header, so a paid-back figure carries no note of its own.
    expect(within(table).getByRole('columnheader', { name: 'Return paid back' })).toHaveClass('num');
    // Bookmaker moved into the bet's subline and the reference into History, so nothing clips.
    expect(within(table).queryByRole('columnheader', { name: 'Bookmaker' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Reference' })).toBeNull();
    const toggle = within(table).getByRole('button', { name: 'History' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(table).getByText('Paper bet recorded.')).toBeVisible();
    expect(within(table).getAllByText('PAPER-0001')[0]).toBeVisible();
  });

  it('puts unknown submissions under Problems and keeps paper and real money apart', async () => {
    const user = userEvent.setup();
    setup(1440);
    await screen.findByTestId('bets-table');
    await user.click(screen.getByRole('tab', { name: /Problems/ }));
    const table = screen.getByTestId('bets-table');
    expect(within(table).getByText('Not sure yet')).toBeInTheDocument();

    await user.click(screen.getByText(/Real money \(0\)/));
    expect(screen.getByText('No real-money bets')).toBeInTheDocument();
  });
});
