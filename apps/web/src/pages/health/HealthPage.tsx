import { CircleCheck, CircleX, ScrollText, TriangleExclamationPoint } from 'lucide-react';
import { useSystemHealth } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { StatusChip, type StatusTone } from '../../components/ui/StatusChip';
import { CapabilityList } from '../../components/features/common/CapabilityList';
import { BandSection } from '../../components/features/common/BandSection';
import { Fact, LoadingCards, PageStack, QueryError } from '../../components/features/common/Page';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { FEED_STATUS_INFO, HEALTH_STATUS_INFO } from '../../components/features/common/labels';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { auditActionText, auditActorText, auditDetailText, sortAuditNewestFirst } from '../../lib/audit';
import { timeAgo } from '../../lib/format';
import { useDrawOnChange } from './useDrawOnChange';
import './health.css';

const OVERALL_ICON = {
  OK: <CircleCheck aria-hidden="true" />,
  DEGRADED: <TriangleExclamationPoint aria-hidden="true" />,
  DOWN: <CircleX aria-hidden="true" />,
} as const;

/** A status chip whose check draws once when first shown and again when the status changes. */
function LiveStatusChip({ drawKey, tone, label, title }: { drawKey: string; tone: StatusTone; label: string; title?: string }) {
  const draw = useDrawOnChange(drawKey, `${tone}:${label}`);
  return <StatusChip tone={tone} label={label} size="sm" title={title} drawIcon={draw} />;
}

function OverallIcon({ status }: { status: keyof typeof OVERALL_ICON }) {
  const draw = useDrawOnChange('health:overall', status);
  // Keyed by status: a change mounts the new glyph, which draws itself once (300 ms, reduced: static).
  return (
    <span className={['health-hero__icon', draw ? 'is-drawing' : ''].join(' ')} key={status}>
      {OVERALL_ICON[status]}
    </span>
  );
}

export default function HealthPage() {
  const health = useSystemHealth();
  const now = useNow();
  const timeZone = useTimeZone();

  if (health.isPending) return <LoadingCards count={3} height="5rem" label="Checking the system" />;
  if (health.isError)
    return (
      <QueryError
        error={health.error}
        onRetry={() => void health.refetch()}
        retrying={health.isFetching}
        title="We couldn't check the system"
      />
    );

  const h = health.data;
  const overall = HEALTH_STATUS_INFO[h.status] ?? HEALTH_STATUS_INFO.DOWN!;

  return (
    <PageStack>
      <LiquidGlass variant="panel" refract="in-view" className={['health-hero', `health-hero--${h.status.toLowerCase()}`].join(' ')}>
        <OverallIcon status={h.status} />
        <div className="health-hero__text">
          <p className="health-hero__status" aria-live="polite">
            {overall.label}
          </p>
          <p className="health-hero__explain">{overall.explain}</p>
          <p className="health-hero__time">Checked {timeAgo(health.dataUpdatedAt ? new Date(health.dataUpdatedAt) : null, now)}. It checks again every 30 seconds.</p>
        </div>
      </LiquidGlass>

      <div className="health-columns">
        <BandSection id="health-basics" title="The basics" description="Where your data is kept and what runs.">
          <LiquidGlass variant="card" className="f-panel health-panel">
            <dl className="f-facts">
              <Fact label="Database (where your data is kept)">
                <LiveStatusChip drawKey="health:database" tone={h.database === 'OK' ? 'positive' : 'negative'} label={h.database === 'OK' ? 'Working' : 'Down'} />
              </Fact>
              <Fact label="App version">
                <span className="f-mono">{h.version}</span>
              </Fact>
              <Fact label="Model version (the AI that makes picks)">
                <span className="f-mono">{h.modelVersion}</span>
              </Fact>
            </dl>
          </LiquidGlass>
        </BandSection>

        <BandSection id="health-feeds" title="Data feeds" description="Where lineups, stats and prices come from.">
          <LiquidGlass variant="card" className="f-panel health-panel">
            {h.feeds.length === 0 ? (
              <p className="muted">No data feeds are set up yet.</p>
            ) : (
              <ul className="f-rows">
                {h.feeds.map((f) => {
                  const info = FEED_STATUS_INFO[f.status] ?? FEED_STATUS_INFO.NOT_CONFIGURED!;
                  return (
                    <li key={f.name} className="f-row">
                      <div className="f-row__main">
                        <span className="f-row__title">{f.name}</span>
                        <span className="f-row__sub">
                          {info.explain} Last update: {timeAgo(f.lastUpdateUtc, now)}.
                        </span>
                      </div>
                      <div className="f-row__end">
                        <LiveStatusChip drawKey={`health:feed:${f.name}`} tone={info.tone} label={info.label} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </LiquidGlass>
        </BandSection>
      </div>

      <BandSection id="health-bookmakers" title="Bookmaker connections" description="What each connection is able to do today.">
        {h.integrations.length === 0 ? (
          <LiquidGlass variant="card" className="f-panel">
            <p className="muted">No bookmaker connections yet.</p>
          </LiquidGlass>
        ) : (
          <div className="f-grid">
            {h.integrations.map((i) => (
              <LiquidGlass key={i.provider} variant="card" className="f-panel">
                <h3 className="health-provider">{i.provider}</h3>
                <CapabilityList items={i.capabilities} compact />
              </LiquidGlass>
            ))}
          </div>
        )}
      </BandSection>

      <BandSection id="health-activity" title="Recent activity" description="The latest things that happened, newest first. This log cannot be changed.">
        <LiquidGlass variant="card" className="f-panel">
          {h.recentAuditEvents.length === 0 ? (
            <p className="muted">Nothing has happened yet.</p>
          ) : (
            <ul className="f-rows">
              {sortAuditNewestFirst(h.recentAuditEvents)
                .map((e, idx) => {
                  const detail = auditDetailText(e.detail);
                  return (
                    <li key={`${e.atUtc}-${idx}`} className="f-row health-event">
                      <ScrollText className="health-event__icon" aria-hidden="true" />
                      <div className="f-row__main">
                        <span className="f-row__title">{auditActionText(e.action)}</span>
                        {detail ? <span className="f-row__sub">{detail}</span> : null}
                        <span className="f-row__sub">
                          {formatClock(e.atUtc, timeZone)} ({timeAgo(e.atUtc, now)}) · by {auditActorText(e.actor)}
                        </span>
                      </div>
                    </li>
                  );
                })}
            </ul>
          )}
        </LiquidGlass>
      </BandSection>
    </PageStack>
  );
}
