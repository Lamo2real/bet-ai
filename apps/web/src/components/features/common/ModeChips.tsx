import { Database, FlaskConical, Loader, WifiOff, Zap } from 'lucide-react';
import './features.css';
import type { DataSource, ExecutionMode } from '../../../api/types';
import { Chip } from '../../ui/Chip';

/** "DEMO" chip for any record built from made-up data. */
export function DemoChip() {
  return (
    <Chip variant="outline" caps icon={<Database aria-hidden="true" />} title="Made-up practice data, not real prices">
      Demo
    </Chip>
  );
}

/** PAPER (practice, no real money) or LIVE (real money). */
export function ModeChip({ mode }: { mode: ExecutionMode }) {
  if (mode === 'LIVE') {
    return (
      <Chip variant="danger" icon={<Zap aria-hidden="true" />} title="Real money">
        Real money
      </Chip>
    );
  }
  return (
    <Chip variant="glass" caps icon={<FlaskConical aria-hidden="true" />} title="Practice bet, no real money">
      Paper
    </Chip>
  );
}

/** Both chips together, DEMO only when the record is demo data. */
export function RecordChips({ mode, dataSource }: { mode?: ExecutionMode; dataSource?: DataSource }) {
  return (
    <span className="f-chips">
      {mode ? <ModeChip mode={mode} /> : null}
      {dataSource === 'DEMO' ? <DemoChip /> : null}
    </span>
  );
}

export interface ModeStatusChipsProps {
  /** The mode once known (settings or overview). */
  mode?: ExecutionMode;
  /** True once we know whether the data is DEMO. */
  isDemo?: boolean;
  /** Nothing loaded and the API is unreachable: say so instead of guessing. */
  modeUnknown?: boolean;
}

/**
 * The PAPER and DEMO chips for the page head. Their slot is reserved from the very first paint: until
 * the mode is known each shows a neutral "checking" chip of the same size, then cross-fades
 * (--dur-fast) to the real one. Never an empty slot. "Mode unknown (offline)" stays as the fallback.
 */
export function ModeStatusChips({ mode, isDemo, modeUnknown = false }: ModeStatusChipsProps) {
  if (modeUnknown) {
    return (
      <span className="f-chips mode-chips">
        <Chip variant="glass" icon={<WifiOff aria-hidden="true" />} className="mode-unknown-chip">
          Mode unknown (offline)
        </Chip>
      </span>
    );
  }
  return (
    <span className="f-chips mode-chips">
      {mode === undefined ? (
        <Chip variant="checking" icon={<Loader aria-hidden="true" />} className="mode-chips__slot">
          Checking mode
        </Chip>
      ) : mode === 'LIVE' ? (
        <span className="mode-chips__slot mode-chips__in">
          <ModeChip mode="LIVE" />
        </span>
      ) : (
        <Chip variant="accent" caps icon={<FlaskConical aria-hidden="true" />} className="mode-chips__slot mode-chips__in" title="Practice mode, no real money">
          Paper mode
        </Chip>
      )}
      {isDemo === undefined ? (
        <Chip variant="checking" icon={<Loader aria-hidden="true" />} className="mode-chips__slot">
          Checking data
        </Chip>
      ) : isDemo ? (
        <Chip variant="glass" caps icon={<Database aria-hidden="true" />} className="mode-chips__slot mode-chips__in" title="Made-up practice data">
          Demo data
        </Chip>
      ) : null}
    </span>
  );
}
