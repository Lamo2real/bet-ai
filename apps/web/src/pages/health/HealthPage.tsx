import { useState } from 'react';
import { CircleCheck, CircleX, ScrollText, TriangleExclamationPoint } from 'lucide-react';
import { useSystemHealth } from '../../api/hooks';
import { LiquidGlass } from '../../components/glass/LiquidGlass';
import { Button } from '../../components/ui/Button';
import { StatusChip, type StatusTone } from '../../components/ui/StatusChip';
import { CapabilityMatrix } from '../../components/features/common/CapabilityList';
import { Fact, LoadingCards, PageStack, QueryError, Section } from '../../components/features/common/Page';
import { StaleNotice } from '../../components/features/common/QueryState';
import { useNow, useTimeZone } from '../../components/features/common/hooks';
import { FEED_STATUS_INFO, HEALTH_STATUS_INFO } from '../../components/features/common/labels';
import { formatClock } from '../../components/features/recommendation/recFormat';
import { auditActionText, auditActorText, auditDetailText, sortAuditNewestFirst } from '../../lib/audit';
import { timeAgo } from '../../lib/format';
import { useDrawOnChange } from './useDrawOnChange';
import './health.css';

/** Log entries shown before "Show more". */
const LOG_PAGE = 20;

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
  const [logShown, setLogShown] = useState(LOG_PAGE);

  if (health.isPending) return <LoadingCards count={3} height="5rem" label="Checking the system" />;
  if (health.data === undefined)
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
  // Feeds that are not set up share one row and one chip: the same words five times say nothing more.
  const setUp = h.feeds.filter((f) => f.status !== 'NOT_CONFIGURED');
  const notSetUp = h.feeds.filter((f) => f.status === 'NOT_CONFIGURED');
  const notSetUpInfo = FEED_STATUS_INFO.NOT_CONFIGURED!;
  const log = sortAuditNewestFirst(h.recentAuditEvents);

  return (
    <PageStack>
      <StaleNotice queries={[health]} />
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
        <Section id="health-basics" title="The basics" description="Where your data is kept and what runs.">
          <LiquidGlass variant="card" className="f-panel health-panel">
            <dl className="f-facts">
              <Fact label="Database (where your data is kept)">
                <LiveStatusChip drawKey="health:database" tone={h.database === 'OK' ? 'positive' : 'negative'} label={h.database === 'OK' ? 'Working' : 'Down'} />
              </Fact>
              <Fact label="App version">
                <span className="f-code">{h.version}</span>
              </Fact>
              <Fact label="Model version (the AI that makes picks)">
                <span className="f-code">{h.modelVersion}</span>
              </Fact>
            </dl>
          </LiquidGlass>
        </Section>

        <Section id="health-feeds" title="Data feeds" description="Where lineups, stats and prices come from.">
          <LiquidGlass variant="card" className="f-panel health-panel">
            {h.feeds.length === 0 ? (
              <p className="muted">No data feeds are set up yet.</p>
            ) : (
              <ul className="f-rows">
                {setUp.map((f) => {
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
                {notSetUp.length > 0 ? (
                  <li className="f-row">
                    <div className="f-row__main">
                      <span className="f-row__title">{notSetUp.map((f) => f.name).join(', ')}</span>
                      <span className="f-row__sub">{notSetUpInfo.explain}</span>
                    </div>
                    <div className="f-row__end">
                      <StatusChip tone={notSetUpInfo.tone} label={notSetUpInfo.label} size="sm" />
                    </div>
                  </li>
                ) : null}
              </ul>
            )}
          </LiquidGlass>
        </Section>
      </div>

      <Section id="health-bookmakers" title="Bookmaker connections" description="What each connection is able to do today.">
        {h.integrations.length === 0 ? (
          <LiquidGlass variant="card" className="f-panel">
            <p className="muted">No bookmaker connections yet.</p>
          </LiquidGlass>
        ) : (
          <LiquidGlass variant="card" className="f-panel">
            <CapabilityMatrix connections={h.integrations} />
          </LiquidGlass>
        )}
      </Section>

      <Section id="health-activity" title="Recent activity" description="The latest things that happened, newest first. This log cannot be changed.">
        <LiquidGlass variant="card" className="f-panel">
          {h.recentAuditEvents.length === 0 ? (
            <p className="muted">Nothing has happened yet.</p>
          ) : (
            <ul className="f-rows">
              {log.slice(0, logShown).map((e, idx) => {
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
          {log.length > logShown ? (
            <Button variant="ghost" size="sm" onClick={() => setLogShown((n) => n + LOG_PAGE)}>
              Show {Math.min(LOG_PAGE, log.length - logShown)} more
            </Button>
          ) : null}
        </LiquidGlass>
      </Section>
    </PageStack>
  );
}
