import { ChartNoAxesColumn, Hourglass } from 'lucide-react';
import type { StrategyPerformance } from '../../api/types';
import Decimal from 'decimal.js';
import { usePerformance } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatusChip } from '../../components/ui/StatusChip';
import { CalibrationChart } from '../../components/features/charts/CalibrationChart';
import { Fact, LoadingCards, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { formatPercent } from '../../lib/format';
import './performance.css';

const EARLY = 'Too early to tell';

function brier(v: string | null): string {
  if (v === null) return 'Not available';
  try {
    return new Decimal(v).toFixed(3);
  } catch {
    return 'Not available';
  }
}

/** Picks that were never bet on (skipped or expired). Never part of profit and loss. */
function notTaken(s: StrategyPerformance): number {
  return Math.max(0, s.recommendations - s.accepted);
}

function metric(s: StrategyPerformance, value: string): string {
  return s.sampleSizeWarning ? EARLY : value;
}

function EarlyChip() {
  return <StatusChip tone="neutral" label={EARLY} icon={<Hourglass aria-hidden="true" />} size="sm" title="Not enough finished bets yet to judge" />;
}

function StrategyCard({ s }: { s: StrategyPerformance }) {
  return (
    <LiquidGlass as="article" variant="card" className="perf-card" aria-label={s.strategyName}>
      <header className="perf-card__top">
        <h3 className="perf-card__name">{s.strategyName}</h3>
        {s.sampleSizeWarning ? <EarlyChip /> : null}
      </header>
      <dl className="f-facts perf-card__facts">
        <Fact label="Picks made">{s.recommendations}</Fact>
        <Fact label="You accepted">{s.accepted}</Fact>
        <Fact label="Not taken">{notTaken(s)}</Fact>
        <Fact label="Finished">{s.settled}</Fact>
        <Fact label="Won">{s.wins}</Fact>
        <Fact label="ROI" extra={<InfoTip title="ROI">Profit divided by money bet, on finished bets.</InfoTip>}>
          {metric(s, s.roi === null ? 'Not available' : formatPercent(s.roi, { signed: true }))}
        </Fact>
        <Fact label="Brier score" extra={<InfoTip term="brierScore" />}>
          {metric(s, brier(s.brierScore))}
        </Fact>
        <Fact label="Beat the final price" extra={<InfoTip term="closingLineValue" align="end" />}>
          {metric(s, s.avgClosingLineValue === null ? 'Not available' : formatPercent(s.avgClosingLineValue, { signed: true }))}
        </Fact>
      </dl>
    </LiquidGlass>
  );
}

function StrategyTable({ list }: { list: StrategyPerformance[] }) {
  return (
    <LiquidGlass variant="card" className="perf-table-panel">
      <div className="f-table-wrap">
        <table className="f-table">
          <caption className="visually-hidden">Results per strategy</caption>
          <thead>
            <tr>
              <th scope="col">Strategy</th>
              <th scope="col" className="num">Picks made</th>
              <th scope="col" className="num">You accepted</th>
              <th scope="col" className="num">Not taken</th>
              <th scope="col" className="num">Finished</th>
              <th scope="col" className="num">Won</th>
              <th scope="col" className="num">ROI</th>
              <th scope="col" className="num">Brier score</th>
              <th scope="col" className="num">Beat the final price</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.strategyKey}>
                <th scope="row">
                  <span className="perf-name">
                    {s.strategyName}
                    {s.sampleSizeWarning ? <EarlyChip /> : null}
                  </span>
                </th>
                <td className="num">{s.recommendations}</td>
                <td className="num">{s.accepted}</td>
                <td className="num">{notTaken(s)}</td>
                <td className="num">{s.settled}</td>
                <td className="num">{s.wins}</td>
                <td className={['num', s.sampleSizeWarning ? 'muted' : ''].join(' ')}>
                  {metric(s, s.roi === null ? 'Not available' : formatPercent(s.roi, { signed: true }))}
                </td>
                <td className={['num', s.sampleSizeWarning ? 'muted' : ''].join(' ')}>{metric(s, brier(s.brierScore))}</td>
                <td className={['num', s.sampleSizeWarning ? 'muted' : ''].join(' ')}>
                  {metric(s, s.avgClosingLineValue === null ? 'Not available' : formatPercent(s.avgClosingLineValue, { signed: true }))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </LiquidGlass>
  );
}

export default function PerformancePage() {
  const perf = usePerformance();
  const viewport = useViewport();

  if (perf.isPending) return <LoadingCards count={2} height="8rem" label="Loading results" />;
  if (perf.isError)
    return <QueryError error={perf.error} onRetry={() => void perf.refetch()} retrying={perf.isFetching} title="Results didn't load" />;

  const { strategies, calibration } = perf.data;
  const totalNotTaken = strategies.reduce((s, x) => s + notTaken(x), 0);

  return (
    <PageStack>
      <Notice icon={<ChartNoAxesColumn />} title="How to read this page">
        Each strategy is one way the AI looks for picks. Results only count bets you accepted and that are finished. Picks you skipped
        or that expired ({totalNotTaken} so far) are counted on their own and never change your profit or loss.
      </Notice>

      <Section title="Results per strategy" description="Lower Brier score is better. A positive 'Beat the final price' is a good sign even before results come in.">
        {strategies.length === 0 ? (
          <EmptyState
            icon={<ChartNoAxesColumn />}
            title="No results yet"
            description="Once the AI has made some picks and a few matches are finished, you will see how each strategy is doing."
          />
        ) : viewport === 'phone' ? (
          <div className="perf-cards">
            {strategies.map((s) => (
              <StrategyCard key={s.strategyKey} s={s} />
            ))}
          </div>
        ) : (
          <StrategyTable list={strategies} />
        )}
      </Section>

      <Section
        title="Were our chances right?"
        description="If we say 30% for many bets, about 30 out of 100 should win. This chart checks that."
      >
        <LiquidGlass variant="card" className="f-panel">
          <CalibrationChart buckets={calibration} />
        </LiquidGlass>
      </Section>
    </PageStack>
  );
}
