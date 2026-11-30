import { CircleCheck, CircleX, Database, ScrollText, TriangleExclamationPoint } from 'lucide-react';
import { useSystemHealth } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { StatusChip } from '../../components/ui/StatusChip';
import { CapabilityList } from '../../components/features/common/CapabilityList';
import { Fact, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { FEED_STATUS_INFO, HEALTH_STATUS_INFO } from '../../components/features/common/labels';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { auditActionText, auditDetailText, sortAuditNewestFirst } from '../../lib/audit';
import { timeAgo } from '../../lib/format';
import './health.css';

const OVERALL_ICON = {
  OK: <CircleCheck aria-hidden="true" />,
  DEGRADED: <TriangleExclamationPoint aria-hidden="true" />,
  DOWN: <CircleX aria-hidden="true" />,
} as const;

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
      <LiquidGlass variant="panel" className={['health-hero', `health-hero--${h.status.toLowerCase()}`].join(' ')}>
        <span className="health-hero__icon">{OVERALL_ICON[h.status]}</span>
        <div className="health-hero__text">
          <p className="health-hero__status">{overall.label}</p>
          <p className="health-hero__explain">{overall.explain}</p>
          <p className="health-hero__time">Checked {timeAgo(health.dataUpdatedAt ? new Date(health.dataUpdatedAt) : null, now)}. It checks again every 30 seconds.</p>
        </div>
      </LiquidGlass>

      <div className="health-columns">
        <Section title="The basics">
          <LiquidGlass variant="card" className="f-panel">
            <dl className="f-facts">
              <Fact label="Database (where your data is kept)">
                <StatusChip
                  tone={h.database === 'OK' ? 'positive' : 'negative'}
                  label={h.database === 'OK' ? 'Working' : 'Down'}
                  icon={<Database aria-hidden="true" />}
                  size="sm"
                />
              </Fact>
              <Fact label="App version">
                <span className="f-mono">{h.version}</span>
              </Fact>
              <Fact label="Model version (the AI that makes picks)">
                <span className="f-mono">{h.modelVersion}</span>
              </Fact>
            </dl>
          </LiquidGlass>
        </Section>

        <Section title="Data feeds" description="Where lineups, stats and prices come from.">
          <LiquidGlass variant="card" className="f-panel">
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
                        <StatusChip tone={info.tone} label={info.label} size="sm" />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </LiquidGlass>
        </Section>
      </div>

      <Section title="Bookmaker connections" description="What each connection is able to do today.">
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
      </Section>

      <Section title="Recent activity" description="The latest things that happened, newest first. This log cannot be changed.">
        <LiquidGlass variant="card" className="f-panel">
          {h.recentAuditEvents.length === 0 ? (
            <p className="muted">Nothing has happened yet.</p>
          ) : (
            <ul className="f-rows">
              {sortAuditNewestFirst(h.recentAuditEvents)
                .map((e, idx) => (
                  <li key={`${e.atUtc}-${idx}`} className="f-row health-event">
                    <ScrollText className="health-event__icon" aria-hidden="true" />
                    <div className="f-row__main">
                      <span className="f-row__title">{auditActionText(e.action)}</span>
                      <span className="f-row__sub">{auditDetailText(e.detail)}</span>
                      <span className="f-row__sub">
                        {formatClock(e.atUtc, timeZone)} ({timeAgo(e.atUtc, now)}) · by {e.actor}
                      </span>
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </LiquidGlass>
      </Section>
    </PageStack>
  );
}
