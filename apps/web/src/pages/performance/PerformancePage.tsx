import { ChartNoAxesColumn, Hourglass } from 'lucide-react';
import type { EdgeSummary, EvidenceVerdict, StrategyPerformance } from '../../api/types';
import { usePerformance, useRecommendations } from '../../api/hooks';
import { useViewport } from '../../app/useViewport';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { EmptyState } from '../../components/ui/States';
import { InfoTip } from '../../components/ui/InfoTip';
import { StatusChip } from '../../components/ui/StatusChip';
import { CalibrationChart } from '../../components/features/charts/CalibrationChart';
import { Fact, LoadingCards, Notice, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
import { formatPercent, parseDecimal } from '../../lib/format';
import { VERDICT_TEXT, aboutCount, marginText, notTakenByStrategy, rangeText, withRange } from '../../lib/performance';
import { SampleRuler } from './SampleRuler';
import { TableScroll } from '../../components/features/common/TableScroll';
import './performance.css';

const EARLY = 'Too early to tell';
/** Bets the calibration chart needs before its dots say anything. */
const CALIBRATION_MIN_BETS = 20;
const BRIER = 'Accuracy score (Brier)';

/** An empty table or row cell that still says why to a screen reader. */
function NotAvailable() {
  return <span className="visually-hidden">Not available</span>;
}

/** A figure, or an empty cell when there is none. */
function Figure({ value }: { value: string | null }) {
  return value === null ? <NotAvailable /> : <>{value}</>;
}

function score(v: string | null): string {
  return scoreCell(v) ?? 'Not available';
}

/** Picks you skipped or that ran out of time. Picks still waiting are not counted. Never part of profit and loss. */
function notTaken(counts: Map<string, number>, s: StrategyPerformance): number {
  return counts.get(s.strategyKey) ?? 0;
}

/**
 * One sentence instead of three "Too early to tell" cells: "Too early to tell: 3 of about 7,700
 * finished bets". Said once per row.
 */
export function earlyText(s: Pick<StrategyPerformance, 'settled' | 'betsNeeded'>): string {
  const done = s.settled.toLocaleString('en-GB');
  if (s.betsNeeded === null) return s.settled === 0 ? `${EARLY}: no finished bets yet` : `${EARLY}: ${done} finished ${s.settled === 1 ? 'bet' : 'bets'}`;
  return `${EARLY}: ${done} of about ${aboutCount(s.betsNeeded).toLocaleString('en-GB')} finished bets`;
}

function roiCell(s: StrategyPerformance): string | null {
  return s.roi === null ? null : formatPercent(s.roi, { signed: true });
}

function clvCell(s: StrategyPerformance): string | null {
  return s.avgClosingLineValue === null ? null : formatPercent(s.avgClosingLineValue, { signed: true });
}

function scoreCell(v: string | null): string | null {
  return (v === null ? null : parseDecimal(v))?.toFixed(3) ?? null;
}

function EarlyChip() {
  return <StatusChip tone="neutral" label={EARLY} icon={<Hourglass aria-hidden="true" />} size="sm" title="Not enough finished bets yet to judge" />;
}

function VerdictChip({ verdict }: { verdict: EvidenceVerdict }) {
  const v = VERDICT_TEXT[verdict.code];
  return <StatusChip tone={v.tone} label={v.label} size="sm" />;
}

function clvText(count: number, warning: boolean, value: string | null, interval: EdgeSummary['clvInterval']): string {
  if (count === 0) return 'Not available yet';
  if (warning) return `${EARLY} (${count} so far)`;
  return withRange(value, interval);
}

function fairText(count: number, warning: boolean, value: string | null, beats: boolean | null): string {
  if (count === 0 || value === null) return 'Not available yet';
  if (warning) return `${EARLY} (${count} so far)`;
  return `${formatPercent(value, { signed: true })}, ${marginText(beats).toLowerCase()}`;
}

function winRateText(s: StrategyPerformance): string {
  if (s.settled === 0) return 'No finished bets yet';
  const base = `${s.wins} of ${s.settled}`;
  if (s.sampleSizeWarning || s.winRateInterval === null) return base;
  return `${base} (likely ${formatPercent(s.winRateInterval.lower)} to ${formatPercent(s.winRateInterval.upper)})`;
}

function roiText(s: StrategyPerformance): string {
  if (s.sampleSizeWarning) return EARLY;
  if (s.roi === null) return 'Not available';
  const range = rangeText(s.roiInterval);
  const v = formatPercent(s.roi, { signed: true });
  return range ? `${v} (${range})` : v;
}

function logLossText(s: StrategyPerformance): string {
  if (s.sampleSizeWarning) return EARLY;
  return score(s.logLoss);
}

/** Per strategy: how far along the evidence is and what it says so far. */
function EvidenceCard({ s }: { s: StrategyPerformance }) {
  return (
    <LiquidGlass as="article" variant="card" className="perf-evidence" aria-label={`Evidence for ${s.strategyName}`}>
      <header className="perf-card__top">
        <h3 className="perf-card__name">{s.strategyName}</h3>
        <VerdictChip verdict={s.verdict} />
      </header>
      <SampleRuler e={s} drawId={`perf-evidence-${s.strategyKey}`} size="sm" />
      <p className="perf-evidence__reason">{s.verdict.reason}</p>
      <dl className="f-facts perf-evidence__facts">
        <Fact label="Beat the final price" extra={<InfoTip term="closingLineValue" />}>
          {clvText(s.clvCount, s.clvSampleWarning, s.avgClosingLineValue, s.clvInterval)}
        </Fact>
        <Fact label="After the margin" extra={<InfoTip term="fairClosingLineValue" align="end" />}>
          {fairText(s.fairClvCount, s.fairClvSampleWarning, s.fairClv, s.beatsMargin)}
        </Fact>
        <Fact label="ROI" extra={<InfoTip title="ROI">Profit divided by money bet, on finished bets. The range shows how much luck can still move it.</InfoTip>}>
          {roiText(s)}
        </Fact>
        <Fact label="Won">{winRateText(s)}</Fact>
        <Fact label="Log loss" extra={<InfoTip term="logLoss" align="end" />}>
          {logLossText(s)}
        </Fact>
      </dl>
    </LiquidGlass>
  );
}

/** "Is there an edge?" over every finished bet, each counted once. */
function EdgePanel({ e }: { e: EdgeSummary }) {
  return (
    <LiquidGlass as="section" variant="card" refract="in-view" className="perf-edge" aria-labelledby="perf-edge-title">
      <header className="perf-card__top">
        <h2 className="perf-card__name" id="perf-edge-title">
          Is there an edge?
        </h2>
        <VerdictChip verdict={e.verdict} />
      </header>
      <p className="perf-evidence__reason">{e.verdict.reason}</p>
      <SampleRuler e={e} drawId="perf-edge-ruler" />
      <dl className="f-facts">
        <Fact label="Beat the final price" extra={<InfoTip term="closingLineValue" />}>
          {clvText(e.clvCount, e.clvSampleWarning, e.avgClosingLineValue, e.clvInterval)}
        </Fact>
        <Fact label="After the margin" extra={<InfoTip term="fairClosingLineValue" align="end" />}>
          {fairText(e.fairClvCount, e.fairClvSampleWarning, e.fairClv, e.beatsMargin)}
        </Fact>
      </dl>
    </LiquidGlass>
  );
}

/** Phones: one quiet row per strategy inside a single panel (not a card each). Figures use tabular figures. */
function StrategyRow({ s, skipped }: { s: StrategyPerformance; skipped: Map<string, number> }) {
  return (
    <li className="perf-row">
      <article className="perf-row__body" aria-label={s.strategyName}>
        <header className="perf-row__top">
          <h3 className="perf-row__name">{s.strategyName}</h3>
          {s.sampleSizeWarning ? <EarlyChip /> : null}
        </header>
        <dl className="perf-row__facts">
          <Fact label="Picks made">
            <span className="figure">{s.recommendations}</span>
          </Fact>
          <Fact label="You accepted">
            <span className="figure">{s.accepted}</span>
          </Fact>
          <Fact label="Skipped or expired">
            <span className="figure">{notTaken(skipped, s)}</span>
          </Fact>
          <Fact label="Finished">
            <span className="figure">{s.settled}</span>
          </Fact>
          <Fact label="Won">
            <span className="figure">{s.wins}</span>
          </Fact>
          {s.sampleSizeWarning ? null : (
            <>
              <Fact label="ROI" extra={<InfoTip title="ROI">Profit divided by money bet, on finished bets.</InfoTip>}>
                <span className="figure">{roiCell(s) ?? 'Not available'}</span>
              </Fact>
              <Fact label={BRIER} extra={<InfoTip term="brierScore" />}>
                <span className="figure">{scoreCell(s.brierScore) ?? 'Not available'}</span>
              </Fact>
              <Fact label="Beat the final price" extra={<InfoTip term="closingLineValue" align="end" />}>
                <span className="figure">{clvCell(s) ?? 'Not available'}</span>
              </Fact>
            </>
          )}
        </dl>
        {s.sampleSizeWarning ? <p className="perf-row__early">{earlyText(s)}</p> : null}
      </article>
    </li>
  );
}

function StrategyTable({ list, skipped }: { list: StrategyPerformance[]; skipped: Map<string, number> }) {
  return (
    <LiquidGlass variant="card" className="perf-table-panel">
      <TableScroll label="Results per strategy">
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
              <th scope="col" className="num">{BRIER}</th>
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
                {s.sampleSizeWarning ? (
                  <td colSpan={3} className="perf-early">
                    {earlyText(s)}
                  </td>
                ) : (
                  <>
                    <td className="num">
                      <Figure value={roiCell(s)} />
                    </td>
                    <td className="num">
                      <Figure value={scoreCell(s.brierScore)} />
                    </td>
                    <td className="num">
                      <Figure value={clvCell(s)} />
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </LiquidGlass>
  );
}

export default function PerformancePage() {
  const perf = usePerformance();
  const viewport = useViewport();

  const recs = useRecommendations();

  if (perf.isPending || recs.isPending) return <LoadingCards count={2} height="8rem" label="Loading results" />;
  if (perf.data === undefined)
    return <QueryError error={perf.error} onRetry={() => void perf.refetch()} retrying={perf.isFetching} title="Results didn't load" />;
  if (recs.data === undefined)
    return <QueryError error={recs.error} onRetry={() => void recs.refetch()} retrying={recs.isFetching} title="Results didn't load" />;

  const { strategies, calibration, overall } = perf.data;
  const skipped = notTakenByStrategy(recs.data);
  const withBets = strategies.filter((s) => s.settled > 0);
  const withoutBets = strategies.length - withBets.length;
  // A strategy that has made no picks has nothing but zeros to show: it gets a name in one line.
  const active = strategies.filter((s) => s.recommendations > 0 || s.settled > 0);
  const idle = strategies.filter((s) => !active.includes(s));
  const calibrationBets = calibration.reduce((n, b) => n + b.count, 0);
  const totalNotTaken = recs.data.filter((r) => r.status === 'REJECTED' || r.status === 'EXPIRED').length;

  return (
    <PageStack>
      <StaleNotice queries={[perf, recs]} />
      <Notice icon={<ChartNoAxesColumn />} title="How to read this page">
        Each strategy is one way the AI looks for picks. Results only count bets you accepted and that are finished. Picks you skipped
        or that ran out of time ({totalNotTaken} so far) are counted on their own and never change your profit or loss. Picks still
        waiting for you are not counted yet. Luck is big in betting: after a few hundred bets, results still say little about skill.{' '}
        <InfoTip term="variance" />
      </Notice>

      <EdgePanel e={overall} />

      <Section
        title="Results per strategy"
        description={`${BRIER}: lower is better. Beating the final price is a good sign even before results come in.`}
      >
        {strategies.length === 0 ? (
          <EmptyState
            icon={<ChartNoAxesColumn />}
            title="No results yet"
            description="Once the AI has made some picks and a few matches are finished, you will see how each strategy is doing."
          />
        ) : (
          <>
            {active.length === 0 ? null : viewport === 'phone' ? (
              <LiquidGlass variant="card" className="perf-rows-panel">
                <ul className="perf-rows">
                  {active.map((s) => (
                    <StrategyRow key={s.strategyKey} s={s} skipped={skipped} />
                  ))}
                </ul>
              </LiquidGlass>
            ) : (
              <StrategyTable list={active} skipped={skipped} />
            )}
            {idle.length > 0 ? (
              <p className="perf-idle plate-band">No picks yet: {idle.map((s) => s.strategyName).join(', ')}.</p>
            ) : null}
          </>
        )}
      </Section>

      {strategies.length > 0 ? (
        <Section
          title="Evidence per strategy"
          description="Profit needs thousands of bets to rule out luck. The price you got compared with the final price speaks much sooner."
        >
          {withBets.length > 0 ? (
            <div className="perf-evidence-grid">
              {withBets.map((s) => (
                <EvidenceCard key={s.strategyKey} s={s} />
              ))}
            </div>
          ) : null}
          {withoutBets > 0 ? (
            <p className="perf-evidence__none">
              {withoutBets === 1 ? '1 strategy has' : `${withoutBets} strategies have`} no finished bets yet, so there is no evidence to show
              for {withoutBets === 1 ? 'it' : 'them'}.
            </p>
          ) : null}
        </Section>
      ) : null}

      <Section
        title="Were our chances right?"
        description="If we say 30% for many bets, about 30 out of 100 should win. This chart checks that."
      >
        {calibrationBets < CALIBRATION_MIN_BETS ? (
          <EmptyState
            icon={<Hourglass />}
            title={EARLY}
            description={`The chart needs about ${CALIBRATION_MIN_BETS} finished bets before it says anything. ${calibrationBets === 0 ? 'None are finished yet.' : `${calibrationBets} so far.`}`}
          />
        ) : (
          <LiquidGlass variant="card" className="f-panel">
            <CalibrationChart buckets={calibration} />
          </LiquidGlass>
        )}
      </Section>
    </PageStack>
  );
}
