import { Database, FlaskConical, Zap } from 'lucide-react';
import './features.css';
import type { DataSource, ExecutionMode } from '../../../api/types';
import { Chip } from '../../ui/Chip';

/** "DEMO" chip for any record built from made-up data. */
export function DemoChip() {
  return (
    <Chip variant="outline" icon={<Database aria-hidden="true" />} title="Made-up practice data, not real prices">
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
    <Chip variant="glass" icon={<FlaskConical aria-hidden="true" />} title="Practice bet, no real money">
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
