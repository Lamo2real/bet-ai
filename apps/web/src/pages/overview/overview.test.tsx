import { afterEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Overview } from '../../api/types';
import { FeedProblem, FeedsLine, MoneyFacts, contextLine, localDateText, practiceLine, pricesCheckedAt, summarySentence } from './OverviewPage';

type Feed = Overview['feeds'][number];

const renderRouter = (ui: ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

const base: Overview = {
  awaitingRecommendations: 19,
  bankroll: { amount: '545.88', currency: 'EUR' },
  dataSource: 'DEMO',
  feeds: [],
  globalStop: false,
  mode: 'PAPER',
  openBets: 0,
  openExposure: { amount: '0.00', currency: 'EUR' },
  profitLoss: { amount: '45.88', currency: 'EUR' },
  roi: null,
  settledBets: 3,
};

afterEach(() => {
  delete document.documentElement.dataset.motion;
});

describe('Home context line (replaces the greeting)', () => {
  // 23:30 UTC on 13 December is already Monday 14 December in Stockholm.
  const now = new Date('2026-12-13T23:30:00Z');

  it('uses the local date in the person\'s time zone, Europe/Stockholm by default', () => {
    expect(localDateText(now)).toBe('Monday 14 December');
    expect(localDateText(now, 'UTC')).toBe('Sunday 13 December');
  });

  it('says when prices were last checked, from the newest price feed', () => {
    const feeds: Feed[] = [
      { name: 'DEMO football data', status: 'OK', lastUpdateUtc: '2026-12-13T23:00:00Z' },
      { name: 'DEMO odds (made-up prices)', status: 'OK', lastUpdateUtc: '2026-12-13T23:28:00Z' },
      { name: 'Licensed odds feed', status: 'NOT_CONFIGURED', lastUpdateUtc: null },
    ];
    expect(pricesCheckedAt(feeds)).toBe('2026-12-13T23:28:00Z');
    expect(contextLine(now, 'Europe/Stockholm', feeds)).toBe('Monday 14 December. Prices checked 2 min ago.');
  });

  it('leaves the clause out when no price feed has updated', () => {
    expect(contextLine(now, 'Europe/Stockholm', [])).toBe('Monday 14 December.');
    expect(contextLine(now, 'Europe/Stockholm', undefined)).toBe('Monday 14 December.');
  });

  it('never greets', () => {
    expect(contextLine(now, 'Europe/Stockholm', [])).not.toMatch(/good (night|morning|afternoon|evening)/i);
  });
});

describe('Home headline and practice line', () => {
  it('states picks and risk in two sentences', () => {
    expect(summarySentence(base)).toBe('You have 19 picks waiting. Nothing is at risk right now.');
    expect(summarySentence({ ...base, awaitingRecommendations: 1, openBets: 2, openExposure: { amount: '20.00', currency: 'EUR' } })).toBe(
      'You have 1 pick waiting. EUR 20.00 of paper money is in 2 open bets.',
    );
  });

  it('folds the paper and demo notes into one plain line', () => {
    expect(practiceLine(base)).toBe('Paper mode with made-up data. No real money.');
    expect(practiceLine({ mode: 'PAPER', dataSource: 'LIVE' })).toBe('Paper mode. No real money.');
  });
});

describe('Money facts', () => {
  const figures = (c: HTMLElement) => [...c.querySelectorAll('.tick-figure > .visually-hidden')].map((n) => n.textContent);

  it('lands every figure on the exact formatted server string, read once by screen readers', () => {
    const { container, rerender } = render(<MoneyFacts o={base} loading={false} />);
    expect(figures(container)).toEqual(['EUR 545.88', 'EUR 0.00', '+EUR 45.88']);
    // A bet settles: the figures change. They roll to the new strings; they never count through others.
    const next = { ...base, bankroll: { amount: '561.38', currency: 'EUR' }, profitLoss: { amount: '61.38', currency: 'EUR' }, settledBets: 4 };
    rerender(<MoneyFacts o={next} loading={false} />);
    expect(figures(container)).toEqual(['EUR 561.38', 'EUR 0.00', '+EUR 61.38']);
    const rolled = [...container.querySelectorAll('.ov-fact')][0]!.querySelectorAll('.tick-figure__new');
    expect([...rolled].map((n) => n.textContent).join('')).toBe('EUR 561.38');
    // The moving copy is hidden from assistive tech.
    for (const roll of container.querySelectorAll('.tick-figure__roll')) expect(roll).toHaveAttribute('aria-hidden', 'true');
  });

  it('says up, down or even with an icon and a word, never colour alone', () => {
    const { container, rerender } = render(<MoneyFacts o={base} loading={false} />);
    expect(container.querySelector('.ov-fact__tone')).toHaveTextContent('Up');
    expect(container.querySelector('.ov-fact__tone svg')).not.toBeNull();
    rerender(<MoneyFacts o={{ ...base, profitLoss: { amount: '-3.10', currency: 'EUR' } }} loading={false} />);
    expect(container.querySelector('.ov-fact__tone')).toHaveTextContent('Down');
  });

  it('does not roll under reduced motion, and still lands on the exact string', () => {
    document.documentElement.dataset.motion = 'reduced';
    const { container, rerender } = render(<MoneyFacts o={base} loading={false} />);
    rerender(<MoneyFacts o={{ ...base, bankroll: { amount: '500.00', currency: 'EUR' } }} loading={false} />);
    expect(container.querySelectorAll('.is-changed')).toHaveLength(0);
    expect(figures(container)[0]).toBe('EUR 500.00');
  });

  it('keeps the final labels while loading (skeletons in the figure slots)', () => {
    const { container } = render(<MoneyFacts o={undefined} loading />);
    expect([...container.querySelectorAll('.ov-fact__label > span:first-child')].map((n) => n.textContent)).toEqual([
      'Paper money',
      'In open bets',
      'Profit or loss',
      'Return on money bet (ROI)',
    ]);
    expect(container.querySelectorAll('.ov-fact__value .skeleton')).toHaveLength(4);
  });
});

describe('Data feeds on Home', () => {
  const feed = (name: string, status: Feed['status']): Feed => ({ name, status, lastUpdateUtc: null }) as Feed;

  it('never lists a feed that is not set up, and says one line while every connected feed works', () => {
    const feeds = [feed('Odds', 'OK'), feed('Lineups', 'OK'), feed('Licensed odds feed', 'NOT_CONFIGURED')];
    const { container } = renderRouter(<FeedsLine feeds={feeds} />);
    expect(container).toHaveTextContent('All 2 data feeds are working.');
    expect(container).not.toHaveTextContent('Licensed odds feed');
    expect(renderRouter(<FeedProblem feeds={feeds} />).container).toBeEmptyDOMElement();
  });

  it('shows a notice, and no line, when a connected feed is slow or down', () => {
    const feeds = [feed('Odds', 'DEGRADED'), feed('Lineups', 'OK')];
    expect(renderRouter(<FeedProblem feeds={feeds} />).container).toHaveTextContent('Odds is slow');
    expect(renderRouter(<FeedsLine feeds={feeds} />).container).toBeEmptyDOMElement();
  });
});
