import type { EdgeSummary } from '../../api/types';
import { InfoTip } from '../../components/ui/InfoTip';
import { TickScale } from '../../components/ui/TickScale';
import { aboutCount, betsNeededBasisText, betsNeededText } from '../../lib/performance';

type RulerFacts = Pick<EdgeSummary, 'settled' | 'betsNeeded' | 'betsNeededBasis' | 'betsNeededEdge' | 'avgOdds'>;

const fmt = (n: number) => n.toLocaleString('en-GB');

/**
 * Labelled majors of the log ruler: the powers of ten below the target, then the target itself
 * ([1, 10, 100, 1000, 7700]). A power too close to the target (within a quarter of a decade) is left
 * out so two labels never collide. Drawing only: counts are whole numbers, never money.
 */
export function rulerTicks(top: number): number[] {
  const safeTop = Math.max(10, Math.round(top));
  const powers = [1, 10, 100, 1_000, 10_000, 100_000].filter((t) => t < safeTop && Math.log10(safeTop) - Math.log10(t) >= 0.25);
  return [...powers, safeTop];
}

/** Top of the ruler: the rounded target, or (with no target yet) the next power of ten above the count, at least 100. */
export function rulerTop(settled: number, betsNeeded: number | null): number {
  if (betsNeeded !== null && betsNeeded > 1) return aboutCount(betsNeeded);
  const p = Math.ceil(Math.log10(Math.max(1, settled) + 1));
  return Math.max(100, 10 ** p);
}

/** "You are here: 3 finished bets". Plain words, no judgement. */
export function hereText(settled: number): string {
  if (settled === 0) return 'You are here: no finished bets yet';
  return `You are here: ${fmt(settled)} finished ${settled === 1 ? 'bet' : 'bets'}`;
}

/**
 * The sample-size story on one log ruler (1, 10, 100, 1,000 up to the target): one amber marker at the
 * finished count, a neutral track from the start (with a 4 px stub, so "barely started" never reads as
 * empty, an error or a loss), and a target tick. It draws in once. The printed count is static.
 */
export function SampleRuler({ e, drawId, size = 'lg' }: { e: RulerFacts; drawId: string; size?: 'lg' | 'sm' }) {
  const top = rulerTop(e.settled, e.betsNeeded);
  const hasTarget = e.betsNeeded !== null;
  const basis = betsNeededBasisText(e.betsNeeded, e.betsNeededBasis, e.betsNeededEdge, e.avgOdds);
  const spoken = hasTarget
    ? `Finished bets, on a scale from 1 to about ${fmt(top)} needed`
    : `Finished bets, on a scale from 1 to ${fmt(top)}`;
  return (
    <div className={['sample-ruler', `sample-ruler--${size}`].join(' ')}>
      <div className="sample-ruler__head">
        <span className="sample-ruler__label">
          Finished bets
          <InfoTip term="betsNeeded" />
        </span>
        <span className="sample-ruler__value figure">{betsNeededText(e.settled, e.betsNeeded)}</span>
      </div>
      <TickScale
        className="sample-ruler__scale"
        label={spoken}
        scale="log"
        max={top}
        ticks={rulerTicks(top)}
        value={e.settled}
        fillTone="neutral"
        minStub
        target={hasTarget ? top : undefined}
        drawId={drawId}
        markers={[{ id: 'here', value: e.settled, tone: 'accent', label: hereText(e.settled), caption: hereText(e.settled) }]}
      />
      {basis ? <p className="sample-ruler__note">{basis}</p> : null}
    </div>
  );
}
