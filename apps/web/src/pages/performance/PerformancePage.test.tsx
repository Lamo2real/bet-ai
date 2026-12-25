import { afterEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import PerformancePage from './PerformancePage';
import type { CalibrationBucket, EdgeSummary, StrategyPerformance } from '../../api/types';
import { mockApi, mockViewport, renderWithProviders } from '../../components/features/testing/render';

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

const tooEarly = {
  code: 'TOO_EARLY' as const,
  reason: 'Too early to tell: 312 of about 500 bets with a closing price.',
  basis: 'FAIR_CLV' as const,
  bets: 312,
  minBets: 500,
};

function strategy(over: Partial<StrategyPerformance> = {}): StrategyPerformance {
  return {
    strategyKey: 'defender-to-attacker',
    strategyName: 'Defender to attacker',
    recommendations: 400,
    accepted: 330,
    notTaken: 41,
    settled: 312,
    wins: 160,
    roi: '0.0310',
    brierScore: '0.2300',
    avgClosingLineValue: '0.0420',
    sampleSizeWarning: false,
    clvCount: 312,
    clvSampleWarning: false,
    clvSharePositive: '0.6100',
    clvInterval: { lower: '0.0300', upper: '0.0540' },
    fairClvCount: 312,
    fairClvSampleWarning: false,
    fairClv: '0.0120',
    fairClvInterval: { lower: '0.0010', upper: '0.0230' },
    avgMarginAtClose: '0.0450',
    beatsMargin: true,
    roiInterval: { lower: '-0.0800', upper: '0.1400' },
    winRateInterval: { lower: '0.4580', upper: '0.5680' },
    avgOdds: '2.0000',
    betsNeeded: 2496,
    betsNeededBasis: 'PLANNING_EDGE',
    betsNeededEdge: '0.0400',
    progress: '0.1250',
    logLoss: '0.6720',
    verdict: tooEarly,
    ...over,
  };
}

function overall(over: Partial<EdgeSummary> = {}): EdgeSummary {
  return {
    settled: 312,
    clvCount: 312,
    clvSampleWarning: false,
    avgClosingLineValue: '0.0420',
    clvInterval: { lower: '0.0300', upper: '0.0540' },
    fairClvCount: 312,
    fairClvSampleWarning: false,
    fairClv: '0.0120',
    fairClvInterval: { lower: '0.0010', upper: '0.0230' },
    beatsMargin: true,
    avgOdds: '2.0000',
    betsNeeded: 2496,
    betsNeededBasis: 'PLANNING_EDGE',
    betsNeededEdge: '0.0400',
    progress: '0.1250',
    verdict: tooEarly,
    ...over,
  };
}

function setup(width: number, strategies: StrategyPerformance[], summary: EdgeSummary = overall(), calibration: CalibrationBucket[] = []) {
  mockViewport(width);
  mockApi({
    'GET /v1/performance': () => ({ body: { strategies, overall: summary, notTaken: 57, calibration } }),
  });
  return renderWithProviders(<PerformancePage />, { route: '/performance' });
}

describe('PerformancePage quiet parts', () => {
  it('names strategies with no picks in one line, and waits for 20 estimates before the chart', async () => {
    setup(1440, [strategy(), strategy({ strategyKey: 'idle', strategyName: 'Idle demo strategy', recommendations: 0, accepted: 0, settled: 0, wins: 0 })]);
    expect(await screen.findByText('No picks yet: Idle demo strategy.')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).queryByText('Idle demo strategy')).toBeNull();
    expect(screen.getByText(/The chart needs about 20 estimates on finished matches/)).toBeInTheDocument();
  });

  it('shows the server count of picks not taken, per strategy and once in the notice', async () => {
    setup(1440, [strategy()]);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('41')).toBeInTheDocument();
    expect(screen.getByText(/ran out of time \(57 so far\)/)).toBeInTheDocument();
  });

  it('says the chart is about estimates on finished matches, not only bets', async () => {
    setup(1440, [strategy()], overall(), [{ bucket: '40 to 50%', predicted: '0.4500', observed: '0.4400', count: 3 }]);
    expect(await screen.findByText(/estimates on finished matches, also for picks you did not bet on/)).toBeInTheDocument();
    expect(screen.getByText(/3 so far\./)).toBeInTheDocument();
  });

  it('leaves a missing figure empty on screen but says it to a screen reader', async () => {
    setup(1440, [strategy({ roi: null })]);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Not available')).toHaveClass('visually-hidden');
  });
});

describe('PerformancePage evidence', () => {
  it('answers "Is there an edge?" with progress, the verdict and the margin', async () => {
    setup(1440, [strategy()]);
    const panel = await screen.findByRole('region', { name: 'Is there an edge?' });
    expect(within(panel).getByText('Too early to tell')).toBeInTheDocument();
    expect(within(panel).getByText('312 of about 2,500 needed')).toBeInTheDocument();
    // The sample-size ruler: one log scale up to the target, the count said in words.
    expect(within(panel).getByRole('img', { name: /Finished bets, on a scale from 1 to about 2,500 needed\. You are here: 312 finished bets/ })).toBeInTheDocument();
    expect(within(panel).queryByRole('meter')).toBeNull();
    expect(within(panel).getByText('+4.2% (likely +3.0% to +5.4%)')).toBeInTheDocument();
    expect(within(panel).getByText('+1.2%, beats the margin')).toBeInTheDocument();
  });

  it('shows an evidence card per strategy with ranges and log loss', async () => {
    setup(375, [strategy()]);
    const card = await screen.findByRole('article', { name: 'Evidence for Defender to attacker' });
    expect(within(card).getByText(tooEarly.reason)).toBeInTheDocument();
    expect(within(card).getByText('+3.1% (likely -8.0% to +14.0%)')).toBeInTheDocument();
    expect(within(card).getByText('160 of 312 (likely 45.8% to 56.8%)')).toBeInTheDocument();
    expect(within(card).getByText('0.672')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'What does "Log loss" mean?' })).toBeInTheDocument();
  });

  it('shows CLV before ROI: early CLV and ROI say too early in words', async () => {
    setup(375, [
      strategy({
        settled: 4,
        wins: 3,
        sampleSizeWarning: true,
        clvCount: 4,
        fairClvCount: 4,
        clvSampleWarning: true,
        fairClvSampleWarning: true,
        betsNeeded: 4836,
        progress: '0.0008',
      }),
    ]);
    const card = await screen.findByRole('article', { name: 'Evidence for Defender to attacker' });
    expect(within(card).getAllByText('Too early to tell (4 so far)')).toHaveLength(2);
    expect(within(card).getByText('4 of about 4,800 needed')).toBeInTheDocument();
    expect(within(card).queryByText(/likely -8/)).toBeNull();
  });

  it('hides the margin claim while few bets have a fair CLV, even when raw CLV is shown', async () => {
    setup(375, [strategy({ clvCount: 12, fairClvCount: 2, fairClvSampleWarning: true, fairClv: '0.1000', beatsMargin: null })]);
    const card = await screen.findByRole('article', { name: 'Evidence for Defender to attacker' });
    expect(within(card).getByText('Too early to tell (2 so far)')).toBeInTheDocument();
    expect(within(card).queryByText(/beats the margin/)).toBeNull();
    expect(within(card).queryByText(/\+10\.0%/)).toBeNull();
  });

  it('names a negative verdict plainly', async () => {
    const negative = { ...tooEarly, code: 'NEGATIVE' as const, reason: 'Over 600 bets you got worse odds than the final price.' };
    setup(1440, [strategy({ verdict: negative, beatsMargin: false })], overall({ verdict: negative, beatsMargin: false }));
    const panel = await screen.findByRole('region', { name: 'Is there an edge?' });
    expect(within(panel).getByText('Worse than the market')).toBeInTheDocument();
    expect(within(panel).getByText('+1.2%, does not beat the margin')).toBeInTheDocument();
  });
});

describe('PerformancePage strategy table', () => {
  it('says "too early" once per row in one spanning cell, with the chip only by the name', async () => {
    setup(1440, [strategy({ settled: 3, wins: 3, sampleSizeWarning: true, betsNeeded: 7712 })]);
    const table = await screen.findByRole('table', { name: 'Results per strategy' });
    const cell = within(table).getByText('Too early to tell: 3 of about 7,700 finished bets');
    expect(cell.tagName).toBe('TD');
    expect(cell).toHaveAttribute('colspan', '3');
    // The chip in the name cell, and no other "Too early to tell" cell in the row.
    expect(within(table).getAllByText('Too early to tell')).toHaveLength(1);
    for (const name of ['ROI', 'Accuracy score (Brier)', 'Beat the final price']) {
      expect(within(table).getByRole('columnheader', { name })).toHaveClass('num');
    }
  });

  it('shows the figures when there are enough finished bets', async () => {
    setup(1440, [strategy()]);
    const table = await screen.findByRole('table', { name: 'Results per strategy' });
    expect(within(table).getByText('+3.1%')).toBeInTheDocument();
    expect(within(table).getByText('0.230')).toBeInTheDocument();
    expect(within(table).queryByText(/Too early to tell:/)).toBeNull();
  });
});
