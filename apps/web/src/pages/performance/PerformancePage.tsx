import { ChartNoAxesColumn, Hourglass } from 'lucide-react';
import type { StrategyPerformance } from '../../api/types';
import Decimal from 'decimal.js';
import { usePerformance, useRecommendations } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatusChip } from '../../components/ui/StatusChip';
import { CalibrationChart } from '../../components/features/charts/CalibrationChart';
import { Fact, LoadingCards, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { formatPercent } from '../../lib/format';
import { notTakenByStrategy } from '../../lib/performance';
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

/** Picks you skipped or that ran out of time. Picks still waiting are not counted. Never part of profit and loss. */
function notTaken(counts: Map<string, number>, s: StrategyPerformance): number {
  return counts.get(s.strategyKey) ?? 0;
}

function metric(s: StrategyPerformance, value: string): string {
  return s.sampleSizeWarning ? EARLY : value;
}

function EarlyChip() {
  return <StatusChip tone="neutral" label={EARLY} icon={<Hourglass aria-hidden="true" />} size="sm" title="Not enough finished bets yet to judge" />;
}

function StrategyCard({ s, skipped }: { s: StrategyPerformance; skipped: Map<string, number> }) {
  return (
    <LiquidGlass as="article" variant="card" className="perf-card" aria-label={s.strategyName}>
      <header className="perf-card__top">
        <h3 className="perf-card__name">{s.strategyName}</h3>
        {s.sampleSizeWarning ? <EarlyChip /> : null}
      </header>
      <dl className="f-facts perf-card__facts">
        <Fact label="Picks made">{s.recommendations}</Fact>
        <Fact label="You accepted">{s.accepted}</Fact>
        <Fact label="Skipped or expired">{notTaken(skipped, s)}</Fact>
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

function StrategyTable({ list, skipped }: { list: StrategyPerformance[]; skipped: Map<string, number> }) {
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
              <th scope="col" className="num">Skipped or expired</th>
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
                <td className="num">{notTaken(skipped, s)}</td>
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

  const recs = useRecommendations();

  if (perf.isPending || recs.isPending) return <LoadingCards count={2} height="8rem" label="Loading results" />;
  if (perf.isError)
    return <QueryError error={perf.error} onRetry={() => void perf.refetch()} retrying={perf.isFetching} title="Results didn't load" />;
  if (recs.isError)
    return <QueryError error={recs.error} onRetry={() => void recs.refetch()} retrying={recs.isFetching} title="Results didn't load" />;

  const { strategies, calibration } = perf.data;
  const skipped = notTakenByStrategy(recs.data);
  const totalNotTaken = recs.data.filter((r) => r.status === 'REJECTED' || r.status === 'EXPIRED').length;

  return (
    <PageStack>
      <Notice icon={<ChartNoAxesColumn />} title="How to read this page">
        Each strategy is one way the AI looks for picks. Results only count bets you accepted and that are finished. Picks you skipped
        or that ran out of time ({totalNotTaken} so far) are counted on their own and never change your profit or loss. Picks still
        waiting for you are not counted yet. Luck is big in betting: after a few hundred bets, results still say little about skill.{' '}
        <InfoTip term="variance" />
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
              <StrategyCard key={s.strategyKey} s={s} skipped={skipped} />
            ))}
          </div>
        ) : (
          <StrategyTable list={strategies} skipped={skipped} />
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
