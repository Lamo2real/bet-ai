import { Link } from 'react-router-dom';
import { ArrowRight, Link2 } from 'lucide-react';
import { useAccounts } from '../../api/hooks';
import { setSoundsOn, useSoundsOn } from '../../lib/clickSounds';
import { errorMessage } from '../../api/client';
import { LiquidGlass } from '../glass/LiquidGlass';
import { useGlassMode } from '../glass/GlassModeContext';
import { Chip } from '../ui/Chip';
import { Skeleton } from '../ui/Skeleton';
import { Switch } from '../ui/Inputs';
import { StatusChip } from '../ui/StatusChip';
import { CAPABILITY_NAME, CAPABILITY_STATUS_INFO, CONNECTION_INFO } from '../features/common/labels';
import type { SettingText } from './tree/types';

/** Read-only list of linked bookmaker accounts (GET /v1/accounts). */
export function ConnectedAccounts() {
  const q = useAccounts();
  if (q.isPending) {
    return (
      <div className="st-accounts" aria-busy="true">
        <Skeleton height="5.5rem" radius="tile" label="Loading your accounts" />
      </div>
    );
  }
  if (q.isError) {
    return (
      <p className="st-note st-note--warn" role="alert">
        Your accounts did not load. {errorMessage(q.error)}
      </p>
    );
  }
  const accounts = q.data;
  return (
    <div className="st-accounts">
      {accounts.length === 0 ? (
        <p className="st-note">No bookmaker account is linked yet. Picks are still made in practice mode.</p>
      ) : (
        <ul className="st-accounts__list">
          {accounts.map((a) => {
            const conn = CONNECTION_INFO[a.connection] ?? { label: a.connection, tone: 'neutral' as const, explain: '' };
            return (
              <li key={a.id} className="st-account">
                <div className="st-account__head">
                  <span className="st-account__name">{a.displayName}</span>
                  <StatusChip tone={conn.tone} label={conn.label} size="sm" title={conn.explain} />
                  {a.dataSource === 'DEMO' ? (
                    <Chip variant="outline" title="A made-up account for practice. No real money.">
                      DEMO
                    </Chip>
                  ) : null}
                </div>
                <ul className="st-account__caps" aria-label={`What ${a.displayName} can do`}>
                  {a.capabilities.map((c) => {
                    const info = CAPABILITY_STATUS_INFO[c.status] ?? { label: c.status, tone: 'neutral' as const, explain: '' };
                    const name = CAPABILITY_NAME[c.capability]?.label ?? c.capability;
                    return (
                      <li key={c.capability}>
                        <StatusChip tone={info.tone} label={`${name}: ${info.label}`} size="sm" title={info.explain} />
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
      <Link to="/accounts" className="st-link">
        <Link2 aria-hidden="true" />
        <span>Add or fix accounts on the Accounts page</span>
        <ArrowRight aria-hidden="true" />
      </Link>
    </div>
  );
}

const MODE_WORDS = { full: 'Full glass', lite: 'Lite (frosted)', off: 'Off (solid)' } as const;

/** A live sample panel over a busy pattern, so the glass choice is visible at once. */
export function GlassSample({ setting }: { setting: 'FULL' | 'LITE' | 'OFF' }) {
  const mode = useGlassMode();
  const downgraded = setting === 'FULL' && mode !== 'full';
  return (
    <div className="st-glass-sample">
      <div className="st-glass-sample__pattern" aria-hidden="true" />
      <LiquidGlass variant="card" tint="regular" className="st-glass-sample__panel">
        <span className="st-glass-sample__title">Sample panel</span>
        <span className="st-glass-sample__mode">Showing: {MODE_WORDS[mode] ?? mode}</span>
      </LiquidGlass>
      {downgraded ? (
        <p className="st-glass-sample__note">
          This browser cannot show full glass (or your device asks for less see-through effects), so you see Lite. Chrome and Edge show
          full glass.
        </p>
      ) : null}
    </div>
  );
}

/** Mutes the click sounds. Saved on this device, so a phone can be quiet while the computer is not. */
export function SoundsSwitch({ setting, highlighted }: { setting: SettingText; highlighted: boolean }) {
  const on = useSoundsOn();
  const helpId = `leaf-${setting.id}-help`;
  return (
    <div className="st-branch__leaves">
      <div id={`leaf-${setting.id}`} className={['st-leaf', 'st-leaf--switch', highlighted ? 'is-highlighted' : ''].join(' ').trim()} data-whatsnew="sounds">
        <div className="st-leaf__head">
          <p id={helpId} className="st-branch__desc">
            {setting.description} Saved on this device only.
          </p>
          <Switch
            className="st-switch"
            checked={on}
            onChange={setSoundsOn}
            label={<span className="visually-hidden">{setting.title}</span>}
            describedBy={helpId}
          />
        </div>
      </div>
    </div>
  );
}
