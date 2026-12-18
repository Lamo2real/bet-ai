import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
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
    expect(sending).toHaveTextContent('by Edgeline');
    expect(sending).not.toHaveTextContent('execution');
    // A bare state code adds nothing to the title, so the row has only the time line under it.
    expect(sending!.querySelectorAll('.f-row__sub')).toHaveLength(1);
    expect(skipped).toHaveTextContent("Don't bet (too risky)");
    expect(skipped).toHaveTextContent('by You');
    expect(skipped!.querySelectorAll('.f-row__sub')).toHaveLength(2);
  });

  it('puts feeds that are not set up in one row, connections in one table, and the log 20 at a time', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 12, i)).toISOString();
    mockApi({
      'GET /v1/system/health': () => ({
        body: {
          ...report,
          feeds: [
            ...report.feeds,
            { name: 'DEMO lineups', status: 'NOT_CONFIGURED', lastUpdateUtc: null },
            { name: 'DEMO stats', status: 'NOT_CONFIGURED', lastUpdateUtc: null },
          ],
          integrations: [
            { provider: 'DemoBook Alpha', capabilities: [{ capability: 'ODDS_FEED', status: 'SUPPORTED' }, { capability: 'BET_PLACEMENT', status: 'NOT_SUPPORTED' }] },
            { provider: 'DemoBook Beta', capabilities: [{ capability: 'ODDS_FEED', status: 'UNVERIFIED' }] },
          ],
          recentAuditEvents: Array.from({ length: 25 }, (_, i) => ({ atUtc: at(i), action: 'SETTINGS_UPDATED', actor: 'demo-user', detail: 'Demo change.' })),
        },
      }),
    });
    renderWithProviders(<HealthPage />, { route: '/health' });
    const feeds = await screen.findByRole('region', { name: 'Data feeds' });
    expect(within(feeds).getAllByText('Not set up')).toHaveLength(1);
    expect(within(feeds).getByText('DEMO lineups, DEMO stats')).toBeInTheDocument();

    const table = within(screen.getByRole('region', { name: 'Bookmaker connections' })).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Can it', 'DemoBook Alpha', 'DemoBook Beta']);
    expect(within(table).getAllByRole('row')).toHaveLength(3);

    const activity = screen.getByRole('region', { name: 'Recent activity' });
    expect(within(activity).getAllByRole('listitem')).toHaveLength(20);
    await user.click(within(activity).getByRole('button', { name: 'Show 5 more' }));
    expect(within(activity).getAllByRole('listitem')).toHaveLength(25);
    expect(within(activity).queryByRole('button', { name: /Show/ })).toBeNull();
  });
});
