import type { ReactNode } from 'react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Skeleton } from './Skeleton';

export interface StatTileProps {
  /** Plain label: "Money in open bets". */
  label: string;
  /** The value, already formatted. */
  value: ReactNode;
  /** One short line under the value: "3 bets not finished yet". */
  hint?: ReactNode;
  /** Optional InfoTip or chip next to the label. */
  extra?: ReactNode;
  /** Trend or status chip under the value. */
  status?: ReactNode;
  loading?: boolean;
  className?: string;
}

export function StatTile({ label, value, hint, extra, status, loading = false, className }: StatTileProps) {
  return (
    <LiquidGlass variant="card" className={['stat-tile', className ?? ''].join(' ')}>
      <div className="stat-tile__head">
        <span className="stat-tile__label">{label}</span>
        {extra}
      </div>
      {loading ? (
        <Skeleton width="60%" height="2.2rem" label={`Loading ${label}`} />
      ) : (
        <div className="stat-tile__value tabular">{value}</div>
      )}
      {status && !loading ? <div className="stat-tile__status">{status}</div> : null}
      {hint && !loading ? <p className="stat-tile__hint">{hint}</p> : null}
    </LiquidGlass>
  );
}
