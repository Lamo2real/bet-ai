import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import LivePage from './LivePage';
import { mockApi, renderWithProviders } from '../../components/features/testing/render';
import { resetSessionSeen } from '../../lib/motion/sessionSeen';
import type { MonitoredFixture } from '../../api/types';

afterEach(() => {
  vi.unstubAllGlobals();
  resetSessionSeen();
});

const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const MIN = 60_000;

function fixture(over: Partial<MonitoredFixture> & { id: string; status?: MonitoredFixture['fixture']['status'] }): MonitoredFixture {
  return {
    dataSource: 'DEMO',
    fixture: {
      id: over.id,
      homeTeam: 'Northbridge FC',
      awayTeam: 'Harbour City Athletic',
      competition: 'Demo Premier Division',
      kickoffUtc: iso(30 * MIN),
      status: over.status ?? 'SCHEDULED',
    },
    formationHome: '4-4-2',
    formationAway: null,
    lineupStatus: 'EXPECTED',
    lineupUpdatedAtUtc: iso(-5 * MIN),
    roleChanges: [
      {
        player: { id: 'p1', name: 'Callum Reade', team: 'Northbridge FC', usualPosition: 'CB' },
        matchRole: {
          certainty: 'UNCERTAIN',
          observedAtUtc: iso(-5 * MIN),
          position: 'ST',
          roleDescription: 'Striker',
          source: 'DEMO press reports',
        },
      },
    ],
    ...over,
  } as MonitoredFixture;
}

describe('LivePage', () => {
  it('says every status with an icon and a word, marks the big role change and keeps the DEMO chip', async () => {
    mockApi({
      'GET /v1/fixtures': () => ({
        body: {
          fixtures: [
            fixture({ id: 'f1' }),
            fixture({ id: 'f2', status: 'POSTPONED', lineupStatus: 'UNKNOWN', lineupUpdatedAtUtc: null, roleChanges: [] }),
          ],
        },
      }),
    });
    renderWithProviders(<LivePage />, { route: '/live' });
    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(2);
    const [first, moved] = cards as [HTMLElement, HTMLElement];
    // Coming up says "not started" once in its title, not on every card.
    expect(within(first).queryByText('Not started')).toBeNull();
    expect(within(moved).getByText('Postponed')).toBeInTheDocument();
    expect(within(first).getByText('Demo')).toBeInTheDocument();
    // Lineup expected: the neutral expected tone with its own icon (not colour alone).
    const lineup = within(first).getByText('Lineup expected').closest('.status-chip')!;
    expect(lineup).toHaveClass('status-chip--expected');
    expect(lineup.querySelector('.status-chip__icon svg')).not.toBeNull();
    expect(within(moved).getByText('No lineup yet').closest('.status-chip')).toHaveClass('status-chip--warning');
    // The big role change carries the amber rule and enters once.
    const row = within(first).getByText('Callum Reade', { exact: false }).closest('li')!;
    expect(row).toHaveClass('is-big');
    expect(row).toHaveAttribute('data-enter');
    expect(within(row).getByText('Not sure').closest('.status-chip')).toHaveClass('status-chip--warning');
  });

  it('shows "Expired" with an icon once the lineup news is older than its window', async () => {
    mockApi({
      'GET /v1/fixtures': () => ({ body: { fixtures: [fixture({ id: 'f3', lineupUpdatedAtUtc: iso(-20 * MIN) })] } }),
    });
    renderWithProviders(<LivePage />, { route: '/live' });
    const expired = await screen.findByText('Lineup out of date.');
    const words = expired.closest('.live-fresh')!;
    expect(words).toHaveClass('is-expired');
    expect(words.querySelector('svg')).not.toBeNull();
    expect(words.querySelector('.live-fresh__line')).toHaveAttribute('aria-hidden', 'true');
  });

  it('never says "Expired" on a match that is live or finished: a lineup does not go stale during or after a match', async () => {
    mockApi({
      'GET /v1/fixtures': () => ({
        body: {
          fixtures: [
            fixture({ id: 'f4', status: 'LIVE', lineupStatus: 'CONFIRMED', lineupUpdatedAtUtc: iso(-90 * MIN) }),
            fixture({ id: 'f5', status: 'FINISHED', lineupStatus: 'CONFIRMED', lineupUpdatedAtUtc: iso(-300 * MIN) }),
          ],
        },
      }),
    });
    renderWithProviders(<LivePage />, { route: '/live' });
    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(within(card).queryByText('Lineup out of date.')).toBeNull();
      expect(card.querySelector('.live-fresh__line')).toBeNull();
      expect(within(card).getByText(/^Lineup updated .+ ago$/)).toBeInTheDocument();
    }
  });

  it('moves a match whose kick-off time has passed out of "Coming up"', async () => {
    const at = (id: string, ms: number) => {
      const f = fixture({ id });
      return { ...f, fixture: { ...f.fixture, homeTeam: id, kickoffUtc: iso(ms) } };
    };
    mockApi({
      'GET /v1/fixtures': () => ({ body: { fixtures: [at('Past Town', -5 * MIN), at('Later Town', 30 * MIN)] } }),
    });
    renderWithProviders(<LivePage />, { route: '/live' });
    const coming = await screen.findByRole('region', { name: 'Coming up' });
    expect(within(coming).getByRole('article', { name: /Later Town/ })).toBeInTheDocument();
    expect(within(coming).queryByRole('article', { name: /Past Town/ })).toBeNull();
    const due = screen.getByRole('region', { name: 'Start time has passed' });
    expect(within(due).getByRole('article', { name: /Past Town/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Playing now' })).toBeNull();
  });
});
