import type { ReactNode } from 'react';
import { CircleCheck, CircleHelp, CircleX, Handshake, KeyRound } from 'lucide-react';
import type { Capability } from '../../../api/types';
import { StatusChip } from '../../ui/StatusChip';
import { CAPABILITY_NAME, CAPABILITY_STATUS_INFO } from './labels';
import './features.css';

const STATUS_ICON: Record<string, ReactNode> = {
  SUPPORTED: <CircleCheck aria-hidden="true" />,
  NOT_SUPPORTED: <CircleX aria-hidden="true" />,
  PARTNER_ONLY: <Handshake aria-hidden="true" />,
  UNVERIFIED: <CircleHelp aria-hidden="true" />,
  PENDING_CREDENTIALS: <KeyRound aria-hidden="true" />,
};

export interface CapabilityRow {
  capability: Capability;
  status: string;
}

/** What a bookmaker connection can do: one row per capability, icon + word. */
export function CapabilityList({ items, compact = false, demo = false }: { items: CapabilityRow[]; compact?: boolean; demo?: boolean }) {
  if (items.length === 0) return <p className="muted">Nothing is known about this connection yet.</p>;
  return (
    <ul className={['f-caps', compact ? 'f-caps--compact' : ''].join(' ')}>
      {items.map((c) => {
        const name = CAPABILITY_NAME[c.capability] ?? { label: c.capability, explain: '' };
        const base = CAPABILITY_STATUS_INFO[c.status] ?? { label: c.status, tone: 'neutral' as const, explain: '' };
        // Made-up accounts have nothing to connect: say that instead of asking for details.
        const info = demo && c.status === 'PENDING_CREDENTIALS' ? { ...base, label: 'Demo only', explain: 'Demo account. Nothing to connect.' } : base;
        return (
          <li key={c.capability} className="f-caps__row">
            <span className="f-caps__name">
              <span className="f-caps__label">{name.label}</span>
              {!compact ? <span className="f-caps__explain">{name.explain}</span> : null}
            </span>
            <StatusChip tone={info.tone} label={info.label} icon={STATUS_ICON[c.status]} size="sm" title={info.explain} />
          </li>
        );
      })}
    </ul>
  );
}
