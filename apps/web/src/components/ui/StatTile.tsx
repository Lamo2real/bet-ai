import type { ReactNode } from 'react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Skeleton } from './Skeleton';
import { TickFigure } from './TickFigure';

export interface StatTileProps {
  /** Plain label: "Money in open bets". */
  label: string;
  /** The value, already formatted. A string rolls its changed characters through TickFigure. */
  value: ReactNode;
  /** The plain decimal behind a string value ("545.88" for "EUR 545.88"), for the direction cue. */
  decimal?: string;
  /** One short line under the value: "3 bets not finished yet". */
  hint?: ReactNode;
  /** Optional InfoTip or chip next to the label. */
  extra?: ReactNode;
  /** Trend or status chip under the value. */
  status?: ReactNode;
  loading?: boolean;
  className?: string;
}

/**
 * Three fixed rows (label, figure, hint) so the figures of a row of tiles share one baseline. The
 * status chip sits inline after the figure.
 */
export function StatTile({ label, value, decimal, hint, extra, status, loading = false, className }: StatTileProps) {
  return (
    <LiquidGlass variant="card" className={['stat-tile', className ?? ''].join(' ')}>
      <div className="stat-tile__head">
        <span className="stat-tile__label">{label}</span>
        {extra}
      </div>
      {loading ? (
        <Skeleton width="60%" height="2.25rem" label={`Loading ${label}`} />
      ) : (
        <div className="stat-tile__row">
          <div className="stat-tile__value tabular">{typeof value === 'string' ? <TickFigure value={value} decimal={decimal} /> : value}</div>
          {status ? <div className="stat-tile__status">{status}</div> : null}
        </div>
      )}
      {hint && !loading ? <p className="stat-tile__hint">{hint}</p> : <span className="stat-tile__hint" aria-hidden="true" />}
    </LiquidGlass>
  );
}
