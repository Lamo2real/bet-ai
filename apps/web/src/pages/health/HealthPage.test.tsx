import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import HealthPage from './HealthPage';
import { mockApi, renderWithProviders } from '../../components/features/testing/render';
import { resetSessionSeen } from '../../lib/motion/sessionSeen';

afterEach(() => {
  vi.unstubAllGlobals();
  resetSessionSeen();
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
      expect(region.querySelector('.f-section__head h2')).toHaveTextContent(name);
    }
  });

  it('draws each check once when first shown, with the word beside it', async () => {
    mockApi({ 'GET /v1/system/health': () => ({ body: report }) });
    renderWithProviders(<HealthPage />, { route: '/health' });
    const feeds = await screen.findByRole('region', { name: 'Data feeds' });
    const chip = within(feeds).getByText('Working').closest('.status-chip')!;
    expect(chip).toHaveClass('status-chip--positive', 'status-chip--draw');
  });
});
