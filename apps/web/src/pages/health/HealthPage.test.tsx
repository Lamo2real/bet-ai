import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import HealthPage from './HealthPage';
import { mockApi, renderWithProviders } from '../../components/features/testing/render';
import { resetDrawn } from './useDrawOnChange';

afterEach(() => {
  vi.unstubAllGlobals();
  resetDrawn();
});

const report = {
  status: 'OK',
  database: 'OK',
  version: '0.1.0',
  modelVersion: 'demo-baseline-0.1.0',
  feeds: [{ name: 'DEMO odds (made-up prices)', status: 'OK', lastUpdateUtc: new Date().toISOString() }],
  integrations: [],
  recentAuditEvents: [],
};

describe('HealthPage', () => {
  it('puts the overall status first and uses section heads (not pills) for each block', async () => {
    mockApi({ 'GET /v1/system/health': () => ({ body: report }) });
    const { container } = renderWithProviders(<HealthPage />, { route: '/health' });
    expect(await screen.findByText('All good')).toHaveAttribute('aria-live', 'polite');
    const first = container.querySelector('.f-page > *');
    expect(first).toHaveClass('health-hero');
    for (const name of ['The basics', 'Data feeds', 'Bookmaker connections', 'Recent activity']) {
      const region = screen.getByRole('region', { name });
      expect(region.querySelector('.section-head > h2')).toHaveTextContent(name);
    }
  });

  it('keeps the report on screen when a refresh fails, with a small notice and Try again', async () => {
    let fail = false;
    mockApi({
      'GET /v1/system/health': () => (fail ? { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } } } : { body: report }),
    });
    const { qc } = renderWithProviders(<HealthPage />, { route: '/health' });
    expect(await screen.findByText('All good')).toBeInTheDocument();
    fail = true;
    await act(async () => {
      await qc.refetchQueries();
    });
    await waitFor(() => expect(screen.getByText(/Couldn't refresh\. Showing what we had at \d\d:\d\d\./)).toBeInTheDocument());
    // The data stays; no full error replaces it.
    expect(screen.getByText('All good')).toBeInTheDocument();
    expect(screen.queryByText("We couldn't check the system")).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows the full error only when there is nothing to show', async () => {
    mockApi({ 'GET /v1/system/health': () => ({ status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } } }) });
    renderWithProviders(<HealthPage />, { route: '/health' });
    expect(await screen.findByText("We couldn't check the system")).toBeInTheDocument();
  });

  it('draws each check once when first shown, with the word beside it', async () => {
    mockApi({ 'GET /v1/system/health': () => ({ body: report }) });
    renderWithProviders(<HealthPage />, { route: '/health' });
    const feeds = await screen.findByRole('region', { name: 'Data feeds' });
    const chip = within(feeds).getByText('Working').closest('.status-chip')!;
    expect(chip).toHaveClass('status-chip--positive', 'status-chip--draw');
  });
});
