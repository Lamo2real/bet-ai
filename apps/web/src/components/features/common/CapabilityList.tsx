import type { ReactNode } from 'react';
import { CircleCheck, CircleHelp, CircleX, Handshake, KeyRound } from 'lucide-react';
import type { Capability } from '../../../api/types';
import { StatusChip } from '../../ui/StatusChip';
import { CAPABILITY_NAME, CAPABILITY_STATUS_INFO } from './labels';
import { TableScroll } from './TableScroll';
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
export function CapabilityList({ items, demo = false }: { items: CapabilityRow[]; demo?: boolean }) {
  if (items.length === 0) return <p className="muted">Nothing is known about this connection yet.</p>;
  return (
    <ul className="f-caps">
      {items.map((c) => {
        const name = CAPABILITY_NAME[c.capability] ?? { label: c.capability, explain: '' };
        const base = CAPABILITY_STATUS_INFO[c.status] ?? { label: c.status, tone: 'neutral' as const, explain: '' };
        // Made-up accounts have nothing to connect: say that instead of asking for details.
        const info = demo && c.status === 'PENDING_CREDENTIALS' ? { ...base, label: 'Demo only', explain: 'Demo account. Nothing to connect.' } : base;
        return (
          <li key={c.capability} className="f-caps__row">
            <span className="f-caps__name">
              <span className="f-caps__label">{name.label}</span>
              <span className="f-caps__explain">{name.explain}</span>
            </span>
            <StatusChip tone={info.tone} label={info.label} icon={STATUS_ICON[c.status]} size="sm" title={info.explain} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Several connections side by side: one row per capability, one column per connection, so the same
 * question is answered once per row instead of once per card.
 */
export function CapabilityMatrix({ connections }: { connections: { provider: string; capabilities: CapabilityRow[] }[] }) {
  const order = Object.keys(CAPABILITY_NAME) as Capability[];
  const seen = new Set(connections.flatMap((c) => c.capabilities.map((r) => r.capability)));
  const rows = [...order.filter((c) => seen.has(c)), ...[...seen].filter((c) => !order.includes(c))];
  return (
    <TableScroll label="What each connection can do">
      <table className="f-table f-caps-table">
        <caption className="visually-hidden">What each connection can do</caption>
        <thead>
          <tr>
            <th scope="col">Can it</th>
            {connections.map((c) => (
              <th key={c.provider} scope="col">
                {c.provider}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cap) => {
            const name = CAPABILITY_NAME[cap] ?? { label: cap, explain: '' };
            return (
              <tr key={cap}>
                <th scope="row" title={name.explain}>
                  {name.label}
                </th>
                {connections.map((c) => {
                  const status = c.capabilities.find((r) => r.capability === cap)?.status;
                  const info = status ? (CAPABILITY_STATUS_INFO[status] ?? { label: status, tone: 'neutral' as const, explain: '' }) : null;
                  return (
                    <td key={c.provider}>
                      {info && status ? (
                        <StatusChip tone={info.tone} label={info.label} icon={STATUS_ICON[status]} size="sm" title={info.explain} />
                      ) : (
                        <span className="visually-hidden">Not known</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}
