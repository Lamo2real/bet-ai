import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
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

  it('draws each check once when first shown, with the word beside it', async () => {
    mockApi({ 'GET /v1/system/health': () => ({ body: report }) });
    renderWithProviders(<HealthPage />, { route: '/health' });
    const feeds = await screen.findByRole('region', { name: 'Data feeds' });
    const chip = within(feeds).getByText('Working').closest('.status-chip')!;
    expect(chip).toHaveClass('status-chip--positive', 'status-chip--draw');
  });

  it('names who did each thing in words and adds no empty line when there is nothing more to say', async () => {
    const at = new Date().toISOString();
    const recentAuditEvents = [
      { atUtc: at, actor: 'execution', action: 'BET_SUBMISSION_PENDING', detail: 'SUBMISSION_PENDING' },
      { atUtc: at, actor: 'You', action: 'RECOMMENDATION_REJECTED', detail: "DON'T BET (TOO_RISKY)" },
    ];
    mockApi({ 'GET /v1/system/health': () => ({ body: { ...report, recentAuditEvents } }) });
    renderWithProviders(<HealthPage />, { route: '/health' });
    const log = await screen.findByRole('region', { name: 'Recent activity' });
    const sending = within(log).getByText('Sending the bet').closest('li');
    const skipped = within(log).getByText('You skipped a pick').closest('li');
    expect(sending).toHaveTextContent('by bet-ai');
    expect(sending).not.toHaveTextContent('execution');
    // A bare state code adds nothing to the title, so the row has only the time line under it.
    expect(sending!.querySelectorAll('.f-row__sub')).toHaveLength(1);
    expect(skipped).toHaveTextContent("Don't bet (too risky)");
    expect(skipped).toHaveTextContent('by You');
    expect(skipped!.querySelectorAll('.f-row__sub')).toHaveLength(2);
  });
});
