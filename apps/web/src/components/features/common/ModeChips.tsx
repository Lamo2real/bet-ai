import type { ReactElement } from 'react';
import { CircleHelp, Database, FlaskConical, Loader, WifiOff, Zap } from 'lucide-react';
import './features.css';
import type { DataSource, ExecutionMode } from '../../../api/types';
import { Chip } from '../../ui/Chip';
import { Tooltip } from '../../ui/Tooltip';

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
  /** Nothing loaded and the API failed: say so instead of guessing. */
  modeUnknown?: boolean;
  /** With modeUnknown: the failure was a real network error, so the chip says "(offline)". */
  offline?: boolean;
  /**
   * Explanations shown on tap, hover or focus (the top bar passes them). With tips each known chip is
   * the face of a small button that opens its tooltip; without them the chips are plain labels.
   */
  tips?: { paper: string; demo: string; unknown: string; serverError?: string };
}

/** A chip, wrapped in a button and tooltip when there is an explanation for it. */
function Explained({ tip, children }: { tip?: string; children: ReactElement }) {
  if (!tip) return children;
  return (
    <Tooltip content={tip}>
      <button type="button" className="chip-tip">
        {children}
      </button>
    </Tooltip>
  );
}

/**
 * The PAPER and DEMO chips for the page head. Their slot is reserved from the very first paint: until
 * the mode is known each shows a neutral "checking" chip of the same width, then cross-fades
 * (--dur-fast) to the real one. Never an empty slot. "Mode unknown (offline)" stays as the fallback.
 */
export function ModeStatusChips({ mode, isDemo, modeUnknown = false, offline = true, tips }: ModeStatusChipsProps) {
  if (modeUnknown) {
    return (
      <span className="f-chips mode-chips">
        <Explained tip={offline ? tips?.unknown : (tips?.serverError ?? tips?.unknown)}>
          <Chip
            variant="glass"
            icon={offline ? <WifiOff aria-hidden="true" /> : <CircleHelp aria-hidden="true" />}
            className="mode-unknown-chip mode-chips__in"
          >
            {offline ? 'Mode unknown (offline)' : 'Mode unknown'}
          </Chip>
        </Explained>
      </span>
    );
  }
  return (
    <span className="f-chips mode-chips">
      {mode === undefined ? (
        <Chip variant="checking" icon={<Loader aria-hidden="true" />} className="mode-chips__slot mode-chips__slot--mode">
          Checking<span className="visually-hidden"> mode</span>
        </Chip>
      ) : mode === 'LIVE' ? (
        <span className="mode-chips__slot mode-chips__slot--mode mode-chips__in">
          <ModeChip mode="LIVE" />
        </span>
      ) : (
        <Explained tip={tips?.paper}>
          <Chip
            variant="glass"
            caps
            icon={<FlaskConical aria-hidden="true" />}
            className="mode-chips__slot mode-chips__slot--mode mode-chips__in"
            title={tips ? undefined : 'Practice mode, no real money'}
          >
            Paper mode
          </Chip>
        </Explained>
      )}
      {isDemo === undefined ? (
        <Chip variant="checking" icon={<Loader aria-hidden="true" />} className="mode-chips__slot mode-chips__slot--data">
          Checking<span className="visually-hidden"> data</span>
        </Chip>
      ) : isDemo ? (
        <Explained tip={tips?.demo}>
          <Chip
            variant="glass"
            caps
            icon={<Database aria-hidden="true" />}
            className="mode-chips__slot mode-chips__slot--data mode-chips__in"
            title={tips ? undefined : 'Made-up practice data'}
          >
            Demo data
          </Chip>
        </Explained>
      ) : null}
    </span>
  );
}
