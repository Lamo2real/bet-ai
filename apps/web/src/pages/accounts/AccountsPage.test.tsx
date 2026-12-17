import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import AccountsPage from './AccountsPage';
import type { BookmakerAccount } from '../../api/types';
import { mockApi, mockViewport, renderWithProviders } from '../../components/features/testing/render';

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

function account(over: Partial<BookmakerAccount>): BookmakerAccount {
  return {
    id: 'a1',
    provider: 'DemoBook Alpha',
    displayName: 'DemoBook Alpha (fictional)',
    connection: 'PENDING_CREDENTIALS',
    currency: 'EUR',
    balance: null,
    availableBalance: null,
    openExposure: null,
    balanceAtUtc: null,
    capabilities: [{ capability: 'ODDS_FEED', status: 'SUPPORTED' }],
    dataSource: 'DEMO',
    ...over,
  } as BookmakerAccount;
}

describe('AccountsPage', () => {
  it('shows practice money as exact figures and bookmaker accounts as quiet rows, with no connect buttons', async () => {
    mockViewport(1440);
    mockApi({
      'GET /v1/accounts': () => ({
        body: {
          accounts: [
            account({}),
            account({
              id: 'paper',
              provider: 'Paper trading',
              displayName: 'Paper wallet',
              connection: 'DEMO',
              balance: { amount: '545.88', currency: 'EUR' },
              availableBalance: { amount: '545.88', currency: 'EUR' },
              openExposure: { amount: '0.00', currency: 'EUR' },
              balanceAtUtc: '2026-12-14T06:24:21.853Z',
            }),
          ],
        },
      }),
    });
    renderWithProviders(<AccountsPage />, { route: '/accounts' });
    const wallet = await screen.findByRole('article', { name: 'Paper wallet' });
    // Screen readers get the exact server string once (the rolling copy is aria-hidden).
    // Nothing is tied up, so "Free to bet" would only repeat the balance.
    expect(within(wallet).getAllByText('EUR 545.88', { selector: '.visually-hidden' })).toHaveLength(1);
    expect(within(wallet).queryByText('Free to bet')).toBeNull();
    expect(within(wallet).getByText('EUR 0.00', { selector: '.visually-hidden' })).toBeInTheDocument();
    const row = screen.getByRole('article', { name: 'DemoBook Alpha (fictional)' });
    // The demo note is said once, in the section head, not in every row.
    expect(screen.getByText('Made-up demo accounts: nothing to connect and no money held.')).toBeInTheDocument();
    expect(within(row).queryByText('Demo account. Nothing to connect.')).toBeNull();
    expect(within(row).getByText(/What it can do/)).toBeInTheDocument();
    // Status said once: the DEMO chip, not also a "Demo account" chip.
    expect(within(row).queryByText('Demo account')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(connect|remove access)$/i })).toBeNull();
  });

  it('shows only practice (DEMO) accounts, with no hint of a later real-money stage', async () => {
    mockViewport(390);
    mockApi({
      'GET /v1/accounts': () => ({
        body: {
          accounts: [
            account({}),
            account({
              id: 'locked-live',
              provider: 'Locked Live Book',
              displayName: 'Locked Live Book (read only)',
              currency: 'USDT',
              dataSource: 'LIVE',
            }),
          ],
        },
      }),
    });
    renderWithProviders(<AccountsPage />, { route: '/accounts' });
    await screen.findByRole('article', { name: 'DemoBook Alpha (fictional)' });
    expect(screen.queryByRole('article', { name: 'Locked Live Book (read only)' })).toBeNull();
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/Locked Live Book|USDT/);
    expect(text).not.toMatch(/later stage|real bookmaker account/i);
  });
});
